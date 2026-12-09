import { now } from "../../core/clock.ts"
import { runSecret } from "../../core/io.ts"
import { type JobChange, jobOfSession, jobTimeline } from "./bgjobs.ts"
import { claudeSessions, toolName } from "./claude.ts"

// A Claude Code session's history from its transcript, from the heads of its records only: what
// kind each is and when, the tools called and the ids their results answer, and why the model
// stopped. One grep finds them; message text, tool inputs and results are never taken out.
// A background session also has a job (bgjobs.ts) with a timeline of its states (working,
// blocked on the person, done, stopped): when it has one, its waits come from there, and its
// name. Only each state's time is used.

/** The kinds of time a transcript gives, numbered as hour.ts numbers them. */
const WRITING = 2
const TOOL = 3
const WAITING = 4

/** A stretch of time of one kind, and a tool's name for a tool's. */
interface Stretch {
  from: number
  to: number
  kind: number
  label: string
}

/** What a transcript's record heads say: its stretches and the person's messages. */
interface Transcript {
  size: number
  readAt: number
  reading: boolean
  spans: Stretch[]
  asks: number[]
  /** A background session's job name, "" for none or an interactive session. */
  job: string
  /** When the job stopped, from its timeline. */
  stops: number[]
}

/** Each Claude Code transcript read, by its path. */
const transcripts = new Map<string, Transcript>()
/** Goes up each time a transcript is read again, so what's drawn from them is worked out again. */
const transcriptsRead = { count: 0 }

/** How often one transcript is read at most. */
const TRANSCRIPT_MS = 15_000

// The record heads, found with one grep: a person's or a tool result's record opening, a model's,
// the end of a turn, and inside them, times, tool calls and their results' ids, and why the model
// stopped. Message text is escaped in the file, so none of these can match inside it; a tool's
// input is not, so a model's own time is the last match on its line, and a person's the first.
const HEADS = [
  '^\\{"parentUuid":(null|"[^"]*"),"isSidechain":(true|false),("promptId":"[^"]*",)?"type":"user"',
  '^\\{"parentUuid":(null|"[^"]*"),"isSidechain":(true|false),"message":\\{',
  '^\\{"parentUuid":(null|"[^"]*"),"isSidechain":false,"type":"system","subtype":"turn_duration",("[A-Za-z]+":[0-9.]+,)*"timestamp":"[0-9T:.Z+-]+"',
  '"type":"assistant","uuid":"[0-9a-f-]+","timestamp":"[0-9T:.Z+-]+"',
  '"uuid":"[0-9a-f-]+","timestamp":"[0-9T:.Z+-]+"',
  '\\{"type":"tool_use","id":"[A-Za-z0-9_-]+","name":"[A-Za-z0-9_.:-]+"',
  '"tool_use_id":"[A-Za-z0-9_-]+"',
  '"stop_reason":"[a-z_]+"',
  '"promptSource":"[a-z]+"',
].join("|")

const USER_HEAD =
  /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":(true|false),(?:"promptId":"[^"]*",)?"type":"user"$/
const MODEL_HEAD = /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":(true|false),"message":\{$/
const TURN_HEAD = /^\{"parentUuid":.*"subtype":"turn_duration",.*"timestamp":"([0-9T:.Z+-]+)"$/
const MODEL_STAMP = /^"type":"assistant","uuid":"[0-9a-f-]+","timestamp":"([0-9T:.Z+-]+)"$/
const STAMP_ONLY = /^"uuid":"[0-9a-f-]+","timestamp":"([0-9T:.Z+-]+)"$/
const TOOL_CALL = /^\{"type":"tool_use","id":"([A-Za-z0-9_-]+)","name":"([A-Za-z0-9_.:-]+)"$/
const TOOL_RESULT_ID = /^"tool_use_id":"([A-Za-z0-9_-]+)"$/
const STOP_REASON = /^"stop_reason":"([a-z_]+)"$/
const PROMPT_SOURCE = /^"promptSource":"([a-z]+)"$/
const MATCH = /^(\d+):(.*)$/

// Tools that stop and wait for the person: their time is a wait on you, not a tool's.
const ASKING = new Set(["AskUserQuestion", "ExitPlanMode"])
// Past these, the model or a tool that never answered has stopped without saying so.
const MODEL_MAX = 15 * 60_000
const TOOL_MAX = 30 * 60_000
// Past this, a session waiting on you is idle instead.
const WAIT_MAX = 4 * 3600_000

/** One transcript record's head, from the matches on its line. */
interface Head {
  kind: string
  at: number
  calls: { id: string; name: string }[]
  results: string[]
  stop: string
  /** Where a person's record came from: "typed" by them, "system", "sdk"; "" when not told. */
  source: string
}

function stretch(from: number, to: number, kind: number, label: string) {
  const one: Stretch = { from, to, kind, label }
  return one
}

function blankHead(kind: string, at: number) {
  const head: Head = { kind, at, calls: [], results: [], stop: "", source: "" }
  return head
}

/** The record heads in `grep -on` output, in the file's order; a subagent's are left out. */
function headsOf(output: string) {
  const heads: Head[] = []
  let line = ""
  let head: Head | undefined
  for (const row of output.split("\n")) {
    const match = row.match(MATCH)
    if (!match) {
      continue
    }
    const number = match[1] ?? ""
    const found = match[2] ?? ""
    if (number !== line) {
      line = number
      head = undefined
      const user = found.match(USER_HEAD)
      const model = found.match(MODEL_HEAD)
      const turn = found.match(TURN_HEAD)
      if ((user && user[1] === "false") || (model && model[1] === "false")) {
        head = blankHead(user ? "user" : "model", 0)
        heads.push(head)
      } else if (turn) {
        heads.push(blankHead("end", Date.parse(turn[1] ?? "") || 0))
      }
      continue
    }
    if (!head) {
      continue
    }
    if (head.kind === "user") {
      // A person's record's own time comes first after its message; anything later is a tool's.
      const stamp = found.match(STAMP_ONLY)
      const result = found.match(TOOL_RESULT_ID)
      const source = found.match(PROMPT_SOURCE)
      if (stamp && !head.at) {
        head.at = Date.parse(stamp[1] ?? "") || 0
      } else if (result && !head.at) {
        head.results.push(result[1] ?? "")
      } else if (source && head.at && !head.source) {
        head.source = source[1] ?? ""
      }
      continue
    }
    const stamp = found.match(MODEL_STAMP)
    if (stamp) {
      head.at = Date.parse(stamp[1] ?? "") || head.at
    }
    const call = found.match(TOOL_CALL)
    if (call) {
      head.calls.push({ id: call[1] ?? "", name: call[2] ?? "" })
    }
    const stop = found.match(STOP_REASON)
    if (stop) {
      head.stop = stop[1] ?? ""
    }
  }
  return heads.filter((one) => one.at > 0)
}

/**
 * A Claude Code session's stretches and the person's messages, from its transcript's record heads
 * up to `at`: the model working from a message or a tool's result until its next record, a tool
 * from its call to its result, and waiting on the person from the end of a turn to their next
 * message. Claude Code doesn't say when the first token came, so the model's time is one kind.
 */
function transcriptOf(output: string, at: number) {
  const spans: Stretch[] = []
  const asks: number[] = []
  const pending = new Map<string, { name: string; at: number }>()
  let model = 0
  let wait = 0
  let asked = -Infinity
  const working = (until: number) => {
    if (model && until > model) {
      spans.push(stretch(Math.max(model, until - MODEL_MAX), until, WRITING, "model"))
    }
  }
  for (const head of headsOf(output)) {
    const when = head.at
    if (head.kind === "user" && head.results.length) {
      for (const id of head.results) {
        const call = pending.get(id)
        if (call) {
          const kind = ASKING.has(call.name) ? WAITING : TOOL
          spans.push(stretch(call.at, Math.max(call.at, when), kind, toolName(call.name)))
          pending.delete(id)
        }
      }
      if (!pending.size) {
        model = when
      }
    } else if (head.kind === "user") {
      if (wait) {
        spans.push(stretch(wait, Math.min(when, wait + WAIT_MAX), WAITING, ""))
        wait = 0
      }
      // Only what the person typed is theirs: a coordinator's or a task's message isn't.
      const typed = head.source === "" || head.source === "typed"
      if (typed && when - asked > 2000) {
        asks.push(when)
      }
      asked = when
      if (!model || when - model > MODEL_MAX) {
        model = when
      }
    } else if (head.kind === "model") {
      working(when)
      model = when
      for (const call of head.calls) {
        pending.set(call.id, { name: call.name, at: when })
      }
      if (head.calls.length) {
        model = 0
      }
      if (head.stop === "end_turn" && !pending.size) {
        model = 0
        wait ||= when
      }
    } else {
      working(when)
      model = 0
      for (const call of pending.values()) {
        spans.push(stretch(call.at, Math.max(call.at, when), TOOL, toolName(call.name)))
      }
      pending.clear()
      wait ||= when
    }
  }
  if (wait) {
    spans.push(stretch(wait, wait + WAIT_MAX, WAITING, ""))
  }
  // What's still going on runs on until it's read again, up to where it would have given up:
  // the lane clips it to now.
  if (model && at - model < MODEL_MAX) {
    spans.push(stretch(model, model + MODEL_MAX, WRITING, "model"))
  }
  for (const call of pending.values()) {
    if (at - call.at < TOOL_MAX) {
      const kind = ASKING.has(call.name) ? WAITING : TOOL
      spans.push(stretch(call.at, call.at + TOOL_MAX, kind, toolName(call.name)))
    }
  }
  spans.sort((a, b) => a.from - b.from)
  return { spans, asks }
}

/**
 * A background session's stretches: its waits on the person from its job's timeline, where it
 * was blocked, in place of the transcript's; the transcript's model and tool time where the
 * timeline says it worked, or the timeline's working time as the model's when the transcript
 * has none. A stop is marked where the job stopped.
 */
function withJob(read: { spans: Stretch[]; asks: number[] }, states: JobChange[]) {
  if (!states.length) {
    return { spans: read.spans, stops: [] as number[] }
  }
  const spans = read.spans.filter((one) => one.kind !== WAITING)
  const fine = spans.length > 0
  const stops: number[] = []
  states.forEach((one, index) => {
    const end = states[index + 1]?.at ?? one.at + WAIT_MAX
    if (one.state === "blocked" && end > one.at) {
      spans.push(stretch(one.at, Math.min(end, one.at + WAIT_MAX), WAITING, ""))
    } else if (one.state === "working" && !fine && end > one.at) {
      spans.push(stretch(one.at, Math.min(end, one.at + MODEL_MAX), WRITING, "working"))
    } else if (one.state === "stopped" || one.state === "failed") {
      stops.push(one.at)
    }
  })
  spans.sort((a, b) => a.from - b.from)
  return { spans, stops }
}

/**
 * Reads again, in the background, the transcripts of the Claude Code sessions written to since
 * `from`: each at most every 15 seconds, and only when it has grown.
 */
function readTranscripts(at: number, from: number) {
  const live = new Set<string>()
  for (const session of claudeSessions.values()) {
    live.add(session.path)
  }
  for (const path of transcripts.keys()) {
    if (!live.has(path)) {
      transcripts.delete(path)
    }
  }
  for (const session of claudeSessions.values()) {
    if (!session.path || Math.max(session.modified, session.last) < from) {
      continue
    }
    const known = transcripts.get(session.path)
    if (
      known &&
      (known.reading || known.size === session.size || at - known.readAt < TRANSCRIPT_MS)
    ) {
      continue
    }
    const one: Transcript = known ?? {
      size: -1,
      readAt: 0,
      reading: false,
      spans: [],
      asks: [],
      job: "",
      stops: [],
    }
    one.reading = true
    one.readAt = at
    transcripts.set(session.path, one)
    const size = session.size
    const job = jobOfSession(session)
    void Promise.all([
      runSecret("grep", ["-onE", HEADS, session.path]),
      job ? jobTimeline(job.id) : Promise.resolve([]),
    ]).then(([output, timeline]) => {
      const stamp = now()
      const read = transcriptOf(output, stamp)
      const merged = withJob(read, timeline)
      one.spans = merged.spans
      one.stops = merged.stops
      one.asks = read.asks
      one.job = job?.name ?? ""
      one.size = size
      one.reading = false
      transcriptsRead.count++
    })
  }
}

export {
  HEADS,
  headsOf,
  withJob,
  readTranscripts,
  type Stretch,
  type Transcript,
  transcriptOf,
  transcripts,
  transcriptsRead,
}
