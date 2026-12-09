import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  split,
  type StyleInput,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { pad, short } from "../core/format.ts"
import { BLUE, FAINT, GREEN, MUTED, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { claudeSessions } from "../sources/tracing/claude.ts"
import {
  activeOf,
  IDLE,
  type Lane,
  lanesOf,
  longestWaits,
  percents,
  READING,
  REREADING,
  sampleClaudeHistory,
  sampled,
  sentenceOf,
  spanAt,
  together,
  TOOL,
  took,
  topTools,
  WAITING,
  waitsOf,
  WRITING,
} from "../sources/tracing/hour.ts"
import { works } from "../sources/tracing/turns.ts"
import type { Page } from "./page.ts"
import { meterRow, panel } from "./widgets.ts"

// Where did the hour go, on 4: each agent session as a ribbon across the window, coloured by
// what it was doing, and above them what that adds up to. The headline is the time and tokens
// spent re-reading the conversation after each compaction. The ribbons are worked out once a
// second, or when the window or the width changes, and only drawn from then on.

/** The windows `+` and `-` zoom through, in minutes. */
const WINDOWS = [15, 60, 240]
const WINDOW_NAMES = ["last 15 minutes", "last hour", "last 4 hours"]
const WINDOW_SHORT = ["15m", "1h", "4h"]
const WINDOW_ALL = ["all 15 minutes", "all hour", "all 4 hours"]

/** Past this width the selected session's breakdown sits beside the ribbons, else below. */
const BESIDE = 140
/** A cell before the session began, and one where it stopped. */
const BEFORE = -1
const STOP = 6

const GLYPHS = [" ", "▒", "█", "━", "░", "▓", "×"]
const COLORS: Color[] = [FAINT, BLUE, GREEN, TEAL, FAINT, VIOLET, RED]
const TRACK: Color = "#262626"
/** Each kind's style, made once: the ribbons are drawn a cell at a time every frame. */
const STYLES: StyleInput[] = [
  { fg: FAINT },
  { fg: BLUE },
  { fg: GREEN },
  { fg: TEAL },
  { fg: FAINT },
  { fg: VIOLET },
  { fg: RED },
]
/** Each kind's name in the breakdown, by its number. */
const BAR_NAMES = ["other", "reading prompt", "writing", "tools", "waiting on you", "re-reading"]

interface Block {
  lane: number
  top: number
  rows: number
}

/** The page's state: the window, the selection, the pointer, and the lanes worked out last. */
const time = {
  window: 1,
  /** The selected lane's id, "" for the first. */
  selected: "",
  hover: { x: -1, y: -1 },
  /** What the cached lanes were worked out for. */
  key: "",
  sampledAt: 0,
  from: 0,
  to: 0,
  columns: 0,
  lanes: [] as Lane[],
  /** Each lane's kind per column, and where its tool labels go. */
  cells: [] as number[][],
  ticks: [] as number[][],
  labels: [] as { column: number; text: string }[][],
  sentences: [] as string[],
  all: "",
  /** The sessions folded away for doing nothing but wait, in one line; "" for none. */
  quiet: "",
  headline: "",
  /** Where the ribbons were drawn this frame, for the mouse. */
  ribbon: { x: 0, y: 0, columns: 0, rows: 0 },
  blocks: [] as Block[],
  readoutKey: "",
  readout: "",
}

function windowMs() {
  return (WINDOWS[time.window] ?? 60) * 60_000
}

function clock(ms: number, seconds = false) {
  const date = localTime(ms)
  return `${pad(date.hours)}:${pad(date.minutes)}${seconds ? `:${pad(date.seconds)}` : ""}`
}

/** A cheap signature of what the lanes are made from, so they're worked out again when it changes. */
function signature(columns: number, at: number) {
  let turns = 0
  for (const work of works.values()) {
    turns += work.turns.length + work.tools.length + work.asks.length
  }
  let spans = 0
  for (const one of sampled.values()) {
    spans += one.spans.length
  }
  return `${time.window} ${columns} ${Math.floor(at / 1000)} ${works.size} ${turns} ${sampled.size} ${spans}`
}

/** Each column's kind: a re-read always shows; otherwise the kind with the most time, idling at half weight. */
function cellsOf(lane: Lane, columns: number) {
  const cells: number[] = []
  const bucket = (time.to - time.from) / Math.max(1, columns)
  const spent = [0, 0, 0, 0, 0, 0]
  let next = 0
  for (let column = 0; column < columns; column++) {
    const start = time.from + column * bucket
    const end = start + bucket
    if (end <= lane.from) {
      cells.push(BEFORE)
      continue
    }
    spent.fill(0)
    while (next < lane.spans.length && (lane.spans[next]?.to ?? end) <= start) {
      next++
    }
    for (let at = next; at < lane.spans.length; at++) {
      const one = lane.spans[at]
      if (!one || one.from >= end) {
        break
      }
      const overlap = Math.min(end, one.to) - Math.max(start, one.from)
      if (overlap > 0) {
        spent[one.kind] = (spent[one.kind] ?? 0) + overlap
      }
    }
    let kind = (spent[IDLE] ?? 0) > 0 ? IDLE : BEFORE
    if ((spent[REREADING] ?? 0) > 0) {
      kind = REREADING
    } else {
      let most = (spent[IDLE] ?? 0) / 2
      for (const one of [WRITING, READING, TOOL, WAITING]) {
        if ((spent[one] ?? 0) > most) {
          most = spent[one] ?? 0
          kind = one
        }
      }
    }
    cells.push(kind)
  }
  for (const stop of lane.stops) {
    const column = Math.floor((stop - time.from) / bucket)
    if (column >= 0 && column < columns) {
      cells[Math.min(columns - 1, column)] = STOP
    }
  }
  return cells
}

/** Where the longest tool runs can carry their name and time, on runs of ━ wide enough for them. */
function labelsOf(lane: Lane, cells: number[]) {
  const columns = cells.length
  const bucket = (time.to - time.from) / Math.max(1, columns)
  const taken: boolean[] = cells.map(() => false)
  const out: { column: number; text: string }[] = []
  const longest = lane.tools.toSorted((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 12)
  for (const tool of longest) {
    const first = Math.max(0, Math.floor((tool.from - time.from) / bucket))
    const last = Math.min(columns - 1, Math.ceil((tool.to - time.from) / bucket) - 1)
    const label = ` ${tool.label} ${took(tool.to - tool.from)} `
    const at = first + 1
    if (last - first + 1 < label.length + 2) {
      continue
    }
    let free = true
    for (let column = at; column < at + label.length; column++) {
      if (taken[column] || cells[column] !== TOOL) {
        free = false
      }
    }
    if (!free) {
      continue
    }
    for (let column = first; column <= last; column++) {
      taken[column] = true
    }
    out.push({ column: at, text: label })
    if (out.length >= 6) {
      break
    }
  }
  return out
}

/** Works the lanes out again when the window, the width, the second or the records change. */
function refresh(columns: number) {
  const at = now()
  if (at - time.sampledAt >= 1000 || at < time.sampledAt) {
    time.sampledAt = at
    if (claudeSessions.size || sampled.size) {
      sampleClaudeHistory(at)
    }
  }
  const key = signature(columns, at)
  if (key === time.key) {
    return
  }
  time.key = key
  time.readoutKey = ""
  time.to = at
  time.from = at - windowMs()
  time.columns = columns
  const every = lanesOf(time.from, time.to)
  // A session that only waited or idled gets no ribbon: they're folded into one line.
  time.lanes = every.filter((lane) => activeOf(lane) > 0)
  const quiet = every.filter((lane) => activeOf(lane) <= 0)
  time.quiet = quietLine(quiet)
  time.cells = time.lanes.map((lane) => cellsOf(lane, columns))
  time.labels = time.lanes.map((lane, index) => labelsOf(lane, time.cells[index] ?? []))
  const bucket = (time.to - time.from) / Math.max(1, columns)
  time.ticks = time.lanes.map((lane) =>
    lane.asks.map((ask) => Math.min(columns - 1, Math.floor((ask - time.from) / bucket))),
  )
  time.sentences = time.lanes.map((lane) => sentenceOf(lane.totals, lane.rereadTokens))
  const all = together(time.lanes)
  const waits = waitsOf(every)
  time.all = [
    sentenceOf(working(all.totals), all.rereadTokens),
    waits.longest
      ? `waiting on you: ${waits.count} session${waits.count === 1 ? "" : "s"}, longest ${shortName(waits.longest)} ${took(time.to - waits.longest.waitingSince)}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ")
  time.headline = headlineOf()
}

/** Time spent with the waits on the person left out, so idle sessions don't drown the work. */
function working(totals: number[]) {
  return totals.map((value, kind) => (kind === WAITING ? 0 : value))
}

/** A lane's name without its agent: "claude · tui" is "tui". */
function shortName(lane: Lane) {
  return lane.name.replace(/^(claude|omp) · /, "")
}

/** The sessions that did nothing but wait or idle, as one line: "5 Claude sessions waited on you all hour · longest tui 3h". */
function quietLine(quiet: Lane[]) {
  if (!quiet.length) {
    return ""
  }
  const agents = new Set(quiet.map((lane) => lane.agent))
  const agent = agents.size === 1 ? (agents.has("claude") ? "Claude " : "omp ") : ""
  const noun = `${quiet.length} ${agent}session${quiet.length === 1 ? "" : "s"}`
  const waits = waitsOf(quiet)
  if (!waits.longest) {
    return `${noun} sat idle ${WINDOW_ALL[time.window]}`
  }
  const whole = quiet.every((lane) => lane.waitingSince && lane.waitingSince <= time.from)
  const when = whole ? WINDOW_ALL[time.window] : `in the ${WINDOW_NAMES[time.window]}`
  const longest = took(time.to - waits.longest.waitingSince)
  return `${noun} waited on you ${when} · longest ${shortName(waits.longest)} ${longest}`
}

function selectedIndex() {
  const at = time.lanes.findIndex((lane) => lane.id === time.selected)
  return at >= 0 ? at : 0
}

/** A sentence with its re-reading clause in violet, the headline. */
function drawSentence(
  frame: Frame,
  x: number,
  y: number,
  sentence: string,
  clip: Rect,
  bright: boolean,
) {
  const cut = sentence.indexOf("re-reading after compaction")
  const room = clip.x + clip.columns - x
  if (room <= 0) {
    return x
  }
  const shown = truncate(sentence, room)
  const head = cut >= 0 ? shown.slice(0, cut) : shown
  const end = text(frame, x, y, head, { fg: bright ? TEXT : MUTED }, clip)
  if (cut < 0 || shown.length <= cut) {
    return end
  }
  const after = shown.indexOf(" · ", cut)
  const stop = after >= 0 ? after : shown.length
  const violet = text(frame, end, y, shown.slice(cut, stop), { fg: VIOLET, bold: bright }, clip)
  return text(frame, violet, y, shown.slice(stop), { fg: bright ? TEXT : MUTED }, clip)
}

/** The clock along the bottom: round times as far apart as reads well, and now at the right. */
function drawAxis(frame: Frame, rect: Rect, y: number) {
  const columns = rect.columns
  const minutes = WINDOWS[time.window] ?? 60
  const steps = [1, 2, 5, 10, 15, 30, 60]
  const step = steps.find((one) => (one / minutes) * columns >= 9) ?? 60
  const stepMs = step * 60_000
  const bucket = (time.to - time.from) / Math.max(1, columns)
  const offset = localTime(0).hours * 3600_000 + localTime(0).minutes * 60_000
  let mark = Math.ceil((time.from + offset) / stepMs) * stepMs - offset
  let free = rect.x
  const nowLabel = "now"
  const nowAt = rect.x + columns - nowLabel.length
  while (mark < time.to) {
    const column = Math.floor((mark - time.from) / bucket)
    const x = rect.x + column
    const label = clock(mark)
    if (x >= free && x + label.length < nowAt - 1) {
      text(frame, x, y, "╵", { fg: FAINT }, rect)
      text(frame, x + 1, y, label, { fg: MUTED }, rect)
      free = x + label.length + 3
    }
    mark += stepMs
  }
  text(frame, nowAt, y, nowLabel, { fg: MUTED }, rect)
}

const LEGEND: [string, string, string, Color][] = [
  ["▒", "reading", "reading", BLUE],
  ["█", "writing", "writing", GREEN],
  ["━", "tool", "tool", TEAL],
  ["░", "waiting on you", "waiting", MUTED],
  ["▓", "re-reading after compaction", "re-reading", VIOLET],
  ["×", "stopped", "stopped", RED],
  ["▾", "your message", "you", TEXT],
]

/** What each glyph means, in long words when they fit and short ones when they don't. */
function drawLegend(frame: Frame, rect: Rect, y: number) {
  const long = LEGEND.reduce((sum, [, name]) => sum + name.length + 5, 0) <= rect.columns
  let x = rect.x
  for (const [glyph, wide, narrow, color] of LEGEND) {
    const name = long ? wide : narrow
    if (x + name.length + 2 > rect.x + rect.columns) {
      break
    }
    x = text(frame, x, y, glyph, { fg: color }, rect)
    x = text(frame, x + 1, y, name, { fg: FAINT }, rect) + (long ? 3 : 2)
  }
}

/** What the hovered lane was doing at the hovered minute, in one line. */
function readoutOf(lane: Lane, index: number, column: number) {
  const bucket = (time.to - time.from) / Math.max(1, time.columns)
  const at = time.from + (column + 0.5) * bucket
  const seconds = time.window === 0
  const head = `${clock(at, seconds)}  ${lane.name}`
  if (at < lane.from) {
    return `${head} · not started yet`
  }
  const shown = time.cells[index]?.[column] ?? IDLE
  if (shown === STOP) {
    const stop = lane.stops.find((one) => Math.abs(one - at) <= bucket)
    return `${head} · stopped${stop ? ` at ${clock(stop, true)}` : ""}`
  }
  // The stretch of the kind the cell shows, so the words agree with the colour.
  const start = at - bucket / 2
  const end = at + bucket / 2
  const one =
    lane.raw.find((item) => item.kind === shown && item.from < end && item.to > start) ??
    spanAt(lane, at, bucket / 2)
  if (!one || one.kind === IDLE) {
    return `${head} · the agent between steps`
  }
  const length = took(one.to - one.from)
  const range = `${clock(one.from, true)}–${clock(one.to, true)}`
  if (one.kind === READING) {
    return `${head} · model reading the prompt${one.label ? `, ${one.label}` : ""}, ${length}`
  }
  if (one.kind === WRITING) {
    return lane.agent === "claude"
      ? `${head} · model working, ${length} (${range})`
      : `${head} · model writing ${one.label}, ${length}`
  }
  if (one.kind === TOOL) {
    return `${head} · ${one.label || "a tool"} running ${length} (${range})`
  }
  if (one.kind === WAITING) {
    return `${head} · waiting on you ${length}, since ${clock(one.from)}`
  }
  return `${head} · re-reading ${one.label}, ${length}`
}

/**
 * One session: its name and sentence on the first row, your messages as ▾ on the next, then its
 * ribbon, `height` rows tall. `rows` is 2 for a name and a ribbon alone, 3 with the ticks, more
 * with a row of space after.
 */
function drawLane(
  frame: Frame,
  inner: Rect,
  index: number,
  y: number,
  rows: number,
  height: number,
  nameWidth: number,
) {
  const lane = time.lanes[index]
  if (!lane) {
    return
  }
  const selected = index === selectedIndex()
  const bottom = inner.y + inner.rows
  text(frame, inner.x, y, selected ? "▸" : " ", { fg: TEAL, bold: true }, inner)
  text(
    frame,
    inner.x + 2,
    y,
    truncate(lane.name, nameWidth),
    { fg: selected ? TEXT : MUTED, bold: selected },
    inner,
  )
  drawSentence(frame, inner.x + 2 + nameWidth + 3, y, time.sentences[index] ?? "", inner, selected)
  const ribbonY = y + (rows >= 3 ? 2 : 1)
  if (rows >= 3) {
    for (const column of time.ticks[index] ?? []) {
      text(frame, inner.x + column, ribbonY - 1, "▾", { fg: TEXT }, inner)
    }
  }
  const cells = time.cells[index] ?? []
  for (let row = 0; row < height && ribbonY + row < bottom; row++) {
    for (let column = 0; column < cells.length; column++) {
      const kind = cells[column] ?? BEFORE
      if (kind > IDLE) {
        // A stop is marked once, on the ribbon's top row.
        const glyph = kind === STOP && row ? " " : (GLYPHS[kind] ?? " ")
        text(frame, inner.x + column, ribbonY + row, glyph, STYLES[kind] ?? STYLES[0], inner)
      }
    }
  }
  if (ribbonY + height - 1 < bottom) {
    for (const label of time.labels[index] ?? []) {
      text(frame, inner.x + label.column, ribbonY + height - 1, label.text, { fg: TEXT }, inner)
    }
  }
}

/** All the sessions' time as one bar, each kind's share of it named under it, and the re-read cost. */
function drawWhole(frame: Frame, inner: Rect, y: number) {
  const totals = working(together(time.lanes).totals)
  const shares = percents(totals)
  const sum = totals.reduce((total, value) => total + value, 0)
  if (!sum) {
    return
  }
  text(frame, inner.x, y, "ALL SESSIONS TOGETHER", { fg: FAINT, bold: true }, inner)
  const order = [WRITING, READING, TOOL, WAITING, REREADING, IDLE]
  let spent = 0
  for (const kind of order) {
    const ms = totals[kind] ?? 0
    const x = inner.x + Math.round((spent / sum) * inner.columns)
    spent += ms
    const width = inner.x + Math.round((spent / sum) * inner.columns) - x
    if (width <= 0) {
      continue
    }
    const color = kind === IDLE ? TRACK : kind === WAITING ? MUTED : (COLORS[kind] ?? FAINT)
    text(frame, x, y + 1, "▄".repeat(width), { fg: color }, inner)
    const label = `${BAR_NAMES[kind]} ${shares[kind]}%`
    if (label.length < width) {
      text(frame, x, y + 2, label, { fg: kind === REREADING ? VIOLET : MUTED }, inner)
      text(frame, x, y + 3, took(ms), { fg: FAINT }, inner)
    }
  }
}

/** The headline: how much the compactions cost, in tokens read again and time before writing. */
function headlineOf() {
  const all = together(time.lanes)
  if (!all.compactions && !all.rereadTokens) {
    return ""
  }
  const count = `${all.compactions} compaction${all.compactions === 1 ? "" : "s"}`
  return `${count} made the model read ${short(all.rereadTokens)} tokens again: ${took(all.rereadMs)} before it could write a word.`
}

/** The ribbons: the whole sentence, each session's name, sentence and ribbon, the clock, the key. */
function drawRibbons(frame: Frame, rect: Rect) {
  const title = `Where the ${time.window === 1 ? "hour" : "time"} went · ${WINDOW_NAMES[time.window]}`
  const inner = panel(frame, rect, title, TEAL)
  time.blocks.length = 0
  time.ribbon = inner
  if (inner.rows < 3 || inner.columns < 20) {
    return
  }
  refresh(inner.columns)
  let y = inner.y
  const end = text(frame, inner.x, y, "All sessions", { fg: TEXT, bold: true }, inner)
  drawSentence(frame, end + 3, y, time.all, inner, true)
  y++
  if (time.headline && inner.rows >= 10) {
    text(frame, inner.x, y++, truncate(time.headline, inner.columns), { fg: VIOLET }, inner)
  }
  y += inner.rows >= 12 ? 1 : 0
  // The clock and the key take two rows after the lanes; the lanes share what's above them.
  const room = inner.y + inner.rows - 2 - y - (time.quiet ? 2 : 0)
  const count = time.lanes.length
  const each = room >= count * 4 ? 4 : room >= count * 3 ? 3 : 2
  const height = 1
  const fit = Math.max(1, Math.min(count, Math.floor((room + (each > 3 ? 1 : 0)) / each)))
  const chosen = selectedIndex()
  const first = Math.max(0, Math.min(chosen - fit + 1, count - fit))
  const longest = time.lanes.reduce((most, lane) => Math.max(most, lane.name.length), 0)
  const nameWidth = Math.min(longest, Math.max(12, Math.floor(inner.columns * 0.34)))
  for (let index = first; index < first + fit; index++) {
    drawLane(frame, inner, index, y, each, height, nameWidth)
    time.blocks.push({ lane: index, top: y, rows: Math.min(each, 2 + height) })
    y += each
  }
  if (count > fit) {
    const more = `${first ? `↑${first} ` : ""}${count - first - fit > 0 ? `↓${count - first - fit}` : ""}`
    text(frame, inner.x + inner.columns - more.length, inner.y, more, { fg: FAINT }, inner)
  }
  // The clock sits under the last ribbon, in the space after it.
  const axisY = Math.min(inner.y + inner.rows - 2, y - (each > 2 + height ? each - 2 - height : 0))
  drawAxis(frame, inner, axisY)
  const hovered = time.blocks.find(
    (block) => time.hover.y >= block.top && time.hover.y < block.top + block.rows,
  )
  const column = time.hover.x - inner.x
  if (hovered && column >= 0 && column < inner.columns) {
    const key = `${time.key} ${hovered.lane} ${column}`
    if (key !== time.readoutKey) {
      const lane = time.lanes[hovered.lane]
      time.readout = lane ? readoutOf(lane, hovered.lane, column) : ""
      time.readoutKey = key
    }
    text(frame, inner.x, axisY + 1, truncate(time.readout, inner.columns), { fg: TEXT }, inner)
  } else {
    drawLegend(frame, inner, axisY + 1)
  }
  let next = axisY + 2
  if (time.quiet && next + 1 < inner.y + inner.rows) {
    text(frame, inner.x, next + 1, truncate(time.quiet, inner.columns), { fg: MUTED }, inner)
    next += 2
  }
  const gap = inner.rows >= 30 ? 3 : 2
  if (count <= fit && next + gap - 1 + 4 <= inner.y + inner.rows) {
    drawWhole(frame, inner, next + gap - 1)
  }
}

/** The selected session's breakdown: each kind's time, its tools, its waits, its compactions. */
function drawDetails(frame: Frame, rect: Rect) {
  const lane = time.lanes[selectedIndex()]
  const inner = panel(
    frame,
    rect,
    lane ? truncate(lane.name, Math.max(4, rect.columns - 6)) : "Session",
    TEAL,
  )
  if (!lane || inner.rows < 2) {
    return
  }
  const bottom = inner.y + inner.rows
  let y = inner.y
  const span = lane.to - lane.from
  text(
    frame,
    inner.x,
    y++,
    truncate(
      `${clock(lane.from)}–now · ${took(span)}${lane.model ? ` · ${lane.model}` : ""}`,
      inner.columns,
    ),
    { fg: MUTED },
    inner,
  )
  y++
  // Wide and short, below the ribbons: the bars on the left and the lists beside them.
  const two = inner.columns >= 96
  const half = Math.floor((inner.columns - 4) / 2)
  const bars: Rect = { x: inner.x, y, columns: two ? half : inner.columns, rows: bottom - y }
  const shares = percents(lane.totals)
  const order = [WRITING, READING, TOOL, WAITING, REREADING, IDLE]
  for (const kind of order) {
    if (y >= bottom) {
      break
    }
    const ms = lane.totals[kind] ?? 0
    const value = `${took(ms).padStart(7)} ${String(shares[kind] ?? 0).padStart(3)}%`
    const color = kind === IDLE ? MUTED : (COLORS[kind] ?? MUTED)
    meterRow(frame, bars, y++, BAR_NAMES[kind] ?? "", span ? ms / span : 0, value, color, {
      name: 16,
      value: 13,
    })
  }
  let list: Rect = two
    ? { x: inner.x + half + 4, y: bars.y, columns: inner.columns - half - 4, rows: bars.rows }
    : inner
  if (two) {
    y = bars.y - 1
  }
  const heading = (label: string) => {
    if (y + 1 < bottom) {
      y++
      text(frame, list.x, y++, label, { fg: FAINT, bold: true }, list)
    } else {
      y = bottom
    }
  }
  const row = (left: string, right: string, color: Color = TEXT) => {
    if (y >= bottom) {
      return
    }
    text(frame, list.x, y, truncate(left, list.columns - right.length - 1), { fg: color }, list)
    text(frame, list.x + list.columns - right.length, y, right, { fg: MUTED }, list)
    y++
  }
  const tools = topTools(lane, 5)
  if (tools.length) {
    heading("TOP TOOLS")
    for (const tool of tools) {
      row(`${tool.name}${tool.runs > 1 ? ` ×${tool.runs}` : ""}`, took(tool.ms), TEAL)
    }
  }
  const waits = longestWaits(lane, 3)
  if (waits.length) {
    heading("LONGEST WAITS ON YOU")
    for (const wait of waits) {
      row(
        `from ${clock(wait.from)}${wait.to >= time.to - 1000 ? " · still waiting" : ""}`,
        took(wait.to - wait.from),
      )
    }
  }
  if (lane.agent === "omp") {
    if (two) {
      // Under the bars, where there's room.
      list = bars
      y = bars.y + order.length
    }
    heading("COMPACTIONS")
    row(
      lane.compactions
        ? `${lane.compactions} · re-read ${short(lane.rereadTokens)} tokens`
        : "none in this window",
      lane.rereadMs ? took(lane.rereadMs) : "",
      lane.compactions ? VIOLET : MUTED,
    )
    row(`${short(lane.written)} tokens written`, "", GREEN)
  }
}

function drawEmpty(frame: Frame, body: Rect) {
  const inner = panel(frame, body, `Where the time went · ${WINDOW_NAMES[time.window]}`, TEAL)
  time.blocks.length = 0
  time.ribbon = inner
  const line = "No agent has worked in this window. When one does, each session gets a ribbon here."
  const lines =
    inner.columns >= line.length
      ? [line]
      : ["No agent has worked in this window.", "When one does, each session gets a ribbon here."]
  const top = inner.y + Math.max(0, Math.floor((inner.rows - lines.length) / 2))
  lines.forEach((one, index) => {
    const shown = truncate(one, inner.columns)
    const x = inner.x + Math.max(0, Math.floor((inner.columns - shown.length) / 2))
    text(frame, x, top + index, shown, { fg: index ? FAINT : MUTED }, inner)
  })
  if (time.quiet) {
    const shown = truncate(time.quiet, inner.columns)
    const x = inner.x + Math.max(0, Math.floor((inner.columns - shown.length) / 2))
    text(frame, x, top + lines.length + 1, shown, { fg: FAINT }, inner)
  }
}

function draw(frame: Frame, body: Rect) {
  const beside = body.columns >= BESIDE
  const side = beside ? Math.min(54, Math.max(44, Math.floor(body.columns * 0.28))) : 0
  // Worked out against the ribbons' inner width before anything is drawn, to know if there are any.
  refresh(Math.max(1, body.columns - side - (beside ? 1 : 0) - 2))
  if (!time.lanes.length) {
    drawEmpty(frame, body)
    return
  }
  if (beside) {
    const [ribbons, , details] = split(body, "columns", [-1, 1, side])
    if (ribbons && details) {
      drawRibbons(frame, ribbons)
      drawDetails(frame, details)
    }
    return
  }
  const count = time.lanes.length
  const wanted = 2 + 4 + count * 4 + 2 + (time.quiet ? 2 : 0)
  const detailsRows = body.rows - Math.min(wanted, body.rows)
  if (detailsRows >= 9) {
    const [ribbons, details] = split(body, "rows", [Math.min(wanted, body.rows), -1])
    if (ribbons && details) {
      drawRibbons(frame, ribbons)
      drawDetails(frame, details)
    }
    return
  }
  drawRibbons(frame, body)
}

function zoom(step: number) {
  const next = Math.max(0, Math.min(WINDOWS.length - 1, time.window + step))
  if (next === time.window) {
    return false
  }
  time.window = next
  time.key = ""
  return true
}

function select(step: number) {
  const count = time.lanes.length
  if (!count) {
    return false
  }
  const at = Math.max(0, Math.min(count - 1, selectedIndex() + step))
  time.selected = time.lanes[at]?.id ?? ""
  return true
}

function keys(key: Key) {
  if (key.text === "+" || key.text === "=") {
    zoom(-1)
    return true
  }
  if (key.text === "-" || key.text === "_") {
    zoom(1)
    return true
  }
  if (matchesShortcut(key, "up")) {
    return select(-1)
  }
  if (matchesShortcut(key, "down")) {
    return select(1)
  }
  return false
}

function point(x: number, y: number, action: string) {
  if (action === "scroll-up" || action === "scroll-down") {
    zoom(action === "scroll-up" ? -1 : 1)
    return true
  }
  const block = time.blocks.find((one) => y >= one.top && y < one.top + one.rows)
  const over = Boolean(block) && x >= time.ribbon.x && x < time.ribbon.x + time.ribbon.columns
  if (action === "move") {
    const was = time.hover.y >= 0
    time.hover.x = over ? x : -1
    time.hover.y = over ? y : -1
    return over || was
  }
  if (action === "press" && block && over) {
    time.selected = time.lanes[block.lane]?.id ?? ""
    return true
  }
  return false
}

/** The page "where did the hour go": each agent session's time as a ribbon, on 4. */
const timePage: Page = {
  key: "4",
  name: "time",
  now: true,
  vitals: false,
  draw,
  keys,
  point,
  footer: () => [
    ["↑↓", "session"],
    ["+ -", `zoom ${WINDOW_SHORT[time.window]}`],
  ],
  help: [
    ["↑↓", "pick a session"],
    ["+ -", "window: 15m, 1h, 4h"],
    ["click", "pick a ribbon"],
    ["hover", "what happened then"],
    ["wheel", "zoom the window"],
  ],
}

export { time, timePage }
