import {
  type Color,
  drawMeter,
  drawSparkline,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  split,
  type StyleInput,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { dayStart, localTime, now } from "../core/clock.ts"
import { pad, short, wrapText } from "../core/format.ts"
import { AMBER, BLUE, FAINT, GREEN, heat, MUTED, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { ui } from "../core/ui.ts"
import { models, pick } from "../sources/models/model.ts"
import { gpuBetween, minutes } from "../sources/system/minutes.ts"
import { claudeSessions } from "../sources/tracing/claude.ts"
import { baseline, type DetailSection, detailsOf } from "../sources/tracing/detail.ts"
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
import { readTranscripts, transcriptsRead } from "../sources/tracing/transcript.ts"
import { triggerOf, works, worksOf } from "../sources/tracing/turns.ts"
import { agentsView } from "./page-agents.ts"
import type { Page } from "./page.ts"
import { panel } from "./widgets.ts"

// Where did the hour go, on 4: each agent session as one row, its name and what it's doing now
// on the left and its time as a ribbon on the right, coloured by what it was doing; under them,
// on the same clock, the GPU, your messages and how many sessions were working; above, what it
// adds up to, and below, what stands out, in plain words. Beside, the picked session's details.
// The ribbons are worked out once a second, or when the window or the width changes; a frame
// only draws them.

/** The windows `+` and `-` zoom through, in minutes; 0 is today, since midnight. */
const WINDOWS = [15, 60, 240, 480, 0]
const WINDOW_NAMES = ["last 15 minutes", "last hour", "last 4 hours", "last 8 hours", "today"]
const WINDOW_SHORT = ["15m", "1h", "4h", "8h", "today"]
const WINDOW_ALL = ["all 15 minutes", "all hour", "all 4 hours", "all 8 hours", "all day"]
const WINDOW_NOUN = ["15 minutes", "hour", "4 hours", "8 hours", "day"]

/** Past this width the picked session's details sit beside the ribbons, else below. */
const BESIDE = 140
const SIDE = 54
/** A cell before the session began, and one where it stopped. */
const BEFORE = -1
const STOP = 6

const GLYPHS = [" ", "▒", "█", "━", "░", "▓", "×"]
const COLORS: Color[] = [FAINT, BLUE, GREEN, TEAL, MUTED, VIOLET, RED]
const TRACK: Color = "#262626"
const INK: Color = "#000000"
/** Each kind's style, made once: the ribbons are drawn a cell at a time every frame. */
const STYLES: StyleInput[] = [
  { fg: FAINT },
  { fg: BLUE },
  { fg: GREEN },
  { fg: TEAL },
  { fg: MUTED },
  { fg: VIOLET },
  { fg: RED },
]
/** Each kind's name in the details, by its number. */
const BAR_NAMES = ["other", "reading prompt", "writing", "tools", "waiting on you", "re-reading"]
const SPARK = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]
const BUSY = [" ", "▂", "▄", "▆", "█"]
const TONES: Record<string, Color> = {
  text: TEXT,
  muted: MUTED,
  green: GREEN,
  blue: BLUE,
  teal: TEAL,
  violet: VIOLET,
  red: RED,
  amber: AMBER,
}

/** A row the mouse can point at: a session's, or a lane under them ("gpu", "you", "agents"). */
interface Block {
  lane: number
  lanes: string
  top: number
}

/** One line of the details list. */
interface DetailLine {
  /** "heading", "row", "meter", "spark", "gauge" or "blank". */
  shape: string
  left: string
  right: string
  color: Color
  share: number
  values: number[]
}

/** The page's state: the window, the selection, the pointer, and what was worked out last. */
const time = {
  window: 1,
  /** The picked lane's id, "" for the busiest. */
  selected: "",
  /** The first session row shown, when they don't all fit. */
  scroll: 0,
  hover: { x: -1, y: -1 },
  /** What the cached lanes were worked out for. */
  key: "",
  sampledAt: 0,
  from: 0,
  to: 0,
  columns: 0,
  /** The sessions that did something, in the order drawn, and every session, idle ones too. */
  lanes: [] as Lane[],
  every: [] as Lane[],
  /** Each drawn lane's kind per column, and where its tool labels go. */
  cells: [] as number[][],
  labels: [] as { column: number; text: string }[][],
  sentences: [] as string[],
  /** The lanes under the sessions, a value per column: the GPU's %, your messages, sessions working. */
  gpu: [] as number[],
  you: [] as number[],
  busy: [] as number[],
  /** The all-sessions summary in parts, the compactions' headline, and what stands out. */
  all: [] as string[],
  headline: "",
  quiet: "",
  insights: [] as string[],
  /** Where the ribbons were drawn this frame, for the mouse. */
  ribbon: { x: 0, y: 0, columns: 0, rows: 0 },
  inner: { x: 0, y: 0, columns: 0, rows: 0 },
  blocks: [] as Block[],
  readoutKey: "",
  readout: "",
  /** The details list, worked out with the lanes, where it was drawn, and how far it's scrolled. */
  detailsKey: "",
  details: [] as DetailLine[],
  detailRect: { x: 0, y: 0, columns: 0, rows: 0 },
  detailScroll: 0,
}

function windowMs(at = now()) {
  const length = WINDOWS[time.window] ?? 60
  if (length) {
    return length * 60_000
  }
  const date = localTime(at)
  return Math.max(15 * 60_000, at - dayStart(date.year, date.month, date.day))
}

function clock(ms: number, seconds = false) {
  const date = localTime(ms)
  return `${pad(date.hours)}:${pad(date.minutes)}${seconds ? `:${pad(date.seconds)}` : ""}`
}

/** The label column's width: the session's name and what it's doing now, before its ribbon. */
function labelWidth(columns: number) {
  return columns >= 150 ? 44 : columns >= 100 ? 36 : 26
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
  const gpu = minutes.gpu.length + minutes.start
  return `${time.window} ${columns} ${Math.floor(at / 1000)} ${works.size} ${turns} ${sampled.size} ${spans} ${transcriptsRead.count} ${gpu}`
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
      cells[column] = STOP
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
    const seconds = Math.round((tool.to - tool.from) / 1000)
    const label = ` ${tool.label} ${seconds < 100 ? `${seconds}s` : `${Math.round(seconds / 60)}m`} `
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

/** The agents' working time alone: waits on the person and idling between steps left out, so quiet sessions don't drown the work. */
function working(totals: number[]) {
  return totals.map((value, kind) => (kind === WAITING || kind === IDLE ? 0 : value))
}

/** A lane's name without its agent, kept short: "claude · tui" is "tui". */
function shortName(lane: Lane, width = 18) {
  return truncate(lane.name.replace(/^(claude|omp) · /, ""), width)
}

/**
 * The sessions that did nothing but wait or idle, as one line: "2 Claude sessions waited on you all
 * hour · longest tui 3h · 6 idle". Only a session still blocked on you waited on you; the rest are
 * idle: finished, or waiting on someone else.
 */
function quietLine(quiet: Lane[]) {
  if (!quiet.length) {
    return ""
  }
  const agents = new Set(quiet.map((lane) => lane.agent))
  const agent = agents.size === 1 ? (agents.has("claude") ? "Claude " : "omp ") : ""
  const nounOf = (count: number) => `${count} ${agent}session${count === 1 ? "" : "s"}`
  const waits = waitsOf(quiet)
  if (!waits.longest) {
    return `${nounOf(quiet.length)} sat idle ${WINDOW_ALL[time.window]}`
  }
  const waited = quiet.filter((lane) => lane.waitingSince)
  const idle = quiet.length - waited.length
  const whole = waited.every((lane) => lane.waitingSince <= time.from)
  const when = whole ? WINDOW_ALL[time.window] : `in the ${WINDOW_NAMES[time.window]}`
  const longest = took(time.to - waits.longest.waitingSince)
  const rest = idle ? ` · ${idle} idle` : ""
  return `${nounOf(waited.length)} waited on you ${when} · longest ${shortName(waits.longest)} ${longest}${rest}`
}

/** The lanes in the order drawn: omp's sessions and Claude's apart, the busier group first, each busiest first. */
function ordered(active: Lane[]) {
  const groups = new Map<string, Lane[]>()
  for (const lane of active) {
    groups.set(lane.agent, [...(groups.get(lane.agent) ?? []), lane])
  }
  return [...groups.values()]
    .map((list) => list.toSorted((a, b) => activeOf(b) - activeOf(a) || a.id.localeCompare(b.id)))
    .toSorted((a, b) => activeOf(b[0] ?? a[0]!) - activeOf(a[0] ?? b[0]!))
    .flat()
}

/** What stands out over the window, in plain words, each only when it's true. */
function insightsOf() {
  const out: string[] = []
  const noun = WINDOW_NOUN[time.window] ?? "hour"
  let waited = 0
  let longest: { lane: Lane; from: number; to: number } | undefined
  for (const lane of time.every) {
    waited += lane.totals[WAITING] ?? 0
    for (const one of lane.spans) {
      if (one.kind === WAITING && (!longest || one.to - one.from > longest.to - longest.from)) {
        longest = { lane, from: one.from, to: one.to }
      }
    }
  }
  if (waited >= 60_000 && longest) {
    out.push(
      `Your agents waited on you ${took(waited)} in total; the longest wait was ${shortName(longest.lane)}, ${took(longest.to - longest.from)} from ${clock(longest.from)}.`,
    )
  }
  const columns = time.busy.length
  const begun = Math.min(...time.every.map((lane) => lane.from))
  const bucket = (time.to - time.from) / Math.max(1, columns)
  let counted = 0
  let idle = 0
  for (let column = 0; column < columns; column++) {
    if (time.from + (column + 1) * bucket <= begun) {
      continue
    }
    counted++
    const waiting = time.cells.some((cells) => cells[column] === WAITING)
    if (!time.busy[column] && waiting) {
      idle++
    }
  }
  if (counted && idle / counted >= 0.1) {
    out.push(
      `No model was working ${Math.round((idle / counted) * 100)}% of the ${noun} while sessions waited on you.`,
    )
  }
  // The five minutes on the clock with the most sessions working at once.
  const five = 5 * 60_000
  let best = { start: 0, peak: 0, sum: 0 }
  let current = { start: -1, peak: 0, sum: 0 }
  for (let column = 0; column < columns; column++) {
    const at = time.from + column * bucket
    const start = Math.floor(at / five) * five
    if (start !== current.start) {
      current = { start, peak: 0, sum: 0 }
    }
    const busy = time.busy[column] ?? 0
    current.peak = Math.max(current.peak, busy)
    current.sum += busy
    if (current.peak > best.peak || (current.peak === best.peak && current.sum > best.sum)) {
      best = { ...current }
    }
  }
  if (best.peak >= 2 && time.window <= 2) {
    out.push(
      `Busiest 5 minutes: ${clock(best.start)}–${clock(best.start + five)}, ${best.peak} sessions working at once.`,
    )
  }
  const compacting = time.lanes
    .filter((lane) => lane.compactions > 0)
    .toSorted((a, b) => b.compactions - a.compactions)
  if (compacting.length) {
    const count = compacting.reduce((sum, lane) => sum + lane.compactions, 0)
    const tokens = compacting.reduce((sum, lane) => sum + lane.rereadTokens, 0)
    const top = compacting[0]
    const work = [...works.values()].find((one) => one.path === top?.path)
    const trigger = work ? triggerOf(work) : 0
    let every = ""
    if (work && trigger && work.compactions.length >= 2) {
      const gaps: number[] = []
      for (let at = 1; at < work.compactions.length; at++) {
        gaps.push((work.compactions[at]?.at ?? 0) - (work.compactions[at - 1]?.at ?? 0))
      }
      gaps.sort((a, b) => a - b)
      const gap = gaps[Math.floor(gaps.length / 2)] ?? 0
      every = `; at its trigger (~${short(trigger)}) ${top ? shortName(top) : "it"} compacts about every ${took(gap)}`
    }
    out.push(
      `${count} compaction${count === 1 ? "" : "s"} re-read ${short(tokens)} tokens${every}.`,
    )
  }
  const tools = new Map<string, { runs: number; ms: number }>()
  for (const lane of time.every) {
    for (const one of lane.tools) {
      const entry = tools.get(one.label) ?? { runs: 0, ms: 0 }
      entry.runs++
      entry.ms += Math.min(time.to, one.to) - Math.max(time.from, one.from)
      tools.set(one.label, entry)
    }
  }
  const list = [...tools].filter(([name]) => name)
  const most = list.toSorted((a, b) => b[1].runs - a[1].runs)[0]
  const held = list.toSorted((a, b) => b[1].ms - a[1].ms)[0]
  if (most && most[1].runs > 1) {
    const also =
      held && held[0] !== most[0] ? `; ${held[0]} held its session ${took(held[1].ms)}` : ""
    out.push(`${most[0]} ran ${most[1].runs} times for ${took(most[1].ms)}${also}.`)
  }
  return out.slice(0, 5)
}

/** Works the lanes out again when the window, the width, the second or the records change. */
function refresh(columns: number) {
  const at = now()
  if (at - time.sampledAt >= 1000 || at < time.sampledAt) {
    time.sampledAt = at
    if (claudeSessions.size || sampled.size) {
      sampleClaudeHistory(at)
      readTranscripts(at, at - windowMs(at))
    }
  }
  const key = signature(columns, at)
  if (key === time.key) {
    return
  }
  time.key = key
  time.readoutKey = ""
  time.detailsKey = ""
  time.to = at
  time.from = at - windowMs(at)
  time.columns = columns
  const every = lanesOf(time.from, time.to)
  // A session that only waited or idled gets no ribbon: they're folded into one line.
  time.every = every
  time.lanes = ordered(every.filter((lane) => activeOf(lane) > 0))
  time.quiet = quietLine(every.filter((lane) => activeOf(lane) <= 0))
  time.cells = time.lanes.map((lane) => cellsOf(lane, columns))
  const idle = every.filter((lane) => activeOf(lane) <= 0).map((lane) => cellsOf(lane, columns))
  time.labels = time.lanes.map((lane, index) => labelsOf(lane, time.cells[index] ?? []))
  time.sentences = time.lanes.map((lane) => sentenceOf(lane.totals, lane.rereadTokens))
  const bucket = (time.to - time.from) / Math.max(1, columns)
  time.gpu = []
  time.you = []
  time.busy = []
  for (let column = 0; column < columns; column++) {
    const start = time.from + column * bucket
    time.gpu.push(gpuBetween(start, start + bucket))
    time.you.push(0)
    let busy = 0
    for (const cells of time.cells) {
      const kind = cells[column]
      if (kind === WRITING || kind === READING || kind === REREADING) {
        busy++
      }
    }
    time.busy.push(busy)
  }
  for (const lane of every) {
    for (const ask of lane.asks) {
      const column = Math.floor((ask - time.from) / bucket)
      if (column >= 0 && column < columns) {
        time.you[column] = (time.you[column] ?? 0) + 1
      }
    }
  }
  const all = together(time.lanes)
  const waits = waitsOf(every)
  time.all = sentenceOf(working(all.totals), all.rereadTokens).split(" · ").filter(Boolean)
  if (waits.longest) {
    const count = `${waits.count} session${waits.count === 1 ? "" : "s"}`
    time.all.push(
      `waiting on you: ${count}`,
      `longest ${shortName(waits.longest)} · ${took(time.to - waits.longest.waitingSince)}`,
    )
  }
  time.headline = headlineOf()
  // The insights read the idle sessions' waits too.
  const drawn = time.cells
  time.cells = [...drawn, ...idle]
  time.insights = insightsOf()
  time.cells = drawn
}

function selectedIndex() {
  const at = time.lanes.findIndex((lane) => lane.id === time.selected)
  return at >= 0 ? at : 0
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

/** Parts joined by " · " into lines no wider than `width`, a part never cut. */
function wrapParts(parts: string[], width: number) {
  const lines: string[] = []
  let line = ""
  for (const part of parts) {
    const next = line ? `${line} · ${part}` : part
    if (line && next.length > width) {
      lines.push(line)
      line = part
    } else {
      line = next
    }
  }
  if (line) {
    lines.push(line)
  }
  return lines
}

/** A line with its re-reading clause in violet, the headline's colour. */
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

/** The clock along the ribbons: round times as far apart as reads well, and now at the right. */
function drawAxis(frame: Frame, rect: Rect, y: number) {
  const columns = rect.columns
  const span = (time.to - time.from) / 60_000
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240]
  const step = steps.find((one) => (one / span) * columns >= 9) ?? 240
  const stepMs = step * 60_000
  const bucket = (time.to - time.from) / Math.max(1, columns)
  const offset = localTime(0).hours * 3600_000 + localTime(0).minutes * 60_000
  let mark = Math.ceil((time.from + offset) / stepMs) * stepMs - offset
  let free = rect.x
  const nowAt = rect.x + columns - 3
  while (mark < time.to) {
    const x = rect.x + Math.floor((mark - time.from) / bucket)
    const label = clock(mark)
    if (x >= free && x + label.length < nowAt - 1) {
      text(frame, x, y, "╵", { fg: FAINT }, rect)
      text(frame, x + 1, y, label, { fg: MUTED }, rect)
      free = x + label.length + 3
    }
    mark += stepMs
  }
  text(frame, nowAt, y, "now", { fg: MUTED }, rect)
}

const LEGEND: [string, string, string, Color][] = [
  ["▒", "reading", "reading", BLUE],
  ["█", "writing (Claude: model)", "writing", GREEN],
  ["━", "tool", "tool", TEAL],
  ["░", "waiting on you", "waiting", MUTED],
  ["▓", "re-reading after compaction", "re-reading", VIOLET],
  ["×", "stopped", "stopped", RED],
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
  const head = `${clock(at, time.window === 0)}  ${lane.name}`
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

/** What a context lane shows at a column, in one line. */
function laneReadout(lanes: string, column: number) {
  const bucket = (time.to - time.from) / Math.max(1, time.columns)
  const head = clock(time.from + (column + 0.5) * bucket, time.window === 0)
  if (lanes === "gpu") {
    const value = time.gpu[column] ?? -1
    return value < 0 ? `${head}  GPU · not seen` : `${head}  GPU ${Math.round(value)}% busy`
  }
  if (lanes === "you") {
    const count = time.you[column] ?? 0
    return `${head}  ${count ? `${count} message${count === 1 ? "" : "s"} from you` : "no message from you"}`
  }
  const count = time.busy[column] ?? 0
  return `${head}  ${count} session${count === 1 ? "" : "s"} with the model working`
}

/** What a session is doing now, in one short word and its colour. */
function stateOf(lane: Lane) {
  const last = lane.spans[lane.spans.length - 1]
  const kind = last && last.to >= time.to - 1000 ? last.kind : IDLE
  if (kind === WAITING && lane.stops.some((stop) => stop >= (last?.from ?? 0) - 1000)) {
    const stopped: Color = RED
    return { word: "stopped", color: stopped }
  }
  const words = [
    "idle",
    "reading",
    lane.agent === "claude" ? "working" : "writing",
    "tool",
    "waiting",
    "re-read",
  ]
  const tool = kind === TOOL ? lane.raw.findLast((one) => one.kind === TOOL)?.label : ""
  return {
    word: truncate(tool || words[kind] || "idle", 8),
    color: kind === IDLE ? FAINT : (COLORS[kind] ?? MUTED),
  }
}

/** One session's row: the marker, its name, what it's doing now, and its ribbon. */
function drawLane(frame: Frame, inner: Rect, ribbon: Rect, index: number, y: number) {
  const lane = time.lanes[index]
  if (!lane) {
    return
  }
  const selected = index === selectedIndex()
  const nameWidth = ribbon.x - inner.x - 2 - 10
  text(frame, inner.x, y, selected ? "▸" : " ", { fg: TEAL, bold: true }, inner)
  text(
    frame,
    inner.x + 2,
    y,
    truncate(lane.name, nameWidth),
    { fg: selected ? TEXT : MUTED, bold: selected },
    inner,
  )
  const state = stateOf(lane)
  text(frame, inner.x + 2 + nameWidth + 1, y, state.word, { fg: state.color }, inner)
  const cells = time.cells[index] ?? []
  for (let column = 0; column < cells.length; column++) {
    const kind = cells[column] ?? BEFORE
    if (kind > IDLE) {
      text(frame, ribbon.x + column, y, GLYPHS[kind] ?? " ", STYLES[kind] ?? STYLES[0], ribbon)
    }
  }
  for (const label of time.labels[index] ?? []) {
    text(frame, ribbon.x + label.column, y, label.text, { fg: TEXT }, ribbon)
  }
}

/** The lanes under the sessions, on the same clock: the GPU, your messages, sessions working. */
function drawContext(frame: Frame, inner: Rect, ribbon: Rect, y: number) {
  const seen = time.gpu.filter((value) => value >= 0)
  const average = seen.length ? seen.reduce((sum, value) => sum + value, 0) / seen.length : -1
  const messages = time.you.reduce((sum, value) => sum + value, 0)
  const peak = Math.max(0, ...time.busy)
  const label = (row: number, name: string, value: string) => {
    text(frame, inner.x + 2, y + row, name, { fg: MUTED }, inner)
    text(frame, ribbon.x - 2 - value.length, y + row, value, { fg: FAINT }, inner)
  }
  label(0, "GPU", average >= 0 ? `avg ${Math.round(average)}%` : "not seen yet")
  label(1, "you", `${messages} message${messages === 1 ? "" : "s"}`)
  label(2, "agents", `peak ${peak}`)
  for (let column = 0; column < time.columns; column++) {
    const gpu = time.gpu[column] ?? -1
    if (gpu >= 0) {
      const level = Math.max(1, Math.min(8, Math.ceil((gpu / 100) * 8)))
      text(frame, ribbon.x + column, y, SPARK[level] ?? " ", { fg: heat(gpu / 100) }, ribbon)
    }
    const you = time.you[column] ?? 0
    if (you) {
      text(
        frame,
        ribbon.x + column,
        y + 1,
        you === 1 ? "▾" : you > 9 ? "+" : String(you),
        { fg: TEXT },
        ribbon,
      )
    }
    const busy = time.busy[column] ?? 0
    if (busy) {
      text(frame, ribbon.x + column, y + 2, BUSY[Math.min(4, busy)] ?? "█", { fg: GREEN }, ribbon)
    }
  }
  time.blocks.push(
    { lane: -1, lanes: "gpu", top: y },
    { lane: -1, lanes: "you", top: y + 1 },
    { lane: -1, lanes: "agents", top: y + 2 },
  )
}

/** All the sessions' working time as one bar, each kind named inside its part when it fits. */
function drawBar(frame: Frame, inner: Rect, y: number) {
  const totals = working(together(time.lanes).totals)
  const shares = percents(totals)
  const sum = totals.reduce((total, value) => total + value, 0)
  if (!sum) {
    return
  }
  let spent = 0
  for (const kind of [WRITING, READING, TOOL, REREADING, IDLE]) {
    const ms = totals[kind] ?? 0
    const x = inner.x + Math.round((spent / sum) * inner.columns)
    spent += ms
    const width = inner.x + Math.round((spent / sum) * inner.columns) - x
    if (width <= 0) {
      continue
    }
    const label = ` ${BAR_NAMES[kind]} ${shares[kind]}% · ${took(ms)}`
    const brief = ` ${BAR_NAMES[kind]} ${shares[kind]}%`
    const shown = label.length < width ? label : brief.length < width ? brief : ""
    const bg = kind === IDLE ? TRACK : (COLORS[kind] ?? TRACK)
    text(frame, x, y, shown.padEnd(width), { fg: kind === IDLE ? MUTED : INK, bg }, inner)
  }
}

/** The ribbons panel: the summary, the sessions, the lanes under them, the clock, the bar and what stands out. */
function drawRibbons(frame: Frame, rect: Rect) {
  const title =
    time.window === 1
      ? "Where the hour went"
      : time.window === 4
        ? "Where today went"
        : "Where the time went"
  const inner = panel(frame, rect, `${title} · ${WINDOW_NAMES[time.window]}`, TEAL)
  time.blocks.length = 0
  time.inner = inner
  if (inner.rows < 4 || inner.columns < 30) {
    return
  }
  const lw = labelWidth(inner.columns)
  const ribbon: Rect = {
    x: inner.x + lw,
    y: inner.y,
    columns: inner.columns - lw,
    rows: inner.rows,
  }
  time.ribbon = ribbon
  refresh(ribbon.columns)
  const bottom = inner.y + inner.rows
  let y = inner.y
  // The summary never cut: it wraps at its parts, under "All sessions".
  const lines = wrapParts(time.all, inner.columns - 15)
  lines.forEach((line, index) => {
    if (!index) {
      text(frame, inner.x, y, "All sessions", { fg: TEXT, bold: true }, inner)
    }
    drawSentence(frame, inner.x + 15, y++, line, inner, true)
  })
  if (time.headline && inner.rows >= 14) {
    for (const line of wrapText(time.headline, inner.columns)) {
      text(frame, inner.x, y++, line, { fg: VIOLET }, inner)
    }
  }
  y += 1
  // The session rows share what's left after the lanes under them, the clock and the key.
  const context = inner.rows >= 18 ? 4 : 0
  const quiet = time.quiet ? 1 : 0
  const room = Math.max(1, bottom - y - context - 2 - quiet)
  const groups = time.lanes.filter(
    (lane, index) => index > 0 && lane.agent !== time.lanes[index - 1]?.agent,
  ).length
  const wanted = time.lanes.length + groups
  const scrolling = wanted > room
  const shown = scrolling ? Math.max(1, room - 1) : wanted
  const chosen = selectedIndex()
  time.scroll = Math.max(0, Math.min(time.scroll, chosen, time.lanes.length - 1))
  if (chosen >= time.scroll + shown) {
    time.scroll = chosen - shown + 1
  }
  let used = 0
  let index = scrolling ? time.scroll : 0
  for (; index < time.lanes.length && used < shown; index++) {
    const lane = time.lanes[index]
    if (
      index > (scrolling ? time.scroll : 0) &&
      lane &&
      lane.agent !== time.lanes[index - 1]?.agent
    ) {
      // A thin row between groups.
      y++
      used++
      if (used >= shown) {
        break
      }
    }
    drawLane(frame, inner, ribbon, index, y)
    time.blocks.push({ lane: index, lanes: "", top: y })
    y++
    used++
  }
  const below = time.lanes.length - index
  if (scrolling) {
    const more = `${time.scroll ? `↑ ${time.scroll} ` : ""}${below > 0 ? `↓ ${below} more` : ""}`
    text(frame, inner.x + 2, y++, more, { fg: FAINT }, inner)
  }
  if (time.quiet) {
    text(frame, inner.x + 2, y++, truncate(time.quiet, inner.columns - 2), { fg: MUTED }, inner)
  }
  if (context) {
    drawContext(frame, inner, ribbon, y + 1)
    y += context
  }
  drawAxis(frame, ribbon, y)
  const hovered = time.blocks.find((block) => block.top === time.hover.y)
  const column = time.hover.x - ribbon.x
  if (hovered && time.hover.x >= inner.x) {
    const key = `${time.key} ${hovered.lane} ${hovered.lanes} ${column}`
    if (key !== time.readoutKey) {
      const lane = time.lanes[hovered.lane]
      time.readout = hovered.lanes
        ? column >= 0
          ? laneReadout(hovered.lanes, column)
          : ""
        : lane
          ? column >= 0
            ? readoutOf(lane, hovered.lane, column)
            : `${lane.name} · ${time.sentences[hovered.lane] ?? ""}`
          : ""
      time.readoutKey = key
    }
  }
  if (hovered && time.readout) {
    text(frame, inner.x, y + 1, truncate(time.readout, inner.columns), { fg: TEXT }, inner)
  } else {
    drawLegend(frame, ribbon, y + 1)
  }
  y += 3
  if (y + 1 < bottom && time.lanes.length) {
    drawBar(frame, inner, y)
    y += 2
  }
  for (const insight of time.insights) {
    const wrapped = wrapText(insight, inner.columns - 2)
    if (y + wrapped.length > bottom) {
      break
    }
    for (const [at, line] of wrapped.entries()) {
      text(frame, inner.x, y, at ? " " : "·", { fg: FAINT }, inner)
      text(frame, inner.x + 2, y++, line, { fg: MUTED }, inner)
    }
  }
}

function detailLine(shape: string, left: string, right = "", color: Color = TEXT, share = 0) {
  const one: DetailLine = { shape, left, right, color, share, values: [] }
  return one
}

/** The picked session's details as a list: its time by kind, tools, waits, and for omp, all it records. */
function detailLines(lane: Lane) {
  const lines: DetailLine[] = []
  const span = lane.to - lane.from
  lines.push(
    detailLine(
      "row",
      `${clock(lane.from)}–now · ${took(span)}`,
      lane.model ? truncate(lane.model, 28) : "",
      MUTED,
    ),
  )
  lines.push(detailLine("blank", ""))
  const shares = percents(lane.totals)
  const kinds =
    lane.agent === "claude"
      ? [WRITING, TOOL, WAITING, IDLE]
      : [WRITING, READING, TOOL, WAITING, REREADING, IDLE]
  for (const kind of kinds) {
    const ms = lane.totals[kind] ?? 0
    const name = lane.agent === "claude" && kind === WRITING ? "model" : (BAR_NAMES[kind] ?? "")
    const color = kind === IDLE ? MUTED : (COLORS[kind] ?? MUTED)
    lines.push(
      detailLine(
        "meter",
        name,
        `${took(ms).padStart(7)} ${String(shares[kind] ?? 0).padStart(3)}%`,
        color,
        span ? ms / span : 0,
      ),
    )
  }
  const section = (title: string) => {
    lines.push(detailLine("blank", ""), detailLine("heading", title, "", FAINT))
  }
  const tools = topTools(lane, 5)
  if (tools.length) {
    section("TOP TOOLS")
    for (const tool of tools) {
      lines.push(
        detailLine(
          "row",
          `${tool.name}${tool.runs > 1 ? ` ×${tool.runs}` : ""}`,
          took(tool.ms),
          TEAL,
        ),
      )
    }
  }
  const waits = longestWaits(lane, 3)
  if (waits.length) {
    section("LONGEST WAITS ON YOU")
    for (const wait of waits) {
      const still = wait.to >= time.to - 1000 ? " · still waiting" : ""
      lines.push(detailLine("row", `from ${clock(wait.from)}${still}`, took(wait.to - wait.from)))
    }
  }
  const work =
    lane.agent === "omp" ? [...works.values()].find((one) => one.path === lane.path) : undefined
  if (!work) {
    return lines
  }
  section("COMPACTIONS")
  lines.push(
    detailLine(
      "row",
      lane.compactions
        ? `${lane.compactions} · re-read ${short(lane.rereadTokens)} tokens`
        : "none in this window",
      lane.rereadMs ? took(lane.rereadMs) : "",
      lane.compactions ? VIOLET : MUTED,
    ),
  )
  lines.push(detailLine("row", `${short(lane.written)} tokens written`, "", GREEN))
  const waited = lane.spans.filter((one) => one.kind === WAITING)
  const sections: DetailSection[] = detailsOf(work, lane.from, lane.to, waited, clock)
  for (const one of sections) {
    section(one.title)
    for (const row of one.rows) {
      const entry = detailLine(
        row.shape,
        row.left,
        row.right,
        TONES[row.tone] ?? TEXT,
        row.values[0] ?? 0,
      )
      entry.values = row.values
      lines.push(entry)
    }
  }
  return lines
}

/** One line of the details at `y`, `width` wide. */
function drawDetailLine(frame: Frame, rect: Rect, y: number, one: DetailLine) {
  const right = rect.x + rect.columns
  if (one.shape === "heading") {
    text(frame, rect.x, y, one.left, { fg: FAINT, bold: true }, rect)
  } else if (one.shape === "meter" || one.shape === "gauge") {
    const nameWidth = one.shape === "meter" ? 16 : Math.max(5, one.left.length + 1)
    const valueWidth = Math.max(13, one.right.length + 1)
    text(frame, rect.x, y, one.left, { fg: MUTED }, rect)
    drawMeter(
      frame,
      {
        x: rect.x + nameWidth,
        y,
        columns: Math.max(0, rect.columns - nameWidth - valueWidth),
        rows: 1,
      },
      one.share,
      {
        style: { fg: one.color },
        track: { fg: TRACK },
      },
    )
    text(
      frame,
      right - one.right.length,
      y,
      one.right,
      { fg: one.color, bold: one.shape === "meter" },
      rect,
    )
  } else if (one.shape === "spark") {
    drawSparkline(
      frame,
      { x: rect.x, y, columns: Math.min(rect.columns, one.values.length * 2), rows: 1 },
      one.values,
      {
        min: 0,
        style: { fg: one.color },
      },
    )
  } else if (one.shape === "row") {
    text(
      frame,
      rect.x,
      y,
      truncate(one.left, rect.columns - one.right.length - 1),
      { fg: one.color },
      rect,
    )
    text(frame, right - one.right.length, y, one.right, { fg: MUTED }, rect)
  }
}

/** The picked session's details, scrolled, in one column or, wide, two. */
function drawDetails(frame: Frame, rect: Rect) {
  const lane = time.lanes[selectedIndex()]
  const inner = panel(
    frame,
    rect,
    lane ? truncate(lane.name, Math.max(4, rect.columns - 6)) : "Session",
    TEAL,
  )
  time.detailRect = inner
  if (!lane || inner.rows < 2) {
    return
  }
  const two = inner.columns >= 96
  const columnWidth = two ? Math.floor((inner.columns - 4) / 2) : inner.columns
  const capacity = inner.rows * (two ? 2 : 1)
  const key = `${time.key} ${lane.id} ${inner.columns} ${capacity} ${baseline.rates.size}`
  if (key !== time.detailsKey) {
    if (!time.detailsKey.includes(` ${lane.id} `)) {
      time.detailScroll = 0
    }
    time.detailsKey = key
    const all = detailLines(lane)
    // Short of room, the sections close up: the space between them goes first.
    time.details =
      all.length > capacity ? all.filter((one, at) => one.shape !== "blank" || at < 2) : all
  }
  const overflow = time.details.length > capacity
  const room = overflow ? capacity - 1 : capacity
  time.detailScroll = Math.max(0, Math.min(time.detailScroll, time.details.length - room))
  for (let at = 0; at < room; at++) {
    const one = time.details[time.detailScroll + at]
    if (!one) {
      break
    }
    const second = two && at >= inner.rows
    const column: Rect = {
      x: second ? inner.x + columnWidth + 4 : inner.x,
      y: inner.y,
      columns: columnWidth,
      rows: inner.rows,
    }
    drawDetailLine(frame, column, inner.y + (second ? at - inner.rows : at), one)
  }
  if (overflow) {
    const left = time.details.length - time.detailScroll - room
    const more = `${time.detailScroll ? "↑ " : ""}${left > 0 ? `↓ ${left} more · PgDn` : ""}`
    text(
      frame,
      inner.x + inner.columns - more.length,
      inner.y + inner.rows - 1,
      more,
      { fg: FAINT },
      inner,
    )
  }
}

function drawEmpty(frame: Frame, body: Rect) {
  const inner = panel(frame, body, `Where the time went · ${WINDOW_NAMES[time.window]}`, TEAL)
  time.blocks.length = 0
  time.inner = inner
  const message =
    "No agent has worked in this window. When one does, each session gets a ribbon here."
  const lines =
    inner.columns >= message.length
      ? [message]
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
  const side = beside ? SIDE : 0
  // Worked out against the ribbons' width before anything is drawn, to know if there are any.
  const inner = (beside ? body.columns - side - 1 : body.columns) - 2
  refresh(Math.max(1, inner - labelWidth(inner)))
  time.detailRect = { x: 0, y: 0, columns: 0, rows: 0 }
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
  const summary = wrapParts(time.all, inner - 15).length + (time.headline ? 2 : 0)
  const groups = new Set(time.lanes.map((lane) => lane.agent)).size - 1
  const wanted =
    2 +
    summary +
    1 +
    time.lanes.length +
    groups +
    (time.quiet ? 1 : 0) +
    4 +
    3 +
    2 +
    time.insights.length +
    1
  if (body.rows - wanted >= 8) {
    const [ribbons, details] = split(body, "rows", [wanted, -1])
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

/** Goes to where the picked session lives: omp's replies on page 1, Claude Code's card on page 5. */
function open() {
  const lane = time.lanes[selectedIndex()]
  if (!lane) {
    return false
  }
  if (lane.agent === "omp") {
    const model = [...models.values()].find((one) =>
      worksOf(one).some((work) => work.path === lane.path),
    )
    if (model) {
      pick.id = model.id
      pick.manual = true
    }
    ui.view = "work"
    ui.focus = "timeline"
    return true
  }
  agentsView.filter = "all"
  agentsView.selected = `claude:${lane.pid}`
  agentsView.dirty = true
  ui.view = "agents"
  return true
}

function scrollDetails(step: number) {
  time.detailScroll = Math.max(0, time.detailScroll + step)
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
  if (matchesShortcut(key, "enter")) {
    return open()
  }
  if (matchesShortcut(key, "pagedown")) {
    return scrollDetails(Math.max(1, time.detailRect.rows - 2))
  }
  if (matchesShortcut(key, "pageup")) {
    return scrollDetails(-Math.max(1, time.detailRect.rows - 2))
  }
  return false
}

function inside(rect: Rect, x: number, y: number) {
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows
}

function point(x: number, y: number, action: string) {
  const details = inside(time.detailRect, x, y)
  if (action === "scroll-up" || action === "scroll-down") {
    if (details) {
      return scrollDetails(action === "scroll-up" ? -3 : 3)
    }
    zoom(action === "scroll-up" ? -1 : 1)
    return true
  }
  const block = time.blocks.find((one) => one.top === y)
  const over = Boolean(block) && inside(time.inner, x, y)
  if (action === "move") {
    const was = time.hover.y >= 0
    time.hover.x = over ? x : -1
    time.hover.y = over ? y : -1
    return over || was
  }
  if (action === "press" && block && over && block.lane >= 0) {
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
    ["⏎", "open"],
    ["+ -", `zoom ${WINDOW_SHORT[time.window]}`],
  ],
  help: [
    ["↑↓", "pick a session"],
    ["⏎", "open it: omp on 1, Claude on 5"],
    ["+ -", "window: 15m, 1h, 4h, 8h, today"],
    ["PgUp PgDn", "scroll the details"],
    ["click", "pick a session"],
    ["hover", "what happened then"],
    ["wheel", "zoom, or scroll the details"],
  ],
}

export { time, timePage, wrapParts }
