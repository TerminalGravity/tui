// Runs one of the docs' examples, unchanged, in a Web Worker: a stand-in for Node's `process`
// takes the example's terminal output to the page's terminal, and its keys from there.

/// <reference lib="webworker" />

import { examples } from "./examples"

type Listener = (value: never) => void

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const input: Listener[] = []
const resizes: Listener[] = []
const size = { columns: 80, rows: 24 }

function send(message: { type: "write"; data: string } | { type: "exit"; code: number }) {
  // A worker posts to the page that started it, which has no origin to name.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  self.postMessage(message)
}

const stdout = {
  isTTY: true,
  get columns() {
    return size.columns
  },
  get rows() {
    return size.rows
  },
  write(data: string | Uint8Array) {
    send({ type: "write", data: typeof data === "string" ? data : decoder.decode(data) })
    return true
  },
  on(event: string, listener: Listener) {
    if (event === "resize") {
      resizes.push(listener)
    }
    return stdout
  },
  off() {
    return stdout
  },
}

const stdin = {
  isTTY: true,
  setRawMode() {
    return stdin
  },
  on(event: string, listener: Listener) {
    if (event === "data") {
      input.push(listener)
    }
    return stdin
  },
  off() {
    return stdin
  },
  resume() {
    return stdin
  },
  pause() {
    return stdin
  },
}

Object.assign(globalThis, {
  process: {
    stdout,
    stdin,
    stderr: { isTTY: false, write: (data: string) => (console.error(data), true) },
    env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
    argv: ["node", "example"],
    pid: 1,
    platform: "browser",
    on: () => undefined,
    off: () => undefined,
    exit: (code = 0) => {
      send({ type: "exit", code })
      self.close()
    },
  },
})
if (!("setImmediate" in globalThis)) {
  Object.assign(globalThis, {
    setImmediate: (callback: (...args: unknown[]) => void, ...args: unknown[]) =>
      setTimeout(callback, 0, ...args),
  })
}

type Message =
  | { type: "start"; name: string; columns: number; rows: number }
  | { type: "data"; data: string }
  | { type: "resize"; columns: number; rows: number }

self.addEventListener("message", (event: MessageEvent<Message>) => {
  const message = event.data
  if (message.type === "start") {
    size.columns = message.columns
    size.rows = message.rows
    const load = examples[message.name]
    if (!load) {
      send({ type: "write", data: `No example named ${message.name}.\r\n` })
      return
    }
    // The stand-in is in place before the example's first line runs.
    load().catch((error: unknown) => {
      send({ type: "write", data: `\x1b[31m${String(error)}\x1b[0m\r\n` })
    })
  } else if (message.type === "data") {
    const bytes = encoder.encode(message.data)
    for (const listener of input) {
      ;(listener as (chunk: Uint8Array) => void)(bytes)
    }
  } else if (message.type === "resize") {
    size.columns = message.columns
    size.rows = message.rows
    for (const listener of resizes) {
      ;(listener as () => void)()
    }
  }
})
