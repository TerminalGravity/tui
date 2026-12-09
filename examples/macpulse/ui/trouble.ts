import { type Frame, type Rect, text, truncate } from "../../../packages/tui/src/index.ts"
import { AMBER, hexColor, MUTED, RED, TEXT } from "../core/theme.ts"
import { models } from "../sources/models/model.ts"
import { trouble, troubleAdvice } from "../sources/trouble.ts"

function drawTrouble(frame: Frame, rect: Rect) {
  const red = trouble.active.some((item) => item.red)
  const color = red ? RED : AMBER
  const bg = red ? "#3a1012" : "#3a2a06"
  for (let row = 0; row < rect.rows; row++) {
    text(frame, rect.x, rect.y + row, " ".repeat(rect.columns), { bg }, rect)
  }
  const pulse = 0.6 + 0.4 * Math.sin(frame.time / 250)
  let x = text(
    frame,
    rect.x + 1,
    rect.y,
    "▲",
    { fg: red ? hexColor(1, 0.38 * pulse, 0.4 * pulse) : color, bg, bold: true },
    rect,
  )
  text(
    frame,
    x + 1,
    rect.y,
    trouble.active.map((item) => item.text).join(" · "),
    { fg: color, bg, bold: true },
    rect,
  )
  const advice = troubleAdvice(trouble.active)
  const loaded = [...models.values()].filter((model) => model.size || model.rss)
  const context =
    loaded.length && !advice.includes(" for ")
      ? ` · loaded: ${loaded.map((model) => model.name).join(", ")}`
      : ""
  const hint = "x dismiss "
  x = text(
    frame,
    rect.x + 3,
    rect.y + 1,
    truncate(`${advice}${context}`, rect.columns - hint.length - 5),
    { fg: TEXT, bg },
    rect,
  )
  text(frame, rect.x + rect.columns - hint.length, rect.y + 1, hint, { fg: MUTED, bg }, rect)
}

export { drawTrouble }
