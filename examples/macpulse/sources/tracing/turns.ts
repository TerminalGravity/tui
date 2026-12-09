import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import type { LocalModel } from "../models/model.ts"
import { ompNames } from "./omp.ts"

// What an agent session asks of a model, turn by turn. omp writes each model reply to its session
// file when it finishes: how long it took, how long until the first token, how many tokens it
// read and wrote. It writes a compaction there too, when it squeezes the conversation to fit. The
// numbers sit after the conversation on each line and are read from there; the conversation never is.

/** One reply from the model: when it finished, how long it took, and how full the context was. */
interface Turn {
  end: number
  ms: number
  /** Until the first token: the model reading the prompt. */
  ttft: number
  output: number
  /** Tokens in the context once the reply was written. */
  context: number
  /** Why it stopped: "toolUse" when the agent goes on to run a tool, "stop" when it's done. */
  stop: string
  /** The prompt's tokens the model read anew, and those it took from its cache. */
  input: number
  cached: number
  /** Of the output, the tokens spent thinking; 0 when not told. */
  reasoning: number
  /**
   * From omp's snapshot of the prompt, 0 when it wrote none: its tokens, the part of them that
   * isn't the conversation (the system prompt and the tools), and the tools' schemas alone.
   */
  prompt: number
  overhead: number
  schemas: number
  /** How many times the conversation had been compacted by this reply; -1 when not told. */
  epoch: number
}

/** The agent squeezing its conversation: when, and from how many tokens to how many. */
interface Compaction {
  at: number
  before: number
  after: number
}

/** One agent session's work: its turns and compactions, newest last. */
interface AgentWork {
  pid: number
  /** As the models panel names the caller: "omp · title". */
  name: string
  title: string
  path: string
  /** The model its replies came from, as the engine names it. */
  model: string
  started: number
  turns: Turn[]
  compactions: Compaction[]
  /** Every compaction in the session, not only the recent ones read. */
  compacted: number
  size: number
}

const works = new Map<number, AgentWork>()

/** How many lines from the end of a session file are read: the last hour or so of turns. */
const TAIL = "400"
const KEEP = 80

const USAGE = /"model":"([^"]+)","usage":\{"input":(\d+),"output":(\d+),"cacheRead":(\d+)/
const STOP = /"stopReason":"([\w-]+)"/
const DURATION = /"duration":(\d+(?:\.\d+)?(?:e[+-]?\d+)?)/
const TTFT = /"ttft":(\d+(?:\.\d+)?(?:e[+-]?\d+)?)/
const CACHE_WRITE = /"cacheWrite":(\d+)/
const COMPLETED = /"completedAt":(\d+)/
const REASONING = /"reasoningTokens":(\d+)/
const PROMPT = /"promptTokens":(\d+)/
const OVERHEAD = /"nonMessageTokens":(\d+)/
const SCHEMAS = /"toolSchemaTokens":(\d+)/
const EPOCH = /"compactionEpoch":(\d+)/
const STAMP = /^\{"type":"compaction"[^\n]*?"timestamp":"([^"]+)"/
const BEFORE = /"tokensBefore":(\d+)/
const AFTER = /"tokensAfter":(\d+)/
const STARTED = /(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z_[^/]*\.jsonl$/

/** A model reply's numbers from its line, or undefined when the line isn't one. */
function turnOf(line: string) {
  if (!line.startsWith('{"type":"message"') || !line.includes('"message":{"role":"assistant"')) {
    return undefined
  }
  // Keys in the conversation are escaped, so the last unescaped "provider" is the reply's own.
  const at = line.lastIndexOf('"provider":"')
  const meta = at >= 0 ? line.slice(at) : ""
  const usage = meta.match(USAGE)
  const end = Number(meta.match(COMPLETED)?.[1] ?? 0)
  if (!usage || !end) {
    return undefined
  }
  const output = Number(usage[3])
  // The snapshot is a flat object of numbers: its keys are read up to its closing brace.
  const from = meta.indexOf('"contextSnapshot":{')
  const snapshot = from >= 0 ? meta.slice(from, meta.indexOf("}", from) + 1) : ""
  const epoch = snapshot.match(EPOCH)
  const turn: Turn = {
    end,
    ms: Number(meta.match(DURATION)?.[1] ?? 0),
    ttft: Number(meta.match(TTFT)?.[1] ?? 0),
    output,
    // What a provider wrote to its cache this time is in the context too.
    context:
      Number(usage[2]) + Number(usage[4]) + Number(meta.match(CACHE_WRITE)?.[1] ?? 0) + output,
    stop: meta.match(STOP)?.[1] ?? "",
    input: Number(usage[2]),
    cached: Number(usage[4]),
    reasoning: Number(meta.match(REASONING)?.[1] ?? 0),
    prompt: Number(snapshot.match(PROMPT)?.[1] ?? 0),
    overhead: Number(snapshot.match(OVERHEAD)?.[1] ?? 0),
    schemas: Number(snapshot.match(SCHEMAS)?.[1] ?? 0),
    epoch: epoch ? Number(epoch[1]) : -1,
  }
  return turn
}

/** The model a reply line came from, "" when it isn't one. */
function modelOf(line: string) {
  const at = line.lastIndexOf('"provider":"')
  return at >= 0 ? (line.slice(at).match(USAGE)?.[1] ?? "") : ""
}

/** A compaction's numbers from its line, or undefined when the line isn't one. */
function compactionOf(line: string) {
  if (!line.startsWith('{"type":"compaction"')) {
    return undefined
  }
  const at = Date.parse(line.match(STAMP)?.[1] ?? "")
  // The counts come after the summary, in either order: read from the first of them.
  const marks = [line.lastIndexOf('"tokensBefore":'), line.lastIndexOf('"tokensAfter":')]
  const from = Math.min(...marks.filter((mark) => mark >= 0))
  const tail = Number.isFinite(from) ? line.slice(from) : ""
  const before = tail.match(BEFORE)
  const after = tail.match(AFTER)
  if (!at || !before || !after) {
    return undefined
  }
  const compaction: Compaction = { at, before: Number(before[1]), after: Number(after[1]) }
  return compaction
}

/** When a session began, from its file's name: 2026-12-09T17-15-22-543Z_<id>.jsonl. */
function startedOf(path: string) {
  const match = path.match(STARTED)
  return match ? Date.parse(`${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`) || 0 : 0
}

/** Reads a session's turns and compactions out of the end of its file. */
function readWork(work: AgentWork, tail: string) {
  const turns: Turn[] = []
  const compactions: Compaction[] = []
  for (const line of tail.split("\n")) {
    const turn = turnOf(line)
    if (turn) {
      turns.push(turn)
      work.model = modelOf(line) || work.model
      continue
    }
    const compaction = compactionOf(line)
    if (compaction) {
      compactions.push(compaction)
    }
  }
  work.turns = turns.slice(-KEEP)
  work.compactions = compactions.slice(-KEEP)
}

/** Each omp session macpulse has seen calling a model: read again whenever its file grows. */
async function sampleTurns() {
  for (const pid of works.keys()) {
    if (!ompNames.get(pid)?.path) {
      works.delete(pid)
    }
  }
  await Promise.all(
    [...ompNames].map(async ([pid, session]) => {
      if (!session.path) {
        return
      }
      let work = works.get(pid)
      if (!work || work.path !== session.path) {
        work = {
          pid,
          name: session.name,
          title: session.title,
          path: session.path,
          model: "",
          started: startedOf(session.path),
          turns: [],
          compactions: [],
          compacted: 0,
          size: -1,
        }
        works.set(pid, work)
      }
      work.name = session.name
      work.title = session.title
      const size = Number((await run("stat", ["-f", "%z", session.path])).trim()) || 0
      if (size === work.size) {
        return
      }
      work.size = size
      const [tail, count] = await Promise.all([
        run("tail", ["-n", TAIL, session.path]),
        run("grep", ["-c", '^{"type":"compaction"', session.path]),
      ])
      readWork(work, tail)
      work.compacted = Number(count.trim()) || work.compactions.length
    }),
  )
}

/** The session working a model, the one that last had a reply from it. */
function workOf(model: LocalModel) {
  const name = model.name.toLowerCase()
  let best: AgentWork | undefined
  for (const work of works.values()) {
    const same = work.model.toLowerCase() === name || model.clients.has(work.name)
    const last = work.turns[work.turns.length - 1]?.end ?? 0
    if (same && (!best || last > (best.turns[best.turns.length - 1]?.end ?? 0))) {
      best = work
    }
  }
  return best
}

/**
 * Every session working a model, the one with the latest reply first. Two processes can be
 * traced to the same session file; its replies are listed once.
 */
function worksOf(model: LocalModel) {
  const name = model.name.toLowerCase()
  const seen = new Set<string>()
  return [...works.values()]
    .filter((work) => work.model.toLowerCase() === name || model.clients.has(work.name))
    .toSorted(
      (a, b) => (b.turns[b.turns.length - 1]?.end ?? 0) - (a.turns[a.turns.length - 1]?.end ?? 0),
    )
    .filter((work) => {
      const fresh = !seen.has(work.path)
      seen.add(work.path)
      return fresh
    })
}

/** A turn's writing speed in tokens a second, 0 when it isn't known. */
function turnRate(turn: Turn) {
  const writing = (turn.ms - turn.ttft) / 1000
  return writing > 0.2 && turn.output > 0 ? turn.output / writing : 0
}

/** How long since a session's last reply, in seconds; Infinity before its first. */
function sinceLast(work: AgentWork) {
  const last = work.turns[work.turns.length - 1]
  return last ? Math.max(0, (now() - last.end) / 1000) : Infinity
}

export {
  type AgentWork,
  type Compaction,
  compactionOf,
  sampleTurns,
  sinceLast,
  startedOf,
  type Turn,
  turnOf,
  turnRate,
  workOf,
  works,
  worksOf,
}
