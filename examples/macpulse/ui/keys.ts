import { type Key, matchesShortcut } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { state } from "../core/state.ts"
import { inside, SPANS, ui } from "../core/ui.ts"
import { models, pick } from "../sources/models/model.ts"
import { showTrouble, trouble, troubleSignature } from "../sources/trouble.ts"
import { whoKeys, whoPoint } from "./apps.ts"
import { fact } from "./facts.ts"
import { pageOf, pages } from "./page.ts"
import { modelsKeys } from "./models.ts"
import { hasReplies, repliesPoint, timelineKeys, timelinePoint, zoomKeys } from "./turns.ts"

// Keys go to a question first, then the help, then the focused panel, then the dashboard. The
// number keys open pages; tab moves the focus within one. The mouse focuses the panel it
// clicks, picks rows, scrolls lists and zooms the timeline.

/** Each page's panels the focus moves between, in order. */
const PAGES: Record<string, string[]> = {
  work: ["models", "timeline"],
  who: ["who"],
  machine: [],
  aura: [],
}

/** The page each number key opens. */
const NUMBERS: Record<string, string> = { "1": "work", "2": "who", "3": "machine", "9": "aura" }

/** The panels the focus can move to on this page: the timeline only with replies to show. */
function focusable() {
  return (PAGES[ui.view] ?? []).filter((name) => name !== "timeline" || hasReplies())
}

function moveFocus(step: number) {
  const list = focusable()
  if (!list.length) {
    return
  }
  const at = Math.max(0, list.indexOf(ui.focus))
  ui.focus = list[(at + step + list.length) % list.length] ?? ui.focus
}

/** Opens a page, with the focus on its first panel. */
function openPage(page: string) {
  ui.view = page
  const panels = PAGES[page] ?? []
  if (panels.length && !panels.includes(ui.focus)) {
    ui.focus = panels[0] ?? ui.focus
  }
}

function point(key: Key) {
  const mouse = key.mouse
  if (!mouse || ui.confirm || ui.help) {
    return ui.confirm !== null || ui.help
  }
  const { x, y, action } = mouse
  const open = pageOf(ui.view)
  if (open) {
    return open.point(x, y, action)
  }
  const timeline = inside(ui.rects.timeline, x, y)
  if (action === "move") {
    // Only the timeline reads the pointer: redraw when it's over it, or just left it.
    return timeline || ui.rects.timeline.rows > 0
  }
  if (timeline) {
    if (action === "press") {
      return timelinePoint(x, y, action)
    }
    if (action === "scroll-up" || action === "scroll-down") {
      ui.timeline.span = Math.max(
        0,
        Math.min(SPANS.length - 1, ui.timeline.span + (action === "scroll-up" ? -1 : 1)),
      )
      return true
    }
  }
  if (inside(ui.rects.who, x, y)) {
    if (action === "press") {
      ui.focus = "who"
    }
    whoPoint(x, y, action)
    return true
  }
  if (ui.view === "work" && inside(ui.rects.replies, x, y) && repliesPoint(x, y, action)) {
    return true
  }
  if (inside(ui.rects.models, x, y)) {
    if (action === "press") {
      ui.focus = "models"
      return true
    }
    if (action === "scroll-up" || action === "scroll-down") {
      const ids = [...models.keys()].toSorted((a, b) => a.localeCompare(b))
      const at = Math.max(0, ids.indexOf(pick.id)) + (action === "scroll-up" ? -1 : 1)
      pick.id = ids[Math.max(0, Math.min(ids.length - 1, at))] ?? pick.id
      pick.manual = true
      return true
    }
  }
  return false
}

/** The question before an action: Enter or y does it, Esc or n doesn't. */
function answer(key: Key) {
  const ask = ui.confirm
  if (!ask) {
    return false
  }
  if (ask.act && (matchesShortcut(key, "enter") || matchesShortcut(key, "y"))) {
    ui.confirm = null
    ui.noticeAt = now()
    ui.notice = `${ask.act.toLowerCase()}…`
    ask.run()
    return true
  }
  if (
    matchesShortcut(key, "escape") ||
    matchesShortcut(key, "n") ||
    (!ask.act && (matchesShortcut(key, "enter") || matchesShortcut(key, "y")))
  ) {
    ui.confirm = null
  }
  return true
}

const keys = (key: Key) => {
  if (key.mouse) {
    return point(key)
  }
  if (answer(key)) {
    return true
  }
  // A page taking typed text gets every key first, so a filter can hold q, ? or a digit.
  const typed = pageOf(ui.view)
  if (typed?.typing?.() && !ui.help && typed.keys(key)) {
    return true
  }
  if (ui.help) {
    if (matchesShortcut(key, "q")) {
      process.exit(0)
    }
    ui.help = false
    return true
  }
  if (matchesShortcut(key, "q")) {
    process.exit(0)
  }
  if (key.text === "?") {
    ui.help = true
    return true
  }
  if (matchesShortcut(key, "tab")) {
    moveFocus(1)
    return true
  }
  if (matchesShortcut(key, "shift+tab")) {
    moveFocus(-1)
    return true
  }
  const page = NUMBERS[key.text] ?? pages.find((one) => one.key === key.text)?.name
  if (page) {
    openPage(page)
    return true
  }
  const open = pageOf(ui.view)
  if (open?.keys(key)) {
    return true
  }
  const panels = PAGES[ui.view] ?? []
  const focused = !panels.includes(ui.focus)
    ? false
    : ui.focus === "who"
      ? whoKeys(key)
      : ui.focus === "models"
        ? modelsKeys(key)
        : timelineKeys(key)
  if (focused) {
    return true
  }
  if (zoomKeys(key)) {
    return true
  }
  if (matchesShortcut(key, "p")) {
    state.paused = !state.paused
    return true
  }
  if (matchesShortcut(key, "m")) {
    const ids = [...models.keys()].toSorted((a, b) => a.localeCompare(b))
    const at = Math.max(0, ids.indexOf(pick.id))
    pick.id = ids[(at + 1) % Math.max(1, ids.length)] ?? ""
    pick.manual = true
    return true
  }
  if (matchesShortcut(key, "s")) {
    state.sortBy = state.sortBy === "memory" ? "gpu" : state.sortBy === "gpu" ? "cpu" : "memory"
    return true
  }
  if (matchesShortcut(key, "f")) {
    fact.skip = true
    return true
  }
  if (matchesShortcut(key, "x") && showTrouble()) {
    // Hidden until something new goes wrong, or it gets worse.
    trouble.dismissed = troubleSignature()
    return true
  }
  return false
}

export { keys, openPage }
