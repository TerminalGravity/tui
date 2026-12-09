import {
  type Color,
  drawSparkline,
  type Frame,
  type Rect,
  text,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { info, state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, MUTED, PINK, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { panel } from "./widgets.ts"

// The machine at a glance: the Machine rail beside the overview on wide screens, and the vitals
// strip, one or two dense lines, on narrow ones. Busy is not a warning here: only pressure,
// paging, heat and fans near their top turn amber or red.

const CORE_BARS = "▁▂▃▄▅▆▇█"
const GIB = 1024 ** 3
const NO_VALUES: number[] = []

// One line's parts, reused every frame. Parts are words or tiny sparklines, joined by a space,
// and grouped into items that are drawn whole or not at all.
const line = {
  count: 0,
  items: 0,
  texts: [] as string[],
  colors: [] as Color[],
  values: [] as number[][],
  lows: [] as number[],
  highs: [] as number[],
  widths: [] as number[],
  item: [] as number[],
}

function begin() {
  line.count = 0
  line.items = 0
}

function item() {
  line.items++
}

function put(value: string, color: Color, values: number[], width: number, low = 0, high = -1) {
  const at = line.count++
  line.texts[at] = value
  line.colors[at] = color
  line.values[at] = values
  line.lows[at] = low
  line.highs[at] = high
  line.widths[at] = width
  line.item[at] = line.items - 1
}

function word(value: string, color: Color) {
  put(value, color, NO_VALUES, widthOf(value))
}

function spark(values: number[], width: number, color: Color, low = 0, high = -1) {
  put("", color, values, width, low, high)
}

function itemWidth(first: number) {
  let width = 0
  let at = first
  while (at < line.count && line.item[at] === line.item[first]) {
    width += (at > first ? 1 : 0) + (line.widths[at] ?? 0)
    at++
  }
  return width
}

function drawPart(frame: Frame, at: number, x: number, y: number, room: number, clip: Rect) {
  const values = line.values[at] ?? NO_VALUES
  const color = line.colors[at] ?? TEXT
  if (values === NO_VALUES) {
    const value = line.texts[at] ?? ""
    const shown = (line.widths[at] ?? 0) > room ? truncate(value, room) : value
    return text(frame, x, y, shown, { fg: color }, clip)
  }
  const width = Math.min(room, line.widths[at] ?? 0)
  const high = line.highs[at] ?? -1
  drawSparkline(
    frame,
    { x, y, columns: width, rows: 1 },
    values,
    high < 0
      ? { min: line.lows[at] ?? 0, style: { fg: color } }
      : { min: line.lows[at] ?? 0, max: high, style: { fg: color } },
  )
  return x + width
}

// Draws the line's items left to right with `gap` between them, stopping at the first that
// doesn't fit whole. With `cut`, a first item too wide for the room is truncated instead.
function flush(frame: Frame, x: number, y: number, clip: Rect, gap: number, cut: boolean) {
  const end = clip.x + clip.columns
  let at = 0
  let first = true
  while (at < line.count) {
    const width = itemWidth(at)
    const start = first ? x : x + gap
    if (start + width > end && !(first && cut)) {
      return
    }
    let cursor = start
    const group = line.item[at]
    let head = true
    while (at < line.count && line.item[at] === group) {
      if (!head) {
        cursor++
      }
      if (cursor >= end) {
        return
      }
      cursor = drawPart(frame, at, cursor, y, end - cursor, clip)
      head = false
      at++
    }
    x = cursor
    first = false
  }
}

function coreStrip() {
  let out = ""
  for (const share of state.cores) {
    out += CORE_BARS[Math.max(0, Math.min(7, Math.round(share * 7)))] ?? "▁"
  }
  return out
}

function percent(share: number) {
  return `${Math.round(share * 100)}%`
}

function gb(value: number) {
  return Math.round(value / GIB)
}

/** A size with a one-letter unit and no space: `4G`, `1T`, `512M`. */
function size(value: number) {
  const units = "BKMGTP"
  let at = 0
  let n = value
  while (n >= 1024 && at < units.length - 1) {
    n /= 1024
    at++
  }
  return `${n >= 10 || at === 0 ? Math.round(n) : Number(n.toFixed(1))}${units[at] ?? ""}`
}

/** Bytes a second, short: `46K`, `1.2M`. */
function rate(value: number) {
  return value >= 1e9
    ? `${(value / 1e9).toFixed(1)}G`
    : value >= 1e6
      ? `${(value / 1e6).toFixed(1)}M`
      : value >= 1e3
        ? `${Math.round(value / 1e3)}K`
        : `${Math.round(value)}B`
}

function tempLevel(celsius: number) {
  return celsius >= 95 ? RED : celsius >= 85 ? AMBER : TEXT
}

function pressureName() {
  return state.pressure >= 4 ? "critical" : state.pressure >= 2 ? "warning" : "normal"
}

function pressureColor() {
  return state.pressure >= 4 ? RED : state.pressure >= 2 ? AMBER : TEXT
}

// macOS grows swap as it needs it, so what's in it is history; paging now is what hurts.
function swapColor() {
  return state.mem.swapping > 1024 ** 2 ? RED : state.mem.swapping > 0 ? AMBER : TEXT
}

function fanShare() {
  let top = 0
  for (const fan of state.fans) {
    top = Math.max(top, fan.max > 0 ? Math.min(1, fan.rpm / fan.max) : 0)
  }
  return top
}

function fanColor(share: number) {
  return share >= 0.9 ? AMBER : TEXT
}

function cpuLine() {
  item()
  word("CPU", MUTED)
  word(percent(state.cpu), TEXT)
  item()
  word("load", MUTED)
  word((state.load[0] ?? 0).toFixed(1), TEXT)
  if (state.cores.length) {
    item()
    word(coreStrip(), TEAL)
  }
}

function gpuLine() {
  item()
  word("GPU", MUTED)
  word(percent(state.gpu.device), TEXT)
  item()
  word("wired", MUTED)
  word(bytes(state.gpu.memory, 0), TEXT)
}

function memLine() {
  item()
  word("MEM", MUTED)
  word(`${gb(state.mem.used)}/${gb(info.memory)}`, TEXT)
  word("GB", FAINT)
  item()
  word("pressure", MUTED)
  word(pressureName(), pressureColor())
  item()
  word("swap", MUTED)
  word(bytes(state.mem.swapUsed), swapColor())
}

function powerLine() {
  const b = state.battery
  item()
  word("PWR", MUTED)
  if (!b.present) {
    word("no battery", FAINT)
    return
  }
  word(Math.abs(b.watts).toFixed(0), TEXT)
  word(b.watts >= 0 ? "W in" : "W out", FAINT)
  if (b.external && b.adapter) {
    item()
    word("AC", MUTED)
    word(String(b.adapter), TEXT)
    word("W", FAINT)
  }
  item()
  word(percent(b.percent), b.percent < 0.1 ? RED : b.percent < 0.2 ? AMBER : TEXT)
  word(b.charging ? "charging" : b.external ? "on AC" : "on battery", FAINT)
  if (b.remaining && !b.external) {
    item()
    word(b.remaining, TEXT)
    word("left", FAINT)
  }
}

function thermalLine() {
  const t = state.temps
  item()
  word("TEMP", MUTED)
  if (!state.sensorsRead) {
    word("reading sensors…", FAINT)
    return
  }
  if (t.hottest) {
    word("chip", MUTED)
    word(`${t.hottest.toFixed(0)}°`, tempLevel(t.hottest))
  } else {
    word("no sensors", FAINT)
  }
  item()
  if (state.fans.length) {
    const share = fanShare()
    word("fans", MUTED)
    word(percent(share), fanColor(share))
  } else {
    word("no fans", FAINT)
  }
  if (state.thermal > 0) {
    item()
    word("throttling", state.thermal >= 2 ? RED : AMBER)
  }
}

function netLine() {
  item()
  word("NET", MUTED)
  word(`↓${rate(state.net.rx)}`, TEXT)
  word(`↑${rate(state.net.tx)}`, TEXT)
  if (state.disk.total) {
    item()
    word("disk", MUTED)
    word(bytes(state.disk.free, 0), state.disk.free < state.disk.total * 0.05 ? AMBER : TEXT)
    word("free", FAINT)
  }
}

function sectionLine(section: number) {
  begin()
  if (section === 0) {
    cpuLine()
  } else if (section === 1) {
    gpuLine()
  } else if (section === 2) {
    memLine()
  } else if (section === 3) {
    powerLine()
  } else if (section === 4) {
    thermalLine()
  } else {
    netLine()
  }
}

function sectionSpark(frame: Frame, section: number, rect: Rect) {
  if (section === 0) {
    drawSparkline(frame, rect, state.cpuHistory, { min: 0, max: 100, style: { fg: TEAL } })
  } else if (section === 1) {
    drawSparkline(frame, rect, state.gpuHistory, { min: 0, max: 100, style: { fg: VIOLET } })
  } else if (section === 2) {
    drawSparkline(frame, rect, state.memHistory, { min: 0, max: 100, style: { fg: BLUE } })
  } else if (section === 3) {
    if (state.battery.present) {
      drawSparkline(frame, rect, state.wattHistory, { min: 0, style: { fg: MUTED } })
    }
  } else if (section === 4) {
    drawSparkline(frame, rect, state.tempHistory, {
      min: 30,
      max: 110,
      style: {
        fg: tempLevel(state.temps.hottest) === TEXT ? MUTED : tempLevel(state.temps.hottest),
      },
    })
  } else {
    const half = Math.floor((rect.columns - 1) / 2)
    drawSparkline(frame, { ...rect, columns: half }, state.rxHistory, { style: { fg: BLUE } })
    drawSparkline(
      frame,
      { ...rect, x: rect.x + half + 1, columns: rect.columns - half - 1 },
      state.txHistory,
      { style: { fg: PINK } },
    )
  }
}

const SECTIONS = 6
// CPU, GPU and memory stay however short the rail gets.
const KEPT = 3
const TALLEST = 3

const layout = { count: 0, spark: 0, gap: 0 }

// Two-row sparklines matter most, then a blank row between sections, then how many sections fit.
function railLayout(rows: number) {
  for (let height = 2; height >= 0; height--) {
    for (let gaps = 1; gaps >= 0; gaps--) {
      for (let count = SECTIONS; count >= KEPT; count--) {
        if (count * (1 + height) + (count - 1) * gaps <= rows) {
          layout.count = count
          layout.gap = gaps
          // Room to spare goes to taller sparklines.
          const spare = Math.floor((rows - count - (count - 1) * gaps) / count)
          layout.spark = height ? Math.min(TALLEST, spare) : 0
          return
        }
      }
    }
  }
  layout.count = Math.max(0, Math.min(KEPT, rows))
  layout.spark = 0
  layout.gap = 0
}

/** The Machine rail: CPU, GPU, memory, power, thermals and network, each a line and a sparkline. */
function drawRail(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Machine", TEAL)
  if (inner.rows < 1 || inner.columns < 1) {
    return
  }
  railLayout(inner.rows)
  let y = inner.y
  for (let section = 0; section < layout.count; section++) {
    sectionLine(section)
    flush(frame, inner.x, y, inner, 2, true)
    y++
    if (layout.spark > 0) {
      sectionSpark(frame, section, { x: inner.x, y, columns: inner.columns, rows: layout.spark })
      y += layout.spark
    }
    y += layout.gap
  }
}

function vitalsLine(width: number) {
  item()
  word("CPU", MUTED)
  word(percent(state.cpu), TEXT)
  spark(state.cpuHistory, width, TEAL, 0, 100)
  item()
  word("GPU", MUTED)
  word(percent(state.gpu.device), TEXT)
  spark(state.gpuHistory, width, VIOLET, 0, 100)
  item()
  word("mem", MUTED)
  word(`${gb(state.mem.used)}/${gb(info.memory)}`, TEXT)
  if (state.pressure > 1) {
    word(pressureName(), pressureColor())
  }
  if (state.mem.swapUsed > 0) {
    word("swap", MUTED)
    word(size(state.mem.swapUsed), swapColor())
  }
  if (state.temps.hottest || state.fans.length) {
    item()
    if (state.temps.hottest) {
      word(`${state.temps.hottest.toFixed(0)}°`, tempLevel(state.temps.hottest))
    }
    if (state.fans.length) {
      const share = fanShare()
      word("fans", MUTED)
      word(percent(share), fanColor(share))
    }
  }
  if (state.battery.present) {
    item()
    word(`${Math.abs(state.battery.watts).toFixed(0)}W`, TEXT)
  }
  item()
  word(`↓${rate(state.net.rx)}`, TEXT)
  word(`↑${rate(state.net.tx)}`, TEXT)
  if (state.disk.total) {
    item()
    word(size(state.disk.free), TEXT)
    word("free", FAINT)
  }
}

function vitalsDetail() {
  if (state.cores.length) {
    item()
    word("cores", MUTED)
    word(coreStrip(), TEAL)
  }
  item()
  word("load", MUTED)
  word(state.load.map((value) => value.toFixed(1)).join(" "), TEXT)
  item()
  word("gpu wired", MUTED)
  word(size(state.gpu.memory), TEXT)
  item()
  word("compressed", MUTED)
  word(size(state.mem.compressed), TEXT)
  item()
  word("pressure", MUTED)
  word(pressureName(), pressureColor())
  if (state.thermal > 0) {
    item()
    word("throttling", state.thermal >= 2 ? RED : AMBER)
  }
  const b = state.battery
  if (b.present) {
    item()
    word("battery", MUTED)
    word(percent(b.percent), b.percent < 0.1 ? RED : b.percent < 0.2 ? AMBER : TEXT)
    word(b.charging ? "charging" : b.external ? "on AC" : "on battery", FAINT)
  }
  item()
  word("total", MUTED)
  word(`↓${size(state.net.rxTotal)}`, TEXT)
  word(`↑${size(state.net.txTotal)}`, TEXT)
}

/** The vitals strip: one dense borderless line of the machine, and a fuller second with room. */
function drawVitals(frame: Frame, rect: Rect) {
  if (rect.rows < 1 || rect.columns < 1) {
    return
  }
  const width = rect.columns >= 140 ? 6 : rect.columns >= 100 ? 4 : 3
  begin()
  vitalsLine(width)
  flush(frame, rect.x, rect.y, rect, 2, false)
  if (rect.rows >= 2) {
    begin()
    vitalsDetail()
    flush(frame, rect.x, rect.y + 1, rect, 2, false)
  }
}

export { drawRail, drawVitals }
