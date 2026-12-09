import {
  type Color,
  drawBox,
  drawMeter,
  type Frame,
  type Rect,
  text,
} from "../../../packages/tui/src/index.ts"
import { FAINT, heat, MUTED, TEAL, TEXT } from "../core/theme.ts"

/** A bordered panel; the focused one has a teal border and ▸ before its title. */
function panel(frame: Frame, rect: Rect, title: string, color: Color, focused = false) {
  return drawBox(frame.cells, rect, {
    style: frame.styles.style({ fg: focused ? TEAL : FAINT }),
    title: focused ? `▸${title}` : title,
    titleStyle: frame.styles.style({ fg: focused ? TEAL : color, bold: true }),
  })
}

function label(
  frame: Frame,
  x: number,
  y: number,
  name: string,
  value: string,
  clip: Rect,
  color: Color = TEXT,
) {
  const end = text(frame, x, y, name, { fg: MUTED }, clip)
  return text(frame, end + 1, y, value, { fg: color, bold: true }, clip)
}

function meterRow(
  frame: Frame,
  rect: Rect,
  y: number,
  name: string,
  share: number,
  value: string,
  color?: Color,
  widths?: { name: number; value: number },
) {
  if (y >= rect.y + rect.rows) {
    return
  }
  const nameWidth = Math.max(widths?.name ?? 9, name.length + 1)
  const valueWidth = Math.max(widths?.value ?? 7, value.length + 1)
  text(frame, rect.x, y, name, { fg: MUTED }, rect)
  const fill = color ?? heat(share)
  drawMeter(
    frame,
    {
      x: rect.x + nameWidth,
      y,
      columns: Math.max(0, rect.columns - nameWidth - valueWidth),
      rows: 1,
    },
    share,
    { style: { fg: fill }, track: { fg: "#262626" } },
  )
  const right = rect.x + rect.columns
  text(frame, right - value.length, y, value, { fg: fill, bold: true }, rect)
}

export { label, meterRow, panel }
