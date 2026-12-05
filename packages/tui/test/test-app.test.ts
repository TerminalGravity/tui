import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createKeyReader,
  createTestApp,
  drawShader,
  type Key,
  Listbox,
  rgb,
  ScrollArea,
  split,
  text,
} from "../src/index.ts"

const fruits = ["apple", "banana", "cherry"].map((value) => ({ value, label: value }))

const keyShape = (key: Key) => ({
  name: key.name,
  text: key.text,
  base: key.base,
  ctrl: key.ctrl,
  alt: key.alt,
  shift: key.shift,
})

test("a test app clicks what it finds on the screen, and turns the wheel", () => {
  const picked: string[] = []
  const scrolled: number[] = []
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`)
  const app = createTestApp({
    mouse: true,
    columns: 30,
    rows: 4,
    view: (frame) => {
      const [left, right] = split(frame.rect, "columns", [12, -1])
      Listbox.Root(
        frame,
        { id: "fruit", items: fruits, onValueChange: (value) => picked.push(value) },
        (root) => Listbox.Content(root, left),
      )
      ScrollArea.Root(
        frame,
        { id: "log", lines, onOffsetChange: (offset) => scrolled.push(offset) },
        (root) => ScrollArea.Viewport(root, right),
      )
    },
  })
  const cherry = app.find("cherry")
  assert.deepEqual(cherry, { x: 1, y: 2 })
  app.click(cherry?.x ?? 0, cherry?.y ?? 0)
  assert.deepEqual(picked, ["cherry"])
  assert.equal(app.find("nowhere"), null)
  app.wheel(15, 1, "down")
  app.wheel(15, 1, "down")
  app.wheel(15, 1, "up")
  assert.deepEqual(scrolled, [1, 2, 1])
  assert.equal(app.find("line 1")?.x, 12)
})

test("press sends Space as a terminal does, with its modifiers", () => {
  const pressed: Key[] = []
  const app = createTestApp({
    columns: 10,
    rows: 2,
    view: (frame) => text(frame, 0, 0, "space"),
    keys: (key) => {
      pressed.push(key)
      return true
    },
  })
  app.press("space")
  app.press("ctrl+space")
  app.press("shift+space")
  const reader = createKeyReader()
  const real = [" ", "\x00", "\x1b[32;2u"].map((input) => keyShape(reader.read(input)[0]))
  assert.deepEqual(pressed.map(keyShape), real)
})

test("find counts wide characters as the two cells they take", () => {
  const app = createTestApp({
    columns: 20,
    rows: 2,
    view: (frame) => text(frame, 0, 1, "日本 go"),
  })
  assert.deepEqual(app.find("go"), { x: 5, y: 1 })
  assert.deepEqual(app.find("本"), { x: 2, y: 1 })
})

test("a test app's cells say how they're drawn", () => {
  const app = createTestApp({
    columns: 12,
    rows: 2,
    view: (frame) => {
      text(frame, 0, 0, "ok", { fg: 2, bold: true })
      text(frame, 3, 0, "link", { fg: "#ff8800", underline: true, link: "https://example.com" })
      text(frame, 9, 0, "日")
      drawShader(frame, { x: 0, y: 1, columns: 1, rows: 1 }, () => rgb(1, 0, 0))
    },
  })
  const ok = app.cell(0, 0)
  assert.equal(ok.text, "o")
  assert.equal(ok.fg, 2)
  assert.equal(ok.bg, "default")
  assert.ok(ok.bold && !ok.dim && !ok.italic)
  const link = app.cell(3, 0)
  assert.equal(link.fg, "#ff8800")
  assert.ok(link.underline)
  assert.equal(link.link, "https://example.com")
  assert.equal(app.cell(9, 0).text, "日")
  assert.equal(app.cell(10, 0).text, "")
  assert.equal(app.cell(2, 0).text, " ")
  // A shader's pixels: the top one red, the bottom one too.
  assert.equal(app.cell(0, 1).fg, "#ff0000")
  assert.equal(app.cell(0, 1).bg, "#ff0000")
  // Off the screen: nothing.
  assert.equal(app.cell(40, 0).text, "")
})
