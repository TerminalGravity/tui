import type { Canvas, Frame, Rect } from "../../packages/tui/src/index.ts"
import { setCell } from "../../packages/tui/src/index.ts"

const BRAILLE = 0x2800
// The dot of each pixel in a braille cell, by row then column.
const DOTS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]

/**
 * Puts a braille canvas on the screen over a background color of the app's own, so the picture
 * is the same whatever the terminal's theme is. A cell with no dots set is left as it was.
 */
function drawBraille(frame: Frame, rect: Rect, canvas: Canvas, back: number) {
  const pixels = canvas.pixels()
  const width = canvas.width
  const columns = Math.min(rect.columns, width >> 1)
  const rows = Math.min(rect.rows, canvas.height >> 2)
  const styles = frame.styles
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let dots = 0
      let color = -1
      for (let dot = 0; dot < 8; dot++) {
        const value = pixels[(row * 4 + (dot >> 1)) * width + column * 2 + (dot & 1)] ?? -1
        if (value !== -1) {
          dots |= DOTS[dot] ?? 0
          if (color === -1) {
            color = value
          }
        }
      }
      if (dots) {
        setCell(
          frame.cells,
          rect.x + column,
          rect.y + row,
          BRAILLE + dots,
          styles.colors(color, back),
        )
      }
    }
  }
}

export { drawBraille }
