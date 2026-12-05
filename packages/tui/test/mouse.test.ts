import assert from "node:assert/strict"
import { test } from "node:test"
import {
  CheckboxGroup,
  createKeyReader,
  createTestApp,
  Dialog,
  type Frame,
  Input,
  Listbox,
  ScrollArea,
  split,
  Table,
  Tabs,
} from "../src/index.ts"

/** An SGR mouse report: a button's code, at a cell from 0. */
const click = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`
const wheel = (x: number, y: number, down = true) => `\x1b[<${down ? 65 : 64};${x + 1};${y + 1}M`

test("the mouse arrives as keys: buttons, drags, moves, the wheel and modifiers", () => {
  const events = createKeyReader()
    .read(
      "\x1b[<0;3;2M\x1b[<0;3;2m\x1b[<34;4;5M\x1b[<35;1;1M\x1b[<64;1;1M\x1b[<67;1;1M\x1b[<20;2;2M",
    )
    .map((key) => `${key.mouse?.action} ${key.mouse?.button} ${key.mouse?.x},${key.mouse?.y}`)
  assert.deepEqual(events, [
    "press left 2,1",
    "release left 2,1",
    "drag right 3,4",
    "move none 0,0",
    "scroll-up none 0,0",
    "scroll-right none 0,0",
    "press left 1,1",
  ])
  const [ctrl] = createKeyReader().read("\x1b[<20;2;2M")
  assert.ok(ctrl.ctrl && ctrl.shift && !ctrl.alt)
  // An extra button, a zero cell, a cut-off report: none are keys.
  assert.deepEqual(createKeyReader().read("\x1b[<128;1;1M\x1b[<0;0;1M\x1b[<0;1M"), [])
})

test("a click focuses the part under it and presses the item; the wheel moves it", () => {
  const picked: string[] = []
  const items = ["one", "two", "three", "four"].map((value) => ({ value, label: value }))
  const app = createTestApp({
    mouse: true,
    columns: 20,
    rows: 4,
    view: (frame) => {
      const [left, right] = split(frame.rect, "columns", [10, -1])
      Input.Root(frame, { id: "name" }, (root) => Input.Field(root, { ...right, rows: 1 }))
      Listbox.Root(
        frame,
        { id: "list", items, onValueChange: (value) => picked.push(value) },
        (root) =>
          Listbox.Content(root, left, (content) =>
            items.forEach((item, row) =>
              Listbox.Item(content, { ...left, y: row, rows: 1 }, null, item),
            ),
          ),
      )
    },
  })
  assert.equal(app.focused(), "name/field")
  app.input(click(2, 2))
  assert.equal(app.focused(), "list/content")
  assert.deepEqual(picked, ["three"])
  // Off every part: nothing happens.
  app.input(click(15, 3))
  assert.equal(app.focused(), "list/content")
  app.input(click(12, 0))
  assert.equal(app.focused(), "name/field")
  const scrolled: number[] = []
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index}`)
  const area = createTestApp({
    mouse: true,
    columns: 10,
    rows: 3,
    view: (frame) =>
      ScrollArea.Root(
        frame,
        { id: "log", lines, onOffsetChange: (offset) => scrolled.push(offset) },
        (root) => ScrollArea.Viewport(root, frame.rect),
      ),
  })
  area.input(wheel(1, 1))
  area.input(wheel(1, 1))
  area.input(wheel(1, 1, false))
  assert.deepEqual(scrolled, [1, 2, 1])
})

test("clicks check, open and pick in checkbox groups, tabs and tables, and place the cursor", () => {
  let checked: readonly string[] = []
  let tab = ""
  let row = ""
  let value = "hello world"
  const view = (frame: Frame) => {
    const [top, middle, bottom, field] = split(frame.rect, "rows", [2, 1, 3, 1])
    CheckboxGroup.Root(
      frame,
      {
        id: "todo",
        items: [
          { value: "a", label: "first" },
          { value: "b", label: "second" },
        ],
        onValueChange: (values) => (checked = values),
      },
      (root) => CheckboxGroup.Content(root, top),
    )
    Tabs.Root(
      frame,
      {
        id: "tabs",
        items: [
          { value: "one", label: "One" },
          { value: "two", label: "Two" },
        ],
        onValueChange: (next, details) => (tab = `${next} ${details.reason} ${details.source}`),
      },
      (root) => Tabs.List(root, middle),
    )
    Table.Root(
      frame,
      {
        id: "runs",
        columns: [{ label: "Step" }],
        rows: [
          { value: "1", cells: ["lint"] },
          { value: "2", cells: ["test"] },
        ],
        onValueChange: (next) => (row = next),
      },
      (root) => Table.Content(root, bottom),
    )
    Input.Root(frame, { id: "field", value, onValueChange: (next) => (value = next) }, (root) =>
      Input.Field(root, field),
    )
  }
  const app = createTestApp({ mouse: true, columns: 20, rows: 7, view })
  app.input(click(3, 1))
  assert.deepEqual(checked, ["b"])
  // " One " is cells 0 to 4, " Two " 5 to 9.
  app.input(click(6, 2))
  assert.equal(tab, "two item-press mouse")
  // The header is row 3; its click picks nothing.
  app.input(click(1, 3))
  assert.equal(row, "")
  app.input(click(1, 5))
  assert.equal(row, "2")
  app.input(click(5, 6))
  app.type("!")
  assert.equal(value, "hello! world")
})

test("while a dialog is open, the mouse reaches only what's inside it", () => {
  const keys: string[] = []
  let open = true
  const app = createTestApp({
    mouse: true,
    columns: 20,
    rows: 5,
    view: (frame) => {
      Input.Root(frame, { id: "behind" }, (root) => Input.Field(root, { ...frame.rect, rows: 1 }))
      if (open) {
        Dialog.Root(
          frame,
          { id: "ask", defaultOpen: true, onOpenChange: (next) => (open = next) },
          (root) =>
            Dialog.Content(root, { x: 5, y: 2, columns: 10, rows: 3 }, (content) =>
              Input.Root(frame, { id: "inside" }, (input) =>
                Input.Field(input, { ...content.rect, rows: 1 }),
              ),
            ),
        )
      }
    },
    keys: (key) => {
      keys.push(key.name)
      return false
    },
  })
  assert.equal(app.focused(), "inside/field")
  app.input(click(1, 0))
  assert.equal(app.focused(), "inside/field")
  assert.deepEqual(keys, [])
  open = false
  app.frame.redraw()
  app.input(click(1, 0))
  assert.equal(app.focused(), "behind/field")
  app.input(click(1, 4))
  // The release over the field, then the press and release over nothing.
  assert.deepEqual(keys, ["mouse", "mouse", "mouse"])
  assert.deepEqual(app.frame.pointer, { x: 1, y: 4 })
})
