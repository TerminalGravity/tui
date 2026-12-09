import {
  type Color,
  drawSparkline,
  type Frame,
  type Rect,
  split,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { bytes, compactDuration, wrapText } from "../core/format.ts"
import { now } from "../core/clock.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, TEAL, TEXT, tempColor, VIOLET } from "../core/theme.ts"
import { agentSessions } from "../sources/tracing/sessions.ts"
import { turnRate, works } from "../sources/tracing/turns.ts"
import { currentFact, drawAura } from "./aura.ts"
import { fact, facts } from "./facts.ts"
import { DIGITS } from "./generating.ts"
import { panel } from "./widgets.ts"

// The aura page, on 9: the GPU's plasma at full size, what the local models wrote lately for the
// agents, the machine's last few minutes as a ribbon of colour, and the deck of fun facts.

/** Writes a whole number in the three-row digits, with K and M as words beside it. */
function drawDigits(frame: Frame, x: number, y: number, value: number, color: Color, rect: Rect) {
  const unit = value >= 1e6 ? "M" : value >= 1e4 ? "K" : ""
  const shown = unit === "M" ? value / 1e6 : unit === "K" ? value / 1e3 : value
  const digits = shown >= 100 || !unit ? Math.round(shown).toString() : shown.toFixed(1)
  let at = x
  for (const char of digits) {
    const glyph = char === "." ? [" ", " ", "▀"] : DIGITS[Number(char)]
    if (!glyph) {
      continue
    }
    for (let row = 0; row < 3; row++) {
      text(frame, at, y + row, glyph[row] ?? "", { fg: color, bold: true }, rect)
    }
    at += char === "." ? 2 : 4
  }
  return text(frame, at, y + 2, unit, { fg: color, bold: true }, rect)
}

/** What the local models did for agent sessions, from the replies macpulse has read. */
function recentWork() {
  let written = 0
  let replies = 0
  let compactions = 0
  let since = Infinity
  const rates: number[] = []
  const waits: number[] = []
  for (const work of works.values()) {
    for (const turn of work.turns) {
      since = Math.min(since, turn.end - turn.ms)
      if (!turn.ms) {
        continue
      }
      written += turn.output
      replies++
      waits.push(turn.ttft)
      const rate = turnRate(turn)
      if (rate) {
        rates.push(rate)
      }
    }
    compactions += work.compactions.length
  }
  rates.sort((a, b) => a - b)
  waits.sort((a, b) => a - b)
  return {
    written,
    replies,
    compactions,
    since,
    rate: rates[Math.floor(rates.length / 2)] ?? 0,
    wait: waits[Math.floor(waits.length / 2)] ?? 0,
  }
}

function drawToday(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Lately", TEAL)
  if (inner.rows < 4) {
    return
  }
  const work = recentWork()
  let y = inner.y
  if (work.replies) {
    const end = drawDigits(frame, inner.x, y, work.written, GREEN, inner)
    text(frame, end + 1, y + 2, "tokens written by local models", { fg: MUTED }, inner)
    text(
      frame,
      inner.x,
      y + 3,
      truncate(
        `for agents, in the last ${compactDuration((now() - work.since) / 1000)}`,
        inner.columns,
      ),
      { fg: FAINT },
      inner,
    )
    y += 5
    const parts: [string, string, Color][] = [
      [`${work.replies}`, "replies", TEXT],
      [`${work.compactions}`, "compactions", work.compactions >= 3 ? VIOLET : TEXT],
      [work.rate ? work.rate.toFixed(0) : "–", "tok/s typical", GREEN],
      [`${(work.wait / 1000).toFixed(1)}s`, "first token", TEXT],
    ]
    let x = inner.x
    for (const [value, what, color] of parts) {
      if (x + value.length + what.length + 2 > inner.x + inner.columns) {
        break
      }
      x = text(frame, x, y, value, { fg: color, bold: true }, inner)
      x = text(frame, x + 1, y, what, { fg: MUTED }, inner) + 3
    }
    y += 2
  } else {
    text(
      frame,
      inner.x,
      y++,
      "No agent has asked a local model for anything lately.",
      { fg: MUTED },
      inner,
    )
    text(frame, inner.x, y++, "When omp does, its replies add up here.", { fg: FAINT }, inner)
    y++
  }
  // How busy the GPU has been, over the minutes the history holds.
  const gpu = state.gpuHistory
  if (gpu.length && y < inner.y + inner.rows - 1) {
    const average = gpu.reduce((sum, value) => sum + value, 0) / gpu.length
    const busy = gpu.filter((value) => value >= 50).length / gpu.length
    text(
      frame,
      inner.x,
      y++,
      truncate(
        `GPU ${average.toFixed(0)}% on average, past half ${(busy * 100).toFixed(0)}% of the last ${compactDuration(gpu.length)}`,
        inner.columns,
      ),
      { fg: MUTED },
      inner,
    )
    y++
  }
  // The busiest agents' projects, as bars of the CPU they use.
  const groups = [...agentSessions.entries()]
    .flatMap(([agent, list]) => list.groups.map((group) => ({ agent, group })))
    .toSorted((a, b) => b.group.cpu - a.group.cpu)
  if (groups.length && y < inner.y + inner.rows - 1) {
    text(frame, inner.x, y++, "BUSIEST AGENTS", { fg: FAINT, bold: true }, inner)
  }
  const most = Math.max(1, ...groups.map(({ group }) => group.cpu))
  const nameWidth = Math.min(34, Math.floor(inner.columns * 0.5))
  for (const { agent, group } of groups) {
    if (y >= inner.y + inner.rows) {
      break
    }
    const name = truncate(`${agent} · ${group.project || "?"}`, nameWidth - 1).padEnd(nameWidth)
    text(frame, inner.x, y, name, { fg: TEXT }, inner)
    const barWidth = Math.max(4, inner.columns - nameWidth - 18)
    const filled = Math.max(group.cpu > 0 ? 1 : 0, Math.round((group.cpu / most) * barWidth))
    text(frame, inner.x + nameWidth, y, "█".repeat(filled), { fg: TEAL }, inner)
    text(
      frame,
      inner.x + nameWidth + barWidth + 1,
      y++,
      `${(group.cpu * 100).toFixed(0).padStart(4)}%  ${bytes(group.memory, 0).padStart(6)}`,
      { fg: MUTED },
      inner,
    )
  }
}

/** The last few minutes as colour: the chip's temperature, a cell a sample, and the watts. */
function drawRibbon(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Heat ribbon", AMBER)
  if (inner.rows < 2) {
    return
  }
  const temps = state.tempHistory
  const columns = inner.columns
  let y = inner.y
  if (temps.length) {
    const from = Math.max(0, temps.length - columns)
    const rows = Math.max(1, Math.min(4, inner.rows - 3))
    for (let column = 0; column < Math.min(columns, temps.length); column++) {
      const celsius = temps[from + column] ?? 0
      for (let row = 0; row < rows; row++) {
        text(frame, inner.x + column, y + row, "█", { fg: tempColor(celsius) }, inner)
      }
    }
    y += rows
    const hottest = Math.max(...temps)
    const latest = temps[temps.length - 1] ?? 0
    text(
      frame,
      inner.x,
      y++,
      truncate(
        `chip ${latest.toFixed(0)}° now, ${hottest.toFixed(0)}° at most, over ${compactDuration(temps.length)}`,
        columns,
      ),
      { fg: tempColor(latest) },
      inner,
    )
  } else {
    text(frame, inner.x, y++, "No temperatures read yet.", { fg: FAINT }, inner)
  }
  if (state.wattHistory.length && y < inner.y + inner.rows - 1) {
    drawSparkline(frame, { x: inner.x, y, columns, rows: 1 }, state.wattHistory, {
      min: 0,
      style: { fg: PINK },
    })
    y++
    const fan = state.fans.reduce((most, one) => Math.max(most, one.max ? one.rpm / one.max : 0), 0)
    text(
      frame,
      inner.x,
      y,
      truncate(
        `${Math.abs(state.battery.watts).toFixed(0)} W${state.fans.length ? ` · fans ${(fan * 100).toFixed(0)}%` : ""}`,
        columns,
      ),
      { fg: MUTED },
      inner,
    )
  }
}

/** Every fun fact, the current one bright; f moves on. */
function drawFacts(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Fun facts · f next", VIOLET)
  const list = facts()
  if (!list.length || inner.rows < 1) {
    return
  }
  currentFact(frame.time, inner.columns)
  const current = fact.index % list.length
  const half = Math.floor((inner.columns - 2) / 2)
  const two = inner.columns >= 100
  const width = two ? half : inner.columns
  // The current fact first, then the ones after it, in as many columns as fit.
  let y = inner.y
  let x = inner.x
  for (let step = 0; step < list.length; step++) {
    const at = (current + step) % list.length
    const lines = wrapText(`✦ ${list[at] ?? ""}`, width)
    if (y + lines.length > inner.y + inner.rows) {
      if (two && x === inner.x) {
        x = inner.x + half + 2
        y = inner.y
      } else {
        break
      }
    }
    for (const line of lines) {
      text(frame, x, y++, line, { fg: step === 0 ? TEXT : MUTED, bold: step === 0 }, inner)
    }
    y++
  }
}

/** The aura page: the plasma on the left, lately and the heat ribbon on the right, facts below. */
function drawLounge(frame: Frame, body: Rect) {
  const [top, bottom] = split(body, "rows", [-3, Math.max(6, Math.floor(body.rows / 4))])
  if (top) {
    const [aura, side] = split(top, "columns", body.columns >= 120 ? [-3, -2] : [-1, 0])
    if (aura) {
      drawAura(frame, aura, true)
    }
    if (side && side.columns) {
      const [today, ribbon] = split(side, "rows", [
        -3,
        Math.min(10, Math.max(6, Math.floor(side.rows / 3))),
      ])
      if (today) {
        drawToday(frame, today)
      }
      if (ribbon) {
        drawRibbon(frame, ribbon)
      }
    }
  }
  if (bottom) {
    drawFacts(frame, bottom)
  }
}

export { drawLounge, recentWork }
