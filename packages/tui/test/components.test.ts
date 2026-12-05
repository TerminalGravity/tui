import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createTestApp,
  createTextEditing,
  createTypeahead,
  Dialog,
  type Frame,
  Input,
  type KeyName,
  Listbox,
  ScrollArea,
  split,
} from "../src/index.ts"

function key(name: string, text = "", mods: { ctrl?: boolean; alt?: boolean } = {}) {
  return {
    name: name as KeyName,
    text,
    ctrl: mods.ctrl ?? false,
    alt: mods.alt ?? false,
    shift: false,
    base: name === "char" ? text.toLowerCase() : name,
    event: "press" as const,
    alone: true,
  }
}

const fruits = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "blueberry", label: "Blueberry" },
  { value: "cherry", label: "Cherry" },
]

test("a listbox moves its highlight with the arrows and picks with Enter", () => {
  const picks: string[] = []
  const app = createTestApp({
    columns: 20,
    rows: 4,
    view: (frame) =>
      Listbox.Root(
        frame,
        {
          items: fruits,
          onValueChange: (value, details) => picks.push(`${value} ${details.reason}`),
        },
        (root) => Listbox.Content(root, frame.rect),
      ),
  })
  assert.equal(app.focused(), "listbox/content")
  assert.deepEqual(app.screen(), [" Apple", " Banana", " Blueberry", " Cherry"])
  app.press("down")
  app.press("down")
  app.press("enter")
  assert.deepEqual(picks, ["blueberry item-press"])
  app.press("end")
  app.press("up")
  app.press("enter")
  assert.deepEqual(picks, ["blueberry item-press", "blueberry item-press"])
})

test("a listbox scrolls to keep the highlight in view", () => {
  const app = createTestApp({
    columns: 20,
    rows: 2,
    view: (frame) =>
      Listbox.Root(frame, { items: fruits }, (root) => Listbox.Content(root, frame.rect)),
  })
  app.press("end")
  assert.deepEqual(app.screen(), [" Blueberry", " Cherry"])
  app.press("home")
  assert.deepEqual(app.screen(), [" Apple", " Banana"])
})

test("typeahead finds an item by its label, and one letter again moves on", () => {
  let highlighted = ""
  const app = createTestApp({
    view: (frame) =>
      Listbox.Root(
        frame,
        { items: fruits, onHighlight: (value) => (highlighted = value) },
        (root) => Listbox.Content(root, frame.rect),
      ),
  })
  app.type("b")
  assert.equal(highlighted, "banana")
  app.type("b")
  assert.equal(highlighted, "blueberry")
  app.type("c")
  assert.equal(highlighted, "cherry")
})

test("a controlled listbox keeps its value until the owner changes it", () => {
  const app = createTestApp({
    view: (frame) =>
      Listbox.Root(frame, { items: fruits, value: "apple" }, (root) => {
        Listbox.Content(root, frame.rect)
        assert.equal(root.state.value.get(), "apple")
      }),
  })
  app.press("down")
  app.press("enter")
  app.screen()
})

test("a change can be canceled", () => {
  let value = ""
  const app = createTestApp({
    view: (frame) =>
      Input.Root(
        frame,
        {
          onValueChange: (next, details) => {
            if (next.includes("x")) {
              assert.equal(details.canceled, false)
              details.cancel()
              assert.equal(details.canceled, true)
            }
          },
        },
        (root) => {
          value = root.state.value.get()
          Input.Field(root, frame.rect)
        },
      ),
  })
  app.type("abxc")
  assert.equal(value, "abc")
})

test("an input's api clears its text", () => {
  const ref: { api: { clear: () => boolean } | null } = { api: null }
  const app = createTestApp({
    columns: 20,
    rows: 1,
    view: (frame) =>
      Input.Root(frame, { defaultValue: "hello" }, (root) => {
        ref.api = root.api
        Input.Field(root, frame.rect)
      }),
  })
  assert.deepEqual(app.screen(), ["hello"])
  assert.equal(ref.api?.clear(), true)
  app.settle()
  assert.deepEqual(app.screen(), [""])
  assert.equal(ref.api?.clear(), false)
})

test("a listbox wraps by default, and automatic activation picks as it moves", () => {
  let highlighted = ""
  let picked = ""
  const app = createTestApp({
    view: (frame) =>
      Listbox.Root(
        frame,
        {
          items: fruits,
          activation: "automatic",
          onHighlight: (value) => (highlighted = value),
          onValueChange: (value) => (picked = value),
        },
        (root) => Listbox.Content(root, frame.rect),
      ),
  })
  app.press("up")
  assert.equal(highlighted, "cherry")
  assert.equal(picked, "cherry")
  app.press("down")
  assert.equal(highlighted, "apple")
  assert.equal(picked, "apple")
})

test("canceling a highlight under automatic activation leaves the selection and highlight", () => {
  let highlighted = ""
  let picked = ""
  const app = createTestApp({
    view: (frame) =>
      Listbox.Root(
        frame,
        {
          items: fruits,
          activation: "automatic",
          onHighlight: (value, details) => {
            highlighted = value
            details.cancel()
          },
          onValueChange: (value) => (picked = value),
        },
        (root) => Listbox.Content(root, frame.rect),
      ),
  })
  app.press("down")
  assert.equal(highlighted, "banana")
  assert.equal(picked, "")
  app.press("c")
  assert.equal(highlighted, "cherry")
  assert.equal(picked, "")
  assert.equal(app.cell(1, 0).inverse, true)
  assert.equal(app.cell(1, 1).inverse, false)
})

test("an input edits like a shell and takes a paste whole", () => {
  let submitted = ""
  const app = createTestApp({
    columns: 30,
    rows: 1,
    view: (frame) =>
      Input.Root(frame, { onSubmit: (value) => (submitted = value) }, (root) =>
        Input.Field(root, frame.rect),
      ),
  })
  app.type("hello world")
  app.press("ctrl+w")
  assert.deepEqual(app.screen(), ["hello"])
  app.input("\x1b[200~there\nfriend\x1b[201~")
  assert.deepEqual(app.screen(), ["hello there friend"])
  app.press("ctrl+a")
  app.type(">")
  app.press("enter")
  assert.equal(submitted, ">hello there friend")
  assert.deepEqual(app.frame.cursor, { x: 1, y: 0 })
})

test("an input scrolls sideways to keep the cursor in view, wide characters included", () => {
  const app = createTestApp({
    columns: 6,
    rows: 1,
    view: (frame) => Input.Root(frame, {}, (root) => Input.Field(root, frame.rect)),
  })
  app.type("漢字かなabc")
  assert.deepEqual(app.screen(), ["なabc"])
  assert.deepEqual(app.frame.cursor, { x: 5, y: 0 })
  app.press("home")
  assert.deepEqual(app.screen(), ["漢字か"])
  assert.deepEqual(app.frame.cursor, { x: 0, y: 0 })
})

test("a placeholder shows while an input is empty", () => {
  const app = createTestApp({
    columns: 20,
    rows: 1,
    view: (frame) =>
      Input.Root(frame, { placeholder: "Search" }, (root) => Input.Field(root, frame.rect)),
  })
  assert.deepEqual(app.screen(), ["Search"])
  app.type("a")
  assert.deepEqual(app.screen(), ["a"])
})

test("Tab moves the focus between parts, and Shift+Tab back", () => {
  const app = createTestApp({
    view: (frame) => {
      const [top, bottom] = split(frame.rect, "rows", [1, -1])
      Input.Root(frame, { id: "query" }, (root) => Input.Field(root, top))
      Listbox.Root(frame, { id: "results", items: fruits }, (root) => Listbox.Content(root, bottom))
    },
  })
  assert.equal(app.focused(), "query/field")
  app.press("tab")
  assert.equal(app.focused(), "results/content")
  app.press("tab")
  assert.equal(app.focused(), "query/field")
  app.press("shift+tab")
  assert.equal(app.focused(), "results/content")
})

test("an open dialog keeps the keys and the focus, and Escape closes it", () => {
  let open = true
  let appKeys = 0
  function view(frame: Frame) {
    Listbox.Root(frame, { id: "behind", items: fruits }, (root) =>
      Listbox.Content(root, frame.rect),
    )
    Dialog.Root(frame, { open, title: "Name", onOpenChange: (next) => (open = next) }, (root) =>
      Dialog.Content(root, { x: 2, y: 1, columns: 16, rows: 3 }, (content) =>
        Input.Root(frame, { id: "name" }, (field) => Input.Field(field, content.rect)),
      ),
    )
  }
  const app = createTestApp({
    columns: 20,
    rows: 6,
    view,
    keys: () => {
      appKeys++
      return true
    },
  })
  assert.equal(app.focused(), "name/field")
  app.press("tab")
  assert.equal(app.focused(), "name/field", "Tab stays inside")
  app.type("Ada")
  assert.equal(app.screen()[2], " B│Ada           │")
  app.press("f5")
  assert.equal(appKeys, 0, "nothing behind it hears a key")
  app.press("escape")
  assert.equal(open, false)
  assert.equal(app.focused(), "behind/content")
  app.press("f5")
  assert.equal(appKeys, 1)
})

test("a scroll area scrolls by row, by page and to either end, with a bar", () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)
  const app = createTestApp({
    columns: 10,
    rows: 4,
    view: (frame) =>
      ScrollArea.Root(frame, { lines }, (root) => ScrollArea.Viewport(root, frame.rect)),
  })
  assert.deepEqual(app.screen(), ["line 1   ┃", "line 2   │", "line 3   │", "line 4   │"])
  app.press("down")
  assert.equal(app.screen()[0], "line 2   ┃")
  app.press("pagedown")
  assert.equal(app.screen()[0], "line 5   │")
  app.press("end")
  assert.deepEqual(app.screen(), ["line 17  │", "line 18  │", "line 19  │", "line 20  ┃"])
  app.press("home")
  assert.equal(app.screen()[0], "line 1   ┃")
})

test("state lasts while a component is drawn, and resets after it isn't", () => {
  let shown = true
  const app = createTestApp({
    columns: 10,
    rows: 1,
    view: (frame) => {
      if (shown) {
        Input.Root(frame, {}, (root) => Input.Field(root, frame.rect))
      }
    },
  })
  app.type("abc")
  shown = false
  app.frame.redraw()
  assert.deepEqual(app.screen(), [""])
  shown = true
  app.frame.redraw()
  assert.deepEqual(app.screen(), [""])
})

test("text editing moves by word and deletes by word", () => {
  const { edit } = createTextEditing()
  const state = { value: "one two  three", cursor: 14 }
  assert.equal(edit(state, key("left", "", { alt: true }))?.cursor, 9)
  assert.equal(edit({ ...state, cursor: 9 }, key("left", "", { alt: true }))?.cursor, 4)
  assert.equal(edit({ ...state, cursor: 0 }, key("right", "", { ctrl: true }))?.cursor, 3)
  assert.equal(edit(state, key("backspace", "", { alt: true }))?.value, "one two  ")
  assert.equal(edit({ ...state, cursor: 4 }, key("char", "k", { ctrl: true }))?.value, "one ")
  assert.equal(edit({ value: "a👍🏽", cursor: 5 }, key("backspace"))?.value, "a", "a whole emoji")
  assert.equal(edit({ value: "", cursor: 0 }, key("backspace")), null)
})

test("typeahead starts over after a pause", () => {
  let time = 0
  const typeahead = createTypeahead({ now: () => time })
  const values = ["apple", "apricot", "banana"]
  assert.equal(
    typeahead.find(values, (v) => v, "", key("char", "a")),
    "apple",
  )
  time = 100
  assert.equal(
    typeahead.find(values, (v) => v, "apple", key("char", "p")),
    "apple",
  )
  time = 2000
  assert.equal(
    typeahead.find(values, (v) => v, "apple", key("char", "b")),
    "banana",
  )
})

test("a scroll area scrolls to either end and says where it is", () => {
  const ref: {
    api: {
      scrollToEnd: () => void
      scrollToStart: () => void
      isAtEnd: () => boolean
      isAtStart: () => boolean
    } | null
  } = { api: null }
  createTestApp({
    columns: 10,
    rows: 2,
    view: (frame) =>
      ScrollArea.Root(frame, { id: "log", lines: ["one", "two", "three", "four"] }, (root) => {
        ref.api = root.api
        ScrollArea.Viewport(root, { x: 0, y: 0, columns: 10, rows: 2 })
      }),
  })
  assert.equal(ref.api?.isAtStart(), true)
  assert.equal(ref.api?.isAtEnd(), false)
  ref.api?.scrollToEnd()
  assert.equal(ref.api?.isAtEnd(), true)
  assert.equal(ref.api?.isAtStart(), false)
  ref.api?.scrollToStart()
  assert.equal(ref.api?.isAtStart(), true)
})

test("a controlled input keeps every key of a burst, its owner's value in between", () => {
  let query = ""
  const app = createTestApp({
    columns: 20,
    rows: 1,
    view: (frame) =>
      Input.Root(frame, { value: query, onValueChange: (value) => (query = value) }, (root) =>
        Input.Field(root, frame.rect),
      ),
  })
  app.input("banana")
  assert.equal(query, "banana")
  assert.deepEqual(app.screen(), ["banana"])
})
