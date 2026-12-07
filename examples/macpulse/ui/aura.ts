import { drawShader, type Frame, type Rect, rgb, text } from "../../../packages/tui/src/index.ts"
import { wrapText } from "../core/format.ts"
import { shown } from "../core/state.ts"
import { MUTED, PINK, TEXT } from "../core/theme.ts"
import { fact, facts } from "./facts.ts"
import { panel } from "./widgets.ts"

// A plasma that runs faster and hotter the busier the GPU is.
let auraPhase = 0

function drawAura(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "GPU aura · fun facts", PINK)
  if (inner.rows < 2) {
    return
  }
  const list = facts()
  if (fact.skip) {
    fact.skip = false
    fact.changed = frame.time
    fact.index++
  } else if (frame.time - fact.changed > 7000) {
    fact.changed = frame.time
    fact.index++
  }
  const shownFact = list.length ? list[fact.index % list.length] : ""
  const factRows = 3
  const aura = { ...inner, rows: Math.max(0, inner.rows - factRows) }
  const load = shown.gpu
  auraPhase += (frame.delta / 1000) * (0.4 + load * 3)
  const t = auraPhase
  const w = Math.max(1, aura.columns)
  const h = Math.max(1, aura.rows * 2)
  drawShader(frame, aura, (x, y) => {
    const u = x / w
    const v = y / h
    const a = Math.sin(u * 7 + t) + Math.sin(v * 9 - t * 1.3) + Math.sin((u + v) * 6 + t * 0.7)
    const r = Math.sin(Math.sqrt((u - 0.5) ** 2 * 40 + (v - 0.5) ** 2 * 18) * 5 - t * 2)
    const value = (a + r) / 4 + 0.5
    const glow = 0.25 + load * 0.75
    return rgb(
      (0.45 + 0.55 * Math.sin(value * 6.28 + 0.0)) * glow,
      (0.25 + 0.35 * Math.sin(value * 6.28 + 2.1)) * glow * (1 - load * 0.5),
      (0.55 + 0.45 * Math.sin(value * 6.28 + 4.2)) * glow,
    )
  })
  const lines = shownFact ? wrapText(`✦ ${shownFact}`, inner.columns) : []
  for (let at = 0; at < Math.min(factRows, lines.length); at++) {
    text(
      frame,
      inner.x,
      aura.y + aura.rows + at,
      lines[at] ?? "",
      { fg: at === 0 ? TEXT : MUTED },
      inner,
    )
  }
}

export { drawAura }
