import {
  drawSparkline,
  type Frame,
  type Rect,
  type SparklineOptions,
  type StyleInput,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { compactDuration, short, tokens } from "../core/format.ts"
import { AMBER, FAINT, GREEN, hexColor, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { type LocalModel, models } from "../sources/models/model.ts"
import { gpuOf, openOf, statusOf } from "../sources/models/status.ts"
import { callerCount, whoOf } from "../sources/tracing/activity.ts"
import { turnRate, workOf } from "../sources/tracing/turns.ts"
import { lastMeasured } from "./turns.ts"

// Now generating: the busiest model, who it's working for and how fast, like a player's now
// playing. What it says is worked out twice a second; drawing it only reads that.

// A three-row font for the speed: digits and a point.
const DIGITS = [
  ["█▀█", "█ █", "▀▀▀"],
  ["▀█ ", " █ ", "▀▀▀"],
  ["▀▀█", "█▀▀", "▀▀▀"],
  ["▀▀█", " ▀█", "▀▀▀"],
  ["█ █", "▀▀█", "  ▀"],
  ["█▀▀", "▀▀█", "▀▀▀"],
  ["█▀▀", "█▀█", "▀▀▀"],
  ["▀▀█", "  █", "  ▀"],
  ["█▀█", "█▀█", "▀▀▀"],
  ["█▀█", "▀▀█", "▀▀▀"],
]
const POINT = [" ", " ", "▀"]

const BIG: StyleInput = { fg: GREEN, bold: true }
const NAME: StyleInput = { fg: TEXT, bold: true }
const DIM: StyleInput = { fg: MUTED }
const QUIET: StyleInput = { fg: FAINT }
const TRACK: StyleInput = { fg: "#262626" }
const SPARK: SparklineOptions = { min: 0, style: { fg: GREEN } }
const CALM: SparklineOptions = { min: 0, style: { fg: FAINT } }
const READ: StyleInput = { fg: AMBER, bold: true }
// The bar's fill and its label: the GPU share while busy, the prompt read, or the context filled.
const BARS: Record<string, [StyleInput, StyleInput]> = {
  busy: [{ fg: GREEN }, { fg: GREEN, bold: true }],
  reading: [{ fg: AMBER }, { fg: AMBER, bold: true }],
  generating: [{ fg: TEAL }, { fg: TEAL, bold: true }],
}
const TITLES: Record<string, [string, string]> = {
  generating: ["NOW GENERATING", "GENERATING"],
  reading: ["NOW READING", "READING"],
  busy: ["NOW BUSY", "BUSY"],
  idle: ["NOTHING GENERATING", "IDLE"],
  none: ["NOTHING GENERATING", "IDLE"],
}
const pulsing: StyleInput = { fg: GREEN, bold: true }
const area = { x: 0, y: 0, columns: 0, rows: 0 }
const budget = { used: 0, room: 0 }

const card = {
  at: Number.NEGATIVE_INFINITY,
  kind: "none" as "generating" | "reading" | "busy" | "idle" | "none",
  model: null as LocalModel | null,
  name: "",
  more: "",
  who: "",
  others: "",
  speed: "",
  /** The bar under the speed: context filled while it writes, the prompt read while it reads. */
  used: "",
  room: "",
  share: -1,
  line: "",
  last: "",
}

/** Which rows the card shows, from what fits; drawGenerating fills them in this order. */
const rows = { header: false, who: false, big: false, spark: 0, bar: false, last: false }

function active(model: LocalModel) {
  const [status] = statusOf(model)
  return status === "generating" ? 3 : status === "reading prompt" ? 2 : status === "busy" ? 1 : 0
}

function rank(model: LocalModel) {
  return active(model) * 1e6 + (model.locked ? gpuOf(model) * 100 : model.rate)
}

/** Who a model works for, as the recent runs say it, and how many others it's talking to. */
function topClient(model: LocalModel) {
  const others = callerCount(model) - 1
  card.others = others > 0 ? ` & ${others} other${others > 1 ? "s" : ""}` : ""
  return whoOf(model)
}

function refresh() {
  let top: LocalModel | null = null
  let busy = 0
  let latest: LocalModel | null = null
  for (const model of models.values()) {
    if (active(model)) {
      busy++
      if (!top || rank(model) > rank(top)) {
        top = model
      }
    }
    if (model.activeAt && (!latest || model.activeAt > latest.activeAt)) {
      latest = model
    }
  }
  card.more = busy > 1 ? `+${busy - 1} more` : ""
  card.used = ""
  card.room = ""
  card.share = -1
  card.line = ""
  card.last = ""
  card.who = ""
  card.others = ""
  card.speed = ""
  if (!top) {
    card.kind = models.size ? "idle" : "none"
    card.model = latest
    card.name = latest?.name ?? ""
    card.line = models.size
      ? `${models.size} model${models.size > 1 ? "s" : ""} loaded, all quiet`
      : "no models loaded"
    if (latest) {
      card.last = `${latest.lastRate.toFixed(1)} tok/s, ${compactDuration(Math.max(0, (now() - latest.activeAt) / 1000))} ago`
    }
    return
  }
  const [status] = statusOf(top)
  card.model = top
  card.name = top.name
  card.who = topClient(top)
  if (top.locked) {
    const open = openOf(top)
    card.kind = "busy"
    card.line = `busy · ${open} connection${open === 1 ? "" : "s"} · speed hidden`
    card.share = gpuOf(top)
    card.used = "GPU"
    card.room = `${(card.share * 100).toFixed(0)}%`
    return
  }
  card.kind = status === "reading prompt" ? "reading" : "generating"
  card.speed = top.rate > 0 ? top.rate.toFixed(1) : ""
  if (!card.speed && card.kind === "generating") {
    const work = workOf(top)
    const reply = work ? lastMeasured(work) : undefined
    const measured = reply ? turnRate(reply) : 0
    const usual = measured
      ? `last reply ${measured.toFixed(1)} tok/s`
      : top.lastRate > 0
        ? `usually ${top.lastRate.toFixed(1)} tok/s`
        : "speed not reported"
    card.line = top.status ? `${top.status} · ${usual}` : usual
  }
  // The deepest conversation it's writing, or else reading.
  let deepest: LocalModel["slots"][number] | null = null
  for (const slot of top.slots) {
    if (slot.busy && slot.decoded > 0 === (card.kind === "generating")) {
      if (!deepest || slot.prompt + slot.decoded > deepest.prompt + deepest.decoded) {
        deepest = slot
      }
    }
  }
  if (!deepest) {
    return
  }
  if (card.kind === "reading") {
    const read = (deepest.cached + deepest.processed) / Math.max(1, deepest.prompt)
    card.line = `${short(deepest.prompt)}-token prompt · ${(Math.min(1, read) * 100).toFixed(0)}% read`
    card.share = Math.min(1, read)
    card.used = short(deepest.cached + deepest.processed)
    card.room = short(deepest.prompt)
    return
  }
  const ctx = deepest.ctx || top.ctx
  if (ctx) {
    const used = deepest.prompt + deepest.decoded
    card.share = Math.min(1, used / ctx)
    card.used = short(used)
    card.room = `${tokens(ctx)} ctx`
  }
}

function place(x: number, y: number, columns: number, height: number) {
  area.x = x
  area.y = y
  area.columns = columns
  area.rows = height
  return area
}

function bigWidth(speed: string) {
  let width = 0
  for (let at = 0; at < speed.length; at++) {
    width += speed[at] === "." ? 2 : 4
  }
  return Math.max(0, width - 1)
}

/** Works out what the card says, at most twice a second, then how many rows it takes. */
function planGenerating(time: number, columns: number, room: number) {
  if (time <= card.at || time - card.at >= 500) {
    card.at = time
    refresh()
  }
  rows.header = false
  rows.who = false
  rows.big = false
  rows.spark = 0
  rows.bar = false
  rows.last = false
  if (room < 2 || columns < 8) {
    return 0
  }
  // The name and the speed, or the line that stands for it, come first; then what fits.
  budget.used = 2
  budget.room = room
  rows.header = add(1)
  const history = card.model ? card.model.history.length > 1 : false
  if (card.kind === "idle" || card.kind === "none") {
    rows.last = card.last !== "" && add(2)
    rows.spark = history && card.kind === "idle" && add(2) ? 2 : 0
    return budget.used
  }
  rows.who = card.who !== "" && add(1)
  rows.bar = card.share >= 0 && add(1)
  if (card.kind === "generating" && history && add(1)) {
    rows.spark = 1
  }
  const big = card.speed !== "" && columns >= bigWidth(card.speed) + 7
  rows.big = big && add(2)
  for (let more = 0; more < 2 && rows.spark && add(1); more++) {
    rows.spark++
  }
  return budget.used
}

function add(cost: number) {
  if (budget.used + cost > budget.room) {
    return false
  }
  budget.used += cost
  return true
}

function drawBar(frame: Frame, rect: Rect, y: number) {
  const left = card.used
  const right = card.room
  const width = rect.columns - left.length - right.length - 2
  const [fill, label] = BARS[card.kind] ?? [DIM, DIM]
  if (width < 4) {
    const x = text(frame, rect.x, y, left, label, rect)
    text(frame, x, y, ` / ${right}`, DIM, rect)
    return
  }
  const x = text(frame, rect.x, y, left, label, rect) + 1
  const head = Math.min(width - 1, Math.round(card.share * (width - 1)))
  for (let at = 0; at < width; at++) {
    text(
      frame,
      x + at,
      y,
      at < head ? "━" : at === head ? "●" : "─",
      at <= head ? fill : TRACK,
      rect,
    )
  }
  text(frame, x + width + 1, y, right, DIM, rect)
}

function drawBig(frame: Frame, x: number, y: number, rect: Rect) {
  let at = x
  for (let index = 0; index < card.speed.length; index++) {
    const char = card.speed[index]
    const glyph = char === "." ? POINT : DIGITS[Number(char)]
    if (!glyph) {
      continue
    }
    for (let row = 0; row < 3; row++) {
      text(frame, at, y + row, glyph[row] ?? "", BIG, rect)
    }
    at += char === "." ? 2 : 4
  }
  text(frame, at, y + 2, "tok/s", DIM, rect)
}

/** Draws the card planned by the last planGenerating into the top of `rect`. */
function drawGenerating(frame: Frame, rect: Rect) {
  const bottom = rect.y + rect.rows
  let y = rect.y
  const live = card.kind !== "idle" && card.kind !== "none"
  if (rows.header) {
    const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
    pulsing.fg =
      card.kind === "reading" ? AMBER : live ? hexColor(pulse * 0.4, 0.5 + pulse * 0.5, 0.4) : FAINT
    const x = text(frame, rect.x, y, live ? "▶ " : "◦ ", pulsing, rect)
    const fits = rect.columns - 2 - (card.more ? card.more.length + 1 : 0)
    const [title, brief] = TITLES[card.kind] ?? ["", ""]
    text(frame, x, y, title.length <= fits ? title : brief, live ? NAME : DIM, rect)
    if (card.more) {
      text(frame, rect.x + rect.columns - card.more.length, y, card.more, DIM, rect)
    }
    y++
  }
  if (!live) {
    text(frame, rect.x, y++, card.line, DIM, rect)
    if (rows.last && y + 1 < bottom) {
      const x = text(frame, rect.x, y, "last ", QUIET, rect)
      text(frame, x, y++, truncate(card.name, rect.x + rect.columns - x), NAME, rect)
      text(frame, rect.x, y++, card.last, DIM, rect)
    }
    if (rows.spark && card.model && y + rows.spark <= bottom) {
      drawSparkline(frame, place(rect.x, y, rect.columns, rows.spark), card.model.history, CALM)
    }
    return
  }
  text(frame, rect.x, y++, truncate(card.name, rect.columns), NAME, rect)
  if (rows.who) {
    const x = text(frame, rect.x, y, "for ", QUIET, rect)
    const end = text(frame, x, y, truncate(card.who, rect.x + rect.columns - x), DIM, rect)
    if (end + card.others.length <= rect.x + rect.columns) {
      text(frame, end, y, card.others, QUIET, rect)
    }
    y++
  }
  if (rows.big) {
    drawBig(frame, rect.x, y, rect)
    y += 3
  } else if (card.speed) {
    const x = text(frame, rect.x, y, card.speed, BIG, rect)
    text(frame, x + 1, y, "tok/s", DIM, rect)
    y++
  } else {
    text(frame, rect.x, y++, card.line, card.kind === "reading" ? READ : DIM, rect)
  }
  if (rows.spark && card.model && y + rows.spark <= bottom) {
    drawSparkline(frame, place(rect.x, y, rect.columns, rows.spark), card.model.history, SPARK)
    y += rows.spark
  }
  if (rows.bar && y < bottom) {
    drawBar(frame, rect, y)
  }
}

export { DIGITS, drawGenerating, planGenerating, POINT }
