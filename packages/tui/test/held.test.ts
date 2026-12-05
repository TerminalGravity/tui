import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp, Input } from "../src/index.ts"
import { base64 } from "../src/terminal/terminal.ts"

test("a held key lasts a moment after each press until the terminal says it lets keys go", () => {
  const app = createTestApp({ heldKeys: true, view: () => {} })
  app.input("\x1b[119u")
  assert.ok(app.frame.held("w"))
  app.advance(300)
  assert.ok(app.frame.held("w"))
  app.advance(300)
  assert.ok(!app.frame.held("w"))
  // Once a release has come, a key is held from its press to its release, however long.
  app.input("\x1b[119u\x1b[119;1:3u\x1b[97u")
  app.advance(5000)
  assert.ok(app.frame.held("a"))
  assert.ok(!app.frame.held("w"))
  app.input("\x1b[57441;2u")
  assert.ok(app.frame.held("shift"))
  // The window lost the focus: nothing is held, since no release will come.
  app.input("\x1b[O")
  assert.ok(!app.frame.held("a"))
  assert.ok(!app.frame.held("shift"))
})

test("releases, modifiers and the focus never reach components or the app's keys", () => {
  const keys: string[] = []
  let value = ""
  const app = createTestApp({
    heldKeys: true,
    rows: 1,
    view: (frame) =>
      Input.Root(frame, { onValueChange: (next) => (value = next) }, (root) =>
        Input.Field(root, frame.rect),
      ),
    keys: (key) => {
      keys.push(key.name)
      return false
    },
  })
  app.input("\x1b[97;1;97u")
  app.input("\x1b[97;1:2;97u")
  app.input("\x1b[97;1:3u")
  app.input("\x1b[57441;2u\x1b[57441;1:3u\x1b[I\x1b[O")
  assert.equal(value, "aa")
  assert.deepEqual(keys, [])
})

test("an app copies to the clipboard through the terminal, in base64 of its UTF-8", () => {
  const app = createTestApp({
    view: () => {},
    keys: (key, frame) => {
      frame.copy("héllo 👋")
      return key.name === "char"
    },
  })
  app.press("y")
  assert.deepEqual(app.copied(), ["héllo 👋"])
  assert.equal(base64("héllo 👋"), Buffer.from("héllo 👋").toString("base64"))
  for (const value of ["", "a", "ab", "abc", "abcd"]) {
    assert.equal(base64(value), Buffer.from(value).toString("base64"))
  }
})
