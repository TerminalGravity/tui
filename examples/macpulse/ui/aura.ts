import { drawShader, type Frame, type Rect, rgb, text } from "../../../packages/tui/src/index.ts"
import { wrapText } from "../core/format.ts"
import { shown } from "../core/state.ts"
import { MUTED, PINK, TEXT } from "../core/theme.ts"
import { fact, facts } from "./facts.ts"
import { drawGenerating, planGenerating } from "./generating.ts"
import { panel } from "./widgets.ts"

// The aura is a band, not the whole column: tall enough to watch, short enough to leave room for
// what's generating.
const AURA_MAX = 10
const AURA_MIN = 6

// A plasma that runs faster and hotter the busier the GPU is.
const plasma = { phase: 0, drawn: 0, stepped: Number.NEGATIVE_INFINITY, load: 0, w: 1, h: 1 }

// Every cell of the band is a true colour, so each step resends the whole band. An idle GPU's
// plasma barely moves, so it steps four times a second; a busy one gets every frame.
function stepEvery(load: number) {
  return load < 0.05 ? 250 : load < 0.3 ? 100 : 0
}

function shade(x: number, y: number) {
  const t = plasma.drawn
  const load = plasma.load
  const u = x / plasma.w
  const v = y / plasma.h
  const a = Math.sin(u * 7 + t) + Math.sin(v * 9 - t * 1.3) + Math.sin((u + v) * 6 + t * 0.7)
  const r = Math.sin(Math.sqrt((u - 0.5) ** 2 * 40 + (v - 0.5) ** 2 * 18) * 5 - t * 2)
  const value = (a + r) / 4 + 0.5
  const glow = 0.25 + load * 0.75
  return rgb(
    (0.45 + 0.55 * Math.sin(value * 6.28 + 0.0)) * glow,
    (0.25 + 0.35 * Math.sin(value * 6.28 + 2.1)) * glow * (1 - load * 0.5),
    (0.55 + 0.45 * Math.sin(value * 6.28 + 4.2)) * glow,
  )
}

// The fact is worked out once a second, not every frame: it's dozens of strings.
const shownFact = { at: Number.NEGATIVE_INFINITY, index: -1, columns: 0, lines: [] as string[] }

function currentFact(time: number, columns: number) {
  if (fact.skip) {
    fact.skip = false
    fact.changed = time
    fact.index++
  } else if (time - fact.changed > 7000) {
    fact.changed = time
    fact.index++
  }
  if (
    time <= shownFact.at ||
    time - shownFact.at >= 1000 ||
    fact.index !== shownFact.index ||
    columns !== shownFact.columns
  ) {
    const list = facts()
    const line = list.length ? list[fact.index % list.length] : ""
    shownFact.at = time
    shownFact.index = fact.index
    shownFact.columns = columns
    shownFact.lines = line ? wrapText(`✦ ${line}`, columns) : []
  }
  return shownFact.lines
}

const band = { x: 0, y: 0, columns: 0, rows: 0 }
const below = { x: 0, y: 0, columns: 0, rows: 0 }

/**
 * The aura panel: the plasma, the card for what's generating, and a fact. A tall one, on the aura
 * page, lets the plasma take every row the card leaves and leaves the facts to their own panel.
 */
function drawAura(frame: Frame, rect: Rect, tall = false) {
  const inner = panel(frame, rect, tall ? "GPU aura" : "GPU aura · fun facts", PINK)
  if (inner.rows < 2) {
    return
  }
  const lines = currentFact(frame.time, inner.columns)
  const factRows = tall ? 0 : inner.rows >= 24 ? 4 : inner.rows >= 12 ? 3 : inner.rows >= 7 ? 2 : 0
  const gap = inner.rows >= 18 ? 1 : 0
  const card = planGenerating(
    frame.time,
    inner.columns,
    inner.rows - factRows - gap * 2 - Math.min(AURA_MIN, inner.rows),
  )
  band.x = inner.x
  band.y = inner.y
  band.columns = inner.columns
  band.rows = Math.max(
    0,
    Math.min(tall ? inner.rows : AURA_MAX, inner.rows - factRows - card - (card ? gap * 2 : 0)),
  )
  const load = shown.gpu
  plasma.phase += (frame.delta / 1000) * (0.4 + load * 3)
  plasma.load = load
  if (frame.time - plasma.stepped >= stepEvery(load) || frame.time < plasma.stepped) {
    plasma.stepped = frame.time
    plasma.drawn = plasma.phase
  }
  plasma.w = Math.max(1, band.columns)
  plasma.h = Math.max(1, band.rows * 2)
  drawShader(frame, band, shade)
  if (card) {
    below.x = inner.x
    // Rows to spare sit evenly above and below the card, the fact staying put at the bottom.
    const spare = inner.rows - factRows - band.rows - card - gap * 2
    below.y = band.y + band.rows + gap + Math.max(0, Math.floor(spare / 2))
    below.columns = inner.columns
    below.rows = card
    drawGenerating(frame, below)
  }
  const factTop = inner.y + inner.rows - factRows
  for (let at = 0; at < Math.min(factRows, lines.length); at++) {
    text(frame, inner.x, factTop + at, lines[at] ?? "", { fg: at === 0 ? TEXT : MUTED }, inner)
  }
}

export { currentFact, drawAura, stepEvery }
