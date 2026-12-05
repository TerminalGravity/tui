import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp, type Frame, Listbox } from "tui"

const fruits = ["apple", "banana", "cherry"].map((value) => ({ value, label: value }))
let picked = ""

function view(frame: Frame) {
  Listbox.Root(frame, { items: fruits, onValueChange: (value) => (picked = value) }, (root) =>
    Listbox.Content(root, frame.rect),
  )
}

test("picking a fruit", () => {
  const app = createTestApp({ columns: 20, rows: 3, mouse: true, view })
  assert.deepEqual(app.screen(), [" apple", " banana", " cherry"])
  app.press("down")
  assert.equal(app.cell(1, 1).inverse, true)
  const at = app.find("cherry")
  assert.ok(at)
  app.click(at.x, at.y)
  assert.equal(picked, "cherry")
})
