import { createChart, type Frame, type Rect } from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { info, recent, shown, state } from "../core/state.ts"
import { BLUE, PINK, VIOLET } from "../core/theme.ts"
import { label, meterRow, panel } from "./widgets.ts"

const gpuChart = createChart()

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

export { drawGpu }
