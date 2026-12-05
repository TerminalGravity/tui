import assert from "node:assert/strict"
import {
  type ChangeDetails,
  controllable,
  createTestApp,
  definePrimitive,
  type PrimitiveContext,
  type RootProps,
  text,
} from "tui"

interface CounterProps extends RootProps {
  value?: number
  defaultValue?: number
  onValueChange?: (value: number, details: ChangeDetails) => void
}

const Counter = definePrimitive({
  name: "counter",
  state: (context: PrimitiveContext<CounterProps>) => ({
    value: controllable(
      context,
      "value",
      (props) => props.value,
      context.props().defaultValue ?? 0,
      (props, value, details) => props.onValueChange?.(value, details),
    ),
  }),
  api: () => ({}),
  slots: (slot, Root) => {
    const View = slot("view", {
      focusable: true,
      keys: (key, view) => {
        if (key.name !== "char" || key.text !== " ") {
          return false
        }
        view.state.value.set(view.state.value.get() + 1, "item-press", key)
        return true
      },
      draw: (view) => {
        text(view.frame, view.rect.x, view.rect.y, String(view.state.value.get()))
      },
    })
    return { Root, View }
  },
})

const app = createTestApp({
  columns: 10,
  rows: 1,
  view: (frame) => {
    Counter.Root(frame, { id: "count", defaultValue: 0 }, (root) => Counter.View(root, frame.rect))
  },
})

app.press(" ")
assert.equal(app.screen()[0], "1")
console.log(app.screen().join("\n"))
