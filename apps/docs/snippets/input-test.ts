import assert from "node:assert/strict"
import { createTestApp, Input } from "tui"

const state = { value: "" }

const app = createTestApp({
  columns: 20,
  rows: 1,
  view: (frame) => {
    Input.Root(
      frame,
      {
        id: "name",
        label: "Name",
        value: state.value,
        placeholder: "Name",
        onValueChange: (value) => {
          state.value = value
        },
      },
      (root) => Input.Field(root, frame.rect),
    )
  },
})

app.type("Ada")
assert.equal(state.value, "Ada")
assert.deepEqual(app.screen(), ["Ada"])
console.log(app.screen().join("\n"))
