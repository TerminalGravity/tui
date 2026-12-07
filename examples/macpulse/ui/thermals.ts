import {
  type StyleInput,
  drawSparkline,
  type Frame,
  type Rect,
  text,
} from "../../../packages/tui/src/index.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, heat, MUTED, RED, TEAL, tempColor, TEXT } from "../core/theme.ts"
import { label, panel } from "./widgets.ts"

// A rotor is a two-bladed propeller in a 5×3 box. Its eight compass points run clockwise from
// north, each with the stroke that points out from the hub, and a blade sits on opposite points.
const ROTOR_POINTS: [number, number, string][] = [
  [2, 0, "│"],
  [4, 0, "╱"],
  [4, 1, "─"],
  [4, 2, "╲"],
  [2, 2, "│"],
  [0, 2, "╱"],
  [0, 1, "─"],
  [0, 0, "╲"],
]

const rotorPhases: number[] = []

// The real fans turn 80 times a second, too fast to draw, so a rotor's spin only tracks the share
// of top speed: a slow turn at idle, a blur near the top.
function drawRotors(frame: Frame, inner: Rect) {
  const width = 16
  const names = state.fans.length === 2 ? ["L", "R"] : []
  state.fans.forEach((fan, at) => {
    const x = inner.x + at * Math.max(width, Math.floor(inner.columns / state.fans.length))
    if (x + width > inner.x + inner.columns + 2) {
      return
    }
    const share = Math.min(1, fan.rpm / fan.max)
    const color = heat(share)
    const turns = fan.rpm > 0 ? 1.5 + share * 14 : 0
    const phase = ((rotorPhases[at] ?? 0) + (frame.delta / 1000) * turns) % 8
    rotorPhases[at] = phase
    const step = Math.floor(phase)
    ROTOR_POINTS.forEach(([dx, dy, glyph], point) => {
      const behind = (step - point + 8) % 4
      const style: StyleInput =
        behind === 0
          ? { fg: color, bold: true }
          : behind === 1 && fan.rpm > 0
            ? { fg: color, dim: true }
            : { fg: FAINT }
      text(frame, x + dx, inner.y + dy, behind <= 1 ? glyph : "·", style, inner)
    })
    text(frame, x + 2, inner.y + 1, "●", { fg: TEXT }, inner)
    text(frame, x + 6, inner.y, `fan ${names[at] ?? at + 1}`, { fg: MUTED }, inner)
    text(frame, x + 6, inner.y + 1, `${fan.rpm} rpm`, { fg: color, bold: true }, inner)
    text(frame, x + 6, inner.y + 2, `${(share * 100).toFixed(0)}% max`, { fg: MUTED }, inner)
  })
}

function drawThermals(frame: Frame, rect: Rect) {
  const t = state.temps
  const pressure =
    ["", " · moderate", " · heavy", " · trapping", " · sleeping"][state.thermal] ?? ""
  const inner = panel(frame, rect, `Fans & Temps${pressure}`, state.thermal ? RED : TEAL)
  if (!state.sensorsRead) {
    text(frame, inner.x, inner.y, "reading sensors…", { fg: MUTED }, inner)
    return
  }
  let y = inner.y
  if (!state.fans.length) {
    text(frame, inner.x, y++, "no fans · passive cooling", { fg: MUTED }, inner)
  }
  if (state.fans.length && inner.rows >= 3) {
    drawRotors(frame, inner)
    y += 3
  }
  if (!t.hottest && !t.battery) {
    text(frame, inner.x, y, "no temperature sensors", { fg: MUTED }, inner)
    return
  }
  if (t.hottest && y < inner.y + inner.rows) {
    const end = label(
      frame,
      inner.x,
      y,
      "chip",
      `${t.hottest.toFixed(0)}°C`,
      inner,
      tempColor(t.hottest),
    )
    label(frame, end + 2, y, "avg", `${t.average.toFixed(0)}°C`, inner, tempColor(t.average))
    y++
  }
  if ((t.battery || t.ssd) && y < inner.y + inner.rows) {
    let end = inner.x - 2
    if (t.battery) {
      end = label(
        frame,
        end + 2,
        y,
        "battery",
        `${t.battery.toFixed(0)}°C`,
        inner,
        t.battery >= 40 ? AMBER : TEXT,
      )
    }
    if (t.ssd) {
      label(frame, end + 2, y, "ssd", `${t.ssd.toFixed(0)}°C`, inner)
    }
    y++
  }
  const spark = { ...inner, y, rows: inner.y + inner.rows - y }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.tempHistory, {
      min: 30,
      max: 110,
      style: { fg: tempColor(t.hottest) },
    })
  }
}

export { drawThermals }
