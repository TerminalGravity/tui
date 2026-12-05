import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createCells,
  createRenderer,
  createStyles,
  createTestApp,
  drawShader,
  rgb,
  setCell,
} from "../src/index.ts"

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8")

test("rgb makes a color from channels of 0 to 1, clamped", () => {
  assert.equal(rgb(1, 0, 0), 0xff0000)
  assert.equal(rgb(0, 0.5, 2), 0x0080ff)
  assert.equal(rgb(-1, 0, 0), 0)
})

test("a packed style keeps its colors in its id, and adds no style", () => {
  const styles = createStyles()
  const before = styles.foregrounds.length
  const id = styles.rgb(0xff0000, 0x0000ff)
  assert.ok(id >= 0x80000000)
  assert.equal(styles.rgb(0xff0000, 0x0000ff), id)
  assert.notEqual(styles.rgb(0x0000ff, 0xff0000), id)
  for (let value = 0; value < 1000; value++) {
    styles.rgb(value * 4099, value * 7919)
  }
  assert.equal(styles.foregrounds.length, before)
})

test("the renderer writes a packed style's colors, and after another only the one that changed", () => {
  const styles = createStyles()
  const renderer = createRenderer(styles)
  const cells = createCells(3, 1)
  setCell(cells, 0, 0, 0x2580, styles.rgb(0xff0000, 0x0000ff))
  setCell(cells, 1, 0, 0x2580, styles.rgb(0xff0000, 0x00ff00))
  setCell(cells, 2, 0, 0x2580, styles.rgb(0xffffff, 0x00ff00))
  const out = text(renderer.render(cells))
  assert.ok(out.includes("\x1b[0;38;2;255;0;0;48;2;0;0;255m▀"), out)
  assert.ok(out.includes("▀\x1b[48;2;0;255;0m▀"), out)
  assert.ok(out.includes("▀\x1b[38;2;255;255;255m▀"), out)
  assert.equal(text(renderer.render(cells)), "\x1b[?2026h\x1b[?25l\x1b[?2026l", "nothing changed")
  const plain = createRenderer(styles, { colors: "256" })
  assert.ok(text(plain.render(cells)).includes("\x1b[0;38;5;196;48;5;21m▀"))
})

test("a shader colors two pixels a cell, in the rect, with the frame's time in seconds", () => {
  const seen: string[] = []
  const app = createTestApp({
    columns: 4,
    rows: 3,
    fps: 60,
    view: (frame) => {
      drawShader(frame, { x: 1, y: 1, columns: 2, rows: 1 }, (x, y, time) => {
        seen.push(`${x},${y},${time}`)
        return y === 0 ? 0xff0000 : 0x0000ff
      })
    },
  })
  app.advance(1500)
  seen.length = 0
  app.advance(500)
  assert.deepEqual(seen.toSorted(), ["0,0,2", "0,1,2", "1,0,2", "1,1,2"])
  assert.deepEqual(app.screen(), ["", " ▀▀", ""])
})

test("a shader's colors are dithered: a shade between two levels is drawn as a mix of both", () => {
  // Halfway between two of the 32 levels.
  const between = Math.round((10.5 * 255) / 31)
  const gray = (between << 16) | (between << 8) | between
  const ids = new Set<number>()
  const app = createTestApp({
    columns: 4,
    rows: 2,
    view: (frame) => {
      drawShader(frame, frame.rect, () => gray)
      for (let at = 0; at < 8; at++) {
        ids.add(frame.cells.styles[at] ?? 0)
      }
    },
  })
  app.settle()
  assert.ok(ids.size > 1, "more than one shade")
})
