import assert from "node:assert/strict"
import { createTestApp, type Frame, Input, Listbox, split } from "tui"

const fruits = ["Apple", "Banana", "Cherry"]
const state = { query: "", picked: "" }

function view(frame: Frame) {
  const [search, results] = split(frame.rect, "rows", [1, -1])
  Input.Root(
    frame,
    {
      id: "search",
      label: "Filter",
      value: state.query,
      placeholder: "Filter",
      onValueChange: (value) => {
        state.query = value
      },
    },
    (root) => Input.Field(root, search),
  )
  const items = fruits
    .filter((fruit) => fruit.toLowerCase().includes(state.query.toLowerCase()))
    .map((fruit) => ({ value: fruit, label: fruit }))
  Listbox.Root(
    frame,
    {
      id: "fruits",
      label: "Fruit",
      items,
      onValueChange: (value) => {
        state.picked = value
      },
    },
    (root) => Listbox.Content(root, results),
  )
}

const app = createTestApp({ columns: 30, rows: 5, view })
app.type("ban")
app.press("tab")
app.press("enter")
assert.equal(state.picked, "Banana")
console.log(state.picked)
