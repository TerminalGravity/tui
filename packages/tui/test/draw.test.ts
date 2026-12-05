import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createCanvas,
  createChart,
  createCells,
  createStyles,
  createTestApp,
  drawCanvas,
  drawMeter,
  drawSparkline,
  rowText,
  setCell,
  write,
} from "../src/index.ts"

const RED = 0xff0000
const BLUE = 0x0000ff

test("a blocks canvas packs two pixels into each cell, and leaves empty cells as they were", () => {
  const canvas = createCanvas()
  let styles: number[] = []
  const app = createTestApp({
    columns: 5,
    rows: 2,
    view: (frame) => {
      frame.cells.chars.fill(0x2e)
      canvas.resize(4, 1)
      canvas.set(0, 0, RED)
      canvas.set(1, 1, RED)
      canvas.set(2, 0, RED)
      canvas.set(2, 1, RED)
      canvas.set(3, 0, RED)
      canvas.set(3, 1, BLUE)
      // Outside: left out.
      canvas.set(9, 0, RED)
      canvas.set(-1, 0, RED)
      drawCanvas(frame, { x: 0, y: 0, columns: 5, rows: 2 }, canvas)
      styles = [frame.styles.colors(RED, -1), frame.styles.colors(RED, BLUE)]
      assert.equal(frame.cells.styles[0], styles[0])
      assert.equal(frame.cells.styles[3], styles[1])
    },
  })
  assert.deepEqual(app.screen(), ["▀▄█▀.", "....."])
  assert.notEqual(styles[0], styles[1])
})

test("a braille canvas packs 2 by 4 dots into each cell", () => {
  const canvas = createCanvas("braille")
  const app = createTestApp({
    columns: 2,
    rows: 1,
    view: (frame) => {
      canvas.resize(2, 1)
      assert.equal(canvas.width, 4)
      assert.equal(canvas.height, 4)
      // The left column of the first cell, and the bottom right dot of the second.
      canvas.line(0, 0, 0, 3, RED)
      canvas.set(3, 3, RED)
      drawCanvas(frame, frame.rect, canvas)
    },
  })
  assert.deepEqual(app.screen(), ["⡇⢀"])
})

test("lines, rects and circles stay on the canvas whatever they're given", () => {
  const canvas = createCanvas()
  canvas.resize(8, 4)
  canvas.line(0, 0, 7, 7, RED)
  for (let step = 0; step < 8; step++) {
    assert.equal(canvas.get(step, step), RED)
  }
  canvas.clear()
  canvas.line(-100, 3, 100, 3, BLUE)
  assert.equal(canvas.get(0, 3), BLUE)
  assert.equal(canvas.get(7, 3), BLUE)
  canvas.line(0, 0, Number.NaN, 1, RED)
  canvas.clear()
  canvas.line(2, 0, 2, 1e12, RED)
  assert.equal(canvas.get(2, 7), RED)
  canvas.clear()
  canvas.rect(-2, -2, 4, 4, RED)
  assert.equal(canvas.get(1, 1), RED)
  assert.equal(canvas.get(2, 2), -1)
  canvas.clear()
  canvas.circle(4, 4, 2, BLUE)
  assert.equal(canvas.get(4, 4), BLUE)
  assert.equal(canvas.get(3, 3), BLUE)
  assert.equal(canvas.get(1, 4), -1)
  assert.equal(canvas.get(0, 0), -1)
  canvas.circle(4, 4, Number.POSITIVE_INFINITY, RED)
  canvas.clear(BLUE)
  assert.equal(canvas.get(0, 0), BLUE)
})

test("a canvas keeps its pixels' memory while its size stays", () => {
  const canvas = createCanvas()
  canvas.resize(4, 2)
  const pixels = canvas.pixels()
  canvas.resize(4, 2)
  assert.equal(canvas.pixels(), pixels)
  canvas.resize(5, 2)
  assert.notEqual(canvas.pixels(), pixels)
  assert.equal(canvas.width, 5)
  assert.equal(canvas.height, 4)
})

test("a meter fills in eighths of a cell, and clamps what it's given", () => {
  const values = [0, 0.5, 0.55, 1, 2, -1, Number.NaN]
  const app = createTestApp({
    columns: 4,
    rows: values.length,
    view: (frame) => {
      values.forEach((value, row) => drawMeter(frame, { x: 0, y: row, columns: 4, rows: 1 }, value))
    },
  })
  assert.deepEqual(app.screen(), ["░░░░", "██░░", "██▎░", "████", "████", "░░░░", "░░░░"])
})

test("a sparkline shows the newest values at the right, rising through its rows", () => {
  const app = createTestApp({
    columns: 5,
    rows: 2,
    view: (frame) => {
      drawSparkline(frame, frame.rect, [99, 0, 2, Number.NaN, 8, 16])
    },
  })
  // 99 is too old to fit; 16, the largest shown, fills both rows.
  assert.deepEqual(app.screen(), ["    █", " ▂ ██"])
  const flat = createTestApp({
    columns: 3,
    rows: 1,
    view: (frame) => drawSparkline(frame, frame.rect, [5, 5], { min: 5 }),
  })
  assert.deepEqual(flat.screen(), [""])
})

test("setCell writes one cell and mends the wide character it breaks", () => {
  const cells = createCells(4, 1)
  write(cells, 0, 0, "界a")
  setCell(cells, 1, 0, 0x78)
  setCell(cells, 9, 0, 0x78)
  assert.equal(rowText(cells, 0), " xa ")
})

test("a color pair is one style however often it's asked for", () => {
  const styles = createStyles()
  const id = styles.colors(0x123456, -1)
  assert.equal(styles.colors(0x123456, -1), id)
  assert.equal(styles.style({ fg: "#123456" }), id)
  assert.equal(styles.colors(-1, -1), 0)
})

test("an app at fps draws a frame each time its clock moves, with its time and delta", () => {
  const seen: number[][] = []
  const app = createTestApp({
    fps: 60,
    columns: 10,
    rows: 1,
    view: (frame) => {
      seen.push([frame.time, frame.delta])
    },
  })
  app.advance(16)
  app.advance(17)
  assert.deepEqual(seen, [
    [0, 0],
    [16, 16],
    [33, 17],
  ])
  const still: number[] = []
  const calm = createTestApp({ view: (frame) => still.push(frame.time) })
  calm.advance(100)
  assert.deepEqual(still, [0])
})

test("a chart draws each series as a line, with the axis labeled by the top and bottom", () => {
  const chart = createChart()
  let styles: number[] = []
  const app = createTestApp({
    columns: 8,
    rows: 3,
    view: (frame) => {
      chart.draw(frame, frame.rect, {
        series: [{ values: [0, 10] }, { values: [10, Number.NaN, 0], style: { fg: 1 } }],
      })
      styles = [frame.styles.style(frame.theme.primary), frame.styles.style({ fg: 1 })]
    },
  })
  const screen = app.screen()
  assert.equal(screen[0]?.slice(0, 3), "10┤")
  assert.equal(screen[1]?.slice(0, 3), "  │")
  assert.equal(screen[2]?.slice(0, 3), " 0┤")
  // The first series rises from the bottom left to the top right; the second has only its ends.
  assert.ok(/[⠀-⣿]/.test(screen[1]?.slice(3) ?? ""))
  assert.equal(app.frame.cells.styles[2 * 8 + 3], styles[0])
  assert.equal(app.frame.cells.styles[3], styles[1])
})

test("a chart with nothing to show, or one value, still draws its axis", () => {
  const chart = createChart()
  const app = createTestApp({
    columns: 6,
    rows: 2,
    view: (frame) => {
      chart.draw(frame, frame.rect, { series: [{ values: [Number.NaN] }, { values: [] }] })
    },
  })
  assert.deepEqual(app.screen(), ["1┤", "0┤"])
  const flat = createTestApp({
    columns: 6,
    rows: 2,
    view: (frame) =>
      chart.draw(frame, frame.rect, { series: [{ values: [5] }], format: (v) => `${v}%` }),
  })
  assert.equal(flat.screen()[0]?.slice(0, 3), "6%┤")
})
