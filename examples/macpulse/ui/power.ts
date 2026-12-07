import { drawSparkline, type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, RED, TEXT } from "../core/theme.ts"
import { label, meterRow, panel } from "./widgets.ts"

function drawPower(frame: Frame, rect: Rect) {
  const b = state.battery
  const inner = panel(frame, rect, "Power", GREEN)
  if (!b.present) {
    text(
      frame,
      inner.x,
      inner.y,
      "No battery — plugged into the wall for life.",
      { fg: MUTED },
      inner,
    )
    return
  }
  const color = b.percent < 0.2 ? RED : b.percent < 0.4 ? AMBER : GREEN
  const status = b.charging ? "⚡ charging" : b.external ? "🔌 on AC" : "🔋 on battery"
  meterRow(frame, inner, inner.y, "charge", b.percent, `${(b.percent * 100).toFixed(0)}%`, color)
  if (b.mode) {
    const badge = ` ${b.mode} `
    const modeColor = b.mode === "Low Power" ? AMBER : b.mode === "High Power" ? GREEN : FAINT
    text(
      frame,
      inner.x + inner.columns - badge.length,
      inner.y + 1,
      badge,
      { fg: modeColor, inverse: b.mode !== "Automatic" },
      inner,
    )
  }
  let end = text(frame, inner.x, inner.y + 1, status, { fg: TEXT }, inner)
  if (b.remaining && !b.external) {
    text(frame, end + 2, inner.y + 1, `${b.remaining} left`, { fg: MUTED }, inner)
  }
  const flow = b.watts >= 0 ? "in " : "out"
  end = label(
    frame,
    inner.x,
    inner.y + 2,
    `power ${flow}`,
    `${Math.abs(b.watts).toFixed(1)} W`,
    inner,
    b.watts >= 0 ? GREEN : AMBER,
  )
  if (b.adapter) {
    label(frame, end + 2, inner.y + 2, "adapter", `${b.adapter} W`, inner)
  }
  end = label(
    frame,
    inner.x,
    inner.y + 3,
    "health",
    `${(b.health * 100).toFixed(1)}%`,
    inner,
    b.health >= 0.8 ? GREEN : AMBER,
  )
  label(frame, end + 2, inner.y + 3, "cycles", String(b.cycles), inner)
  const spark = { ...inner, y: inner.y + 4, rows: inner.rows - 4 }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.wattHistory, {
      min: 0,
      style: { fg: b.watts >= 0 ? GREEN : AMBER },
    })
  }
}

export { drawPower }
