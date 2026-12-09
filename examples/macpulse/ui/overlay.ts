import { drawBox, type Frame, text, truncate } from "../../../packages/tui/src/index.ts"
import { wrapText } from "../core/format.ts"
import { AMBER, FAINT, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { ui } from "../core/ui.ts"
import { pages } from "./page.ts"

// What sits over the dashboard: a question before an action, or the keys, on ?.

const HELP: [string, string][] = [
  ["", "anywhere"],
  ["tab ⇧tab", "move the focus between models and replies"],
  ["click", "focus a panel, pick a row"],
  ["1 – 9", "pages: work, who, machine, the rest, aura"],
  ["+  -", "zoom the replies in and out"],
  ["s", "sort who by memory, GPU or CPU"],
  ["p", "pause"],
  ["f", "next fun fact"],
  ["x", "dismiss the warning"],
  ["?", "this help"],
  ["q", "quit"],
  ["", "who · 2"],
  ["↑↓ jk", "pick a row; home end pgup pgdn; the wheel"],
  ["⏎  esc", "open or close the row's details: pids, what it calls"],
  ["→  ←", "unfold or fold a group"],
  ["", "models · 1"],
  ["↑↓  m", "pick a model; the wheel over it"],
  ["⏎", "its replies"],
  ["u", "unload it, after asking"],
  ["", "replies · 1"],
  ["↑↓ ←→", "pick a reply or compaction; home end; the wheel"],
  ["click", "pick it on the table, a lane or the chart"],
  ["⏎  2×click", "its details: timing, tokens, context, tools, the gap after"],
  ["esc", "close the details, then let go of it"],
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

/** The help's rows from `from` to `to` in one column of the box, starting at `x`. */
function drawHelp(
  list: [string, string][],
  frame: Frame,
  inner: { x: number; y: number; columns: number; rows: number },
  x: number,
  width: number,
  from: number,
  to: number,
) {
  let y = inner.y + 1
  for (let at = from; at < to; at++) {
    const [keys, what] = list[at] ?? ["", ""]
    if (y >= inner.y + inner.rows) {
      break
    }
    if (!keys) {
      text(frame, x, y++, what.toUpperCase(), { fg: FAINT, bold: true, bg: "#101414" }, inner)
      continue
    }
    text(frame, x + 1, y, keys, { fg: TEAL, bold: true, bg: "#101414" }, inner)
    text(frame, x + 12, y++, truncate(what, width - 13), { fg: TEXT, bg: "#101414" }, inner)
  }
}

function drawOverlay(frame: Frame) {
  const ask = ui.confirm
  if (ask) {
    const width = Math.min(72, frame.rect.columns - 4)
    const lines = ask.lines.flatMap((line) => wrapText(line, width - 4))
    const inner = dialog(
      frame,
      width,
      lines.length + 6,
      ask.act ? "Are you sure?" : "Can't do that",
    )
    let y = inner.y + 1
    text(
      frame,
      inner.x + 1,
      y++,
      truncate(ask.title, inner.columns - 2),
      { fg: TEXT, bold: true, bg: "#101414" },
      inner,
    )
    for (const line of lines) {
      text(
        frame,
        inner.x + 1,
        y++,
        line,
        {
          fg: ask.lines.some((one) => one.startsWith("in use") && one.includes(line.trim()))
            ? AMBER
            : MUTED,
          bg: "#101414",
        },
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
  if (!ui.help) {
    return
  }
  // One column when the screen is tall enough, else two: the dashboard's keys, then the panels'
  // and the pages'.
  const help: [string, string][] = [...HELP]
  for (const page of pages) {
    help.push(["", `${page.name} · ${page.key}`])
    for (const line of page.help) {
      help.push(line)
    }
  }
  const split = help.findIndex(([keys, what]) => !keys && what.startsWith("who"))
  const tall = frame.rect.rows - 2 >= help.length + 3
  if (tall) {
    const inner = dialog(frame, 64, help.length + 3, "macpulse keys")
    drawHelp(help, frame, inner, inner.x, inner.columns, 0, help.length)
    return
  }
  const rows = Math.max(split, help.length - split) + 3
  const inner = dialog(frame, 118, rows, "macpulse keys")
  const half = Math.floor(inner.columns / 2)
  drawHelp(help, frame, inner, inner.x, half, 0, split)
  drawHelp(help, frame, inner, inner.x + half, inner.columns - half, split, help.length)
  if (rows > frame.rect.rows - 2) {
    text(
      frame,
      inner.x + 1,
      inner.y + inner.rows - 1,
      "… make the window taller to see every key",
      { fg: AMBER, bg: "#101414" },
      inner,
    )
  }
}

export { drawOverlay, HELP }
