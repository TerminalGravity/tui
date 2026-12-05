import {
  clear,
  createCells,
  createRenderer,
  createStyles,
  drawBox,
  wrap,
  write,
} from "../packages/tui/src/index.ts"

const columns = 200
const rows = 60
const styles = createStyles()
const renderer = createRenderer(styles)
const cells = createCells(columns, rows)
const paragraph =
  "Keyboard navigation, focus between panes, lists, scrolling, text input and dialogs live in core. 漢字 and emoji 👍🏽 wrap correctly. "
const transcript = wrap(paragraph.repeat(40), columns - 4)
const cjk = wrap(
  "Keyboard navigation, focus between panes, lists, scrolling, text input 漢字 and 漢字 live in core. ".repeat(
    40,
  ),
  columns - 4,
)
const emoji = wrap(
  "Keyboard navigation, focus between panes, lists, scrolling, text input 👍🏽 and 👍🏽 live in core. ".repeat(
    40,
  ),
  columns - 4,
)
const ascii = wrap(
  "Keyboard navigation, focus between panes, lists, scrolling, text input and dialogs live in core. ".repeat(
    40,
  ),
  columns - 4,
)

function time(label: string, runs: number, fn: (index: number) => void) {
  for (let i = 0; i < 200; i++) {
    fn(i)
  }
  const t = process.hrtime.bigint()
  for (let i = 0; i < runs; i++) {
    fn(i)
  }
  console.log(label.padEnd(24), (Number(process.hrtime.bigint() - t) / 1e3 / runs).toFixed(1), "µs")
}
function rowsOf(lines: string[], scroll: number) {
  clear(cells)
  for (let row = 0; row < rows - 2; row++) {
    write(cells, 1, 1 + row, lines[(row + scroll) % lines.length], 0)
  }
}
time("clear", 5000, () => clear(cells))
time("drawBox", 5000, () => drawBox(cells, { x: 0, y: 0, columns, rows }, { title: "Chat" }))
time("write rows, mixed", 3000, (i) => rowsOf(transcript, i))
time("write rows, ascii", 3000, (i) => rowsOf(ascii, i))
time("render unchanged", 3000, () => renderer.render(cells))
let flip = 0
time("render all rows, mixed", 2000, () => {
  rowsOf(transcript, flip++)
  renderer.render(cells)
})
time("render all rows, ascii", 2000, () => {
  rowsOf(ascii, flip++)
  renderer.render(cells)
})
time("render all rows, cjk", 2000, () => {
  rowsOf(cjk, flip++)
  renderer.render(cells)
})
time("render all rows, emoji", 2000, () => {
  rowsOf(emoji, flip++)
  renderer.render(cells)
})
time("write rows, cjk", 3000, (i) => rowsOf(cjk, i))
time("write rows, emoji", 3000, (i) => rowsOf(emoji, i))
