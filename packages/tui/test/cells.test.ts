import assert from "node:assert/strict"
import { test } from "node:test"
import { createCells, createStyles, drawBox, fill, rowText, write } from "../src/index.ts"

test("writes clip to the edge, and a wide character never splits", () => {
  const cells = createCells(5, 1)
  assert.equal(write(cells, 0, 0, "ab漢字"), 5, "after the space that took the cut-off half")
  assert.equal(rowText(cells, 0), "ab漢 ")
  write(cells, 4, 0, "漢")
  assert.equal(rowText(cells, 0), "ab漢 ", "the last column can't hold half of it")
})

test("overwriting half of a wide character clears the other half", () => {
  const cells = createCells(4, 1)
  write(cells, 0, 0, "漢字")
  write(cells, 1, 0, "x")
  assert.equal(rowText(cells, 0), " x字")
  write(cells, 2, 0, "y")
  assert.equal(rowText(cells, 0), " xy ")
})

test("control characters are drawn as symbols, never sent", () => {
  const cells = createCells(6, 1)
  write(cells, 0, 0, "a\x1b[2Jb")
  assert.equal(rowText(cells, 0), "a␛[2Jb")
})

test("emoji clusters live in one cell pair", () => {
  const cells = createCells(4, 1)
  write(cells, 0, 0, "👨‍👩‍👧!")
  assert.equal(rowText(cells, 0), "👨‍👩‍👧! ")
})

test("a box draws its border and title, and gives the inside", () => {
  const cells = createCells(12, 3)
  const styles = createStyles()
  const inside = drawBox(
    cells,
    { x: 0, y: 0, columns: 12, rows: 3 },
    { title: "Chat", style: styles.style({ dim: true }) },
  )
  write(cells, inside.x, inside.y, "hi", 0, inside.x + inside.columns)
  assert.deepEqual(
    [0, 1, 2].map((row) => rowText(cells, row)),
    ["╭ Chat ────╮", "│hi        │", "╰──────────╯"],
  )
  fill(cells, inside)
  assert.equal(rowText(cells, 1), "│          │")
})
