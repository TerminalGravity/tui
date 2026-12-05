import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp } from "../src/index.ts"
import type { TerminalInput, TerminalOutput } from "../src/index.ts"
import { confirm, confirmPrompt, selectPrompt, text, textPrompt } from "../src/prompt/prompt.ts"

function answers<T>() {
  const given: T[] = []
  return { given, done: (value: T) => given.push(value) }
}

test("a text prompt takes a line, checks it, and leaves the answer", () => {
  const { given, done } = answers<string | null>()
  const app = createTestApp({
    columns: 40,
    ...textPrompt(
      {
        message: "Name",
        placeholder: "my-app",
        validate: (value) => (value.includes(" ") ? "No spaces" : null),
      },
      done,
    ),
  })
  assert.deepEqual(app.screen(), ["? Name my-app", ""])
  app.type("my app")
  app.press("enter")
  assert.deepEqual(app.screen(), ["? Name my app", "  No spaces"])
  assert.deepEqual(given, [])
  app.press("ctrl+w")
  app.press("backspace")
  app.type("-app")
  app.press("enter")
  assert.deepEqual(given, ["my-app"])
  assert.deepEqual(app.screen(), ["✔ Name my-app", ""])
})

test("Enter on an empty text prompt takes its default; Escape cancels", () => {
  const { given, done } = answers<string | null>()
  const app = createTestApp({ ...textPrompt({ message: "Dir", defaultValue: "." }, done) })
  app.press("enter")
  const other = createTestApp({ ...textPrompt({ message: "Dir" }, done) })
  other.type("x")
  other.press("escape")
  assert.deepEqual(given, [".", null])
  assert.deepEqual(other.screen(), ["✖ Dir", ""])
})

test("a select prompt shows its items, moves, and picks", () => {
  const { given, done } = answers<string | null>()
  const items = ["Next.js", "Nuxt", "SvelteKit", "Astro"].map((label) => ({
    value: label.toLowerCase(),
    label,
  }))
  const app = createTestApp({
    columns: 30,
    ...selectPrompt({ message: "Framework", items, visible: 3 }, done),
  })
  assert.equal(app.screen().length, 4, "a row for the question and one for each shown item")
  assert.deepEqual(app.screen(), ["? Framework", "  Next.js", "  Nuxt", "  SvelteKit"])
  app.press("down")
  app.press("down")
  app.press("down")
  assert.deepEqual(app.screen().slice(1), ["  Nuxt", "  SvelteKit", "  Astro"], "it scrolls")
  app.press("enter")
  assert.deepEqual(given, ["astro"])
  assert.deepEqual(app.screen(), ["✔ Framework Astro", "", "", ""])
})

test("a burst of keys with Enter doesn't answer a confirm; a lone Enter does", () => {
  const { given, done } = answers<boolean | null>()
  const app = createTestApp({ ...confirmPrompt({ message: "Install?" }, done) })
  app.input("abc\r")
  assert.deepEqual(given, [], "the burst's Enter doesn't take the default")
  assert.deepEqual(app.screen(), ["? Install? (Y/n)"])
  app.press("enter")
  assert.deepEqual(given, [true], "a standalone Enter takes the default")
  assert.deepEqual(app.screen(), ["✔ Install? Yes"])
})

test("a confirm prompt takes y, n, or Enter, and never a y inside a paste", () => {
  const { given, done } = answers<boolean | null>()
  const yes = createTestApp({ ...confirmPrompt({ message: "Install?" }, done) })
  assert.deepEqual(yes.screen(), ["? Install? (Y/n)"])
  yes.input("\x1b[200~y\x1b[201~")
  yes.input("yy")
  assert.deepEqual(given, [])
  yes.press("enter")
  const no = createTestApp({ ...confirmPrompt({ message: "Deploy?", defaultValue: false }, done) })
  assert.deepEqual(no.screen(), ["? Deploy? (y/N)"])
  no.press("y")
  assert.deepEqual(given, [true, true])
  assert.deepEqual(no.screen(), ["✔ Deploy? Yes"])
})

test("a prompt given `input` reads its keys from it, and stops listening once answered", async () => {
  const listeners = new Set<(chunk: Uint8Array) => void>()
  const input: TerminalInput = {
    isTTY: true,
    setRawMode: () => input,
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    resume: () => input,
    pause: () => input,
  }
  const output: TerminalOutput = { isTTY: true, columns: 40, rows: 10, write: () => true }
  const send = (keys: string) => {
    for (const listener of Array.from(listeners)) {
      listener(new TextEncoder().encode(keys))
    }
  }
  const name = text({ message: "Name", input, output })
  send("tui")
  send("\r")
  assert.equal(await name, "tui")
  assert.equal(listeners.size, 0)
  const sure = confirm({ message: "Sure?", input, output })
  send("n")
  assert.equal(await sure, false)
  assert.equal(listeners.size, 0)
})

test("a prompt given an `input` that isn't a terminal reads lines from it, not from stdin", async () => {
  const listeners = new Set<(chunk: Uint8Array) => void>()
  const input: TerminalInput = {
    on: (_event, listener) => listeners.add(listener),
    resume: () => input,
    pause: () => input,
  }
  const written: string[] = []
  const output: TerminalOutput = {
    write: (bytes) => written.push(typeof bytes === "string" ? bytes : ""),
  }
  const send = (lines: string) => {
    for (const listener of Array.from(listeners)) {
      listener(new TextEncoder().encode(lines))
    }
  }
  const name = text({ message: "Name", input, output })
  send("tu")
  send("i\r\nyes\n")
  assert.equal(await name, "tui")
  // The line that came with the first answer waits for the next prompt.
  assert.equal(await confirm({ message: "Sure?", input, output }), true)
  assert.equal(listeners.size, 1)
  assert.ok(written.join("").includes("✔ Name tui"))
})
