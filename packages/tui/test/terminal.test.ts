import assert from "node:assert/strict"
import { test } from "node:test"
import {
  bindTerminal,
  runApp,
  text,
  type TerminalInput,
  type TerminalOutput,
} from "../src/index.ts"

function fakeTerminal(columns = 40, rows = 6) {
  const written: string[] = []
  const listeners: ((chunk: Uint8Array) => void)[] = []
  const resizes: (() => void)[] = []
  let raw = false
  const output: TerminalOutput = {
    isTTY: true,
    columns,
    rows,
    write(bytes) {
      written.push(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes))
      return true
    },
    on(event, listener) {
      if (event === "resize") {
        resizes.push(listener)
      }
      return output
    },
    off() {
      return output
    },
  }
  const input: TerminalInput = {
    isTTY: true,
    setRawMode(mode) {
      raw = mode
      return input
    },
    on(event, listener) {
      if (event === "data") {
        listeners.push(listener)
      }
      return input
    },
    off() {
      return input
    },
    resume() {
      return input
    },
    pause() {
      return input
    },
  }
  return {
    input,
    output,
    raw: () => raw,
    text: () => written.join(""),
    send: (value: string) => {
      for (const listener of listeners) {
        listener(new TextEncoder().encode(value))
      }
    },
    resize: () => {
      for (const listener of resizes) {
        listener()
      }
    },
  }
}

test("an app draws on the stream it's given, such as stderr", () => {
  const stream = fakeTerminal(37, 5)
  const keys: string[] = []
  let width = 0
  const app = runApp({
    output: stream.output,
    input: stream.input,
    view: (frame) => {
      width = frame.rect.columns
      text(frame, 0, 0, "hello")
    },
    keys: (key) => {
      keys.push(key.text)
      return true
    },
  })
  assert.equal(width, 37, "the size comes from the stream")
  assert.equal(stream.raw(), true, "the input stream is put in raw mode")
  stream.send("x")
  app.stop()
  assert.deepEqual(keys, ["x"], "keys come from the given input stream")
  assert.equal(stream.raw(), false, "raw mode is given back")
  const drawn = stream.text()
  assert.match(drawn, /hello/)
  assert.match(drawn, /\x1b\[\?1049h/, "the alternate screen is taken")
  assert.match(drawn, /\x1b\[\?1049l/, "and given back")
})

test("done settles when the app stops, so cleanup runs after the terminal is back", async () => {
  const stream = fakeTerminal()
  const app = runApp({
    output: stream.output,
    input: stream.input,
    view: (frame) => text(frame, 0, 0, "hello"),
  })
  const done = app.done()
  app.stop()
  assert.equal(await done, 0)
  assert.equal(stream.raw(), false, "raw mode is given back before the promise settles")
})

test("an app that awaits done handles an unhandled Ctrl+C", async () => {
  const stream = fakeTerminal()
  const app = runApp({
    output: stream.output,
    input: stream.input,
    view: (frame) => text(frame, 0, 0, "hello"),
  })
  const done = app.done()
  const previous = process.exitCode
  try {
    stream.send("\x03")
    assert.equal(await done, 130)
    assert.equal(process.exitCode, 130)
  } finally {
    process.exitCode = previous
  }
  assert.equal(stream.raw(), false, "raw mode is given back")
  assert.match(stream.text(), /\x1b\[\?1049l/, "the alternate screen is given back")
})

test("giving back a stream with the mouse and key events puts every mode back", () => {
  const stream = fakeTerminal()
  const app = runApp({
    output: stream.output,
    input: stream.input,
    mouse: true,
    heldKeys: true,
    view: (frame) => text(frame, 0, 0, "hello"),
  })
  app.stop()
  const drawn = stream.text()
  for (const sequence of [
    "\x1b[?2026l",
    "\x1b[?1004l",
    "\x1b[?1006l",
    "\x1b[?1003l",
    "\x1b[?25h",
    "\x1b[<u",
    "\x1b[?2004l",
    "\x1b[?1049l",
  ]) {
    assert.ok(drawn.includes(sequence), JSON.stringify(sequence))
  }
})

test("a suspended app puts the stream back, and takes it again on resume", async () => {
  const stream = fakeTerminal()
  const original = process.kill
  let resumed = 0
  process.kill = (pid, signal) => {
    if (signal === "SIGTSTP") {
      return true
    }
    return original.call(process, pid, signal)
  }
  try {
    const terminal = bindTerminal({
      input: stream.input,
      output: stream.output,
      mouse: true,
      onKey: () => {},
      onResume: () => {
        resumed++
      },
    })
    terminal.suspend()
    const suspended = stream.text()
    assert.ok(suspended.includes("\x1b[?1049l"), "the alternate screen is given back")
    assert.ok(suspended.includes("\x1b[?1003l"), "the mouse is given back")
    assert.equal(stream.raw(), false)
    original.call(process, process.pid, "SIGCONT")
    await new Promise((resolve) => setTimeout(resolve, 50))
    const drawn = stream.text()
    assert.ok(drawn.includes("\x1b[?1049h"), "the alternate screen is taken again")
    assert.equal(resumed, 1)
    assert.equal(stream.raw(), true)
    terminal.restore()
  } finally {
    process.kill = original
  }
})
