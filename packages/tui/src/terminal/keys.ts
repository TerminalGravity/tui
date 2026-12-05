/** @experimental */
type KeyName =
  | "char"
  | "enter"
  | "newline"
  | "tab"
  | "backspace"
  | "delete"
  | "insert"
  | "escape"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "pageup"
  | "pagedown"
  | "f1"
  | "f2"
  | "f3"
  | "f4"
  | "f5"
  | "f6"
  | "f7"
  | "f8"
  | "f9"
  | "f10"
  | "f11"
  | "f12"
  | "paste"
  | "reply"
  | "shift"
  | "ctrl"
  | "alt"
  | "focus"
  | "blur"
  | "mouse"

/**
 * What happened to a key. Only a terminal asked for every key's events (`keyEvents`) sends
 * `repeat` and `release`; elsewhere each key is a `press`, and a held key presses again.
 * @experimental
 */
type KeyEvent = "press" | "repeat" | "release"

/**
 * What the mouse did: a button pressed or let go, moved with one held (`drag`) or none, or the
 * wheel turned.
 * @experimental
 */
type MouseAction =
  | "press"
  | "release"
  | "drag"
  | "move"
  | "scroll-up"
  | "scroll-down"
  | "scroll-left"
  | "scroll-right"

/** @experimental */
type MouseButton = "left" | "middle" | "right" | "none"

/**
 * The mouse, from a terminal asked for it: what it did, with which button, at which cell.
 * @experimental
 */
interface Mouse {
  action: MouseAction
  button: MouseButton
  /** The cell's column, from 0 at the left. */
  x: number
  /** The cell's row, from 0 at the top. */
  y: number
}

/**
 * A key from the terminal. `paste` is a whole bracketed paste, as text, which never acts as keys.
 * `reply` is the terminal's answer to a question asked of it. With `keyEvents`, `shift`, `ctrl`
 * and `alt` come as keys of their own, and `focus` and `blur` say the window got or lost the focus.
 * @experimental
 */
interface Key {
  /** Which key. Letters, digits and symbols are `char`, with the character in `text`. */
  name: KeyName
  /** The character typed, the pasted text, or the reply. */
  text: string
  /**
   * The key itself, whatever its modifiers make it type: `a` for both a and A, `space` for the
   * space bar, and the name for every other key. What a held key is known by.
   */
  base: string
  event: KeyEvent
  ctrl: boolean
  alt: boolean
  shift: boolean
  /** What the mouse did, for a `mouse` key. */
  mouse?: Mouse
  /**
   * The only key in its read from the terminal: a keystroke of its own, never part of a paste
   * or a burst of input. Keys that act (confirm, delete, quit) need it.
   */
  alone: boolean
}

const ESC = "\x1b"
const PASTE_START = "\x1b[200~"
const PASTE_END = "\x1b[201~"
const REPLY_OSC = "\x1b]"
// The kitty graphics protocol's answers, an APC: `ESC _ G ... ESC \`.
const REPLY_APC = "\x1b_"

const tildeKeys: Record<string, KeyName> = {
  "1": "home",
  "2": "insert",
  "3": "delete",
  "4": "end",
  "5": "pageup",
  "6": "pagedown",
  "7": "home",
  "8": "end",
  "11": "f1",
  "12": "f2",
  "13": "f3",
  "14": "f4",
  "15": "f5",
  "17": "f6",
  "18": "f7",
  "19": "f8",
  "20": "f9",
  "21": "f10",
  "23": "f11",
  "24": "f12",
}

const letterKeys: Record<string, KeyName> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
  P: "f1",
  Q: "f2",
  R: "f3",
  S: "f4",
}

function baseOf(name: KeyName, text: string) {
  if (name !== "char") {
    return name
  }
  return text === " " ? "space" : text.toLowerCase()
}

function key(name: KeyName, text = "", modifiers: number = 0, event: KeyEvent = "press"): Key {
  const bits = Math.max(0, modifiers - 1)
  return {
    name,
    text,
    base: baseOf(name, text),
    event,
    shift: (bits & 1) !== 0,
    alt: (bits & 2) !== 0,
    ctrl: (bits & 4) !== 0,
    alone: false,
  }
}

function controlKey(code: number, alt: boolean): Key {
  const modifiers = alt ? 3 : 1
  if (code === 0x0d) {
    return alt ? key("newline") : key("enter")
  }
  if (code === 0x0a) {
    return key("newline", "", modifiers)
  }
  if (code === 0x09) {
    return key("tab", "", modifiers)
  }
  if (code === 0x7f || code === 0x08) {
    return key("backspace", "", modifiers)
  }
  if (code === 0x00) {
    return key("char", " ", alt ? 7 : 5)
  }
  return key("char", String.fromCharCode(code + 96), alt ? 7 : 5)
}

function fromCodePoint(code: number, modifiers: number, event: KeyEvent = "press"): Key {
  if (code === 13) {
    return modifiers > 1 ? key("newline", "", modifiers, event) : key("enter", "", 1, event)
  }
  if (code === 9) {
    return key("tab", "", modifiers, event)
  }
  if (code === 27) {
    return key("escape", "", modifiers, event)
  }
  if (code === 127 || code === 8) {
    return key("backspace", "", modifiers, event)
  }
  return key("char", String.fromCodePoint(code), modifiers, event)
}

// The kitty keyboard protocol's own codes, in Unicode's private use area.
const PRIVATE_START = 57344
const PRIVATE_END = 63743
const modifierKeys: Record<number, KeyName> = {
  57441: "shift",
  57442: "ctrl",
  57443: "alt",
  57447: "shift",
  57448: "ctrl",
  57449: "alt",
}
// The keypad, from 57399: digits, then . / * - + Enter =, then the keys it moves with.
const KEYPAD_TEXT = "0123456789./*-+"
const keypadKeys: Record<number, KeyName> = {
  57414: "enter",
  57417: "left",
  57418: "right",
  57419: "up",
  57420: "down",
  57421: "pageup",
  57422: "pagedown",
  57423: "home",
  57424: "end",
  57425: "insert",
  57426: "delete",
}

/** What happened to the key, from a `modifiers:event` field. */
function eventOf(field: string): KeyEvent {
  const event = field.split(":")[1]
  return event === "2" ? "repeat" : event === "3" ? "release" : "press"
}

/** A `CSI code ; modifiers:event ; text u` key: the kitty keyboard protocol's form. */
function codeKey(parts: string[], modifiers: number, event: KeyEvent): Key | null {
  const code = parseInt((parts[0] ?? "").split(":")[0] ?? "", 10) || 0
  const modifier = modifierKeys[code]
  if (modifier) {
    return key(modifier, "", modifiers, event)
  }
  // With Super, Hyper or Meta held, as Cmd is, the key is the system's, never text.
  if ((modifiers - 1) & 56) {
    return null
  }
  if (code >= 57399 && code < 57399 + KEYPAD_TEXT.length) {
    return key("char", KEYPAD_TEXT[code - 57399] ?? "", modifiers, event)
  }
  const keypad = keypadKeys[code]
  if (keypad) {
    return key(keypad, "", modifiers, event)
  }
  if ((code >= PRIVATE_START && code <= PRIVATE_END) || code > 0x10ffff) {
    return null
  }
  const pressed = fromCodePoint(code, modifiers, event)
  const typed = parts[2]
  if (pressed.name === "char" && typed) {
    let text = ""
    for (const unit of typed.split(":")) {
      const point = parseInt(unit, 10)
      if (point > 0x1f && point <= 0x10ffff && (point < PRIVATE_START || point > PRIVATE_END)) {
        text += String.fromCodePoint(point)
      }
    }
    if (text) {
      pressed.text = text
    }
  }
  return pressed
}

const BUTTONS: MouseButton[] = ["left", "middle", "right", "none"]
const SCROLLS: MouseAction[] = ["scroll-up", "scroll-down", "scroll-left", "scroll-right"]

/** An SGR mouse report: `ESC [ < button ; x ; y M`, or `m` as a button's let go. */
function mouseKey(params: string, final: string): Key | null {
  const parts = params.slice(1).split(";")
  const code = parseInt(parts[0] ?? "", 10)
  const x = parseInt(parts[1] ?? "", 10)
  const y = parseInt(parts[2] ?? "", 10)
  // The extra buttons, from 128, have no name here.
  if (!(code >= 0 && code < 128 && x >= 1 && y >= 1) || (final !== "M" && final !== "m")) {
    return null
  }
  const item = key("mouse", "", 1 + ((code >> 2) & 7))
  const button = BUTTONS[code & 3] ?? "none"
  let action: MouseAction = final === "m" ? "release" : "press"
  if (code & 64) {
    action = SCROLLS[code & 3] ?? "scroll-up"
  } else if (code & 32) {
    action = button === "none" ? "move" : "drag"
  }
  item.mouse = { action, button: code & 64 ? "none" : button, x: x - 1, y: y - 1 }
  return item
}

/** A CSI sequence's key: `ESC [ params final`. */
function csiKey(params: string, final: string): Key | null {
  if (params.startsWith("<")) {
    return mouseKey(params, final)
  }
  if (params === "" && (final === "I" || final === "O")) {
    return key(final === "I" ? "focus" : "blur")
  }
  if (params.startsWith("?")) {
    return null
  }
  const parts = params.split(";")
  const modifiers = parseInt(parts[1] ?? "1", 10) || 1
  const event = eventOf(parts[1] ?? "")
  if (final === "~") {
    if (parts[0] === "27" && parts.length >= 3) {
      return fromCodePoint(parseInt(parts[2] ?? "", 10) || 0, modifiers, event)
    }
    const name = tildeKeys[parts[0] ?? ""]
    return name ? key(name, "", modifiers, event) : null
  }
  if (final === "u") {
    return codeKey(parts, modifiers, event)
  }
  if (final === "Z") {
    return key("tab", "", 2, event)
  }
  const name = letterKeys[final]
  return name ? key(name, "", modifiers, event) : null
}

/** A keystroke or a paste: not a reply, a release, a modifier alone, or the focus. */
function isTyped(item: Key) {
  if (item.event === "release") {
    return false
  }
  const name = item.name
  return (
    name !== "reply" &&
    name !== "focus" &&
    name !== "blur" &&
    name !== "shift" &&
    name !== "ctrl" &&
    name !== "alt" &&
    name !== "mouse"
  )
}

/**
 * Turns what the terminal sends into keys, across reads: a paste or a reply can arrive in
 * pieces. Unknown escape sequences are skipped whole, so their bytes never become text.
 * @experimental
 */
function createKeyReader() {
  let pasting = false
  let pasted = ""
  let held = ""

  function read(input: string) {
    const chunk = held + input
    held = ""
    const keys: Key[] = []
    let index = 0
    while (index < chunk.length) {
      if (pasting) {
        const close = chunk.indexOf(PASTE_END, index)
        if (close < 0) {
          // The end marker can arrive in pieces: keep its longest start for the next read.
          const tail = chunk.slice(index)
          let keep = 0
          for (let size = Math.min(PASTE_END.length - 1, tail.length); size > 0; size--) {
            if (tail.endsWith(PASTE_END.slice(0, size))) {
              keep = size
              break
            }
          }
          pasted += tail.slice(0, tail.length - keep)
          if (keep > 0) {
            held = tail.slice(tail.length - keep)
          }
          break
        }
        keys.push(key("paste", pasted + chunk.slice(index, close)))
        pasting = false
        pasted = ""
        index = close + PASTE_END.length
        continue
      }
      if (chunk.startsWith(PASTE_START, index)) {
        pasting = true
        index += PASTE_START.length
        continue
      }
      if (chunk.startsWith(REPLY_APC, index)) {
        const close = chunk.indexOf("\x1b\\", index)
        if (close < 0) {
          if (chunk.length - index < 4096) {
            held = chunk.slice(index)
            break
          }
          index += 2
          continue
        }
        keys.push(key("reply", chunk.slice(index + 2, close)))
        index = close + 2
        continue
      }
      if (chunk.startsWith(REPLY_OSC, index)) {
        const bell = chunk.indexOf("\x07", index)
        const st = chunk.indexOf("\x1b\\", index)
        const close = bell < 0 ? st : st < 0 ? bell : Math.min(bell, st)
        if (close < 0) {
          if (chunk.length - index < 256) {
            held = chunk.slice(index)
            break
          }
          index += 2
          continue
        }
        keys.push(key("reply", chunk.slice(index + 2, close)))
        index = close + (close === bell ? 1 : 2)
        continue
      }
      const char = chunk[index]
      if (char === ESC) {
        const next = chunk[index + 1]
        if (next === "[" || next === "O") {
          let end = index + 2
          while (
            end < chunk.length &&
            chunk.charCodeAt(end) >= 0x30 &&
            chunk.charCodeAt(end) <= 0x3f
          ) {
            end++
          }
          while (
            end < chunk.length &&
            chunk.charCodeAt(end) >= 0x20 &&
            chunk.charCodeAt(end) <= 0x2f
          ) {
            end++
          }
          if (end >= chunk.length) {
            if (chunk.length - index < 32) {
              held = chunk.slice(index)
              break
            }
            index = end
            continue
          }
          const parsed = csiKey(chunk.slice(index + 2, end), chunk[end])
          if (parsed) {
            keys.push(parsed)
          }
          index = end + 1
          continue
        }
        if (next === undefined) {
          keys.push(key("escape"))
          index += 1
          continue
        }
        const code = next.charCodeAt(0)
        if (code < 0x20 || code === 0x7f) {
          keys.push(controlKey(code, true))
        } else if (next === ESC) {
          keys.push(key("escape", "", 3))
        } else {
          const point = chunk.codePointAt(index + 1) ?? code
          keys.push(key("char", String.fromCodePoint(point), 3))
          index += point > 0xffff ? 1 : 0
        }
        index += 2
        continue
      }
      const code = chunk.charCodeAt(index)
      if (code < 0x20 || code === 0x7f) {
        keys.push(controlKey(code, false))
        index += 1
        continue
      }
      const point = chunk.codePointAt(index) ?? code
      keys.push(key("char", String.fromCodePoint(point)))
      index += point > 0xffff ? 2 : 1
    }
    let typed = 0
    for (const item of keys) {
      if (isTyped(item)) {
        typed++
      }
    }
    if (typed === 1) {
      for (const item of keys) {
        if (isTyped(item) && item.name !== "paste") {
          item.alone = true
        }
      }
    }
    return keys
  }

  return { read }
}

/** @experimental */
type KeyReader = ReturnType<typeof createKeyReader>

/**
 * A shortcut like `"ctrl+k"`, `"alt+enter"` or `"shift+tab"`, matched against a key.
 * @experimental
 */
function matchesShortcut(item: Key, shortcut: string) {
  const parts = shortcut.toLowerCase().split("+")
  const name = parts[parts.length - 1]
  const wants = (modifier: string) => parts.includes(modifier)
  if (wants("ctrl") !== item.ctrl || wants("alt") !== item.alt || wants("shift") !== item.shift) {
    return false
  }
  return item.name === "char" ? item.text.toLowerCase() === name : item.name === name
}

export {
  createKeyReader,
  type Key,
  type KeyEvent,
  type KeyName,
  type KeyReader,
  matchesShortcut,
  type Mouse,
  type MouseAction,
  type MouseButton,
}
