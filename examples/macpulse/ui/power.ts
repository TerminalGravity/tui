import { drawSparkline, type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, RED, TEXT } from "../core/theme.ts"
import { label, meterRow, panel } from "./widgets.ts"

// What the whole Mac draws leads; the battery's own flow in or out is a detail under it.
function drawPower(frame: Frame, rect: Rect) {
  const b = state.battery
  const inner = panel(frame, rect, "Power", GREEN)
  let end = label(
    frame,
    inner.x,
    inner.y,
    "system",
    state.watts > 0 ? `${state.watts.toFixed(1)} W` : "not reported",
    inner,
    state.watts > 0 ? TEXT : FAINT,
  )
  if (b.present && b.external && b.adapter) {
    label(frame, end + 2, inner.y, "adapter", `${b.adapter} W`, inner)
  }
  if (!b.present) {
    text(
      frame,
      inner.x,
      inner.y + 1,
      "No battery — plugged into the wall for life.",
      { fg: MUTED },
      inner,
    )
    drawWatts(frame, { ...inner, y: inner.y + 2, rows: inner.rows - 2 })
    return
  }
  const color = b.percent < 0.2 ? RED : b.percent < 0.4 ? AMBER : GREEN
  const status = b.charging ? "⚡ charging" : b.external ? "🔌 on AC" : "🔋 on battery"
  meterRow(
    frame,
    inner,
    inner.y + 1,
    "charge",
    b.percent,
    `${(b.percent * 100).toFixed(0)}%`,
    color,
  )
  if (b.mode) {
    const badge = ` ${b.mode} `
    const modeColor = b.mode === "Low Power" ? AMBER : b.mode === "High Power" ? GREEN : FAINT
    text(
      frame,
      inner.x + inner.columns - badge.length,
      inner.y + 2,
      badge,
      { fg: modeColor, inverse: b.mode !== "Automatic" },
      inner,
    )
  }
  end = text(frame, inner.x, inner.y + 2, status, { fg: TEXT }, inner)
  if (b.remaining && !b.external) {
    text(frame, end + 2, inner.y + 2, `${b.remaining} left`, { fg: MUTED }, inner)
  }
  // Under 0.05 W the battery is only being held, not charged or drained.
  const flow =
    Math.abs(b.watts) < 0.05 ? "battery idle" : b.watts > 0 ? "battery in" : "battery out"
  end = label(
    frame,
    inner.x,
    inner.y + 3,
    flow,
    `${Math.abs(b.watts).toFixed(1)} W`,
    inner,
    b.watts >= 0 ? MUTED : AMBER,
  )
  end = label(
    frame,
    end + 2,
    inner.y + 3,
    "health",
    `${(b.health * 100).toFixed(1)}%`,
    inner,
    b.health >= 0.8 ? GREEN : AMBER,
  )
  label(frame, end + 2, inner.y + 3, "cycles", String(b.cycles), inner)
  drawWatts(frame, { ...inner, y: inner.y + 4, rows: inner.rows - 4 })
}

function drawWatts(frame: Frame, spark: Rect) {
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.wattHistory, { min: 0, style: { fg: GREEN } })
  }
}

export { drawPower }
