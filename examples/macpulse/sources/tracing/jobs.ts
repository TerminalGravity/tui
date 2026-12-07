import { now } from "../../core/clock.ts"
import { json } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { type LocalModel } from "../models/model.ts"

/** A container working a model: who started it, when, and how far it says it has got. */
interface Job {
  name: string
  by: string
  started: number
  done: number
  total: number
  /** When the log last reported progress, or the results file was last written. */
  at: number
  /** Seconds an item takes, from the log's own timestamps. */
  pace: number
  /** The usual wait between progress lines, in seconds. */
  gap: number
  /** The results file progress is counted from, when the log prints no done/total. */
  results: string
  /** The host folders bind-mounted into it; null until docker inspect is asked. */
  mounts: string[] | null
  /** The results file's size when its lines were last counted. */
  size: number
  /** When its mounts were last searched for a results file. */
  searched: number
}

const jobs = new Map<string, Job>()

// A results file is counted only below this size, and its mounts searched at most this often.
const RESULTS_MAX = 256 * 1024 ** 2
const SEARCH_EVERY = 30_000

// Progress is the last "done/total" the log printed, timed by Docker's own timestamps.
async function readJob(job: Job) {
  const log = await run("docker", ["logs", "--timestamps", "--tail", "8", job.name])
  const marks: { done: number; total: number; at: number }[] = []
  for (const line of log.split("\n")) {
    const at = Date.parse(line.split(" ")[0] ?? "")
    const match = [...line.matchAll(/\b(\d+)\s*\/\s*(\d+)\b/g)].at(-1)
    const done = Number(match?.[1] ?? 0)
    const total = Number(match?.[2] ?? 0)
    if (at && total && done <= total) {
      marks.push({ done, total, at })
    }
  }
  const first = marks[0]
  const last = marks.at(-1)
  if (!first || !last) {
    await readResults(job)
    return
  }
  job.done = last.done
  job.total = last.total
  job.at = last.at
  job.results = ""
  const seconds = (last.at - first.at) / 1000
  job.pace = last.done > first.done ? seconds / (last.done - first.done) : 0
  job.gap = marks.length > 1 ? seconds / (marks.length - 1) : 0
}

// Without a done/total in its log, a job's progress is the lines of the newest *.jsonl it has
// written since it started, in a folder bind-mounted from the Mac. Nothing outside its mounts is
// read.
async function readResults(job: Job) {
  if (!job.mounts) {
    const about = json<{ started?: string; mounts?: { Type?: string; Source?: string }[] }>(
      await run("docker", [
        "inspect",
        "--format",
        '{"started":{{json .State.StartedAt}},"mounts":{{json .Mounts}}}',
        job.name,
      ]),
    )
    job.started = Date.parse(about?.started ?? "") || job.started
    job.mounts = (about?.mounts ?? [])
      .filter((mount) => mount.Type === "bind")
      .map((mount) => (mount.Source ?? "").replace(/^\/host_mnt(?=\/)/, "").replace(/\/+$/, ""))
      .filter((dir) => dir.startsWith("/") && dir !== mac.home && dir.split("/").length > 2)
      .slice(0, 4)
  }
  const inside = (path: string) => job.mounts?.some((dir) => path.startsWith(`${dir}/`))
  const found: string[] = []
  if (!job.results || now() - job.searched >= SEARCH_EVERY) {
    job.searched = now()
    found.push(
      ...(await Promise.all(
        job.mounts.map((dir) =>
          run("find", [
            dir,
            "-maxdepth",
            "3",
            "-type",
            "f",
            "-name",
            "*.jsonl",
            "-exec",
            "stat",
            "-f",
            "%m:%z:%N",
            "{}",
            "+",
          ]),
        ),
      )),
    )
  } else {
    found.push(await run("stat", ["-f", "%m:%z:%N", job.results]))
  }
  let newest = { path: "", at: 0, size: 0 }
  for (const line of found.join("\n").split("\n")) {
    const match = line.match(/^(\d+):(\d+):(\/.+)$/)
    const at = Number(match?.[1] ?? 0) * 1000
    const path = match?.[3] ?? ""
    if (match && inside(path) && at >= job.started - 1000 && at > newest.at) {
      newest = { path, at, size: Number(match[2]) }
    }
  }
  if (!newest.path) {
    return
  }
  if (newest.path !== job.results || newest.size !== job.size) {
    const counted =
      newest.size <= RESULTS_MAX
        ? Number((await run("wc", ["-l", newest.path])).trim().split(" ")[0])
        : 0
    job.done = Number.isFinite(counted) ? counted : 0
    job.size = newest.size
  }
  job.results = newest.path
  job.total = 0
  job.at = newest.at
  job.gap = job.done && job.started ? Math.max(0, (job.at - job.started) / 1000 / job.done) : 0
  job.pace = job.gap
}

/** Seconds a job has left at its pace so far. */
function jobLeft(job: Job) {
  return job.pace * (job.total - job.done)
}

/** Seconds since a job last reported or wrote a result. */
function jobSilent(job: Job) {
  return job.at ? Math.max(0, (now() - job.at) / 1000) : 0
}

/** Seconds since a job last reported, when that's well past its usual wait. */
function jobStalled(job: Job) {
  const silent = jobSilent(job)
  return job.gap && job.at && silent > Math.max(180, job.gap * 3) ? silent : 0
}

/** The container names a client stands for: "eval-a+eval-b (Bench) via Studio" is both. */
function containersIn(client: string) {
  return (client.split(" ")[0] ?? "").split("+")
}

/** The jobs working a model, through any of its clients, most connections first. */
function jobsOf(model: LocalModel) {
  const open = (job: Job) =>
    [...model.clients]
      .filter(([client]) => containersIn(client).includes(job.name))
      .reduce((sum, [, count]) => sum + count, 0)
  return [...jobs.values()]
    .map((job) => ({ job, open: open(job) }))
    .filter((entry) => entry.open)
    .toSorted((a, b) => b.open - a.open || a.job.name.localeCompare(b.job.name))
    .map((entry) => entry.job)
}

/** Whether a client is one of the jobs, by the container name it starts with. */
function isJob(client: string) {
  return containersIn(client).some((name) => jobs.has(name))
}

export { isJob, type Job, jobLeft, jobs, jobsOf, jobSilent, jobStalled, readJob }
