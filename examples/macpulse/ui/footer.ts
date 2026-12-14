import { type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { state } from "../core/state.ts"
import { FAINT, MUTED, TEAL } from "../core/theme.ts"
import { models } from "../sources/models/model.ts"
import { trade, tradingActive } from "../sources/trading.ts"
import { showTrouble } from "../sources/trouble.ts"

function drawFooter(frame: Frame, rect: Rect) {
  const keys: [string, string][] = [
    ["q", "quit"],
    ["p", state.paused ? "resume" : "pause"],
    ["f", "next fact"],
    ["s", `sort apps: ${state.sortBy}`],
    ...(models.size > 1 ? [["m", "next model"] as [string, string]] : []),
    ...(tradingActive() || trade.page
      ? [["t", trade.page ? "overview" : "trading page"] as [string, string]]
      : []),
    ...(showTrouble() ? [["x", "dismiss warning"] as [string, string]] : []),
  ]
  let x = rect.x + 1
  for (const [key, action] of keys) {
    x = text(frame, x, rect.y, ` ${key} `, { fg: "#000000", bg: TEAL, bold: true }, rect)
    x = text(frame, x + 1, rect.y, action, { fg: MUTED }, rect) + 2
  }
  const fps = `${frame.fps} fps`
  text(frame, rect.x + rect.columns - fps.length - 1, rect.y, fps, { fg: FAINT }, rect)
}

export { drawFooter }
