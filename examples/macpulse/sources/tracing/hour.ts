import { compactDuration, short } from "../../core/format.ts"
import { claudeSessions, claudeState, toolName } from "./claude.ts"
import { readTranscripts, transcripts } from "./transcript.ts"
import { now } from "../../core/clock.ts"
import { sampleMinute } from "../system/minutes.ts"
import { type AgentWork, beginOf, works } from "./turns.ts"

// Where an agent session's time went over a window: each moment as one kind of activity, from
// what omp wrote of its replies, tools, compactions and the person's messages; and for Claude
// Code, from the heads of its transcript's records (transcript.ts), or until that has been read,
// from its state sampled while macpulse runs. Times only, never anything said.

/** The kinds of time, by number: the agent idle, the model reading or writing, a tool, waiting on the person, re-reading after a compaction. */
const IDLE = 0
const READING = 1
const WRITING = 2
const TOOL = 3
const WAITING = 4
const REREADING = 5
const KINDS = 6

/** Each kind's name, by its number. */
const KIND_NAMES = ["other", "reading", "writing", "tools", "waiting on you", "re-reading"]

// Where two kinds overlap, the higher one is what was happening: the model over a tool still
// winding down, anything over waiting.
const RANK = [0, 3, 4, 2, 1, 5]

/** A stretch of time of one kind; `label` says more: a tool's name, a reply's size. */
interface Span {
  from: number
  to: number
  kind: number
  label: string
}

/** One session's window: what it did when, and what that adds up to. */
interface Lane {
  /** "omp <path>" or "claude <pid>": stays the same as the session goes on. */
  id: string
  agent: string
  name: string
  model: string
  /** From the window's start, or the session's, to now. */
  from: number
  to: number
  /** What was happening, without overlaps, from `from` to `to`. */
  spans: Span[]
  /** Every stretch read, overlapping, for saying what happened at a moment. */
  raw: Span[]
  tools: Span[]
  asks: number[]
  stops: number[]
  /** Milliseconds of each kind, by its number. */
  totals: number[]
  compactions: number
  rereadTokens: number
  rereadMs: number
  written: number
  started: number
  /** When the wait on the person that runs to `to` began, maybe before the window; 0 when not waiting. */
  waitingSince: number
  /** A Claude Code session's process; 0 for omp. */
  pid: number
  /** omp's session file; "" for Claude Code. */
  path: string
}

/** A Claude Code session's states, sampled while macpulse runs. */
interface Sampled {
  pid: number
  name: string
  spans: Span[]
  seen: number
}

/** Each Claude Code session's sampled states, by pid. */
const sampled = new Map<number, Sampled>()

/** How far back anything is kept or drawn: the widest window. */
const KEEP_MS = 24 * 3600_000
const MAX_SPANS = 4000

function span(from: number, to: number, kind: number, label: string) {
  const one: Span = { from, to, kind, label }
  return one
}

/** The stretches an omp session's records make, overlapping, up to `at`. */
function ompRaw(work: AgentWork, at: number) {
  const raw: Span[] = []
  const rereads = new Set<number>()
  for (const compaction of work.compactions) {
    let first = -1
    for (let index = 0; index < work.turns.length; index++) {
      const turn = work.turns[index]
      if (
        turn &&
        turn.end > compaction.at &&
        (first < 0 || beginOf(turn) < beginOf(work.turns[first] ?? turn))
      ) {
        first = index
      }
    }
    if (first >= 0) {
      rereads.add(first)
    }
  }
  work.turns.forEach((turn, index) => {
    const begin = beginOf(turn)
    const read = Math.min(turn.end, begin + turn.ttft)
    const prompt = turn.input + turn.cached
    if (rereads.has(index)) {
      raw.push(span(begin, read, REREADING, `${short(prompt)} tokens after a compaction`))
    } else {
      raw.push(span(begin, read, READING, `${short(prompt)} tokens`))
    }
    raw.push(span(read, turn.end, WRITING, `${short(turn.output)} tokens`))
    if (turn.stop !== "toolUse") {
      // Waiting on the person from a reply that ended the turn until they write, or the agent goes on.
      let until = at
      for (const ask of work.asks) {
        if (ask > turn.end && ask < until) {
          until = ask
        }
      }
      for (const other of work.turns) {
        const next = beginOf(other)
        if (next > turn.end && next < until) {
          until = next
        }
      }
      raw.push(span(turn.end, until, WAITING, ""))
    }
  })
  for (const tool of work.tools) {
    // omp's ask tool puts a question to the person: its time is a wait on them.
    const kind = tool.name === "ask" ? WAITING : TOOL
    raw.push(span(tool.start, tool.end || at, kind, tool.name))
  }
  // A reply being written now isn't in the file yet: after the last tool's result or the
  // person's message, past the last reply, the model is at work.
  const lastEnd = work.turns[work.turns.length - 1]?.end ?? 0
  let asked = 0
  for (const tool of work.tools) {
    asked = Math.max(asked, tool.end)
  }
  for (const ask of work.asks) {
    asked = Math.max(asked, ask)
  }
  const running = work.tools.some((tool) => !tool.end && at - tool.start < 30 * 60_000)
  if (asked > lastEnd && at - asked < 15 * 60_000 && !running) {
    raw.push(span(asked, at, WRITING, "a reply in progress"))
  }
  return { raw, rereads }
}

/** Overlapping stretches as one line of time from `from` to `to`, the highest kind winning. */
function flatten(raw: Span[], from: number, to: number) {
  const marks: { at: number; kind: number; step: number }[] = []
  for (const one of raw) {
    const start = Math.max(from, one.from)
    const end = Math.min(to, one.to)
    if (end > start) {
      marks.push({ at: start, kind: one.kind, step: 1 }, { at: end, kind: one.kind, step: -1 })
    }
  }
  marks.sort((a, b) => a.at - b.at)
  const counts = [0, 0, 0, 0, 0, 0]
  const out: Span[] = []
  let at = from
  let index = 0
  while (at < to) {
    while (index < marks.length && (marks[index]?.at ?? to) <= at) {
      const mark = marks[index]
      if (mark) {
        counts[mark.kind] = (counts[mark.kind] ?? 0) + mark.step
      }
      index++
    }
    let kind = IDLE
    for (let one = 1; one < KINDS; one++) {
      if ((counts[one] ?? 0) > 0 && (RANK[one] ?? 0) > (RANK[kind] ?? 0)) {
        kind = one
      }
    }
    const next = Math.min(to, marks[index]?.at ?? to)
    const last = out[out.length - 1]
    if (last && last.kind === kind) {
      last.to = next
    } else {
      out.push(span(at, next, kind, ""))
    }
    at = next
  }
  return out
}

function totalsOf(spans: Span[]) {
  const totals = [0, 0, 0, 0, 0, 0]
  for (const one of spans) {
    totals[one.kind] = (totals[one.kind] ?? 0) + (one.to - one.from)
  }
  return totals
}

function blankLane(id: string, agent: string, name: string, from: number, to: number) {
  const lane: Lane = {
    id,
    agent,
    name,
    model: "",
    from,
    to,
    spans: [],
    raw: [],
    tools: [],
    asks: [],
    stops: [],
    totals: [0, 0, 0, 0, 0, 0],
    compactions: 0,
    rereadTokens: 0,
    rereadMs: 0,
    written: 0,
    started: from,
    waitingSince: 0,
    pid: 0,
    path: "",
  }
  return lane
}

/** An omp session's lane over the window from `from` to `to`; undefined when it did nothing in it. */
function ompLane(work: AgentWork, from: number, to: number) {
  const { raw, rereads } = ompRaw(work, to)
  // Where its records begin: the session's start, unless the tail read begins later.
  let known = Infinity
  for (const one of raw) {
    known = Math.min(known, one.from)
  }
  for (const ask of work.asks) {
    known = Math.min(known, ask)
  }
  if (!Number.isFinite(known)) {
    return undefined
  }
  const begun =
    work.started && work.started < known && work.turns.length < 80 ? work.started : known
  const start = Math.max(from, begun)
  const touched =
    raw.some((one) => one.to > start && one.from < to) || work.asks.some((ask) => ask >= start)
  if (start >= to || !touched) {
    return undefined
  }
  const lane = blankLane(`omp ${work.path}`, "omp", work.name, start, to)
  lane.model = work.model
  lane.path = work.path
  lane.started = begun
  lane.waitingSince = raw.find((one) => one.kind === WAITING && one.to >= to)?.from ?? 0
  lane.raw = raw
  lane.spans = flatten(raw, start, to)
  lane.totals = totalsOf(lane.spans)
  lane.tools = raw.filter((one) => one.kind === TOOL && one.to > start && one.from < to)
  lane.asks = work.asks.filter((ask) => ask >= start && ask <= to)
  work.turns.forEach((turn, index) => {
    if (turn.end < start || turn.end > to) {
      return
    }
    lane.written += turn.output
    if (turn.stop === "aborted" || turn.stop === "error") {
      lane.stops.push(turn.end)
    }
    if (rereads.has(index)) {
      lane.rereadTokens += turn.input + turn.cached
      lane.rereadMs += Math.min(turn.ttft, turn.ms)
    }
  })
  lane.compactions = work.compactions.filter((one) => one.at >= start && one.at <= to).length
  return lane
}

/** What a Claude Code session is doing now, as a kind and a label. */
function claudeKind(pid: number, at: number) {
  const { state, tool } = claudeState(claudeSessions.get(pid), at)
  if (state === "working" && tool) {
    return { kind: TOOL, label: toolName(tool) }
  }
  if (state === "working" || state === "thinking") {
    return { kind: WRITING, label: "" }
  }
  if (state === "waiting") {
    return { kind: WAITING, label: tool ? toolName(tool) : "" }
  }
  return { kind: IDLE, label: "" }
}

/**
 * Notes what each Claude Code session is doing at `at`, run out of the last sample's state; a
 * session seen for the first time begins at the moment its state began.
 */
function sampleClaudeHistory(at = now()) {
  for (const [pid, one] of sampled) {
    if (!claudeSessions.has(pid) && at - one.seen > KEEP_MS) {
      sampled.delete(pid)
    }
  }
  for (const [pid, session] of claudeSessions) {
    if (!session.path) {
      continue
    }
    const { kind, label } = claudeKind(pid, at)
    // A wait begins no earlier than the session's last record: it can't wait on a reply not yet written.
    const said = claudeState(session, at).since
    const since = kind === WAITING ? Math.max(said, session.last) : said
    let one = sampled.get(pid)
    if (!one) {
      one = { pid, name: "", spans: [], seen: at }
      sampled.set(pid, one)
      const begun = since > 0 ? Math.max(since, at - KEEP_MS) : at
      one.spans.push(span(Math.min(begun, at), at, kind, label))
    }
    one.name = session.title ? `claude · ${session.title}` : "claude"
    one.seen = at
    const last = one.spans[one.spans.length - 1]
    if (last && last.kind === kind && last.label === label) {
      last.to = Math.max(last.to, at)
    } else {
      // The new state began when the session says it did, if that's since the last sample.
      const from = last ? (since > last.from && since <= at ? since : last.to) : at
      if (last) {
        last.to = from
      }
      one.spans.push(span(from, at, kind, label))
    }
    while (one.spans.length > MAX_SPANS || (one.spans[0] && one.spans[0].to < at - KEEP_MS)) {
      one.spans.shift()
    }
  }
}

/**
 * A Claude Code session's lane from its stretches, read from its transcript or sampled; undefined
 * when nothing but idling shows.
 */
function claudeLane(
  pid: number,
  name: string,
  spans: Span[],
  asks: number[],
  from: number,
  to: number,
) {
  const start = Math.max(from, spans[0]?.from ?? to)
  // What's still going on is read as running on; it's cut at now.
  const raw = spans
    .filter((item) => item.kind !== IDLE && item.to > start && item.from < to)
    .map((item) => (item.to > to ? span(item.from, to, item.kind, item.label) : item))
  if (start >= to || !raw.length) {
    return undefined
  }
  const lane = blankLane(`claude ${pid}`, "claude", name, start, to)
  lane.pid = pid
  lane.asks = asks.filter((ask) => ask >= start && ask <= to)
  lane.started = spans[0]?.from ?? start
  const last = spans[spans.length - 1]
  lane.waitingSince = last && last.kind === WAITING && last.to >= to - 2000 ? last.from : 0
  // Read back from a transcript, every turn's end is a wait; one going on now only counts while
  // the session is blocked on you, not when it finished or waits on someone else.
  const live = claudeSessions.get(pid)
  if (lane.waitingSince && live && now() - to < 5000 && claudeState(live, to).state !== "waiting") {
    lane.waitingSince = 0
  }
  lane.raw = raw
  lane.spans = flatten(raw, start, to)
  lane.totals = totalsOf(lane.spans)
  lane.tools = raw.filter((item) => item.kind === TOOL)
  return lane
}

/**
 * What the time page needs sampled while it isn't open: the GPU's minute, each Claude Code
 * session's state, and the transcripts of those written to in the last hour.
 */
function sampleHour() {
  const at = now()
  sampleMinute()
  if (claudeSessions.size || sampled.size) {
    sampleClaudeHistory(at)
    readTranscripts(at, at - 3600_000)
  }
}

/** Every session that did something in the window from `from` to `to`, the oldest first. */
function lanesOf(from: number, to: number) {
  const lanes: Lane[] = []
  const seen = new Set<string>()
  for (const work of works.values()) {
    if (seen.has(work.path)) {
      continue
    }
    seen.add(work.path)
    const lane = ompLane(work, from, to)
    if (lane) {
      lanes.push(lane)
    }
  }
  for (const one of sampled.values()) {
    const session = claudeSessions.get(one.pid)
    // Two processes can be traced to one transcript; its lane is drawn once.
    if (session?.path && seen.has(session.path)) {
      continue
    }
    if (session?.path) {
      seen.add(session.path)
    }
    const read = session ? transcripts.get(session.path) : undefined
    const title = read?.job || session?.title || ""
    const name = title ? `claude · ${title}` : one.name
    // The transcript, once read, knows the whole window; the samples only since macpulse began.
    const lane =
      read && read.size >= 0
        ? claudeLane(one.pid, name, read.spans, read.asks, from, to)
        : claudeLane(one.pid, name, one.spans, [], from, to)
    if (lane && read) {
      lane.stops = read.stops.filter((stop) => stop >= lane.from && stop <= to)
    }
    if (lane) {
      lanes.push(lane)
    }
  }
  return lanes.toSorted(
    (a, b) => activeOf(b) - activeOf(a) || a.started - b.started || a.id.localeCompare(b.id),
  )
}

/** How long a lane's model and tools were at work: reading, writing, re-reading and running tools. */
function activeOf(lane: Lane) {
  return (
    (lane.totals[READING] ?? 0) +
    (lane.totals[WRITING] ?? 0) +
    (lane.totals[TOOL] ?? 0) +
    (lane.totals[REREADING] ?? 0)
  )
}

/** The sessions waiting on the person now, and the one waiting longest: its name and since when. */
function waitsOf(lanes: Lane[]) {
  let count = 0
  let longest: Lane | undefined
  for (const lane of lanes) {
    if (lane.waitingSince) {
      count++
      if (!longest || lane.waitingSince < longest.waitingSince) {
        longest = lane
      }
    }
  }
  return { count, longest }
}

/** Each kind's share of `totals`, as whole percents that add up to 100 (or 0 with no time). */
function percents(totals: number[]) {
  const sum = totals.reduce((all, value) => all + value, 0)
  if (sum <= 0) {
    return totals.map(() => 0)
  }
  // Largest remainders, so the parts shown add up to the whole.
  const exact = totals.map((value) => (value / sum) * 100)
  const out = exact.map((value) => Math.floor(value))
  let left = 100 - out.reduce((all, value) => all + value, 0)
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .toSorted((a, b) => b.rest - a.rest)
  for (const { index } of order) {
    if (left <= 0) {
      break
    }
    out[index] = (out[index] ?? 0) + 1
    left--
  }
  return out
}

/**
 * One line of where the time went, the largest parts first, re-reading after compaction always
 * last with its tokens: "writing 41% · tools 22% · waiting on you 18% · re-reading after
 * compaction 11% (212K tokens)".
 */
function sentenceOf(totals: number[], rereadTokens: number) {
  const shares = percents(totals)
  const parts: string[] = []
  const order = [WRITING, TOOL, WAITING, READING].toSorted(
    (a, b) => (shares[b] ?? 0) - (shares[a] ?? 0),
  )
  for (const kind of order) {
    if ((shares[kind] ?? 0) > 0) {
      parts.push(`${KIND_NAMES[kind]} ${shares[kind]}%`)
    }
  }
  if ((totals[REREADING] ?? 0) > 0 || rereadTokens > 0) {
    parts.push(
      `re-reading after compaction ${shares[REREADING] ?? 0}%${rereadTokens ? ` (${short(rereadTokens)} tokens)` : ""}`,
    )
  }
  return parts.join(" · ")
}

/** All the lanes' time together. */
function together(lanes: Lane[]) {
  const totals = [0, 0, 0, 0, 0, 0]
  let rereadTokens = 0
  let rereadMs = 0
  let compactions = 0
  for (const lane of lanes) {
    lane.totals.forEach((value, kind) => {
      totals[kind] = (totals[kind] ?? 0) + value
    })
    rereadTokens += lane.rereadTokens
    rereadMs += lane.rereadMs
    compactions += lane.compactions
  }
  return { totals, rereadTokens, rereadMs, compactions }
}

/** The lane's busiest tools by time, overlapping runs of one tool counted once each. */
function topTools(lane: Lane, count: number) {
  const byName = new Map<string, { ms: number; runs: number }>()
  for (const one of lane.tools) {
    const name = one.label || "tool"
    const entry = byName.get(name) ?? { ms: 0, runs: 0 }
    entry.ms += Math.min(lane.to, one.to) - Math.max(lane.from, one.from)
    entry.runs++
    byName.set(name, entry)
  }
  return [...byName]
    .map(([name, entry]) => ({ name, ms: entry.ms, runs: entry.runs }))
    .toSorted((a, b) => b.ms - a.ms || a.name.localeCompare(b.name))
    .slice(0, count)
}

/** The lane's longest stretches of waiting on the person. */
function longestWaits(lane: Lane, count: number) {
  return lane.spans
    .filter((one) => one.kind === WAITING)
    .toSorted((a, b) => b.to - b.from - (a.to - a.from))
    .slice(0, count)
}

/** What the lane was doing at `at`, the stretch that wins there; undefined outside it. */
function spanAt(lane: Lane, at: number, slack = 0) {
  let best: Span | undefined
  for (const one of lane.raw) {
    if (one.from - slack <= at && at < one.to + slack && one.to > one.from) {
      if (!best || (RANK[one.kind] ?? 0) > (RANK[best.kind] ?? 0)) {
        best = one
      }
    }
  }
  return best
}

/** A span's length in words: "2.4s", "48s", "6m 20s", "1h 4m". */
function took(ms: number) {
  const seconds = ms / 1000
  if (seconds < 10) {
    return `${seconds.toFixed(1)}s`
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`
  }
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60)
    const rest = Math.floor(seconds % 60)
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  }
  return compactDuration(seconds)
}

export {
  activeOf,
  claudeLane,
  flatten,
  IDLE,
  KIND_NAMES,
  KINDS,
  type Lane,
  lanesOf,
  longestWaits,
  ompLane,
  percents,
  READING,
  REREADING,
  sampleClaudeHistory,
  sampleHour,
  sampled,
  sentenceOf,
  type Span,
  spanAt,
  waitsOf,
  together,
  TOOL,
  took,
  topTools,
  WAITING,
  WRITING,
}
