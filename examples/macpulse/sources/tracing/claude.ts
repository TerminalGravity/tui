import { now } from "../../core/clock.ts"
import { compactDuration } from "../../core/format.ts"
import { listFolder, run, runSecret } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { noteUsage, pruneUsage } from "./claude-usage.ts"

// What each Claude Code session is doing, from the end of its transcript: Claude Code appends one
// JSON record a line to ~/.claude/projects/<folder>/<session id>.jsonl. Only metadata is taken, with
// anchored patterns: each record's type and time, the names of tools asked for and the ids of their
// results, and the session's title. Message text, tool inputs and results are never read out, and
// the transcript's lines go through runSecret, so a recording never holds them. The one exception
// is a yes or no: whether Claude's last reply asks the person something (askedYou); its words are
// not kept.
//
// A session idle at its prompt is only waiting on you when it is blocked on you: its last reply
// asks you something, it is in AskUserQuestion or ExitPlanMode, or (for an ADR ticket writer) its
// dossier's newest `next:` line in LOG.md names Jack. A headless `claude -p` run never waits on you.
// Anything else at rest is idle: finished, or waiting on someone else.

/** A Claude Code session's transcript, and what its last records say. */
interface ClaudeSession {
  pid: number
  /** The transcript, "" until one is found. */
  path: string
  /** How it was found: "socket" by the session id a background session's socket names, "newest" as its folder's newest transcript. */
  how: string
  /** Its title, from Claude Code's custom-title or ai-title record; "" without one. */
  title: string
  /** The last record that says where the turn is: "prompt", "result", "request", "assistant", "end" or "". */
  kind: string
  kindAt: number
  /** A tool asked for and not yet answered, "" for none, and when it was asked for. */
  tool: string
  toolAt: number
  /** The time of the newest record. */
  last: number
  /** When the transcript was last written, and its size then. */
  modified: number
  size: number
  mappedAt: number
  /** The session this one continues in, when the transcript says so; "" for none. */
  next: string
  /** Its working folder; "" until known. */
  cwd: string
  /** A headless run (`claude -p`, or named "coord" / "coord-run-…"): it never waits on you. */
  headless: boolean
  /** Whether Claude's last reply asks the person something: ends on a question, or says "needs input:". */
  asks: boolean
  /** For an ADR ticket writer, who its dossier's newest handoff names next: "jack", "other" or "". */
  owner: string
}

/** Each Claude Code session by its pid; a spare waiting to be claimed has none. */
const claudeSessions = new Map<number, ClaudeSession>()

// How many lines from the end are read: a turn's records and Claude Code's bookkeeping between them.
const TAIL = "80"
const LONG_TAIL = "600"

// Tools that stop and wait for the person at the keyboard.
const ASKS = new Set(["AskUserQuestion", "ExitPlanMode"])

const USER =
  /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":(true|false),(?:"promptId":"[^"]*",)?"type":"user","message":\{/
const ASSISTANT = /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":(true|false),"message":\{/
const ASSISTANT_STAMP = /"type":"assistant","uuid":"[\w-]+","timestamp":"([^"]+)"/
const STAMP = /"uuid":"[\w-]+","timestamp":"([^"]+)"/
const TOOL_USE = /\{"type":"tool_use","id":"([\w-]+)","name":"([\w.:-]+)"/g
const TOOL_RESULT = /"tool_use_id":"([\w-]+)"/g
const TURN_END =
  /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":false,"type":"system","subtype":"turn_duration",(?:"\w+":[\d.]+,)*"timestamp":"([^"]+)"/
const REQUEST = /^\{"type":"api-request","sessionId":"[\w-]+","id":"[^"]*","timestamp":"([^"]+)"/
const CONTINUED = /^\{"type":"continued-in",[^{}]*?"continuedInSessionId":"([\w-]+)"/
const TITLE = /^\{"type":"(custom-title|ai-title)","(?:customTitle|aiTitle)":"((?:[^"\\]|\\.)*)"/
const ESCAPED = /\\(u[0-9a-fA-F]{4}|.)/g
const SOCKET = /\/rv\/([0-9a-f]{8})\.sock$/
const SPARE = /\/cc-daemon-[^/]+\/(.+\/)?spare$/
// A coordinator run's name: headless, whatever its command line says.
const COORD = /^coord(-run-.*)?$/
// A reply that asks: its last line ends on a question mark (markdown closers after it are fine), or
// a line of it starts "needs input:".
const QUESTION = /\?[\s*_`"')\]]*$/
const NEEDS_INPUT = /^[\s>*#_-]*needs input[*_]*\s*:/im

/** Whether a reply's text asks the person something. */
function asksYou(text: string) {
  if (NEEDS_INPUT.test(text)) {
    return true
  }
  const last = text.split("\n").findLast((line) => line.trim())
  return Boolean(last && QUESTION.test(last))
}

/**
 * Whether an assistant record's reply asks the person something: undefined when it holds neither
 * text nor a tool call (thinking alone says nothing), false for a tool call, which means the turn
 * went on. Only the answer is kept, never the words.
 */
function askedYou(line: string) {
  let content: unknown
  try {
    const record: unknown = JSON.parse(line)
    content = (record as { message?: { content?: unknown } }).message?.content
  } catch {
    return undefined
  }
  if (!Array.isArray(content)) {
    return undefined
  }
  let text = ""
  let called = false
  for (const block of content as unknown[]) {
    const part = block as { type?: unknown; text?: unknown }
    if (part?.type === "text" && typeof part.text === "string") {
      text = part.text
    } else if (part?.type === "tool_use") {
      called = true
    }
  }
  if (called) {
    return false
  }
  return text ? asksYou(text) : undefined
}

function isText(point: number) {
  return (
    point > 0x1f &&
    (point < 0x7f || point > 0x9f) &&
    !(point >= 0x200e && point <= 0x200f) &&
    !(point >= 0x202a && point <= 0x202e) &&
    !(point >= 0x2066 && point <= 0x2069) &&
    !(point >= 0x206a && point <= 0x206f) &&
    !(point >= 0xd800 && point <= 0xdfff) &&
    !(point >= 0xe000 && point <= 0xf8ff) &&
    point !== 0x061c &&
    point < 0xf0000
  )
}

/** A title's JSON string as one short, plain line. */
function cleanTitle(raw: string) {
  const text = [
    ...raw
      .replace(ESCAPED, (_, code: string) =>
        code.startsWith("u") && code.length === 5
          ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
          : code === "n" || code === "t" || code === "r"
            ? " "
            : code,
      )
      .replace(/\s+/g, " "),
  ]
    .filter((char) => isText(char.codePointAt(0) ?? 0))
    .join("")
    .replace(/ +/g, " ")
    .trim()
  return text.length > 48 ? `${text.slice(0, 47)}…` : text
}

/** The newest title in some lines: a custom title the person gave wins over one Claude wrote. */
function titleOf(lines: string, title = "") {
  let custom = ""
  let written = ""
  for (const line of lines.split("\n")) {
    const match = line.match(TITLE)
    if (match) {
      if (match[1] === "custom-title") {
        custom = cleanTitle(match[2] ?? "")
      } else {
        written = cleanTitle(match[2] ?? "")
      }
    }
  }
  return custom || written || title
}

function stampOf(value: string | undefined) {
  return value ? Date.parse(value) || 0 : 0
}

/**
 * Reads where a session's turn is from the end of its transcript into `session`. Lines that are
 * none of the records below, and a subagent's, are skipped; false when no record was found.
 */
function readTranscript(session: ClaudeSession, tail: string) {
  const pending = new Map<string, { name: string; at: number }>()
  let found = false
  const note = (kind: string, at: number) => {
    session.kind = kind
    session.kindAt = at
    session.last = Math.max(session.last, at)
    found = true
  }
  for (const line of tail.split("\n")) {
    const continued = line.match(CONTINUED)
    if (continued) {
      session.next = continued[1] ?? ""
      continue
    }
    const request = line.match(REQUEST)
    if (request) {
      note("request", stampOf(request[1]))
      continue
    }
    const end = line.match(TURN_END)
    if (end) {
      pending.clear()
      note("end", stampOf(end[1]))
      continue
    }
    const user = line.match(USER)
    if (user) {
      if (user[1] === "true") {
        continue
      }
      let results = 0
      for (const result of line.matchAll(TOOL_RESULT)) {
        pending.delete(result[1] ?? "")
        results++
      }
      if (!results) {
        session.asks = false
      }
      note(results ? "result" : "prompt", stampOf(line.match(STAMP)?.[1]))
      continue
    }
    const assistant = line.match(ASSISTANT)
    if (assistant) {
      const stamp = line.match(ASSISTANT_STAMP)
      if (assistant[1] === "true" || !stamp) {
        continue
      }
      const at = stampOf(stamp[1])
      for (const use of line.matchAll(TOOL_USE)) {
        pending.set(use[1] ?? "", { name: use[2] ?? "", at })
      }
      session.asks = askedYou(line) ?? session.asks
      note("assistant", at)
    }
  }
  if (found) {
    const tool = [...pending.values()].at(-1)
    session.tool = tool?.name ?? ""
    session.toolAt = tool?.at ?? 0
  }
  session.title = titleOf(tail, session.title)
  return found
}

// Past these, a session that looks mid-turn has stopped without saying so.
const THINKING = 15 * 60_000
const PROMPTED = 30_000
const STREAMING = 10_000
const IDLE = 4 * 3600_000

/** Whether a session at rest is blocked on you: its reply asks you, or its ticket's handoff names you. */
function blockedOnYou(session: ClaudeSession) {
  return !isHeadless(session) && (session.asks || session.owner === "jack")
}

function isHeadless(session: ClaudeSession) {
  return session.headless || COORD.test(session.title)
}

/** What a session is doing at `at`: its state, a tool, and since when. */
function claudeState(session: ClaudeSession | undefined, at = now()) {
  if (!session) {
    return { state: "", tool: "", since: 0 }
  }
  if (!session.path) {
    return { state: session.how === "spare" ? "pre-warmed" : "", tool: "", since: 0 }
  }
  if (session.tool) {
    return ASKS.has(session.tool)
      ? {
          state: isHeadless(session) ? "idle" : "waiting",
          tool: session.tool,
          since: session.toolAt,
        }
      : { state: "working", tool: session.tool, since: session.toolAt }
  }
  const age = at - session.kindAt
  const kind = session.kind
  if (kind === "request" || kind === "assistant") {
    if (kind === "assistant" && age < STREAMING) {
      return { state: "working", tool: "", since: session.kindAt }
    }
    return age < THINKING
      ? { state: "thinking", tool: "", since: session.kindAt }
      : { state: "idle", tool: "", since: session.kindAt }
  }
  if ((kind === "prompt" || kind === "result") && age < PROMPTED) {
    return { state: "thinking", tool: "", since: session.kindAt }
  }
  if (kind) {
    // A prompt nothing was asked for, like an interrupt, is yours to pick up; a turn that ended is
    // only when it left the session blocked on you.
    const yours = kind === "prompt" ? !isHeadless(session) : blockedOnYou(session)
    return age < IDLE && yours
      ? { state: "waiting", tool: "", since: session.kindAt }
      : { state: "idle", tool: "", since: session.kindAt }
  }
  return { state: "idle", tool: "", since: 0 }
}

/**
 * Whether a session is at rest after a turn in the last few hours without waiting on you: finished,
 * or waiting on someone else. A headless run isn't counted.
 */
function restingOf(session: ClaudeSession | undefined, at = now()) {
  if (!session?.path || isHeadless(session)) {
    return false
  }
  const { state, since } = claudeState(session, at)
  return state === "idle" && since > 0 && at - since < IDLE
}

/** A tool's name, short: an MCP tool's own name without its server. */
function toolName(name: string) {
  return name.startsWith("mcp__") ? (name.split("__").pop() ?? name) : name
}

/** A session's state in words: "working · Bash 12s", "thinking 8s", "waiting on you 14m", "idle". */
function claudeStateText(session: ClaudeSession | undefined, at = now()) {
  const { state, tool, since } = claudeState(session, at)
  const took = since ? compactDuration(Math.max(0, (at - since) / 1000)) : ""
  if (state === "working") {
    return tool ? `working · ${toolName(tool)} ${took}` : "working"
  }
  if (state === "thinking") {
    return `thinking ${took}`
  }
  if (state === "waiting") {
    return `waiting on you ${took}`
  }
  if (state === "pre-warmed") {
    return "idle (pre-warmed)"
  }
  return state
}

/** The folder Claude Code keeps a working folder's transcripts in: every other character as "-". */
function transcriptsOf(cwd: string) {
  return `${mac.home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}`
}

function namesIn(dir: string) {
  try {
    return listFolder(dir)
  } catch {
    return []
  }
}

/** A session's transcript by the first eight characters of its id, in its folder or any other. */
function byPrefix(prefix: string, dir: string) {
  const named = (folder: string) => {
    const name = namesIn(folder).find((one) => one.startsWith(prefix) && one.endsWith(".jsonl"))
    return name ? `${folder}/${name}` : ""
  }
  const here = named(dir)
  if (here) {
    return here
  }
  const root = `${mac.home}/.claude/projects`
  for (const folder of namesIn(root).toSorted()) {
    const found = named(`${root}/${folder}`)
    if (found) {
      return found
    }
  }
  return ""
}

function blank(pid: number) {
  const session: ClaudeSession = {
    pid,
    path: "",
    how: "",
    title: "",
    kind: "",
    kindAt: 0,
    tool: "",
    toolAt: 0,
    last: 0,
    modified: 0,
    size: -1,
    mappedAt: 0,
    next: "",
    cwd: "",
    headless: false,
    asks: false,
    owner: "",
  }
  return session
}

// An ADR ticket writer works in its ticket's dossier, ~/ADR/tickets/<KEY>-<slug>, and leaves a
// handoff in its LOG.md: "next: Jack: …" or "… (owner: Jack)" when the next step is Jack's.
const DOSSIER = /^(.*\/ADR\/tickets\/[A-Z][A-Z0-9]*-\d+[^/]*)(?:\/|$)/
const JACK_NEXT = /^next:\s*(?:\*\*)?jack(?:\*\*)?\s*:|\bowner:\s*jack\b/i
const OWNER_EVERY = 30_000
const owners = new Map<string, { at: number; owner: string }>()

/** Who an ADR handoff's `next:` line names next: "jack", "other", or "" without one. */
function ownerOf(log: string) {
  const next = log
    .split("\n")
    .findLast((line) => /^next:/i.test(line.trim()))
    ?.trim()
  if (!next) {
    return ""
  }
  return JACK_NEXT.test(next) ? "jack" : "other"
}

/** Reads each ADR ticket writer's newest handoff, each dossier's LOG.md at most every 30 seconds. */
async function noteOwners(at: number) {
  const dossiers = new Map<string, ClaudeSession[]>()
  for (const session of claudeSessions.values()) {
    const dossier =
      mac.home && session.cwd.startsWith(`${mac.home}/ADR/tickets/`)
        ? (session.cwd.match(DOSSIER)?.[1] ?? "")
        : ""
    if (dossier) {
      dossiers.set(dossier, [...(dossiers.get(dossier) ?? []), session])
    } else {
      session.owner = ""
    }
  }
  for (const dossier of owners.keys()) {
    if (!dossiers.has(dossier)) {
      owners.delete(dossier)
    }
  }
  await Promise.all(
    [...dossiers.keys()].map(async (dossier) => {
      const known = owners.get(dossier)
      if (!known || at - known.at >= OWNER_EVERY) {
        const log = await runSecret("grep", ["-iE", "^[[:space:]]*next:", `${dossier}/LOG.md`])
        owners.set(dossier, { at, owner: ownerOf(log) })
      }
    }),
  )
  for (const [dossier, sessions] of dossiers) {
    for (const session of sessions) {
      session.owner = owners.get(dossier)?.owner ?? ""
    }
  }
}

// A session found by its folder's newest transcript is looked for again now and then, since a
// /clear or a resume moves it to another file; one not found yet, sooner.
const REMAP_NEWEST = 30_000
const REMAP_MISSING = 10_000

/** Finds each session's transcript, asking lsof only about sessions not yet found. */
async function mapSessions(cwds: Map<number, string>, at: number) {
  const asking = [...cwds.keys()]
    .filter((pid) => {
      const session = claudeSessions.get(pid)
      if (!session || !session.mappedAt) {
        return true
      }
      if (session.how === "socket") {
        return false
      }
      const wait = session.path ? REMAP_NEWEST : REMAP_MISSING
      return at - session.mappedAt >= wait
    })
    .filter((pid) => !SPARE.test(cwds.get(pid) ?? ""))
    .toSorted((a, b) => a - b)
  for (const [pid, cwd] of cwds) {
    if (SPARE.test(cwd)) {
      claudeSessions.set(pid, { ...blank(pid), how: "spare", mappedAt: at })
    }
  }
  if (!asking.length) {
    return
  }
  // A background session holds a socket named for its session id.
  const prefixes = new Map<number, string>()
  const unix = await run("lsof", ["-a", "-p", asking.join(","), "-U", "-Fn"])
  let owner = 0
  for (const line of unix.split("\n")) {
    if (line.startsWith("p")) {
      owner = Number(line.slice(1))
    } else if (line.startsWith("n") && owner) {
      const prefix = line.match(SOCKET)?.[1]
      if (prefix) {
        prefixes.set(owner, prefix)
      }
    }
  }
  const claimed = new Set<string>()
  for (const [pid, session] of claudeSessions) {
    if (session.path && !asking.includes(pid) && cwds.has(pid)) {
      claimed.add(session.path)
    }
  }
  const pick = (pid: number, path: string, how: string) => {
    // A transcript a session's own socket names isn't another's newest file.
    for (const other of claudeSessions.values()) {
      if (how === "socket" && path && other.pid !== pid && other.path === path) {
        Object.assign(other, blank(other.pid))
      }
    }
    const old = claudeSessions.get(pid)
    const session = old && old.path === path ? old : blank(pid)
    session.path = path
    session.how = path ? how : ""
    session.mappedAt = at
    claudeSessions.set(pid, session)
    if (path) {
      claimed.add(path)
    }
  }
  const newest = new Map<string, string[]>()
  for (const pid of asking) {
    const prefix = prefixes.get(pid)
    if (prefix) {
      pick(pid, byPrefix(prefix, transcriptsOf(cwds.get(pid) ?? "")), "socket")
    }
  }
  // Each folder is listed once, all at the same time; then each session claims its newest file.
  const guessing = asking.filter((pid) => !prefixes.has(pid))
  const dirs = [...new Set(guessing.map((pid) => transcriptsOf(cwds.get(pid) ?? "")))]
  const listings = await Promise.all(dirs.map((dir) => run("ls", ["-t", dir])))
  dirs.forEach((dir, index) => {
    newest.set(
      dir,
      (listings[index] ?? "")
        .split("\n")
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => `${dir}/${name}`),
    )
  })
  for (const pid of guessing) {
    const files = newest.get(transcriptsOf(cwds.get(pid) ?? "")) ?? []
    pick(pid, files.find((path) => !claimed.has(path)) ?? "", "newest")
  }
}

/**
 * Reads each Claude Code session's transcript, given each session's pid and working folder: it
 * finds the transcript, checks its size, and reads its end again only when it grew.
 */
async function sampleClaude(cwds: Map<number, string>, headless = new Set<number>()) {
  for (const pid of claudeSessions.keys()) {
    if (!cwds.has(pid)) {
      claudeSessions.delete(pid)
    }
  }
  if (!cwds.size || !mac.home) {
    return
  }
  const at = now()
  await mapSessions(cwds, at)
  // A session continued in another follows it there, when that transcript is the newer one.
  const moves = [...claudeSessions.values()]
    .filter((session) => session.next && session.path)
    .map((session) => {
      const dir = session.path.slice(0, session.path.lastIndexOf("/"))
      const path = namesIn(dir).includes(`${session.next}.jsonl`)
        ? `${dir}/${session.next}.jsonl`
        : byPrefix(session.next.slice(0, 8), dir)
      session.next = ""
      return { session, path }
    })
    .filter((move) => move.path)
  const stamps = await Promise.all(
    moves.map((move) => run("stat", ["-f", "%m", move.path, move.session.path])),
  )
  moves.forEach(({ session, path }, index) => {
    const [then = 0, was = 0] = (stamps[index] ?? "").split("\n").map(Number)
    if (then > was) {
      Object.assign(session, {
        ...blank(session.pid),
        how: session.how,
        mappedAt: session.mappedAt,
      })
      session.path = path
    }
  })
  for (const [pid, session] of claudeSessions) {
    session.cwd = cwds.get(pid) ?? ""
    session.headless = headless.has(pid)
  }
  await noteOwners(at)
  const paths = [...new Set([...claudeSessions.values()].map((one) => one.path).filter(Boolean))]
  pruneUsage(new Set(paths))
  if (!paths.length) {
    return
  }
  const stats = new Map<string, { modified: number; size: number }>()
  for (const line of (await run("stat", ["-f", "%m %z %N", ...paths])).split("\n")) {
    const match = line.match(/^(\d+) (\d+) (.+)$/)
    if (match) {
      stats.set(match[3] ?? "", { modified: Number(match[1]) * 1000, size: Number(match[2]) })
    }
  }
  const read = new Map<string, Promise<string>>()
  await Promise.all(
    [...claudeSessions.values()].map(async (session) => {
      const stat = stats.get(session.path)
      if (!session.path || !stat || stat.size === session.size) {
        return
      }
      const first = session.size < 0
      session.size = stat.size
      session.modified = stat.modified
      const tail = (count: string) => {
        const key = `${count} ${session.path}`
        const once = read.get(key) ?? runSecret("tail", ["-n", count, session.path])
        read.set(key, once)
        return once
      }
      const end = await tail(TAIL)
      if (!readTranscript(session, end)) {
        readTranscript(session, await tail(LONG_TAIL))
      }
      await noteUsage(session.path, end)
      // A title may be written far from the end: the whole file is searched for one, once.
      if (first && !session.title) {
        session.title = titleOf(
          await runSecret("grep", ["-E", '^\\{"type":"(custom-title|ai-title)"', session.path]),
        )
      }
    }),
  )
}

/** The sessions among `pids` with a known state, the one that most needs a look first. */
function claudeOf(pids: number[], at = now()) {
  const rank = (session: ClaudeSession) => {
    const state = claudeState(session, at).state
    return state === "working"
      ? 0
      : state === "thinking"
        ? 1
        : state === "waiting"
          ? 2
          : state === "idle"
            ? 3
            : 4
  }
  const found: ClaudeSession[] = []
  for (const pid of pids) {
    const session = claudeSessions.get(pid)
    if (session) {
      found.push(session)
    }
  }
  return found.toSorted((a, b) => rank(a) - rank(b) || b.last - a.last)
}

export {
  askedYou,
  asksYou,
  type ClaudeSession,
  claudeOf,
  claudeSessions,
  claudeState,
  claudeStateText,
  cleanTitle,
  ownerOf,
  readTranscript,
  restingOf,
  sampleClaude,
  titleOf,
  toolName,
  transcriptsOf,
}
