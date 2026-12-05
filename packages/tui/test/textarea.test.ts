import assert from "node:assert/strict"
import { test } from "node:test"
import { createAgent } from "../src/agent/agent.ts"
import { createTestApp, type Frame, type Rect, Textarea, type TextareaProps } from "../src/index.ts"

function textarea(props: TextareaProps, rect: Rect = { x: 0, y: 0, columns: 10, rows: 3 }) {
  const state = { value: props.defaultValue ?? "", submitted: [] as string[], rows: 0 }
  const app = createTestApp({
    columns: rect.columns,
    rows: rect.rows,
    view: (frame: Frame) =>
      Textarea.Root(
        frame,
        {
          id: "message",
          value: state.value,
          onValueChange: (value) => (state.value = value),
          ...props,
        },
        (root) => {
          state.rows = root.api.rows(rect.columns)
          Textarea.Field(root, rect)
        },
      ),
  })
  return { app, state }
}

test("text wraps after the last space that fits, and a long word anywhere", () => {
  const { app, state } = textarea({})
  app.type("hello there world")
  assert.deepEqual(app.screen(), ["hello", "there", "world"])
  assert.equal(state.rows, 3)
  assert.deepEqual(app.frame.cursor, { x: 5, y: 2 })
  app.press("ctrl+u")
  app.type("abcdefghijklm")
  assert.deepEqual(app.screen(), ["abcdefghij", "klm", ""])
})

test("Enter submits; Shift+Enter, Alt+Enter and Ctrl+J start a line; a paste keeps its lines", () => {
  const submitted: string[] = []
  const { app, state } = textarea({ onSubmit: (value) => submitted.push(value) })
  app.type("one")
  app.press("shift+newline")
  app.input("\x1b\r")
  app.input("\n")
  app.input("\x1b[200~two\r\nthree\x1b[201~")
  assert.equal(state.value, "one\n\n\ntwo\nthree")
  app.press("enter")
  assert.deepEqual(submitted, ["one\n\n\ntwo\nthree"])
  // Without onSubmit, Enter starts a line too.
  const plain = textarea({})
  plain.app.type("a")
  plain.app.press("enter")
  plain.app.type("b")
  assert.equal(plain.state.value, "a\nb")
})

test("a line's edits stay on it, and the arrows and Backspace cross line breaks", () => {
  const { app, state } = textarea({ defaultValue: "first\nsecond" })
  app.press("ctrl+a")
  assert.deepEqual(app.frame.cursor, { x: 0, y: 1 })
  app.press("backspace")
  assert.equal(state.value, "firstsecond")
  app.press("enter")
  app.press("ctrl+k")
  assert.equal(state.value, "first\n")
  app.press("left")
  app.press("ctrl+u")
  assert.equal(state.value, "\n")
  app.press("delete")
  assert.equal(state.value, "")
})

test("typing at the start of text that begins with a line break goes before it", () => {
  const { app, state } = textarea({ defaultValue: "\nabc" })
  app.press("up")
  assert.deepEqual(app.frame.cursor, { x: 0, y: 0 })
  app.type("x")
  assert.equal(state.value, "x\nabc")
  assert.deepEqual(app.frame.cursor, { x: 1, y: 0 })
})

test("Up and Down keep their column across rows, and leave the first and last row to the app", () => {
  let history = 0
  const app = createTestApp({
    columns: 10,
    rows: 3,
    view: (frame) =>
      Textarea.Root(frame, { id: "m", defaultValue: "abcdef\nab\nabcdef" }, (root) =>
        Textarea.Field(root, frame.rect),
      ),
    keys: (key) => {
      if (key.name === "up") {
        history++
        return true
      }
      return false
    },
  })
  app.press("left")
  app.press("left")
  assert.deepEqual(app.frame.cursor, { x: 4, y: 2 })
  app.press("up")
  assert.deepEqual(app.frame.cursor, { x: 2, y: 1 }, "as far as the shorter line goes")
  app.press("up")
  assert.deepEqual(app.frame.cursor, { x: 4, y: 0 }, "back to the column it started in")
  assert.equal(history, 0)
  app.press("up")
  assert.equal(history, 1)
})

test("it scrolls to keep the cursor in view, and an agent can set and submit it", () => {
  const { app } = textarea({ defaultValue: "1\n2\n3\n4\n5" })
  assert.deepEqual(app.screen(), ["3", "4", "5"])
  app.press("up")
  app.press("up")
  app.press("up")
  assert.deepEqual(app.screen(), ["2", "3", "4"])
  const submitted: string[] = []
  const agent = createAgent(textarea({ onSubmit: (value) => submitted.push(value) }).app)
  const result = agent.act({
    steps: [
      { ref: "message", action: "setValue", args: ["two\nlines"] },
      { ref: "message", action: "submit", args: [] },
    ],
  })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(submitted, ["two\nlines"])
  assert.deepEqual(result.snapshot.screen, ["two", "lines", ""])
})

test("Ctrl+J starts a line as the kitty keyboard protocol sends it too", () => {
  const { app, state } = textarea({ onSubmit: () => {} })
  app.type("a")
  app.input("\x1b[106;5u")
  app.input("\x1b[13;2u")
  app.type("b")
  assert.equal(state.value, "a\n\nb")
})

test("mod+enter waits for Ctrl+Enter to submit, and clear empties the text", () => {
  const submitted: string[] = []
  const ref: { api: { clear: () => boolean } | null } = { api: null }
  const app = createTestApp({
    columns: 10,
    rows: 3,
    view: (frame) =>
      Textarea.Root(
        frame,
        {
          id: "message",
          defaultValue: "hello",
          submitShortcut: "mod+enter",
          onSubmit: (value) => submitted.push(value),
        },
        (root) => {
          ref.api = root.api
          Textarea.Field(root, frame.rect)
        },
      ),
  })
  app.press("enter")
  assert.deepEqual(submitted, [])
  assert.deepEqual(app.screen(), ["hello", "", ""])
  app.press("ctrl+enter")
  assert.deepEqual(submitted, ["hello\n"])
  assert.equal(ref.api?.clear(), true)
  app.settle()
  assert.deepEqual(app.screen(), ["", "", ""])
  assert.equal(ref.api?.clear(), false)
})
