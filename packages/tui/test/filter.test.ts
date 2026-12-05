import assert from "node:assert/strict"
import { test } from "node:test"
import { createFilter, createTestApp, drawMatches, findMatch, Table } from "../src/index.ts"

const WORDS = ["api", "Auth", "error", "GET", "post", "timeout", "ok", "slow", "😀", "日本"]

/** Lines made of words, the same every run. */
function linesOf(count: number, seed = 7) {
  let state = seed
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const lines: string[] = []
  for (let index = 0; index < count; index++) {
    const words: string[] = []
    for (let word = 0; word < 4; word++) {
      words.push(WORDS[Math.floor(random() * WORDS.length)] ?? "")
    }
    lines.push(words.join(" "))
  }
  return lines
}

/** What the filter should find, the slow way. */
function expected(lines: readonly string[], query: string) {
  const out: number[] = []
  lines.forEach((line, index) => {
    if (!query || findMatch(line, query) >= 0) {
      out.push(index)
    }
  })
  return out
}

function matches(filter: ReturnType<typeof createFilter>) {
  const out: number[] = []
  for (let index = 0; index < filter.count; index++) {
    out.push(filter.at(index))
  }
  return out
}

test("a query without a capital ignores case; one with a capital matches it", () => {
  assert.equal(findMatch("Request TIMEOUT", "timeout"), 8)
  assert.equal(findMatch("Request TIMEOUT", "Timeout"), -1)
  assert.equal(findMatch("Request Timeout", "Timeout"), 8)
  assert.equal(findMatch("a b a", "a", 1), 4)
  assert.equal(findMatch("abc", ""), -1)
})

test("a filter finds every match however its work is split, as the list grows and the query changes", () => {
  const lines = linesOf(5000)
  const filter = createFilter()
  const settle = (query: string) => {
    // No time at all: a batch of lines an update.
    let updates = 0
    while (!filter.done || updates === 0) {
      filter.update(lines, query, 0)
      updates++
      assert.ok(updates < 1000)
    }
    assert.deepEqual(matches(filter), expected(lines, query), query)
  }
  settle("")
  assert.equal(filter.count, 5000)
  settle("e")
  settle("er")
  settle("error")
  // Lines arrive while it's narrowing.
  filter.update(lines, "error t", 0)
  lines.push(...linesOf(3000, 11))
  settle("error ti")
  settle("o")
  settle("GET")
  settle("GET p")
  settle("get")
  settle("日本")
  settle("")
})

test("an update that finishes says whether the matches changed", () => {
  const lines = ["one", "two", "three"]
  const filter = createFilter()
  assert.equal(filter.update(lines, "t"), true)
  assert.deepEqual(matches(filter), [1, 2])
  assert.equal(filter.update(lines, "t"), false)
  lines.push("ten")
  assert.equal(filter.update(lines, "t"), true)
  assert.deepEqual(matches(filter), [1, 2, 3])
})

test("drawMatches styles each match's cells, after wide characters too", () => {
  let match = 0
  const app = createTestApp({
    columns: 20,
    rows: 1,
    view: (frame) => {
      match = frame.styles.style(frame.theme.match)
      drawMatches(frame, 0, 0, "日本 ab AB ab", "ab")
    },
  })
  assert.deepEqual(app.screen(), ["日本 ab AB ab"])
  const styles = Array.from(app.frame.cells.styles.subarray(0, 13), (id) => (id === match ? 1 : 0))
  assert.deepEqual(styles, [0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 0, 1, 1])
})

test("a table of many rows moves by key without searching them all", () => {
  const rows = Array.from({ length: 200_000 }, (_, index) => ({
    value: String(index),
    cells: [`row ${index}`],
  }))
  const app = createTestApp({
    columns: 20,
    rows: 4,
    view: (frame) =>
      Table.Root(frame, { id: "big", columns: [{ label: "Row" }], rows }, (root) =>
        Table.Content(root, frame.rect),
      ),
  })
  app.press("end")
  assert.deepEqual(app.screen().slice(1), ["row 199997", "row 199998", "row 199999"])
  app.press("up")
  app.press("pageup")
  assert.equal(app.screen()[1], "row 199988")
})
