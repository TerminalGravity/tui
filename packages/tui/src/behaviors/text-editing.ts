import type { Key } from "../terminal/keys.ts"
import { clusterAt, clusterEnd } from "../text/text.ts"

/**
 * A line of text being edited, and where the cursor is in it: a UTF-16 index, always between
 * two characters as people see them.
 * @experimental
 */
interface TextEditingState {
  value: string
  cursor: number
}

/** Why an edit happened. @experimental */
type TextEditReason = "input-change" | "cursor"

function after(text: string, index: number) {
  return index >= text.length ? text.length : clusterEnd(clusterAt(text, index))
}

function before(text: string, index: number) {
  let at = 0
  let previous = 0
  while (at < index && at < text.length) {
    previous = at
    at = clusterEnd(clusterAt(text, at))
  }
  return previous
}

function isWordChar(char: string) {
  return char !== "" && !/\s/.test(char) && !/[.,;:!?'"()[\]{}<>/\\|`~@#$%^&*+=-]/.test(char)
}

function wordAfter(text: string, index: number) {
  let at = index
  while (at < text.length && !isWordChar(text[at] ?? "")) {
    at = after(text, at)
  }
  while (at < text.length && isWordChar(text[at] ?? "")) {
    at = after(text, at)
  }
  return at
}

function wordBefore(text: string, index: number) {
  let at = index
  while (at > 0 && !isWordChar(text[before(text, at)] ?? "")) {
    at = before(text, at)
  }
  while (at > 0 && isWordChar(text[before(text, at)] ?? "")) {
    at = before(text, at)
  }
  return at
}

function editText(state: TextEditingState, key: Key) {
  const { value } = state
  const cursor = Math.max(0, Math.min(value.length, state.cursor))
  const replace = (start: number, end: number, text: string, reason: TextEditReason) => ({
    value: value.slice(0, start) + text + value.slice(end),
    cursor: start + text.length,
    reason,
  })
  const move = (to: number) => ({ value, cursor: to, reason: "cursor" as TextEditReason })
  const ctrl = (letter: string) =>
    key.ctrl && !key.alt && key.name === "char" && key.text === letter
  const alt = (letter: string) => key.alt && !key.ctrl && key.name === "char" && key.text === letter

  if (key.name === "paste") {
    return replace(cursor, cursor, key.text.replace(/\r\n|\r|\n|\t/g, " "), "input-change")
  }
  if (key.name === "char" && !key.ctrl && !key.alt) {
    return replace(cursor, cursor, key.text, "input-change")
  }
  if (key.name === "left") {
    return move(key.alt || key.ctrl ? wordBefore(value, cursor) : before(value, cursor))
  }
  if (key.name === "right") {
    return move(key.alt || key.ctrl ? wordAfter(value, cursor) : after(value, cursor))
  }
  if (key.name === "home" || ctrl("a")) {
    return move(0)
  }
  if (key.name === "end" || ctrl("e")) {
    return move(value.length)
  }
  if (alt("b")) {
    return move(wordBefore(value, cursor))
  }
  if (alt("f")) {
    return move(wordAfter(value, cursor))
  }
  if (key.name === "backspace") {
    const start = key.alt || key.ctrl ? wordBefore(value, cursor) : before(value, cursor)
    return start === cursor ? null : replace(start, cursor, "", "input-change")
  }
  if (ctrl("w")) {
    const start = wordBefore(value, cursor)
    return start === cursor ? null : replace(start, cursor, "", "input-change")
  }
  if (key.name === "delete" || ctrl("d")) {
    const end = after(value, cursor)
    return end === cursor ? null : replace(cursor, end, "", "input-change")
  }
  if (alt("d")) {
    const end = wordAfter(value, cursor)
    return end === cursor ? null : replace(cursor, end, "", "input-change")
  }
  if (ctrl("u")) {
    return cursor === 0 ? null : replace(0, cursor, "", "input-change")
  }
  if (ctrl("k")) {
    return cursor === value.length ? null : replace(cursor, value.length, "", "input-change")
  }
  return null
}

/**
 * Edits a line of text the way a shell does: arrows and Home/End, Alt or Ctrl with the arrows by
 * word, Ctrl+A, Ctrl+E, Ctrl+U, Ctrl+K, Ctrl+W, Alt+Backspace, Alt+D and Ctrl+D. A paste lands
 * whole, with its line breaks as spaces. Null when the key isn't an edit.
 * @experimental
 */
function createTextEditing() {
  return { edit: editText }
}

export { createTextEditing, type TextEditingState, type TextEditReason }
