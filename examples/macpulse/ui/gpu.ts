import { createChart, type Frame, type Rect, text, widthOf } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { bytes, compactDuration } from "../core/format.ts"
import { type AppUsage, info, recent, shown, state } from "../core/state.ts"
import { BLUE, FAINT, MUTED, PINK, TEXT, VIOLET } from "../core/theme.ts"
import { label, meterRow, panel } from "./widgets.ts"

const gpuChart = createChart()

// Below 1% an app is only compositing its window.
const ON_GPU = 0.01

// Who last used the GPU in earnest, for when nobody is.
const last = { name: "", at: 0 }

/** The apps on the GPU now, busiest first, and who was last when nobody is. */
function onGpu(apps: AppUsage[], at: number) {
  const using = apps.filter((app) => app.gpu >= ON_GPU).toSorted((a, b) => b.gpu - a.gpu)
  const top = using[0]
  if (top && top.gpu >= 0.05) {
    last.name = top.model || top.name
    last.at = at
  }
  return using
}

function drawUsers(frame: Frame, inner: Rect, y: number) {
  const at = now()
  const using = onGpu(state.procs, at)
  const end = inner.x + inner.columns
  let x = text(frame, inner.x, y, "on gpu  ", { fg: FAINT }, inner)
  if (!using.length) {
    const ago = last.name ? ` · last: ${last.name} ${compactDuration((at - last.at) / 1000)} ago` : ""
    text(frame, x, y, `idle${ago}`, { fg: MUTED }, inner)
    return
  }
  for (const [index, app] of using.entries()) {
    const part = `${index ? " · " : ""}${app.model || app.name} ${Math.round(app.gpu * 100)}%`
    if (x + widthOf(part) > end) {
      break
    }
    x = text(frame, x, y, part, { fg: index ? MUTED : TEXT }, inner)
  }
}

function drawGpu(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `GPU · ${info.gpuCores || "?"} cores · Metal`, VIOLET)
  if (inner.rows < 3) {
    return
  }
  meterRow(frame, inner, inner.y, "device", shown.gpu, `${(shown.gpu * 100).toFixed(0)}%`, VIOLET)
  meterRow(
    frame,
    inner,
    inner.y + 1,
    "renderer",
    shown.renderer,
    `${(shown.renderer * 100).toFixed(0)}%`,
    PINK,
  )
  meterRow(
    frame,
    inner,
    inner.y + 2,
    "tiler",
    shown.tiler,
    `${(shown.tiler * 100).toFixed(0)}%`,
    BLUE,
  )
  if (inner.rows > 3) {
    label(frame, inner.x, inner.y + 3, "gpu memory", bytes(state.gpu.memory), inner, VIOLET)
  }
  if (inner.rows > 4) {
    drawUsers(frame, inner, inner.y + 4)
  }
  const chart = { ...inner, y: inner.y + 5, rows: inner.rows - 5 }
  if (chart.rows > 1) {
    gpuChart.draw(frame, chart, {
      series: [
        { values: recent(state.rendererHistory, (chart.columns - 5) * 2), style: { fg: PINK } },
        { values: recent(state.gpuHistory, (chart.columns - 5) * 2), style: { fg: VIOLET } },
      ],
      min: 0,
      max: 100,
      format: (value) => `${Math.round(value)}%`,
    })
  }
}

export { drawGpu, last as lastOnGpu, onGpu }
