import type { Key } from "../terminal/keys.ts"

/** @experimental */
interface ListNavigationOptions {
  /** Whether moving past the last item goes to the first, and back. */
  loop?: boolean
  /** How many items a page key moves by. */
  page?: number
}

/**
 * Where a key moves the highlight in a list: up, down, Home, End and the page keys, plus
 * Ctrl+P and Ctrl+N. Null when the key doesn't move it.
 * @experimental
 */
function createListNavigation(options: ListNavigationOptions = {}) {
  const loop = options.loop ?? false
  /** Where a key moves the highlight from index `at` of `count` items, -1 for none; null when it doesn't move it. */
  function moveIndex(count: number, at: number, key: Key) {
    if (!count || key.alt) {
      return null
    }
    const last = count - 1
    const page = Math.max(1, options.page ?? 10)
    const step = (by: number) => {
      if (at < 0) {
        return by > 0 ? 0 : last
      }
      const next = at + by
      if (loop && (next < 0 || next > last) && Math.abs(by) === 1) {
        return next < 0 ? last : 0
      }
      return Math.max(0, Math.min(last, next))
    }
    if (key.name === "down" || (key.ctrl && key.name === "char" && key.text === "n")) {
      return step(1)
    }
    if (key.name === "up" || (key.ctrl && key.name === "char" && key.text === "p")) {
      return step(-1)
    }
    if (key.name === "home" && !key.ctrl) {
      return 0
    }
    if (key.name === "end" && !key.ctrl) {
      return last
    }
    if (key.name === "pagedown") {
      return step(page)
    }
    if (key.name === "pageup") {
      return step(-page)
    }
    return null
  }

  function move(values: readonly string[], current: string, key: Key) {
    const index = moveIndex(values.length, values.indexOf(current), key)
    return index === null ? null : (values[index] ?? null)
  }
  return { move, moveIndex }
}

export { createListNavigation, type ListNavigationOptions }
