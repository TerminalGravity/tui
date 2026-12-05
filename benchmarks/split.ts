import {
  clear,
  createCells,
  createRenderer,
  createStyles,
  widthOf,
  write,
} from "../packages/tui/src/index.ts"
const cells = createCells(200, 60)
const renderer = createRenderer(createStyles())
const line =
  "Keyboard navigation, focus between panes, lists, scrolling, text input and dialogs live in core. 漢字 and emoji wrap correctly. abcdefghijklmnopqrstuvwxyz0123456789 abcdefghijklmnopqrstuvwx"
function time(label: string, runs: number, fn: () => void) {
  for (let i = 0; i < 100; i++) {
    fn()
  }
  const t = process.hrtime.bigint()
  for (let i = 0; i < runs; i++) {
    fn()
  }
  console.log(label.padEnd(20), (Number(process.hrtime.bigint() - t) / 1e3 / runs).toFixed(1), "µs")
}
time("clear", 5000, () => clear(cells))
time("write 60 rows", 2000, () => {
  for (let r = 0; r < 60; r++) {
    write(cells, 0, r, line, 0)
  }
})
time("widthOf 60 rows", 2000, () => {
  let n = 0
  for (let r = 0; r < 60; r++) {
    n += widthOf(line)
  }
  if (n < 0) {
    console.log(n)
  }
})
renderer.render(cells)
time("render unchanged", 5000, () => {
  renderer.render(cells)
})
