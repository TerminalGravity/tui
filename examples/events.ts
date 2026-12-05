import {
  type Frame,
  type Key,
  runApp,
  type TerminalInput,
  text,
  truncate,
  widthOf,
} from "../packages/tui/src/index.ts"

// What a terminal sends, and what it means: every key with its modifiers, a paste as one event
// however long it is, and the mouse's buttons, moves, and wheel. Each row is one event, beside
// the bytes it arrived as. A script sends the bytes a terminal would until you press a key.

const BLUE = "#3291ff"
const TEAL = "#45dec5"
const AMBER = "#f5a623"
const GREEN = "#3ecf8e"
const GREY = "#8f8f8f"

interface Entry {
  kind: "key" | "paste" | "mouse" | "wheel" | "move"
  what: string
  bytes: string
  /** How many events in a row it stands for. */
  count: number
}
const tags: Record<Entry["kind"], `#${string}`> = {
  key: BLUE,
  paste: TEAL,
  mouse: AMBER,
  wheel: GREEN,
  move: GREY,
}

const log: Entry[] = []
const state = { ctrl: false, alt: false, shift: false, at: -1e9, touched: -1e9 }
// The bytes being read, for the key they turn into, and whether the script sent them.
let reading = ""
let scripted = false

/** Bytes as a terminal's manual writes them: ^[ for Escape, ^M for Enter. */
function caret(bytes: Uint8Array) {
  let out = ""
  for (const byte of bytes) {
    if (byte < 0x20) {
      out += `^${String.fromCharCode(byte + 0x40)}`
    } else if (byte === 0x7f) {
      out += "^?"
    } else if (byte < 0x7f) {
      out += String.fromCharCode(byte)
    } else {
      out += "·"
    }
  }
  return out
}

function describe(key: Key) {
  const modifiers = `${key.ctrl ? "ctrl+" : ""}${key.alt ? "alt+" : ""}${key.shift ? "shift+" : ""}`
  if (key.name !== "char") {
    return `${modifiers}${key.name}`
  }
  // With Ctrl or Alt, the key itself; without, what it types.
  return key.ctrl || key.alt ? `${modifiers}${key.base}` : key.text === " " ? "space" : key.text
}

function add(kind: Entry["kind"], what: string) {
  const last = log[log.length - 1]
  const bytes = reading
  reading = ""
  // A run of the same move or wheel event is one row that counts.
  if (last && last.kind === kind && (kind === "move" || (kind === "wheel" && last.what === what))) {
    last.what = what
    last.bytes = bytes || last.bytes
    last.count++
    return
  }
  log.push({ kind, what, bytes, count: 1 })
  if (log.length > 200) {
    log.shift()
  }
}

function keys(key: Key, frame: Frame) {
  if (key.name === "reply" || key.name === "focus" || key.name === "blur") {
    return false
  }
  if (!scripted) {
    state.touched = performance.now()
  }
  state.ctrl = key.ctrl
  state.alt = key.alt
  state.shift = key.shift
  state.at = frame.time
  const mouse = key.mouse
  if (mouse) {
    const where = `at ${mouse.x},${mouse.y}`
    if (mouse.action === "move") {
      add("move", where)
    } else if (mouse.action.startsWith("scroll-")) {
      add("wheel", `${mouse.action.slice(7)} ${where}`)
    } else {
      add("mouse", `${mouse.button} ${mouse.action} ${where}`)
    }
  } else if (key.name === "paste") {
    add("paste", `${key.text.length} characters, one event`)
  } else {
    add("key", describe(key))
  }
  return true
}

function view(frame: Frame) {
  const muted = frame.styles.style(frame.theme.muted)
  const columns = frame.rect.columns
  const rows = frame.rect.rows

  // The modifiers of the last event, lit for a moment.
  text(frame, 1, 0, "Keys and mouse", { bold: true })
  const recent = frame.time - state.at < 1200
  let x = columns - 19
  for (const [name, held] of [
    ["ctrl", state.ctrl],
    ["alt", state.alt],
    ["shift", state.shift],
  ] as const) {
    const lit = held && recent
    x = text(frame, x, 0, ` ${name} `, lit ? { fg: "#ffffff", bg: BLUE, bold: true } : muted) + 1
  }
  if (recent) {
    frame.animate()
  }

  const shown = Math.max(0, rows - 4)
  const from = Math.max(0, log.length - shown)
  for (let row = 0; row < shown && from + row < log.length; row++) {
    const entry = log[from + row]
    if (!entry) {
      continue
    }
    const y = 2 + row
    const newest = from + row === log.length - 1
    text(frame, 1, y, entry.kind, { fg: tags[entry.kind], bold: newest })
    const what = entry.count > 1 ? `${entry.what} ×${entry.count}` : entry.what
    const end = text(frame, 8, y, what, newest ? 0 : muted)
    // The bytes, when they say more than the key and there's room beside it.
    const room = columns - end - 3
    if (entry.bytes !== entry.what && room >= Math.min(8, widthOf(entry.bytes))) {
      const bytes = truncate(entry.bytes, room)
      text(frame, columns - 1 - widthOf(bytes), y, bytes, muted)
    }
  }
  if (log.length === 0) {
    text(frame, 1, 2, "Nothing yet.", muted)
  }
  text(frame, 1, rows - 1, "type · paste · click · scroll", muted)
}

// Standard input, passed on with a note of the bytes each key came from.
const listeners = new Set<(chunk: Uint8Array) => void>()

function receive(chunk: Uint8Array) {
  for (const listener of listeners) {
    reading = caret(chunk)
    listener(chunk)
  }
  reading = ""
}

let attached = false
const input: TerminalInput = {
  isTTY: process.stdin.isTTY,
  setRawMode: (mode) => process.stdin.setRawMode(mode),
  on: (_event, listener) => {
    listeners.add(listener)
    if (!attached) {
      attached = true
      process.stdin.on("data", receive)
    }
  },
  off: (_event, listener) => listeners.delete(listener),
  resume: () => process.stdin.resume(),
  pause: () => process.stdin.pause(),
}

runApp({ view, keys, input, mouse: true })

// The demo: what a terminal sends for each of these, and how long before it.
const DEMO: [number, string][] = [
  [900, "t"],
  [140, "u"],
  [140, "i"],
  [900, "\x1b[A"],
  [900, "\x1b[1;5C"],
  [1000, "\x1b[107;6u"],
  [1000, "\x1bb"],
  [1000, "\x1b[15;2~"],
  [1200, "\x1b[200~pnpm add tui\npnpm test\x1b[201~"],
  [1200, "\x1b[<35;12;5M"],
  [90, "\x1b[<35;15;6M"],
  [90, "\x1b[<35;18;7M"],
  [500, "\x1b[<0;18;7M"],
  [160, "\x1b[<0;18;7m"],
  [900, "\x1b[<65;18;7M"],
  [140, "\x1b[<65;18;7M"],
  [140, "\x1b[<65;18;7M"],
  [700, "\x1b[<64;18;7M"],
  [1000, "\x1b[<2;24;4M"],
  [160, "\x1b[<2;24;4m"],
  [1000, "\r"],
]
// How long after someone's last key the demo goes on.
const IDLE = 6000
const encoder = new TextEncoder()
let next = 0

function step() {
  // The wall clock: the frame's stands still while nothing draws.
  const idle = performance.now() - state.touched
  if (idle < IDLE) {
    setTimeout(step, IDLE - idle)
    return
  }
  scripted = true
  receive(encoder.encode(DEMO[next]?.[1] ?? ""))
  scripted = false
  next = (next + 1) % DEMO.length
  setTimeout(step, DEMO[next]?.[0] ?? 1000)
}

setTimeout(step, DEMO[0]?.[0] ?? 1000)
