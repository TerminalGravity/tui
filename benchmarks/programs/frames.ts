import {
  clear,
  createCells,
  createRenderer,
  createStyles,
  write,
} from "../../packages/tui/src/index.ts"

const columns = 120
const rows = 40
const styles = createStyles()
const renderer = createRenderer(styles)
const cells = createCells(columns, rows)
const lines: string[] = Array.from(
  { length: 10000 },
  (_, index) => `row ${index} | ${index % 3 ? "passed" : "failed"} | ${index % 997}ms`,
)
const times: number[] = []

for (let frame = 0; frame < 2000; frame++) {
  const started = performance.now()
  clear(cells)
  const offset = frame % (lines.length - rows)
  for (let row = 0; row < rows - 1; row++) {
    write(cells, 0, row, lines[offset + row] ?? "", 0, columns)
  }
  write(cells, 0, rows - 1, `frame ${frame} offset ${offset}`, 0, columns)
  renderer.render(cells, null)
  times.push(performance.now() - started)
}
const sorted = times.toSorted((a, b) => a - b)
const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
console.log(JSON.stringify({ p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] }))
