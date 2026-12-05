import assert from "node:assert/strict"
import { createFilter, createTestApp, drawMatches } from "tui"

const lines = ["apple", "apricot", "banana", "kiwi"]
const filter = createFilter()

const app = createTestApp({
  columns: 20,
  rows: 4,
  view: (frame) => {
    filter.update(lines, "ap")
    for (let row = 0; row < filter.count; row++) {
      drawMatches(frame, 0, row, lines[filter.at(row)] ?? "", "ap")
    }
  },
})

assert.equal(filter.count, 2)
console.log(app.screen().join("\n"))
