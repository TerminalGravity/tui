import { type Frame, type Rect, setCell, type StyleInput } from "../../packages/tui/src/index.ts"

// A cell filled from the left by one to seven eighths.
const EIGHTHS = [0x258f, 0x258e, 0x258d, 0x258c, 0x258b, 0x258a, 0x2589]
const FULL = 0x2588

// The two styles a span draws with, built in place so drawing allocates nothing.
const fill: StyleInput = {}
const edge: StyleInput = { inverse: true }

/**
 * A bar from `start` to `end`, in columns from the left of `rect`, with both ends placed to an
 * eighth of a cell: a span in a trace, a task in a timeline, a range on an axis. It fills every
 * row of `rect`, and what falls outside `rect` isn't drawn. A span narrower than an eighth is
 * drawn an eighth wide, and one that starts and ends inside a cell sits against the nearer side
 * of it.
 *
 * `style.fg` is the bar's color and `style.bg` what's behind it; the theme's `primary` by default.
 * The start of a bar is its background drawn over its color, so the cells there are `inverse`.
 * @experimental
 */
function drawSpan(frame: Frame, rect: Rect, start: number, end: number, style?: StyleInput) {
  if (rect.columns <= 0 || !(end > start) || end <= 0 || start >= rect.columns) {
    return
  }
  const from = Math.max(0, Math.round(start * 8))
  const to = Math.min(rect.columns * 8, Math.round(end * 8))
  const input = style ?? frame.theme.primary
  fill.fg = input.fg
  fill.bg = input.bg
  edge.fg = input.fg
  edge.bg = input.bg
  const plain = frame.styles.style(fill)
  const inverse = frame.styles.style(edge)
  // In eighths from the left of `rect`: at least one, and inside it.
  const left = Math.min(from, rect.columns * 8 - 1)
  const right = Math.max(to, left + 1)
  const first = left >> 3
  const last = (right - 1) >> 3
  const before = left & 7
  const after = right - last * 8
  for (let row = 0; row < rect.rows; row++) {
    const y = rect.y + row
    if (first === last) {
      if (!before) {
        setCell(
          frame.cells,
          rect.x + first,
          y,
          after === 8 ? FULL : (EIGHTHS[after - 1] ?? FULL),
          plain,
        )
      } else if (after === 8) {
        setCell(frame.cells, rect.x + first, y, EIGHTHS[before - 1] ?? FULL, inverse)
      } else if (before <= 8 - after) {
        // Inside one cell, nearer its left: as wide as it is, from the left.
        setCell(frame.cells, rect.x + first, y, EIGHTHS[after - before - 1] ?? FULL, plain)
      } else {
        setCell(frame.cells, rect.x + first, y, EIGHTHS[7 - (after - before)] ?? FULL, inverse)
      }
      continue
    }
    setCell(
      frame.cells,
      rect.x + first,
      y,
      before ? (EIGHTHS[before - 1] ?? FULL) : FULL,
      before ? inverse : plain,
    )
    for (let column = first + 1; column < last; column++) {
      setCell(frame.cells, rect.x + column, y, FULL, plain)
    }
    setCell(frame.cells, rect.x + last, y, after === 8 ? FULL : (EIGHTHS[after - 1] ?? FULL), plain)
  }
}

export { drawSpan }
