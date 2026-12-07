import { drawSparkline, type Frame, type Rect } from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { info, state } from "../core/state.ts"
import { AMBER, BLUE, MUTED, PINK, RED } from "../core/theme.ts"
import { meterRow, panel } from "./widgets.ts"

function drawMemory(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `Memory · ${bytes(info.memory, 0)} unified`, BLUE)
  const used = state.mem.used / info.memory
  meterRow(frame, inner, inner.y, "used", used, bytes(state.mem.used), BLUE)
  meterRow(
    frame,
    inner,
    inner.y + 1,
    "wired",
    state.mem.wired / info.memory,
    bytes(state.mem.wired),
    AMBER,
  )
  meterRow(
    frame,
    inner,
    inner.y + 2,
    "compress",
    state.mem.compressed / info.memory,
    bytes(state.mem.compressed),
    PINK,
  )
  meterRow(
    frame,
    inner,
    inner.y + 3,
    "cached",
    state.mem.cached / info.memory,
    bytes(state.mem.cached),
    MUTED,
  )
  // macOS grows swap as it needs it, so what's in it is history; paging now is what hurts.
  const paging = state.mem.swapping
  meterRow(
    frame,
    inner,
    inner.y + 4,
    "swap",
    state.mem.swapUsed / info.memory,
    paging > 0 ? `${bytes(state.mem.swapUsed)} +${bytes(paging, 0)}/s` : bytes(state.mem.swapUsed),
    paging > 1024 ** 2 ? RED : paging > 0 ? AMBER : MUTED,
  )
  const spark = { ...inner, y: inner.y + 5, rows: inner.rows - 5 }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.memHistory, { min: 0, max: 100, style: { fg: BLUE } })
  }
}

export { drawMemory }
