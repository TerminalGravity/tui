import {
  type Color,
  drawBox,
  drawSparkline,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { compactDuration, pad, short, shortModel } from "../core/format.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { inside, NO_RECT } from "../core/ui.ts"
import {
  claudeSessions,
  claudeState,
  claudeStateText,
  toolName,
} from "../sources/tracing/claude.ts"
import { bgJobs, jobOfSession } from "../sources/tracing/bgjobs.ts"
import { cachedShare, claudeUsage } from "../sources/tracing/claude-usage.ts"
import { ompNames } from "../sources/tracing/omp.ts"
import { type Quota, quotaName, quotas, refreshQuotas } from "../sources/tracing/quota.ts"
import { agentSessions } from "../sources/tracing/sessions.ts"
import { type AgentWork, turnRate, works } from "../sources/tracing/turns.ts"
import {
  buildJobs,
  drawJobDetail,
  drawJobs,
  jobAt,
  jobsHeight,
  jobsView,
  moveJob,
  selectedJob,
} from "./agent-jobs.ts"
import type { Page } from "./page.ts"
import { panel } from "./widgets.ts"

// The agents page, on 5: Claude Code's background agents listed as Claude groups them, and every
// other coding agent's session as a card, the one waiting on you first, with what it's doing, the
// model it asks and the tokens it has used so far; along the top, how much of each cloud
// provider's rate limits is gone. Both are worked out at most once a second from what the
// samplers already hold; a frame only draws them.

/** One agent session as its card shows it. */
interface Card {
  /** Stays the same while the session lives, so the selection follows it as cards move. */
  id: string
  agent: string
  project: string
  title: string
  /** "waiting", "working", "thinking" or "idle". */
  state: string
  /** The state in words, with how long: "working · Bash 12s". */
  doing: string
  since: number
  last: number
  model: string
  /** Tokens: the prompt's in all, the share of it from the cache, and written; -1 when not known. */
  input: number
  cached: number
  output: number
  /** For omp: the context now and how many times it was compacted; -1 when not known. */
  context: number
  compactions: number
  pids: number[]
  activity: number[]
}

const FILTERS = ["all", "waiting", "working"]
const RANK: Record<string, number> = { waiting: 0, working: 1, thinking: 2, idle: 3 }
const AGENT_COLORS: Record<string, Color> = { claude: VIOLET, omp: BLUE, codex: GREEN }
const CARD_ROWS = 7
const DETAIL_ROWS = 18
// From this wide, the background agents' list and the cards sit side by side.
const BESIDE = 180
const GAP = 2
const RING = 24
// Past this share of a core, a Codex session is taken as working: Codex leaves no trail to read.
const CODEX_BUSY = 2
const THINKING = 15 * 60_000
const IDLE = 4 * 3600_000

/** What the page shows and where: the cards, the selection, the filter and the open details. */
const agentsView = {
  cards: [] as Card[],
  shown: [] as Card[],
  builtAt: -Infinity,
  dirty: true,
  selected: "",
  filter: "all",
  open: false,
  /** The first row of cards drawn, and whether it should move to keep the selection in sight. */
  scroll: 0,
  follow: false,
  columns: 2,
  visibleRows: 1,
  rects: [] as { id: string; rect: Rect }[],
  detail: NO_RECT,
  /** Where the selection is: the background agents' list, or the cards. */
  area: "jobs",
  /** Whether the list sits beside the cards, or above them. */
  beside: false,
  cardsRect: NO_RECT,
}

// The last few samples of each session's work, for its sparkline, and what was counted last.
const rings = new Map<string, number[]>()
const counted = new Map<string, number>()
let ringAt = -Infinity

function pushRing(id: string, value: number) {
  const ring = rings.get(id) ?? []
  ring.push(value)
  if (ring.length > RING) {
    ring.shift()
  }
  rings.set(id, ring)
  return ring
}

function projectsByPid() {
  const projects = new Map<number, string>()
  for (const [, agent] of agentSessions) {
    for (const group of agent.groups) {
      for (const pid of group.pids ?? []) {
        projects.set(pid, group.project)
      }
    }
  }
  return projects
}

function blankCard(id: string, agent: string) {
  const card: Card = {
    id,
    agent,
    project: "",
    title: "",
    state: "idle",
    doing: "idle",
    since: 0,
    last: 0,
    model: "",
    input: -1,
    cached: 0,
    output: -1,
    context: -1,
    compactions: -1,
    pids: [],
    activity: [],
  }
  return card
}

function claudeCards(projects: Map<number, string>, at: number, sample: boolean) {
  const cards: Card[] = []
  for (const session of claudeSessions.values()) {
    // A background agent's session is listed with its job.
    if (session.how === "spare" || jobOfSession(session)) {
      continue
    }
    const card = blankCard(`claude:${session.pid}`, "claude")
    const { state, since } = claudeState(session, at)
    card.project = projects.get(session.pid) ?? ""
    card.title = session.title
    card.state = state || "idle"
    card.doing = claudeStateText(session, at) || "idle"
    card.since = since
    card.last = session.last
    card.pids = [session.pid]
    const usage = claudeUsage.get(session.path)
    if (usage?.messages) {
      card.model = shortModel(usage.model)
      card.input = usage.input + usage.created + usage.cached
      card.cached = cachedShare(usage)
      card.output = usage.output
    }
    const before = counted.get(card.id)
    const written = usage?.output ?? 0
    counted.set(card.id, written)
    card.activity = sample
      ? pushRing(card.id, before === undefined ? 0 : Math.max(0, written - before))
      : (rings.get(card.id) ?? [])
    cards.push(card)
  }
  return cards
}

/** A tool omp started after its last reply that hasn't come back yet. */
function runningTool(work: AgentWork) {
  const last = work.turns[work.turns.length - 1]
  for (let index = work.tools.length - 1; index >= 0; index--) {
    const tool = work.tools[index]
    if (tool && !tool.end && (!last || tool.start >= last.end - 1000)) {
      return tool
    }
  }
  return undefined
}

/** What an omp session is doing, from its last reply, the tools after it and the person's asks. */
function ompState(work: AgentWork, at: number) {
  const last = work.turns[work.turns.length - 1]
  const tool = runningTool(work)
  const took = (since: number) => compactDuration(Math.max(0, (at - since) / 1000))
  if (tool) {
    return {
      state: "working",
      since: tool.start,
      doing: `working · ${tool.name} ${took(tool.start)}`,
    }
  }
  const ask = work.asks[work.asks.length - 1] ?? 0
  const ended = work.tools.reduce((most, one) => Math.max(most, one.end), 0)
  const after = Math.max(ask, last?.stop === "toolUse" ? ended || last.end : 0)
  if (after && (!last || after >= last.end) && at - after < THINKING) {
    return { state: "thinking", since: after, doing: `thinking ${took(after)}` }
  }
  if (last && at - last.end < IDLE) {
    return { state: "waiting", since: last.end, doing: `waiting on you ${took(last.end)}` }
  }
  return { state: "idle", since: last?.end ?? 0, doing: "idle" }
}

function contextOf(work: AgentWork) {
  let turn = work.turns[work.turns.length - 1]
  for (let index = work.turns.length - 1; index >= 0; index--) {
    const one = work.turns[index]
    if (one && one.context > 0) {
      turn = one
      break
    }
  }
  const squeeze = work.compactions[work.compactions.length - 1]
  if (squeeze && (!turn || squeeze.at > turn.end)) {
    return squeeze.after
  }
  return turn?.context ?? -1
}

function ompCards(projects: Map<number, string>, at: number) {
  const cards: Card[] = []
  // Two processes can be traced to one session file: it gets one card.
  const seen = new Set<string>()
  const pids = [...ompNames.keys()].toSorted(
    (a, b) => Number(projects.has(b)) - Number(projects.has(a)) || a - b,
  )
  for (const pid of pids) {
    const name = ompNames.get(pid)
    if (!name || (name.path && seen.has(name.path))) {
      continue
    }
    seen.add(name.path)
    const card = blankCard(`omp:${pid}`, "omp")
    card.project = projects.get(pid) ?? ""
    card.title = name.title
    card.pids = [pid]
    const work = works.get(pid)
    if (work) {
      const state = ompState(work, at)
      card.state = state.state
      card.doing = state.doing
      card.since = state.since
      card.model = work.model
      let input = 0
      let cached = 0
      let output = 0
      for (const turn of work.turns) {
        input += turn.input + turn.cached
        cached += turn.cached
        output += turn.output
      }
      if (work.turns.length) {
        card.input = input
        card.cached = input ? cached / input : 0
        card.output = output
        card.last = work.turns[work.turns.length - 1]?.end ?? 0
      }
      card.context = contextOf(work)
      card.compactions = work.compacted
      card.activity = work.turns.slice(-RING).map((turn) => turn.output)
    }
    cards.push(card)
  }
  return cards
}

function codexCards(sample: boolean) {
  const cards: Card[] = []
  for (const group of agentSessions.get("codex")?.groups ?? []) {
    const card = blankCard(`codex:${group.project}`, "codex")
    card.project = group.project
    card.title = group.sessions > 1 ? `${group.sessions} sessions` : ""
    card.state = group.cpu >= CODEX_BUSY ? "working" : "idle"
    card.doing = card.state
    card.pids = group.pids ?? []
    card.activity = sample ? pushRing(card.id, group.cpu) : (rings.get(card.id) ?? [])
    cards.push(card)
  }
  return cards
}

function order(a: Card, b: Card) {
  const rank = (RANK[a.state] ?? 4) - (RANK[b.state] ?? 4)
  if (rank) {
    return rank
  }
  if (a.state === "waiting") {
    return a.since - b.since
  }
  return b.last - a.last || b.since - a.since || a.id.localeCompare(b.id)
}

function filtered(cards: Card[], filter: string) {
  if (filter === "working") {
    return cards.filter((card) => card.state === "working" || card.state === "thinking")
  }
  return filter === "all" ? cards : cards.filter((card) => card.state === filter)
}

/** Works the cards out again, at most once a second, and reads the quotas once a minute. */
function refresh(at = now()) {
  void refreshQuotas(at)
  if (!agentsView.dirty && at - agentsView.builtAt < 1000) {
    return
  }
  const sample = at - ringAt >= 2000
  if (sample) {
    ringAt = at
  }
  const projects = projectsByPid()
  const cards = [
    ...claudeCards(projects, at, sample),
    ...ompCards(projects, at),
    ...codexCards(sample),
  ].toSorted(order)
  const live = new Set(cards.map((card) => card.id))
  for (const id of rings.keys()) {
    if (!live.has(id)) {
      rings.delete(id)
      counted.delete(id)
    }
  }
  buildJobs(agentsView.filter, at)
  agentsView.cards = cards
  agentsView.shown = filtered(cards, agentsView.filter)
  agentsView.builtAt = at
  agentsView.dirty = false
  if (!agentsView.shown.some((card) => card.id === agentsView.selected)) {
    agentsView.selected = agentsView.shown[0]?.id ?? ""
  }
  placeSelection()
}

/** Keeps the selection where there is something to select. */
function placeSelection() {
  if (agentsView.area === "jobs" && !jobsView.order.length && agentsView.shown.length) {
    agentsView.area = "cards"
  } else if (agentsView.area === "cards" && !agentsView.shown.length && jobsView.order.length) {
    agentsView.area = "jobs"
  }
  agentsView.open &&= agentsView.area === "jobs" ? Boolean(selectedJob()) : Boolean(selectedCard())
}

function stateColor(state: string) {
  return state === "waiting"
    ? AMBER
    : state === "working"
      ? GREEN
      : state === "thinking"
        ? TEAL
        : FAINT
}

function quotaColor(quota: Quota) {
  const bad = quota.status && !/^(ok|allowed|normal)$/i.test(quota.status)
  return quota.used >= 0.95 ? RED : quota.used >= 0.8 || bad ? AMBER : TEAL
}

/** One quota as parts of a line: "anthropic · 5h ▰▰▰▰▱▱ 62% · resets in 1h 12m". */
function quotaParts(quota: Quota, at: number, named = true, resets = true) {
  const filled = quota.used >= 0 ? Math.round(quota.used * 6) : 0
  const color = quotaColor(quota)
  const left = quota.resets ? (quota.resets - at) / 1000 : -1
  const parts: [string, Color, boolean][] = [
    [named ? quota.provider : "", MUTED, false],
    [named ? " · " : "", FAINT, false],
    [quotaName(quota), TEXT, false],
    [" ", FAINT, false],
    ["▰".repeat(filled), color, false],
    ["▱".repeat(6 - filled), FAINT, false],
    [quota.used >= 0 ? ` ${Math.round(quota.used * 100)}%` : " –", color, true],
  ]
  if (!resets) {
    return parts
  }
  if (left > 0) {
    parts.push([` · resets in ${compactDuration(left)}`, FAINT, false])
  } else if (quota.resets) {
    parts.push([" · resets now", FAINT, false])
  }
  return parts
}

function partsWidth(parts: [string, Color, boolean][]) {
  return parts.reduce((sum, [value]) => sum + value.length, 0)
}

/** The quotas side by side, on as many as two rows; the rows used. */
function drawQuotas(frame: Frame, rect: Rect, at: number) {
  if (!quotas.list.length || rect.rows < 1) {
    return 0
  }
  let x = rect.x
  let y = rect.y
  const right = rect.x + rect.columns
  const most = Math.min(2, rect.rows)
  let provider = ""
  // In a narrow window the times to reset go, so more limits fit.
  const resets = rect.columns >= 120
  for (const quota of quotas.list) {
    // A provider named once a row: its next limits follow it.
    let parts = quotaParts(quota, at, quota.provider !== provider, resets)
    let width = partsWidth(parts)
    if (x > rect.x && x + 4 + width > right) {
      if (y + 1 >= rect.y + most) {
        break
      }
      y++
      x = rect.x
      parts = quotaParts(quota, at, true, resets)
      width = partsWidth(parts)
    }
    provider = quota.provider
    if (x > rect.x) {
      x += 4
    }
    if (x + width > right) {
      parts = parts.slice(0, 7)
      width = partsWidth(parts)
    }
    for (const [value, color, bold] of parts) {
      x = text(frame, x, y, value, { fg: color, bold }, rect)
    }
  }
  return y - rect.y + 1
}

function counts(cards: Card[]) {
  let waiting = 0
  let working = 0
  let idle = 0
  for (const card of cards) {
    if (card.state === "waiting") {
      waiting++
    } else if (card.state === "working" || card.state === "thinking") {
      working++
    } else if (card.state === "idle") {
      idle++
    }
  }
  return { waiting, working, idle }
}

function drawSummary(frame: Frame, rect: Rect) {
  const all = agentsView.cards
  const { waiting, working, idle } = counts(all)
  let x = text(frame, rect.x, rect.y, "SESSIONS", { fg: FAINT, bold: true }, rect) + 2
  x = text(
    frame,
    x,
    rect.y,
    `${all.length} session${all.length === 1 ? "" : "s"}`,
    { fg: TEXT },
    rect,
  )
  if (waiting) {
    x = text(frame, x, rect.y, " · ", { fg: FAINT }, rect)
    x = text(frame, x, rect.y, `${waiting} waiting on you`, { fg: AMBER, bold: true }, rect)
  }
  if (working) {
    x = text(frame, x, rect.y, " · ", { fg: FAINT }, rect)
    x = text(frame, x, rect.y, `${working} at work`, { fg: GREEN }, rect)
  }
  // At rest and not waiting on you: finished, or waiting on someone else.
  if (idle) {
    x = text(frame, x, rect.y, " · ", { fg: FAINT }, rect)
    text(frame, x, rect.y, `${idle} idle`, { fg: MUTED }, rect)
  }
  // The filter at the right: each choice, the one in use bright.
  const words = FILTERS.join("  ")
  let at = rect.x + rect.columns - words.length
  if (at > x + 4) {
    for (const filter of FILTERS) {
      const on = filter === agentsView.filter
      at =
        text(frame, at, rect.y, filter, { fg: on ? TEAL : FAINT, bold: on, underline: on }, rect) +
        2
    }
  }
}

function tokensLine(frame: Frame, x: number, y: number, card: Card, clip: Rect) {
  if (card.input < 0) {
    return text(
      frame,
      x,
      y,
      card.agent === "codex" ? "tokens not traced" : "no replies read yet",
      { fg: FAINT },
      clip,
    )
  }
  const parts: [string, Color][] = [
    ["in ", MUTED],
    [short(card.input), TEXT],
    [" · cached ", MUTED],
    [`${Math.round(card.cached * 100)}%`, TEXT],
    [" · out ", MUTED],
    [short(card.output), TEXT],
  ]
  for (const [value, color] of parts) {
    x = text(frame, x, y, value, { fg: color, bold: color === TEXT }, clip)
  }
  return x
}

function drawCard(frame: Frame, rect: Rect, card: Card, selected: boolean) {
  const inner = drawBox(frame.cells, rect, {
    style: frame.styles.style({ fg: selected ? TEAL : FAINT }),
  })
  const box = {
    x: inner.x + 1,
    y: inner.y,
    columns: Math.max(0, inner.columns - 2),
    rows: inner.rows,
  }
  if (box.columns < 4 || box.rows < 1) {
    return
  }
  let y = box.y
  let x = text(
    frame,
    box.x,
    y,
    card.agent,
    { fg: AGENT_COLORS[card.agent] ?? TEXT, bold: true },
    box,
  )
  if (card.project) {
    x = text(frame, x, y, " · ", { fg: FAINT }, box)
    text(
      frame,
      x,
      y,
      truncate(card.project, box.x + box.columns - x),
      { fg: TEXT, bold: true },
      box,
    )
  }
  y++
  text(
    frame,
    box.x,
    y++,
    truncate(card.title || "untitled", box.columns),
    { fg: card.title ? MUTED : FAINT },
    box,
  )
  const color = stateColor(card.state)
  const doing = truncate(card.doing, box.columns - 2)
  x = text(frame, box.x, y, "●", { fg: color }, box)
  x = text(frame, x + 1, y, doing, { fg: color, bold: card.state === "waiting" }, box)
  const room = box.x + box.columns - x - 2
  if (card.activity.length > 1 && room >= 6 && card.activity.some((value) => value > 0)) {
    const columns = Math.min(16, room)
    drawSparkline(frame, { x: box.x + box.columns - columns, y, columns, rows: 1 }, card.activity, {
      min: 0,
      style: { fg: color === FAINT ? MUTED : color },
    })
  }
  y++
  const extra =
    card.context > 0
      ? `ctx ${short(card.context)}${card.compactions > 0 ? ` · ${card.compactions}× compacted` : ""}`
      : ""
  const model = card.model || (card.agent === "codex" ? "model not traced" : "model not seen yet")
  const right = extra && extra.length + 4 < box.columns ? extra : ""
  text(
    frame,
    box.x,
    y,
    truncate(model, box.columns - (right ? right.length + 2 : 0)),
    { fg: card.model ? PINK : FAINT },
    box,
  )
  if (right) {
    text(frame, box.x + box.columns - right.length, y, right, { fg: MUTED }, box)
  }
  y++
  if (y < box.y + box.rows) {
    tokensLine(frame, box.x, y, card, box)
  }
}

function columnsFor(width: number) {
  return width < 60 ? 1 : Math.max(2, Math.min(4, Math.floor(width / 52)))
}

function drawEmpty(frame: Frame, rect: Rect) {
  const lines: [string, Color][] =
    agentsView.filter === "waiting"
      ? [
          ["Nobody is waiting on you.", MUTED],
          ["f shows every session again.", FAINT],
        ]
      : agentsView.filter === "working"
        ? [
            ["No session is at work right now.", MUTED],
            ["f shows every session again.", FAINT],
          ]
        : bgJobs.size
          ? [
              ["No other agent sessions right now.", MUTED],
              ["Claude Code, Codex and omp sessions in a terminal appear here.", FAINT],
            ]
          : [
              ["No agent sessions right now.", MUTED],
              ["Claude Code, Codex and omp sessions appear here as they start.", FAINT],
            ]
  const y = rect.y + Math.max(0, Math.floor(rect.rows / 2) - 1)
  for (const [index, [line, color]] of lines.entries()) {
    const shown = truncate(line, rect.columns)
    text(
      frame,
      rect.x + Math.max(0, Math.floor((rect.columns - shown.length) / 2)),
      y + index,
      shown,
      { fg: color },
      rect,
    )
  }
}

function drawGrid(frame: Frame, rect: Rect) {
  const list = agentsView.shown
  agentsView.rects = []
  if (!list.length) {
    drawEmpty(frame, rect)
    return
  }
  const columns = columnsFor(rect.columns)
  const width = Math.floor((rect.columns - GAP * (columns - 1)) / columns)
  const rows = Math.ceil(list.length / columns)
  const visible = Math.max(1, Math.floor((rect.rows + 1) / (CARD_ROWS + 1)))
  agentsView.columns = columns
  agentsView.visibleRows = visible
  const index = Math.max(
    0,
    list.findIndex((card) => card.id === agentsView.selected),
  )
  const row = Math.floor(index / columns)
  if (agentsView.follow) {
    if (row < agentsView.scroll) {
      agentsView.scroll = row
    } else if (row >= agentsView.scroll + visible) {
      agentsView.scroll = row - visible + 1
    }
    agentsView.follow = false
  }
  agentsView.scroll = Math.max(0, Math.min(agentsView.scroll, rows - visible))
  const height = Math.min(CARD_ROWS, rect.rows)
  for (let at = agentsView.scroll * columns; at < list.length; at++) {
    const card = list[at]
    const place = Math.floor(at / columns) - agentsView.scroll
    if (!card || place >= visible) {
      break
    }
    const cardRect = {
      x: rect.x + (at % columns) * (width + GAP),
      y: rect.y + place * (CARD_ROWS + 1),
      columns: width,
      rows: height,
    }
    drawCard(frame, cardRect, card, card.id === agentsView.selected)
    agentsView.rects.push({ id: card.id, rect: cardRect })
  }
  const below = list.length - (agentsView.scroll + visible) * columns
  const above = agentsView.scroll * columns
  const more = [above > 0 ? `↑ ${above} above` : "", below > 0 ? `↓ ${below} more` : ""]
    .filter(Boolean)
    .join(" · ")
  if (more) {
    const y = rect.y + Math.min(rect.rows - 1, visible * (CARD_ROWS + 1) - 1)
    text(frame, rect.x + rect.columns - more.length, y, more, { fg: MUTED }, rect)
  }
}

function clock(ms: number) {
  const at = localTime(ms)
  return `${pad(at.hours)}:${pad(at.minutes)}:${pad(at.seconds)}`
}

function field(
  frame: Frame,
  rect: Rect,
  y: number,
  name: string,
  value: string,
  color: Color = TEXT,
) {
  if (y >= rect.y + rect.rows) {
    return y
  }
  text(frame, rect.x, y, name, { fg: MUTED }, rect)
  text(frame, rect.x + 12, y, truncate(value, rect.columns - 12), { fg: color }, rect)
  return y + 1
}

function heading(frame: Frame, rect: Rect, y: number, value: string) {
  if (y < rect.y + rect.rows) {
    text(frame, rect.x, y, value, { fg: FAINT, bold: true }, rect)
  }
  return y + 1
}

/** The right of the details: the last tools a Claude session asked for, with their times. */
function claudeHistory(frame: Frame, rect: Rect, y: number, card: Card, at: number) {
  const session = claudeSessions.get(card.pids[0] ?? 0)
  const tools = session ? (claudeUsage.get(session.path)?.tools ?? []) : []
  y = heading(frame, rect, y, "LAST TOOLS")
  if (!tools.length) {
    return heading(frame, rect, y, "none read yet")
  }
  for (const tool of tools.toReversed()) {
    if (y >= rect.y + rect.rows) {
      break
    }
    const when = tool.at
      ? `${clock(tool.at)}  ${compactDuration(Math.max(0, (at - tool.at) / 1000))} ago`
      : ""
    text(frame, rect.x, y, truncate(toolName(tool.name), 22), { fg: TEXT }, rect)
    text(frame, rect.x + 24, y++, when, { fg: MUTED }, rect)
  }
  return y
}

/** The right of the details for omp: the last ten replies' speeds and context, drawn and listed. */
function ompHistory(frame: Frame, rect: Rect, y: number, card: Card) {
  const work = works.get(card.pids[0] ?? 0)
  const turns = work?.turns.slice(-10) ?? []
  y = heading(frame, rect, y, "LAST REPLIES")
  if (!turns.length) {
    return heading(frame, rect, y, "none read yet")
  }
  const speeds = turns.map((turn) => turnRate(turn))
  const contexts = turns.map((turn) => turn.context)
  const chart = turns.length
  const top = Math.max(...speeds)
  if (y < rect.y + rect.rows) {
    text(frame, rect.x, y, "tok/s", { fg: MUTED }, rect)
    drawSparkline(frame, { x: rect.x + 9, y, columns: chart, rows: 1 }, speeds, {
      min: 0,
      style: { fg: GREEN },
    })
    text(
      frame,
      rect.x + 10 + chart,
      y++,
      top ? `${top.toFixed(0)} at most` : "",
      { fg: MUTED },
      rect,
    )
  }
  if (y < rect.y + rect.rows) {
    text(frame, rect.x, y, "context", { fg: MUTED }, rect)
    drawSparkline(frame, { x: rect.x + 9, y, columns: chart, rows: 1 }, contexts, {
      min: 0,
      style: { fg: VIOLET },
    })
    text(
      frame,
      rect.x + 10 + chart,
      y++,
      `${short(Math.max(...contexts))} at most`,
      { fg: MUTED },
      rect,
    )
  }
  y++
  for (const turn of turns.toReversed()) {
    if (y >= rect.y + rect.rows) {
      break
    }
    const rate = turnRate(turn)
    const line = `${clock(turn.end)}  ${short(turn.output).padStart(5)} out  ${(rate ? rate.toFixed(0) : "–").padStart(4)} tok/s  ctx ${short(turn.context)}`
    text(frame, rect.x, y++, truncate(line, rect.columns), { fg: MUTED }, rect)
  }
  return y
}

function codexGroup(card: Card) {
  return agentSessions.get("codex")?.groups.find((group) => group.project === card.project)
}

function drawDetail(frame: Frame, rect: Rect, card: Card, at: number) {
  agentsView.detail = rect
  const title = ` ${card.agent}${card.project ? ` · ${card.project}` : ""} `
  const inner = panel(frame, rect, title, AGENT_COLORS[card.agent] ?? TEXT, true)
  if (inner.rows < 2) {
    return
  }
  const body = {
    x: inner.x + 1,
    y: inner.y,
    columns: Math.max(0, inner.columns - 2),
    rows: inner.rows - 1,
  }
  const two = body.columns >= 90
  const leftWidth = two ? Math.min(60, Math.floor(body.columns / 2) - 2) : body.columns
  const left = { ...body, columns: leftWidth }
  let y = body.y
  y = field(frame, left, y, "title", card.title || "untitled", card.title ? TEXT : FAINT)
  y = field(frame, left, y, "state", card.doing, stateColor(card.state))
  if (card.since) {
    y = field(frame, left, y, "since", clock(card.since), MUTED)
  }
  y = field(frame, left, y, "model", card.model || "not seen yet", card.model ? PINK : FAINT)
  if (card.input >= 0) {
    y = field(
      frame,
      left,
      y,
      "prompt",
      `${short(card.input)} tokens, ${Math.round(card.cached * 100)}% from the cache`,
    )
    y = field(frame, left, y, "written", `${short(card.output)} tokens`)
  }
  if (card.agent === "claude") {
    const session = claudeSessions.get(card.pids[0] ?? 0)
    const usage = session ? claudeUsage.get(session.path) : undefined
    if (usage?.messages) {
      y = field(
        frame,
        left,
        y,
        "replies",
        `${usage.messages} read · ${short(usage.created)} written to the cache`,
      )
    }
    if (session?.modified) {
      y = field(
        frame,
        left,
        y,
        "log",
        `written ${compactDuration(Math.max(0, (at - session.modified) / 1000))} ago`,
        MUTED,
      )
    }
  }
  if (card.agent === "omp") {
    const work = works.get(card.pids[0] ?? 0)
    if (card.context > 0) {
      y = field(frame, left, y, "context", `${short(card.context)} tokens now`)
    }
    if (work) {
      y = field(
        frame,
        left,
        y,
        "replies",
        `${work.turns.length} read · ${work.compacted} compactions`,
      )
    }
  }
  if (card.agent === "codex") {
    const group = codexGroup(card)
    if (group) {
      y = field(
        frame,
        left,
        y,
        "sessions",
        `${group.sessions}${group.background ? `, ${group.background} in the background` : ""}`,
      )
      y = field(frame, left, y, "cpu", `${group.cpu.toFixed(0)}% · ${group.count} processes`)
    }
  }
  y = field(
    frame,
    left,
    y,
    card.pids.length > 1 ? "pids" : "pid",
    card.pids.join(", ") || "–",
    MUTED,
  )
  const right = two
    ? {
        x: body.x + leftWidth + 4,
        y: body.y,
        columns: body.columns - leftWidth - 4,
        rows: body.rows,
      }
    : { ...body, y: y + 1, rows: body.y + body.rows - y - 1 }
  if (right.rows > 0) {
    if (card.agent === "claude") {
      claudeHistory(frame, right, right.y, card, at)
    } else if (card.agent === "omp") {
      ompHistory(frame, right, right.y, card)
    }
  }
  text(frame, body.x, inner.y + inner.rows - 1, "esc closes", { fg: FAINT }, inner)
}

function selectedCard() {
  return agentsView.shown.find((card) => card.id === agentsView.selected)
}

/** The interactive sessions: their counts and the filter, then the cards. */
function drawSessions(frame: Frame, rect: Rect) {
  agentsView.cardsRect = rect
  if (rect.rows < 1) {
    agentsView.rects = []
    return
  }
  drawSummary(frame, { ...rect, rows: 1 })
  const gap = rect.rows >= 20 ? 2 : 1
  const grid = { ...rect, y: rect.y + gap, rows: Math.max(0, rect.rows - gap) }
  if (grid.rows < 2) {
    agentsView.rects = []
    return
  }
  drawGrid(frame, grid)
}

function drawAgents(frame: Frame, body: Rect) {
  const at = now()
  refresh(at)
  agentsView.detail = NO_RECT
  const area = { x: body.x + 1, y: body.y, columns: Math.max(0, body.columns - 2), rows: body.rows }
  let y = area.y
  const used = drawQuotas(frame, { ...area, rows: Math.min(2, area.rows) }, at)
  if (used) {
    y += used + (area.rows >= 30 ? 1 : 0)
  }
  const content = { ...area, y, rows: Math.max(0, area.y + area.rows - y) }
  if (content.rows < 2) {
    return
  }
  if (agentsView.open) {
    const rect = { ...content, rows: Math.min(content.rows, DETAIL_ROWS + 4) }
    const job = agentsView.area === "jobs" ? selectedJob() : undefined
    const card = agentsView.area === "cards" ? selectedCard() : undefined
    agentsView.rects = []
    jobsView.rows.clear()
    if (job) {
      agentsView.detail = rect
      drawJobDetail(frame, rect, job, at)
      return
    }
    if (card) {
      drawDetail(frame, { ...rect, rows: Math.min(rect.rows, DETAIL_ROWS) }, card, at)
      return
    }
    agentsView.open = false
  }
  if (!bgJobs.size) {
    jobsView.rect = NO_RECT
    jobsView.rows.clear()
    agentsView.beside = false
    drawSessions(frame, content)
    return
  }
  const jobsFocused = agentsView.area === "jobs"
  agentsView.beside = content.columns >= BESIDE
  if (agentsView.beside) {
    const width = Math.min(140, Math.floor(content.columns * 0.56))
    drawJobs(frame, { ...content, columns: width }, jobsFocused, at)
    drawSessions(frame, {
      ...content,
      x: content.x + width + 3,
      columns: content.columns - width - 3,
    })
    return
  }
  // Above the cards, the list takes what it needs up to half the room, and always some.
  const rows = Math.min(jobsHeight(), Math.max(6, Math.floor(content.rows / 2)), content.rows)
  drawJobs(frame, { ...content, rows }, jobsFocused, at)
  drawSessions(frame, {
    ...content,
    y: content.y + rows + 1,
    rows: Math.max(0, content.rows - rows - 1),
  })
}

function move(step: number) {
  const list = agentsView.shown
  if (!list.length) {
    return false
  }
  const index = Math.max(
    0,
    list.findIndex((card) => card.id === agentsView.selected),
  )
  const next = Math.max(0, Math.min(list.length - 1, index + step))
  agentsView.selected = list[next]?.id ?? agentsView.selected
  agentsView.follow = true
  return true
}

/** Moves the selection into the background agents' list; false when it's empty. */
function toJobs() {
  if (!jobsView.order.length) {
    return false
  }
  agentsView.area = "jobs"
  jobsView.follow = true
  return true
}

/** Moves the selection into the cards; false when there are none. */
function toCards() {
  if (!agentsView.shown.length) {
    return false
  }
  agentsView.area = "cards"
  agentsView.follow = true
  return true
}

/** Moves through the cards; at their edge toward the list, into the list. */
function cardKeys(key: Key) {
  const columns = agentsView.columns
  const index = agentsView.shown.findIndex((card) => card.id === agentsView.selected)
  if (matchesShortcut(key, "left") || matchesShortcut(key, "h")) {
    return agentsView.beside && index % columns === 0 ? toJobs() : move(-1)
  }
  if (matchesShortcut(key, "right") || matchesShortcut(key, "l")) {
    return move(1)
  }
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    return !agentsView.beside && index < columns ? toJobs() : move(-columns)
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    return move(columns)
  }
  if (matchesShortcut(key, "home")) {
    return move(-agentsView.shown.length)
  }
  if (matchesShortcut(key, "end")) {
    return move(agentsView.shown.length)
  }
  return false
}

/** Moves through the list; past its end toward the cards, into the cards. */
function jobKeys(key: Key) {
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    return moveJob(-1) || true
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    return moveJob(1) || (!agentsView.beside && toCards()) || true
  }
  if (matchesShortcut(key, "right") || matchesShortcut(key, "l")) {
    return agentsView.beside ? toCards() : false
  }
  if (matchesShortcut(key, "home")) {
    return moveJob(-jobsView.order.length) || true
  }
  if (matchesShortcut(key, "end")) {
    return moveJob(jobsView.order.length) || true
  }
  return false
}

function agentsKeys(key: Key) {
  if (matchesShortcut(key, "escape")) {
    if (agentsView.open) {
      agentsView.open = false
      return true
    }
    return false
  }
  if (matchesShortcut(key, "enter")) {
    const there = agentsView.area === "jobs" ? Boolean(selectedJob()) : Boolean(selectedCard())
    agentsView.open = !agentsView.open && there
    return true
  }
  if (matchesShortcut(key, "f")) {
    const at = FILTERS.indexOf(agentsView.filter)
    agentsView.filter = FILTERS[(at + 1) % FILTERS.length] ?? "all"
    agentsView.shown = filtered(agentsView.cards, agentsView.filter)
    buildJobs(agentsView.filter)
    agentsView.scroll = 0
    jobsView.scroll = 0
    agentsView.follow = true
    jobsView.follow = true
    agentsView.open = false
    if (!agentsView.shown.some((card) => card.id === agentsView.selected)) {
      agentsView.selected = agentsView.shown[0]?.id ?? ""
    }
    placeSelection()
    return true
  }
  if (matchesShortcut(key, "d")) {
    jobsView.showAll = !jobsView.showAll
    buildJobs(agentsView.filter)
    jobsView.follow = true
    return true
  }
  if (agentsView.open) {
    return false
  }
  return agentsView.area === "jobs" ? jobKeys(key) : cardKeys(key)
}

function agentsPoint(x: number, y: number, action: string) {
  if (agentsView.open) {
    if (action === "press" && !inside(agentsView.detail, x, y)) {
      agentsView.open = false
      return true
    }
    return false
  }
  if (action === "scroll-up" || action === "scroll-down") {
    const step = action === "scroll-up" ? -1 : 1
    if (inside(jobsView.rect, x, y)) {
      jobsView.scroll = Math.max(0, jobsView.scroll + step)
    } else {
      agentsView.scroll = Math.max(0, agentsView.scroll + step)
    }
    return true
  }
  if (action !== "press") {
    return false
  }
  const job = jobAt(x, y)
  if (job) {
    const again = agentsView.area === "jobs" && job === jobsView.selected
    agentsView.area = "jobs"
    jobsView.selected = job
    agentsView.open = again
    return true
  }
  const hit = agentsView.rects.find((one) => inside(one.rect, x, y))
  if (!hit) {
    return false
  }
  if (agentsView.area === "cards" && hit.id === agentsView.selected) {
    agentsView.open = true
  } else {
    agentsView.area = "cards"
    agentsView.selected = hit.id
  }
  return true
}

/** The agents page: every coding agent's session as a card, and the cloud quotas above them. */
const agentsPage: Page = {
  key: "5",
  name: "agents",
  now: true,
  vitals: false,
  draw: drawAgents,
  keys: agentsKeys,
  point: agentsPoint,
  footer: () => {
    const keys: [string, string][] = agentsView.open
      ? [["esc", "close"]]
      : [
          ["←↑↓→", "select"],
          ["⏎", "details"],
          ["f", `show ${agentsView.filter}`],
        ]
    if (bgJobs.size && !agentsView.open) {
      keys.push(["d", jobsView.showAll ? "latest done" : "all done"])
    }
    return keys
  },
  help: [
    ["←↑↓→", "move between sessions"],
    ["⏎", "open or close a session's details"],
    ["f", "show all, waiting on you, or working"],
    ["d", "show every done background agent, or the latest"],
    ["esc", "close the details"],
  ],
}

export { agentsPage, agentsView, type Card }
