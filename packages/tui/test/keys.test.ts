import assert from "node:assert/strict"
import { test } from "node:test"
import { createKeyReader, matchesShortcut } from "../src/index.ts"

const read = (input: string) => createKeyReader().read(input)
const names = (input: string) => read(input).map((key) => key.name)

test("keys, modifiers and sequences", () => {
  assert.deepEqual(names("\x1b[A\x1b[1;5C\x1b[5~\x1bOP\x1b[Z"), [
    "up",
    "right",
    "pageup",
    "f1",
    "tab",
  ])
  const [ctrlRight] = read("\x1b[1;5C")
  assert.equal(ctrlRight.ctrl, true)
  const [ctrlK] = read("\x0b")
  assert.ok(matchesShortcut(ctrlK, "ctrl+k"))
  const [altX] = read("\x1bx")
  assert.ok(matchesShortcut(altX, "alt+x"))
  assert.ok(matchesShortcut(read("\x1b[Z")[0], "shift+tab"))
  assert.deepEqual(names("\r"), ["enter"])
  for (const newline of ["\n", "\x1b\r", "\x1b[13;2u", "\x1b[27;2;13~"]) {
    assert.deepEqual(names(newline), ["newline"], JSON.stringify(newline))
  }
  assert.deepEqual(names("\x1b"), ["escape"])
  assert.deepEqual(names("\x1b[999q"), [], "an unknown sequence is skipped whole")
})

test("a paste is one key, across reads, and never acts", () => {
  const reader = createKeyReader()
  assert.deepEqual(reader.read("\x1b[200~rm -rf\r"), [])
  const [paste, after] = reader.read("\x1b[B\x1b[201~y")
  assert.equal(paste.name, "paste")
  assert.equal(paste.text, "rm -rf\r\x1b[B")
  assert.equal(paste.alone, false)
  assert.equal(after.text, "y")
})

test("a paste's end marker is recognized across reads, wherever it is split", () => {
  const prefix = "\x1b[200~two\r\nlines"
  const marker = "\x1b[201~"
  const input = prefix + marker + "tail"
  for (let split = prefix.length; split <= prefix.length + marker.length; split++) {
    const reader = createKeyReader()
    const keys = [...reader.read(input.slice(0, split)), ...reader.read(input.slice(split))]
    const paste = keys.find((key) => key.name === "paste")
    assert.ok(paste, `a paste from a split at ${split}`)
    assert.equal(paste.text, "two\r\nlines", `the paste's text from a split at ${split}`)
    assert.equal(
      keys
        .filter((key) => key.name === "char")
        .map((key) => key.text)
        .join(""),
      "tail",
      `the keys after the paste from a split at ${split}`,
    )
  }
})

test("only a key alone in its read is a keystroke of its own", () => {
  assert.equal(read("y")[0].alone, true)
  assert.ok(read("yes\r").every((key) => !key.alone))
})

test("a reply is kept whole across reads and never typed", () => {
  const reader = createKeyReader()
  assert.deepEqual(reader.read("\x1b]11;rgb:ffff/ffff"), [])
  const [reply, typed] = reader.read("/ffff\x07y")
  assert.equal(reply.name, "reply")
  assert.equal(reply.text, "11;rgb:ffff/ffff/ffff")
  assert.equal(typed.alone, true)
})

test("the kitty keyboard protocol's keys: Shift+Enter, Escape, Ctrl and Alt, and never Cmd as text", () => {
  const reader = createKeyReader()
  const [shiftEnter, escape, ctrlC, altB, ctrlShiftA] = reader.read(
    "\x1b[13;2u\x1b[27u\x1b[99;5u\x1b[98;3u\x1b[97;6u",
  )
  assert.equal(shiftEnter.name, "newline")
  assert.equal(shiftEnter.shift, true)
  assert.equal(escape.name, "escape")
  assert.ok(matchesShortcut(ctrlC, "ctrl+c"))
  assert.ok(matchesShortcut(altB, "alt+b"))
  assert.ok(ctrlShiftA.ctrl && ctrlShiftA.shift && ctrlShiftA.text === "a")
  // Cmd+C, and Caps Lock held with Ctrl+C.
  assert.deepEqual(reader.read("\x1b[99;9u"), [])
  assert.ok(matchesShortcut(reader.read("\x1b[99;69u")[0], "ctrl+c"))
})

test("with every key's events: presses, repeats and releases, each key by its base", () => {
  const reader = createKeyReader()
  const events = reader
    .read("\x1b[119u\x1b[119;1:2u\x1b[119;1:3u\x1b[1;1:3A")
    .map((item) => `${item.base} ${item.event}`)
  assert.deepEqual(events, ["w press", "w repeat", "w release", "up release"])
  const [upper, bang, space] = reader.read("\x1b[97;2;65u\x1b[49;2;33u\x1b[32;1;32u")
  assert.equal(upper.text, "A")
  assert.equal(upper.base, "a")
  assert.ok(upper.shift)
  assert.equal(bang.text, "!")
  assert.equal(bang.base, "1")
  assert.equal(space.base, "space")
  // A press and its release in one read: the press is still a keystroke of its own.
  const [press] = reader.read("\x1b[120u\x1b[120;1:3u")
  assert.ok(press.alone)
})

test("with every key's events: modifiers, the keypad, the focus, and what's never text", () => {
  const reader = createKeyReader()
  const seen = reader
    .read("\x1b[57441;2u\x1b[57442;5u\x1b[57401u\x1b[57414u\x1b[57419u\x1b[I\x1b[O")
    .map((item) => `${item.name}${item.text}`)
  assert.deepEqual(seen, ["shift", "ctrl", "char2", "enter", "up", "focus", "blur"])
  // The flags the terminal reports, F13, Cmd+C, Cmd alone, and control codes as text.
  assert.deepEqual(reader.read("\x1b[?27u\x1b[57376u\x1b[99;9u\x1b[57444;9u"), [])
  const [typed] = reader.read("\x1b[97;1;7:57400u")
  assert.equal(typed.text, "a")
})
