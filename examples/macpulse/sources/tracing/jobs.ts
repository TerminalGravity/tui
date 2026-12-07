import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import { type LocalModel } from "../models/model.ts"

/** A container working a model: who started it, when, and how far it says it has got. */
interface Job {
  name: string
  by: string
  started: number
  done: number
  total: number
  /** When the log last reported progress. */
  at: number
  /** Seconds an item takes, from the log's own timestamps. */
  pace: number
  /** The usual wait between progress lines, in seconds. */
  gap: number
}

const jobs = new Map<string, Job>()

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
    return
  }
  job.done = last.done
  job.total = last.total
  job.at = last.at
  const seconds = (last.at - first.at) / 1000
  job.pace = last.done > first.done ? seconds / (last.done - first.done) : 0
  job.gap = marks.length > 1 ? seconds / (marks.length - 1) : 0
}

/** Seconds a job has left at its pace so far. */
function jobLeft(job: Job) {
  return job.pace * (job.total - job.done)
}

/** Seconds since a job last reported, when that's well past its usual wait. */
function jobStalled(job: Job) {
  const silent = (now() - job.at) / 1000
  return job.gap && job.at && silent > Math.max(180, job.gap * 3) ? silent : 0
}

/** The jobs working a model, through any of its clients. */
function jobsOf(model: LocalModel) {
  return [...jobs.values()].filter((job) =>
    [...model.clients.keys()].some((client) => client.startsWith(`${job.name} `)),
  )
}

/** Whether a client is one of the jobs, by the container name it starts with. */
function isJob(client: string) {
  return [...jobs.keys()].some((job) => client.startsWith(`${job} `))
}

export { isJob, jobLeft, jobs, jobsOf, jobStalled, readJob }
