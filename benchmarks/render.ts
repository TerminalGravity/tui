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
const border = styles.style({ fg: "#6b6b6b" })
const accent = styles.style({ fg: "#3291ff", bold: true })
const renderer = createRenderer(styles)
const cells = createCells(columns, rows)
const paragraph =
  "Keyboard navigation, focus between panes, lists, scrolling, text input and dialogs live in core. 漢字 and emoji 👍🏽 wrap correctly. "
const transcript = wrap(paragraph.repeat(40), columns - 4)

function frame(scroll: number, draft: string) {
  clear(cells)
  const inside = drawBox(cells, { x: 0, y: 0, columns, rows }, { title: "Chat", style: border })
  for (let row = 0; row < inside.rows - 1; row++) {
    write(cells, inside.x + 1, inside.y + row, transcript[(row + scroll) % transcript.length], 0)
  }
  write(cells, inside.x + 1, inside.y + inside.rows - 1, "❯ " + draft, accent)
  return renderer.render(cells, { x: 3 + draft.length, y: rows - 2 })
}

function bench(label: string, frames: number, step: (index: number) => Uint8Array) {
  let bytes = 0
  for (let index = 0; index < 200; index++) {
    step(index)
  }
  const started = process.hrtime.bigint()
  for (let index = 0; index < frames; index++) {
    bytes += step(index).length
  }
  const micros = Number(process.hrtime.bigint() - started) / 1e3 / frames
  console.log(
    `${label.padEnd(26)} ${micros.toFixed(1).padStart(7)} µs/frame  ${Math.round(bytes / frames)} bytes/frame`,
  )
}

let draft = ""
bench("typing (one cell changes)", 5000, (index) => {
  draft = index % 100 === 0 ? "" : draft + "x"
  return frame(0, draft)
})
bench("scrolling (every row)", 2000, (index) => frame(index, "hello"))
bench("unchanged", 5000, () => frame(0, "hello"))
