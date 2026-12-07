import {
  drawSparkline,
  type Frame,
  type Rect,
  split,
  text,
} from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, BLUE, MUTED, PINK } from "../core/theme.ts"
import { label, meterRow, panel } from "./widgets.ts"

function drawNetwork(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Network & Disk", AMBER)
  const half = Math.floor(inner.columns / 2)
  label(frame, inner.x, inner.y, "↓", `${bytes(state.net.rx)}/s`, inner, BLUE)
  label(frame, inner.x + half, inner.y, "↑", `${bytes(state.net.tx)}/s`, inner, PINK)
  const graphs = { ...inner, y: inner.y + 1, rows: Math.max(0, inner.rows - 3) }
  if (graphs.rows > 0) {
    const [down, up] = split(graphs, "columns", [-1, -1], 1)
    if (down && up) {
      drawSparkline(frame, down, state.rxHistory, { style: { fg: BLUE } })
      drawSparkline(frame, up, state.txHistory, { style: { fg: PINK } })
    }
  }
  const y = inner.y + inner.rows - 2
  if (state.disk.total && y > inner.y) {
    text(
      frame,
      inner.x,
      y,
      `total ↓ ${bytes(state.net.rxTotal)}  ↑ ${bytes(state.net.txTotal)}`,
      { fg: MUTED },
      inner,
    )
    meterRow(
      frame,
      inner,
      y + 1,
      "disk",
      state.disk.used / state.disk.total,
      `${bytes(state.disk.free, 0)} free`,
      AMBER,
    )
  }
}

export { drawNetwork }
