import { dayStart, localTime, now } from "../../core/clock.ts"
import { readSecret, run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { projectOf } from "./agents.ts"
import { type ClaudeSession, claudeSessions } from "./claude.ts"

// Claude Code's background agents: each job keeps ~/.claude/jobs/<id>/state.json, rewritten as it
// works, with its state, the one-line status Claude shows for it and its name, and a timeline of
// its state changes beside it. Only those and a few more plain fields are kept; the job's intent,
// its suggested reply, its environment, its output and the timeline's text never are. The files go
// through readSecret, since the environment in them can hold keys, so a recording never has them.

/** One background job, as Claude Code last wrote it. */
interface BgJob {
  id: string
  name: string
  /** "working", "blocked" (needs input), "done" or "stopped"; "" when not told. */
  state: string
  /** "active", "idle" or "blocked". */
  tempo: string
  /** The one-line status the job publishes. */
  detail: string
  tokens: number
  /** Times in ms; 0 when not told. */
  createdAt: number
  updatedAt: number
  /** When it last stopped to wait or finished. */
  endedAt: number
  cwd: string
  /** The working folder as projectOf labels it. */
  project: string
  sessionId: string
  resumeSessionId: string
  worktreeBranch: string
  worktreePath: string
  /** Its background tasks running and waiting. */
  tasks: number
  queued: number
  /** Its transcript. */
  transcript: string
}

/** One change in a job's state, from its timeline. */
interface JobChange {
  at: number
  state: string
  detail: string
}

/** Every background job, by its id. */
const bgJobs = new Map<string, BgJob>()

const READ_EVERY = 3000
const ID = /^[0-9a-f]{8}$/
// Bigger than any state file Claude writes; a file this size isn't read.
const MOST_BYTES = 512 * 1024

const files = new Map<string, { modified: number; size: number }>()
const timelines = new Map<string, { size: number; changes: JobChange[] }>()
let readAt = -Infinity
let busy = false

function jobsDir() {
  return mac.home ? `${mac.home}/.claude/jobs` : ""
}

/** The fields of a parsed JSON object, each still unknown; empty for anything else. */
function fieldsOf(value: unknown) {
  const fields = new Map<string, unknown>()
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fields
  }
  for (const [key, item] of Object.entries(value)) {
    const field: unknown = item
    fields.set(key, field)
  }
  return fields
}

function parse(raw: string) {
  try {
    const value: unknown = JSON.parse(raw)
    return fieldsOf(value)
  } catch {
    return fieldsOf(null)
  }
}

// Control characters, ones that turn text around or hide it, halves of a broken pair and the
// private use areas never reach the screen.
function isText(point: number) {
  return (
    point > 0x1f &&
    (point < 0x7f || point > 0x9f) &&
    !(point >= 0x200b && point <= 0x200f) &&
    !(point >= 0x202a && point <= 0x202e) &&
    !(point >= 0x2060 && point <= 0x206f) &&
    !(point >= 0xd800 && point <= 0xdfff) &&
    !(point >= 0xe000 && point <= 0xf8ff) &&
    point !== 0x061c &&
    point !== 0xfeff &&
    point < 0xf0000
  )
}

/** A string as one plain line of at most `most` characters, cut with an ellipsis. */
function plainText(value: string, most: number) {
  const text = [...value.slice(0, most * 4).replace(/\s+/g, " ")]
    .filter((char) => isText(char.codePointAt(0) ?? 0))
    .join("")
    .replace(/ +/g, " ")
    .trim()
  return text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text
}

function stringOf(fields: Map<string, unknown>, key: string, most = 200) {
  const value = fields.get(key)
  return typeof value === "string" ? plainText(value, most) : ""
}

function numberOf(fields: Map<string, unknown>, key: string) {
  const value = fields.get(key)
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
}

function timeOf(fields: Map<string, unknown>, key: string) {
  const value = fields.get(key)
  return typeof value === "string" ? Date.parse(value.slice(0, 40)) || 0 : 0
}

// A word Claude uses for a state, or "".
function wordOf(fields: Map<string, unknown>, key: string) {
  const value = stringOf(fields, key, 20)
  return /^[a-z-]{1,20}$/.test(value) ? value : ""
}

/** A job from its state.json; undefined when the file isn't one. */
function jobOf(id: string, raw: string) {
  const fields = parse(raw)
  const state = wordOf(fields, "state")
  if (!state) {
    return undefined
  }
  const flight = fieldsOf(fields.get("inFlight"))
  const cwd = stringOf(fields, "cwd", 400)
  const job: BgJob = {
    id,
    name: stringOf(fields, "name", 80),
    state,
    tempo: wordOf(fields, "tempo"),
    detail: stringOf(fields, "detail", 240),
    tokens: numberOf(fields, "tokens"),
    createdAt: timeOf(fields, "createdAt"),
    updatedAt: timeOf(fields, "updatedAt"),
    endedAt: timeOf(fields, "lastTerminalAt"),
    cwd,
    project: cwd ? projectOf(cwd) : "",
    sessionId: stringOf(fields, "sessionId", 80),
    resumeSessionId: stringOf(fields, "resumeSessionId", 80),
    worktreeBranch: stringOf(fields, "worktreeBranch", 120),
    worktreePath: stringOf(fields, "worktreePath", 400),
    tasks: numberOf(flight, "tasks"),
    queued: numberOf(flight, "queued"),
    transcript: stringOf(fields, "linkScanPath", 400),
  }
  return job
}

/**
 * Reads the jobs again, at most every three seconds: one find that stats every state file, then
 * only the files that changed since they were last read.
 */
async function sampleJobs(at = now()) {
  const dir = jobsDir()
  if (busy || at - readAt < READ_EVERY || !dir) {
    return
  }
  busy = true
  readAt = at
  try {
    // One command lists and stats every job's state file; a job without one yet is skipped.
    const stats = new Map<string, { modified: number; size: number }>()
    const out = await run("find", [
      dir,
      "-mindepth",
      "2",
      "-maxdepth",
      "2",
      "-name",
      "state.json",
      "-exec",
      "stat",
      "-f",
      "%m %z %N",
      "{}",
      "+",
    ])
    for (const line of out.split("\n")) {
      const match = line.match(/^(\d+) (\d+) .*\/([0-9a-f]{8})\/state\.json$/)
      if (match) {
        stats.set(match[3] ?? "", { modified: Number(match[1]), size: Number(match[2]) })
      }
    }
    const ids = [...stats.keys()].toSorted()
    for (const id of bgJobs.keys()) {
      if (!stats.has(id)) {
        bgJobs.delete(id)
        files.delete(id)
        timelines.delete(id)
      }
    }
    for (const id of ids) {
      const stat = stats.get(id)
      const was = files.get(id)
      if (!stat || stat.size > MOST_BYTES) {
        continue
      }
      if (was && was.modified === stat.modified && was.size === stat.size && bgJobs.has(id)) {
        continue
      }
      files.set(id, stat)
      let raw = ""
      try {
        raw = readSecret(`${dir}/${id}/state.json`)
      } catch {
        raw = ""
      }
      const job = jobOf(id, raw)
      if (job) {
        bgJobs.set(id, job)
      }
    }
  } finally {
    busy = false
  }
}

/**
 * A job's state changes, oldest first: when, the state and the status it published. The file is
 * read again only when it grew; the text each line also carries is never kept.
 */
async function jobTimeline(id: string) {
  const dir = jobsDir()
  if (!ID.test(id) || !dir) {
    return []
  }
  const path = `${dir}/${id}/timeline.jsonl`
  const size = Number((await run("stat", ["-f", "%z", path])).trim()) || 0
  const cached = timelines.get(id)
  if (cached && cached.size === size) {
    return cached.changes
  }
  let raw = ""
  try {
    raw = size && size <= 16 * MOST_BYTES ? readSecret(path) : ""
  } catch {
    raw = ""
  }
  const changes: JobChange[] = []
  for (const line of raw.split("\n")) {
    const fields = line.startsWith("{") ? parse(line) : fieldsOf(null)
    const at = timeOf(fields, "at")
    const state = wordOf(fields, "state")
    if (at && state) {
      changes.push({ at, state, detail: stringOf(fields, "detail", 240) })
    }
  }
  timelines.set(id, { size, changes })
  return changes
}

/** The timeline last read for a job, without reading it: what a frame can draw. */
function timelineOf(id: string) {
  return timelines.get(id)?.changes
}

/** The job a Claude Code session runs, by its transcript or its session id; undefined for none. */
function jobOfSession(session: ClaudeSession | undefined) {
  if (!session?.path) {
    return undefined
  }
  const file = session.path.split("/").pop() ?? ""
  let best: BgJob | undefined
  for (const job of bgJobs.values()) {
    const same =
      (job.transcript && job.transcript === session.path) ||
      (job.sessionId && file === `${job.sessionId}.jsonl`) ||
      (job.resumeSessionId && file === `${job.resumeSessionId}.jsonl`)
    if (same && (!best || job.updatedAt > best.updatedAt)) {
      best = job
    }
  }
  return best
}

/** The live Claude Code session running a job, if one is. */
function sessionOfJob(job: BgJob) {
  for (const session of claudeSessions.values()) {
    if (jobOfSession(session)?.id === job.id) {
      return session
    }
  }
  return undefined
}

/** Whether a moment falls on the local day of `at`. */
function isToday(ms: number, at = now()) {
  const day = localTime(at)
  return ms >= dayStart(day.year, day.month, day.day)
}

function latest(a: BgJob, b: BgJob) {
  return (b.endedAt || b.updatedAt) - (a.endedAt || a.updatedAt) || a.id.localeCompare(b.id)
}

/** The jobs by group: needing input (the longest waiting first), working, done and stopped (the latest first). */
function jobGroups(at = now()) {
  const list = [...bgJobs.values()]
  const needs = list
    .filter((job) => job.state === "blocked")
    .toSorted((a, b) => (a.endedAt || a.updatedAt) - (b.endedAt || b.updatedAt))
  const working = list
    .filter((job) => job.state === "working")
    .toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  const done = list.filter((job) => job.state === "done").toSorted(latest)
  const stopped = list
    .filter((job) => job.state !== "done" && job.state !== "working" && job.state !== "blocked")
    .toSorted(latest)
  return {
    needs,
    working,
    done,
    stopped,
    doneToday: done.filter((job) => isToday(job.endedAt || job.updatedAt, at)).length,
    stoppedToday: stopped.filter((job) => isToday(job.endedAt || job.updatedAt, at)).length,
  }
}

/** Forgets every job read, for a test. */
function forgetJobs() {
  bgJobs.clear()
  files.clear()
  timelines.clear()
  readAt = -Infinity
}

export {
  type BgJob,
  bgJobs,
  forgetJobs,
  jobGroups,
  type JobChange,
  jobOf,
  jobOfSession,
  jobTimeline,
  plainText,
  sampleJobs,
  sessionOfJob,
  timelineOf,
}
