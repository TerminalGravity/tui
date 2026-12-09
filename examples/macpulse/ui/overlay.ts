import { drawBox, type Frame, text, truncate } from "../../../packages/tui/src/index.ts"
import { AMBER, FAINT, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { ui } from "../core/ui.ts"

// What sits over the dashboard: a question before an action, or the keys, on ?.

const HELP: [string, string][] = [
  ["", "anywhere"],
  ["tab ⇧tab", "move the focus: who, models, replies"],
  ["click", "focus a panel, pick a row"],
  ["1  3", "overview, machine at full size"],
  ["+  -", "zoom the replies in and out"],
  ["s", "sort who by memory, GPU or CPU"],
  ["p", "pause"],
  ["f", "next fun fact"],
  ["x", "dismiss the warning"],
  ["?", "this help"],
  ["q", "quit"],
  ["", "who"],
  ["↑↓ jk", "pick a row"],
  ["⏎", "details of the row: pids, memory, what it calls"],
  ["→  ←", "unfold or fold a group"],
  ["", "models"],
  ["↑↓", "pick a model"],
  ["⏎", "its replies"],
  ["u", "unload it, after asking"],
  ["", "replies"],
  ["←→", "pick a reply; the pointer works too"],
  ["esc", "let go of it"],
]

/** A box in the middle of the screen, `columns` wide and `rows` tall, cleared; its inside. */
function dialog(frame: Frame, columns: number, rows: number, title: string) {
  const width = Math.min(columns, frame.rect.columns - 4)
  const height = Math.min(rows, frame.rect.rows - 2)
  const rect = {
    x: Math.floor((frame.rect.columns - width) / 2),
    y: Math.floor((frame.rect.rows - height) / 2),
    columns: width,
    rows: height,
  }
  for (let row = 0; row < rect.rows; row++) {
    text(frame, rect.x, rect.y + row, " ".repeat(rect.columns), { bg: "#101414" }, frame.rect)
  }
  return drawBox(frame.cells, rect, {
    style: frame.styles.style({ fg: TEAL, bg: "#101414" }),
    title: ` ${title} `,
    titleStyle: frame.styles.style({ fg: TEAL, bg: "#101414", bold: true }),
  })
}

function drawOverlay(frame: Frame) {
  const ask = ui.confirm
  if (ask) {
    const inner = dialog(frame, 70, ask.lines.length + 6, ask.act ? "Are you sure?" : "Can't")
    let y = inner.y + 1
    text(
      frame,
      inner.x + 1,
      y++,
      truncate(ask.title, inner.columns - 2),
      { fg: TEXT, bold: true, bg: "#101414" },
      inner,
    )
    for (const line of ask.lines) {
      text(
        frame,
        inner.x + 1,
        y++,
        truncate(line, inner.columns - 2),
        { fg: line.startsWith("in use") ? AMBER : MUTED, bg: "#101414" },
        inner,
      )
    }
    const buttons = ask.act ? `esc cancel    ⏎ ${ask.act.toLowerCase()}` : "esc close"
    text(
      frame,
      inner.x + inner.columns - buttons.length - 1,
      inner.y + inner.rows - 1,
      buttons,
      { fg: TEAL, bold: true, bg: "#101414" },
      inner,
    )
    return
  }
  if (ui.help) {
    const inner = dialog(frame, 64, HELP.length + 3, "macpulse keys")
    let y = inner.y + 1
    for (const [keys, what] of HELP) {
      if (y >= inner.y + inner.rows) {
        break
      }
      if (!keys) {
        text(
          frame,
          inner.x + 1,
          y++,
          what.toUpperCase(),
          { fg: FAINT, bold: true, bg: "#101414" },
          inner,
        )
        continue
      }
      text(frame, inner.x + 2, y, keys, { fg: TEAL, bold: true, bg: "#101414" }, inner)
      text(
        frame,
        inner.x + 14,
        y++,
        truncate(what, inner.columns - 15),
        { fg: TEXT, bg: "#101414" },
        inner,
      )
    }
  }
}

export { drawOverlay, HELP }
