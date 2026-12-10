import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import type { LocalModel } from "../models/model.ts"
import { ompNames, ompTag } from "./omp.ts"

// What an agent session asks of a model, turn by turn. omp writes each model reply to its session
// file when it finishes: how long it took, how long until the first token, how many tokens it
// read and wrote. It writes a compaction there too, when it squeezes the conversation to fit, and
// each tool it runs: a start, then the result. The numbers sit after the conversation on each line
// and are read from there; a tool's name and id, and a message's role, sit before it and are read
// from the line's head. The conversation, a tool's arguments and its output never are.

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

/**
 * A tool the agent ran between two replies: its name and call id, when omp started it and when
 * its result came back (0 while it's still running), and whether it failed.
 */
interface ToolRun {
  id: string
  name: string
  start: number
  end: number
  error: boolean
}

/** One agent session's work: its turns, compactions, tool runs and the person's messages, newest last. */
interface AgentWork {
  pid: number
  /** As the models panel names the caller: "omp · title". */
  name: string
  title: string
  /** Its short tag, like "CASEY", and the title without it. */
  tag: string
  rest: string
  /** Where it works, short, as projectOf gives it, and in full. */
  project: string
  cwd: string
  /** What it has changed in its working folder's git checkout, asked every 15 s; files -1 when unknown. */
  changes: Changes
  path: string
  /** The model its replies came from, as the engine names it. */
  model: string
  started: number
  turns: Turn[]
  compactions: Compaction[]
  tools: ToolRun[]
  /** When the person sent a message: the times only. */
  asks: number[]
  /** Every compaction in the session, not only the recent ones read. */
  compacted: number
  size: number
  /** The model's side calls, like naming the session: when, what for, their tokens and time. */
  side: SideCall[]
  /** The thinking effort it was last set to, "" when not told. */
  effort: string
  /** Each model it was switched to, in order. */
  models: string[]
  /** How many times it was given a new title. */
  retitles: number
  /** The version of omp that wrote it, "" when not told. */
  version: string
}

/** A checkout's uncommitted changes: files touched (untracked ones too), lines added and removed. */
interface Changes {
  files: number
  added: number
  removed: number
  at: number
}

/** A call omp made to the model beside the conversation, like a title: numbers only. */
interface SideCall {
  at: number
  purpose: string
  input: number
  output: number
  cached: number
  ms: number
}

// The session's own records, by their heads alone: a model or effort set, a new title (only
// that there was one), and a side call's purpose and numbers, which come before what it said.
const SESSION_HEADS = [
  '^\\{"type":"(model_change|thinking_level_change|title_change)","id":"[^"]*","parentId":(null|"[^"]*"),"timestamp":"[^"]+","runtime":\\{"version":"[^"]+"\\},("model":"[^"]+"|"thinkingLevel":"[a-z]+"|"title")',
  '^\\{"type":"model_usage","id":"[^"]*","parentId":(null|"[^"]*"),"timestamp":"[^"]+","runtime":\\{"version":"[^"]+"\\},"purpose":"[A-Za-z_-]+","api":"[^"]*","provider":"[^"]*","model":"[^"]*","usage":\\{"input":[0-9]+,"output":[0-9]+,"cacheRead":[0-9]+[^{}]*(\\{[^{}]*\\})?\\},"stopReason":"[A-Za-z]+","duration":[0-9.e+-]+',
].join("|")
const SESSION_HEAD =
  /^\{"type":"(\w+)","id":"[^"]*","parentId":(?:null|"[^"]*"),"timestamp":"([^"]+)","runtime":\{"version":"([^"]+)"\},(?:"model":"([^"]+)"|"thinkingLevel":"([a-z]+)"|"title"|"purpose":"([A-Za-z_-]+)")/
const SIDE_USAGE =
  /"usage":\{"input":(\d+),"output":(\d+),"cacheRead":(\d+).*"duration":(\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/

/** Reads the session's own records' heads, from grep's output, into `work`. */
function readSession(work: AgentWork, heads: string) {
  work.side = []
  work.models = []
  work.retitles = 0
  for (const line of heads.split("\n")) {
    const head = line.match(SESSION_HEAD)
    if (!head) {
      continue
    }
    work.version = head[3] ?? work.version
    const at = Date.parse(head[2] ?? "") || 0
    if (head[1] === "model_change") {
      work.models.push(head[4] ?? "")
    } else if (head[1] === "thinking_level_change") {
      work.effort = head[5] ?? work.effort
    } else if (head[1] === "title_change") {
      work.retitles++
    } else if (head[1] === "model_usage") {
      const usage = line.match(SIDE_USAGE)
      if (usage) {
        work.side.push({
          at,
          purpose: head[6] ?? "",
          input: Number(usage[1]),
          output: Number(usage[2]),
          cached: Number(usage[3]),
          ms: Number(usage[4]),
        })
      }
    }
  }
  work.side = work.side.slice(-KEEP * 4)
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
// A tool run's start: omp's record begins with the call's id, the tool's name and when it began,
// before the arguments, so they're read from the line's start; the rest of it never is.
const TOOL_START =
  /^\{"type":"custom","customType":"tool_execution_start","data":\{"toolCallId":"([\w.:|+/=-]{1,120})","toolName":"([\w.:-]{1,40})","startedAt":"([\d:.TZ-]{10,30})"/
// A message's role sits after its id, parent and time, before anything said: found within the head.
const HEAD = 400
const ROLE =
  /^"message":\{"role":"(\w{1,20})"(?:,"toolCallId":"([\w.:|+/=-]{1,120})","toolName":"([\w.:-]{1,40})")?/
// A tool's result and a person's message end with their own flags and time, after the content.
// omp may add a short flag or number after them, like when it pruned the output: allowed, and skipped.
const RESULT_END =
  /"isError":(true|false)(?:,"\w{1,20}":(?:\d{1,15}|true|false|null))*?,"timestamp":(\d{1,15})(?:,"\w{1,20}":(?:\d{1,15}|true|false|null)){0,4}\}\}\s*$/
const ASK_END = /"timestamp":(\d{1,15})(?:,"\w{1,20}":(?:\d{1,15}|true|false|null)){0,4}\}\}\s*$/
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

/** A tool run's start from its line: its id, name and time; undefined when the line isn't one. */
function toolStartOf(line: string) {
  const match = line.match(TOOL_START)
  const start = Date.parse(match?.[3] ?? "")
  if (!match || !start) {
    return undefined
  }
  const tool: ToolRun = { id: match[1] ?? "", name: match[2] ?? "", start, end: 0, error: false }
  return tool
}

/**
 * What a message line says without its content: its role, a tool result's call id and name, and
 * from the line's end, its time and whether the tool failed. Undefined when it isn't a message.
 */
function messageOf(line: string) {
  if (!line.startsWith('{"type":"message"')) {
    return undefined
  }
  const at = line.slice(0, HEAD).indexOf('"message":{"role":"')
  const role = at >= 0 ? line.slice(at, at + 200).match(ROLE) : null
  if (!role) {
    return undefined
  }
  const result = role[1] === "toolResult" ? line.match(RESULT_END) : null
  const ask = role[1] === "user" ? line.match(ASK_END) : null
  return {
    role: role[1] ?? "",
    id: role[2] ?? "",
    name: role[3] ?? "",
    at: Number(result?.[2] ?? ask?.[1] ?? 0),
    error: result?.[1] === "true",
  }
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
  const tools: ToolRun[] = []
  const running = new Map<string, ToolRun>()
  const asks: number[] = []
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
      continue
    }
    const start = toolStartOf(line)
    if (start) {
      tools.push(start)
      running.set(start.id, start)
      continue
    }
    const message = messageOf(line)
    if (message?.role === "toolResult" && message.at) {
      const tool = running.get(message.id)
      if (tool) {
        tool.end = Math.max(tool.start, message.at)
        tool.error = message.error
        running.delete(message.id)
      }
    } else if (message?.role === "user" && message.at) {
      asks.push(message.at)
    }
  }
  work.turns = turns.slice(-KEEP)
  work.compactions = compactions.slice(-KEEP)
  work.tools = tools.slice(-KEEP * 4)
  work.asks = asks.slice(-KEEP)
}

const CHANGES_MS = 15_000
const SHORTSTAT = /(?:(\d+) insertions?\(\+\))?(?:, )?(?:(\d+) deletions?\(-\))?\s*$/

/** What `git diff --shortstat` says was added and removed. */
function shortstat(out: string) {
  const match = out.trim().match(SHORTSTAT)
  return { added: Number(match?.[1] ?? 0), removed: Number(match?.[2] ?? 0) }
}

/**
 * A session's uncommitted changes in its working folder, every 15 s: the files git lists as
 * changed or new, and the lines changed in those it tracks. Only counts are kept, never names.
 */
async function askChanges(work: AgentWork) {
  const at = now()
  if (!work.cwd || at - work.changes.at < CHANGES_MS) {
    return
  }
  work.changes.at = at
  const [status, stat] = await Promise.all([
    run("git", ["-C", work.cwd, "status", "--porcelain", "--branch", "--untracked-files=normal"]),
    run("git", ["-C", work.cwd, "diff", "--shortstat", "HEAD"]),
  ])
  // Inside a checkout, status always starts with its branch line.
  const rows = status.split("\n")
  const inside = rows[0]?.startsWith("## ") ?? false
  const files = rows.filter((line) => line.length > 3 && !line.startsWith("## ")).length
  const lines = shortstat(stat)
  work.changes.files = inside ? files : -1
  work.changes.added = lines.added
  work.changes.removed = lines.removed
}

/**
 * Where a session stands, from its file alone: "working" while a tool runs or the model owes it a
 * reply, "waiting" once its last reply finished the job, "stopped" when that reply was cut short.
 */
function phaseOf(work: AgentWork) {
  const last = work.turns[work.turns.length - 1]
  if (!last) {
    return ""
  }
  if (askedAt(work)) {
    return "working"
  }
  for (let at = work.tools.length - 1; at >= 0; at--) {
    const tool = work.tools[at]
    if (!tool || tool.start < last.end - 1000) {
      break
    }
    if (!tool.end) {
      return "working"
    }
  }
  return last.stop === "stop" ? "waiting" : last.stop === "aborted" ? "stopped" : "working"
}

/** A reply's reading speed: the prompt tokens it read anew a second, 0 when not told. */
function readRate(turn: Turn) {
  return turn.ttft > 0 && turn.input > 0 ? turn.input / (turn.ttft / 1000) : 0
}

/** Prompts read anew this large are cold: the cache missed, after a compaction or a switch. */
const COLD = 16_000

/**
 * The reply that had to read its prompt cold after the latest compaction, when the latest reply
 * is that one: the price of squeezing the conversation.
 */
function coldAfterCompaction(work: AgentWork) {
  const squeeze = work.compactions[work.compactions.length - 1]
  if (!squeeze) {
    return undefined
  }
  let first: Turn | undefined
  for (const turn of work.turns) {
    if (turn.end > squeeze.at && turn.context > 0) {
      first = turn
      break
    }
  }
  const last = work.turns[work.turns.length - 1]
  return first && first === last && first.input >= COLD ? first : undefined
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
          tag: "",
          rest: "",
          project: "",
          cwd: "",
          changes: { files: -1, added: 0, removed: 0, at: 0 },
          path: session.path,
          model: "",
          started: startedOf(session.path),
          turns: [],
          compactions: [],
          tools: [],
          asks: [],
          compacted: 0,
          side: [],
          effort: "",
          models: [],
          retitles: 0,
          version: "",
          size: -1,
        }
        works.set(pid, work)
      }
      work.name = session.name
      work.title = session.title
      work.project = session.project
      work.cwd = session.cwd
      await askChanges(work)
      const named = ompTag(session.title, session.project)
      work.tag = named.tag
      work.rest = named.rest
      const size = Number((await run("stat", ["-f", "%z", session.path])).trim()) || 0
      if (size === work.size) {
        return
      }
      work.size = size
      const [tail, count, heads] = await Promise.all([
        run("tail", ["-n", TAIL, session.path]),
        run("grep", ["-c", '^{"type":"compaction"', session.path]),
        run("grep", ["-oE", SESSION_HEADS, session.path]),
      ])
      readWork(work, tail)
      readSession(work, heads)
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

/**
 * When the session last handed the model something to answer: a tool's result or the person's
 * message after its latest reply. 0 when its latest reply is newer, or a tool is still running.
 */
function askedAt(work: AgentWork) {
  const last = work.turns[work.turns.length - 1]?.end ?? 0
  let asked = 0
  for (let at = work.tools.length - 1; at >= 0; at--) {
    const tool = work.tools[at]
    if (!tool || tool.start < last - 1000) {
      break
    }
    if (!tool.end) {
      return 0
    }
    asked = Math.max(asked, tool.end)
  }
  for (let at = work.asks.length - 1; at >= 0; at--) {
    const ask = work.asks[at] ?? 0
    if (ask <= last) {
      break
    }
    asked = Math.max(asked, ask)
  }
  return asked > last ? asked : 0
}

/** Replies' speed while another session's reply overlapped them, and while alone: tok/s and counts. */
interface Sharing {
  shared: number
  sharedCount: number
  alone: number
  aloneCount: number
}

/**
 * How fast the sessions' replies went in the last `ms` while another session was getting a reply
 * from the same model at the same time, against while they had it to themselves. Each average is
 * output tokens over writing time, so a long reply counts for what it wrote.
 */
function sharingOf(sessions: AgentWork[], ms: number, at: number) {
  const since = at - ms
  const out: Sharing = { shared: 0, sharedCount: 0, alone: 0, aloneCount: 0 }
  const tokens = [0, 0]
  const time = [0, 0]
  for (const work of sessions) {
    for (const turn of work.turns) {
      if (turn.end < since || !turn.ms || turn.output <= 0 || turn.ms <= turn.ttft) {
        continue
      }
      const begin = beginOf(turn)
      let overlapped = false
      for (const other of sessions) {
        if (other === work || other.path === work.path) {
          continue
        }
        for (const one of other.turns) {
          if (one.ms && beginOf(one) < turn.end && one.end > begin) {
            overlapped = true
            break
          }
        }
        if (overlapped) {
          break
        }
      }
      const slot = overlapped ? 0 : 1
      tokens[slot] = (tokens[slot] ?? 0) + turn.output
      time[slot] = (time[slot] ?? 0) + (turn.ms - turn.ttft) / 1000
      if (overlapped) {
        out.sharedCount++
      } else {
        out.aloneCount++
      }
    }
  }
  out.shared = time[0] ? (tokens[0] ?? 0) / (time[0] ?? 1) : 0
  out.alone = time[1] ? (tokens[1] ?? 0) / (time[1] ?? 1) : 0
  return out
}

/** When a reply began: its end less its time; a stopped one began when it ended. */
function beginOf(turn: Turn) {
  return turn.end - turn.ms
}

/** What happened after a reply until the model was asked again. */
interface After {
  /** The tools run in between, in the order they started. */
  tools: ToolRun[]
  /** How long tools were running, overlapping runs counted once. */
  toolMs: number
  /** Time that was neither the model nor a tool: the agent's own, or waiting on the person; -1 when not known yet. */
  gap: number
  /** When the model was asked again, 0 when it hasn't been. */
  next: number
  error: boolean
}

/**
 * What came after a reply: the tools that started from its end until the next reply began, how
 * long they ran, and the rest of that time. `until` stands in for the next reply while the model
 * is working on it now; 0 leaves the gap unknown.
 */
function afterOf(work: AgentWork, turn: Turn, until = 0) {
  let next = 0
  for (const one of work.turns) {
    const begin = beginOf(one)
    if (one.end > turn.end && (!next || begin < next)) {
      next = Math.max(turn.end, begin)
    }
  }
  const stop = next || until || now()
  const tools = work.tools.filter((tool) => tool.start >= turn.end - 1000 && tool.start < stop)
  let toolMs = 0
  let reach = 0
  for (const tool of tools) {
    const from = Math.max(tool.start, reach)
    const to = Math.min(stop, tool.end || now())
    if (to > from) {
      toolMs += to - from
      reach = to
    }
  }
  const after: After = {
    tools,
    toolMs,
    gap: next || until ? Math.max(0, (next || until) - turn.end - toolMs) : -1,
    next,
    error: tools.some((tool) => tool.error),
  }
  return after
}

/**
 * Where this session compacts its conversation: the median of the sizes it compacted at, once it
 * has done so twice. omp compacts at a threshold of its own, well under the model's window; 0
 * when it can't be told yet.
 */
function triggerOf(work: AgentWork) {
  if (work.compactions.length < 2) {
    return 0
  }
  const sizes = work.compactions.map((one) => one.before).toSorted((a, b) => a - b)
  const middle = Math.floor(sizes.length / 2)
  return sizes.length % 2
    ? (sizes[middle] ?? 0)
    : ((sizes[middle - 1] ?? 0) + (sizes[middle] ?? 0)) / 2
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
  askedAt,
  type Changes,
  COLD,
  coldAfterCompaction,
  phaseOf,
  readRate,
  shortstat,
  sharingOf,
  type Sharing,
  readSession,
  SESSION_HEADS,
  type SideCall,
  type After,
  afterOf,
  type AgentWork,
  beginOf,
  type Compaction,
  compactionOf,
  messageOf,
  sampleTurns,
  sinceLast,
  startedOf,
  toolStartOf,
  type ToolRun,
  triggerOf,
  type Turn,
  turnOf,
  turnRate,
  workOf,
  works,
  worksOf,
}
