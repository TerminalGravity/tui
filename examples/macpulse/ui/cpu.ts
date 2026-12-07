import { createChart, type Frame, type Rect, split, text } from "../../../packages/tui/src/index.ts"
import { info, recent, shown, state } from "../core/state.ts"
import { heat, MUTED, PINK, RED, TEAL } from "../core/theme.ts"
import { label, panel } from "./widgets.ts"

const cpuChart = createChart()

// Per-core bars, rising from the bottom in eighths, colored by cluster.
function drawCores(frame: Frame, rect: Rect) {
  const count = shown.cores.length
  if (!count || rect.rows < 2) {
    return
  }
  // On Apple silicon the lower performance level is numbered first.
  const firstLevel = info.perf1.count || 0
  const barWidth = Math.max(1, Math.min(3, Math.floor((rect.columns + 1) / count) - 1))
  const span = count * (barWidth + 1) - 1
  const left = rect.x + Math.max(0, Math.floor((rect.columns - span) / 2))
  const height = rect.rows - 1
  const BARS = " ▁▂▃▄▅▆▇█"
  for (let core = 0; core < count; core++) {
    const share = shown.cores[core] ?? 0
    const color = core < firstLevel ? TEAL : PINK
    const style = frame.styles.style({ fg: share > 0.85 ? RED : color })
    const x = left + core * (barWidth + 1)
    const eighths = Math.round(share * height * 8)
    for (let row = 0; row < height; row++) {
      const fromBottom = height - 1 - row
      const level = Math.max(0, Math.min(8, eighths - fromBottom * 8))
      const glyph = level === 0 ? "·" : (BARS[level] ?? "█")
      text(
        frame,
        x,
        rect.y + row,
        glyph.repeat(barWidth),
        level === 0 ? { fg: "#262626" } : style,
        rect,
      )
    }
  }
  const legend = info.perf1.count
    ? `■ ${info.perf1.count} ${info.perf1.name}  ■ ${info.perf0.count} ${info.perf0.name}`
    : `${count} cores`
  const at = rect.x + Math.max(0, Math.floor((rect.columns - legend.length) / 2))
  if (info.perf1.count) {
    const half = `■ ${info.perf1.count} ${info.perf1.name}  `
    text(frame, at, rect.y + height, half, { fg: TEAL }, rect)
    text(
      frame,
      at + half.length,
      rect.y + height,
      `■ ${info.perf0.count} ${info.perf0.name}`,
      { fg: PINK },
      rect,
    )
  } else {
    text(frame, at, rect.y + height, legend, { fg: MUTED }, rect)
  }
}

function drawCpu(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `CPU · ${info.chip}`, TEAL)
  if (inner.rows < 3) {
    return
  }
  const pct = `${(shown.cpu * 100).toFixed(0)}%`
  const load = state.load.map((value) => value.toFixed(2)).join(" ")
  const end = label(frame, inner.x, inner.y, "total", pct, inner, heat(shown.cpu))
  label(frame, end + 3, inner.y, "load", load, inner)
  const body = { ...inner, y: inner.y + 1, rows: inner.rows - 1 }
  const [bars, chart] = split(body, "rows", [-1, -1])
  if (bars) {
    drawCores(frame, bars)
  }
  if (chart && chart.rows > 1) {
    cpuChart.draw(frame, chart, {
      series: [{ values: recent(state.cpuHistory, (chart.columns - 5) * 2), style: { fg: TEAL } }],
      min: 0,
      max: 100,
      format: (value) => `${Math.round(value)}%`,
    })
  }
}

export { drawCpu }
