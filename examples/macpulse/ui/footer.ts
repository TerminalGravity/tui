import { type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { ui } from "../core/ui.ts"
import { showTrouble } from "../sources/trouble.ts"
import { pageOf, pages } from "./page.ts"

// The keys that do something now: the pages and the dashboard's own on the left, the focused
// panel's on the right, and what the last action did between them for a while.

const NOTICE_MS = 8000

/** The focused panel's keys. */
function panelKeys() {
  const page = pageOf(ui.view)
  if (page) {
    return page.footer()
  }
  if (ui.view === "machine") {
    const none: [string, string][] = []
    return none
  }
  if (ui.view === "aura") {
    const aura: [string, string][] = [["f", "next fact"]]
    return aura
  }
  const open = ui.timeline.open && ui.timeline.cursor >= 0
  let list: [string, string][] = [
    ["↑↓", "reply"],
    ["⏎", open ? "close" : "details"],
    ["esc", open ? "close" : ui.timeline.cursor >= 0 ? "let go" : "back"],
    ["+ -", "zoom"],
  ]
  if (ui.view === "who") {
    list = [
      ["↑↓", "select"],
      ["⏎", ui.who.open ? "close" : "details"],
      ["→←", "fold"],
      ["s", `sort: ${state.sortBy}`],
    ]
  } else if (ui.focus === "models") {
    list = [
      ["↑↓", "model"],
      ["⏎", "replies"],
      ["u", "unload"],
    ]
  }
  return list
}

function drawKeys(frame: Frame, rect: Rect, x: number, list: [string, string][]) {
  for (const [key, action] of list) {
    x = text(frame, x, rect.y, key, { fg: TEAL, bold: true }, rect)
    x = text(frame, x + 1, rect.y, action, { fg: MUTED }, rect) + 3
  }
  return x
}

function width(list: [string, string][]) {
  return list.reduce((sum, [key, action]) => sum + key.length + action.length + 4, 0)
}

function drawFooter(frame: Frame, rect: Rect) {
  let x = rect.x + 1
  if (state.paused) {
    x = text(frame, x, rect.y, " PAUSED ", { fg: "#000000", bg: AMBER, bold: true }, rect) + 2
  }
  // The pages, the open one raised like a tab.
  // Every page when there's room, else the open one and a hint.
  const all: [string, string][] = [
    ["1", "work"],
    ["2", "who"],
    ["3", "machine"],
    ...pages.map((page): [string, string] => [page.key, page.name]),
    ["9", "aura"],
  ]
  const wide = rect.columns >= 150 || all.length <= 4
  const list = wide ? all : all.filter(([, name]) => name === ui.view)
  for (const [key, name] of list) {
    const on = name === ui.view
    x = on
      ? text(frame, x, rect.y, ` ${key} ${name} `, { fg: TEXT, bg: "#262626", bold: true }, rect) +
        1
      : text(frame, x + 1, rect.y, `${key} ${name}`, { fg: FAINT }, rect) + 2
  }
  if (!wide) {
    x = text(frame, x + 1, rect.y, `1–9 pages`, { fg: FAINT }, rect) + 2
  }
  x += 2
  const global: [string, string][] = [
    ["?", "help"],
    ...(ui.view === "work" ? [["tab", "focus"] as [string, string]] : []),
    ["p", state.paused ? "resume" : "pause"],
    ["q", "quit"],
    ...(showTrouble() ? [["x", "dismiss"] as [string, string]] : []),
  ]
  x = drawKeys(frame, rect, x, global)
  const local = panelKeys()
  // The panel's last keys give way first when the line is short.
  while (local.length > 1 && rect.x + rect.columns - width(local) <= x) {
    local.pop()
  }
  const right = rect.x + rect.columns - width(local)
  if (ui.notice && now() - ui.noticeAt < NOTICE_MS && x < right - 4) {
    text(frame, x, rect.y, ui.notice.slice(0, right - x - 2), { fg: TEXT }, rect)
  }
  if (right > x) {
    drawKeys(frame, rect, right, local)
  }
}

export { drawFooter }
