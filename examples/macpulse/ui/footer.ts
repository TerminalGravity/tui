import { type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { ui } from "../core/ui.ts"
import { showTrouble } from "../sources/trouble.ts"

// The keys that do something now: the views and the dashboard's own on the left, the focused
// panel's on the right, and what the last action did between them for a while.

const NOTICE_MS = 8000

/** The focused panel's keys. */
function panelKeys() {
  let list: [string, string][] = [
    ["←→", "reply"],
    ["+ -", "zoom"],
    ["esc", "let go"],
  ]
  if (ui.focus === "who") {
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
  const views: [string, string][] = [
    ["1", "overview"],
    ["3", "machine"],
  ]
  for (const [key, name] of views) {
    const on = (name === "overview") === (ui.view === "overview")
    x = text(frame, x, rect.y, key, { fg: on ? TEAL : FAINT, bold: true }, rect)
    x = text(frame, x + 1, rect.y, name, { fg: on ? TEXT : FAINT, bold: on }, rect) + 3
  }
  const global: [string, string][] = [
    ["?", "help"],
    ["tab", "focus"],
    ["p", state.paused ? "resume" : "pause"],
    ["q", "quit"],
    ...(showTrouble() ? [["x", "dismiss"] as [string, string]] : []),
  ]
  x = drawKeys(frame, rect, x, global)
  const local = panelKeys()
  const right = rect.x + rect.columns - width(local)
  if (ui.notice && now() - ui.noticeAt < NOTICE_MS && x < right - 4) {
    text(frame, x, rect.y, ui.notice.slice(0, right - x - 2), { fg: TEXT }, rect)
  }
  if (right > x) {
    drawKeys(frame, rect, right, local)
  }
}

export { drawFooter }
