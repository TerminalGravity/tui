import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  split,
  type StyleInput,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { compactDuration } from "../core/format.ts"
import { AMBER, BLUE, FAINT, MUTED, PINK, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { inside, NO_RECT } from "../core/ui.ts"
import { lsofSeen } from "../sources/tracing/clients.ts"
import {
  type End,
  exposed,
  exposureLabel,
  type Listener,
  listeners,
  refreshServing,
  summaryOf,
} from "../sources/tracing/ports.ts"
import type { Page } from "./page.ts"
import { panel } from "./widgets.ts"

// The serving page, on 7: what's listening on this Mac, how far each port reaches, what it is,
// and who is talking to it now.

const SELECTED: Color = "#1f2a2a"

const serving = {
  /** The selected row, in the rows shown. */
  index: 0,
  /** The selected row's port, so it stays selected as rows come and go. */
  key: "",
  scroll: 0,
  open: false,
  exposedOnly: false,
  filter: "",
  /** Whether keys type into the filter. */
  typing: false,
  /** How many rows were shown last frame, and how many fit. */
  count: 0,
  page: 1,
}

/** Where the rows were drawn last frame, for the mouse. */
const drawn = { list: NO_RECT, top: 0, first: 0, rows: 0 }

function keyOf(row: Listener) {
  return `${row.proto}:${row.port}`
}

function matches(row: Listener, filter: string) {
  if (!filter) {
    return true
  }
  const haystack = [
    `${row.port} ${row.proto} ${row.more.join(" ")} ${row.app} ${row.what}`,
    `${exposureLabel(row.exposure)} ${row.docker} ${row.serve.join(" ")}`,
    row.binds.map((bind) => bind.address).join(" "),
    [...row.callers.keys()].join(" "),
  ]
    .join(" ")
    .toLowerCase()
  return haystack.includes(filter.toLowerCase())
}

/** The rows shown: every listener, or the exposed ones, that match the filter. */
function shownRows() {
  return listeners().filter(
    (row) => (!serving.exposedOnly || exposed(row.exposure)) && matches(row, serving.filter),
  )
}

function reachColor(row: Listener) {
  if (row.exposure === "local") {
    return FAINT
  }
  if (row.exposure === "all" || row.exposure === "public") {
    return row.system ? MUTED : AMBER
  }
  return row.exposure === "tailnet" ? TEAL : TEXT
}

function whatColor(row: Listener) {
  return row.kind === "model"
    ? PINK
    : row.kind === "container"
      ? BLUE
      : row.kind === "agent"
        ? VIOLET
        : row.kind === "system"
          ? FAINT
          : MUTED
}

function whatText(row: Listener) {
  const more = row.more.length ? `+${row.more.length} port${row.more.length === 1 ? "" : "s"}` : ""
  return [more, row.what].filter(Boolean).join(" · ")
}

/** The callers, busiest first: "Tern Notes, Unsloth Studio ×2". */
function whoText(row: Listener) {
  return [...row.callers]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(", ")
}

/** The table's columns for a width: what shows, and where each starts. */
function columnsFor(width: number) {
  const shortReach = width < 96
  const showUp = width >= 100
  const showWho = width >= 110
  const reach = shortReach ? 7 : 14
  // The selection mark, the port and protocol, the reach, the count, the uptime, and the gaps.
  const fixed = 2 + 5 + 2 + 3 + 2 + reach + 2 + 2 + 2 + 4 + (showWho ? 2 : 0) + (showUp ? 2 + 7 : 0)
  const flex = Math.max(20, width - fixed)
  const process = Math.max(10, Math.min(24, Math.floor(flex * (showWho ? 0.24 : 0.32))))
  const what = showWho ? Math.max(12, Math.min(36, Math.floor(flex * 0.34))) : flex - process
  const who = showWho ? Math.max(0, flex - process - what) : 0
  const port = 2
  const proto = port + 5 + 2
  const reachX = proto + 3 + 2
  const processX = reachX + reach + 2
  const whatX = processX + process + 2
  const connX = whatX + what + 2
  const whoX = connX + 4 + 2
  const upX = showWho ? whoX + who + 2 : connX + 4 + 2
  return {
    shortReach,
    showUp,
    showWho,
    port,
    proto,
    reach: reachX,
    process: processX,
    processWidth: process,
    what: whatX,
    whatWidth: what,
    conn: connX,
    who: whoX,
    whoWidth: who,
    up: upX,
  }
}

function drawSummary(frame: Frame, rect: Rect, list: Listener[], all: Listener[]) {
  const sum = summaryOf(all)
  const parts: [string, string, Color][] = [
    [`${sum.ports}`, sum.ports === 1 ? "port listening" : "ports listening", TEXT],
    [`${sum.all}`, "on all interfaces", sum.loud ? AMBER : TEXT],
    [
      `${sum.models}`,
      sum.models === 1 ? "model server" : "model servers",
      sum.models ? PINK : TEXT,
    ],
    [`${sum.connections}`, sum.connections === 1 ? "connection now" : "connections now", TEXT],
  ]
  let x = rect.x
  const right = rect.x + rect.columns
  for (let at = 0; at < parts.length; at++) {
    const [value, what, color] = parts[at] ?? ["", "", TEXT]
    if (x + value.length + what.length + 4 > right) {
      break
    }
    if (at) {
      x = text(frame, x + 1, rect.y, "·", { fg: FAINT }, rect) + 1
    }
    x = text(frame, x, rect.y, value, { fg: color, bold: true }, rect)
    x = text(frame, x + 1, rect.y, what, { fg: MUTED }, rect)
  }
  // The view's own state, on the right: the filter as it's typed, and exposed only.
  const notes: string[] = []
  if (serving.exposedOnly) {
    notes.push("exposed only")
  }
  if (serving.filter || serving.typing) {
    notes.push(`/${serving.filter}${serving.typing ? "▏" : ""}`)
  }
  if (notes.length) {
    const note = notes.join("  ")
    const shown = list.length === all.length ? "" : `${list.length} shown  `
    const line = `${shown}${note}`
    if (x + line.length + 3 <= right) {
      const at = right - line.length
      const end = text(frame, at, rect.y, shown, { fg: FAINT }, rect)
      text(frame, end, rect.y, note, { fg: TEAL, bold: true }, rect)
    }
  }
}

function emptySentence(all: Listener[]) {
  if (!all.length) {
    return lsofSeen.seq
      ? "Nothing is listening on this Mac right now."
      : "Looking for listening ports…"
  }
  const filter = serving.filter
  if (serving.exposedOnly && (!filter || all.some((row) => matches(row, filter)))) {
    return filter
      ? `Nothing matching “${filter}” reaches past this Mac.`
      : "Nothing reaches past this Mac: every port is bound to loopback."
  }
  return `No port matches “${filter}”.`
}

function drawTable(frame: Frame, inner: Rect, list: Listener[], all: Listener[]) {
  drawSummary(frame, { ...inner, rows: 1 }, list, all)
  const cols = columnsFor(inner.columns)
  const headY = inner.y + 2
  drawn.list = NO_RECT
  if (!list.length) {
    text(frame, inner.x + 1, headY, emptySentence(all), { fg: MUTED }, inner)
    if (serving.exposedOnly || serving.filter) {
      text(
        frame,
        inner.x + 1,
        headY + 1,
        "e shows every port, esc clears the filter.",
        { fg: FAINT },
        inner,
      )
    }
    serving.count = 0
    return
  }
  const head: StyleInput = { fg: FAINT, bold: true }
  const at = (x: number) => inner.x + x
  text(frame, at(cols.port), headY, "PORT", head, inner)
  text(frame, at(cols.reach), headY, "REACH", head, inner)
  text(frame, at(cols.process), headY, "PROCESS", head, inner)
  text(frame, at(cols.what), headY, "WHAT", head, inner)
  text(frame, at(cols.conn), headY, "CONN", head, inner)
  if (cols.showWho) {
    text(frame, at(cols.who), headY, "WHO", head, inner)
  }
  if (cols.showUp) {
    text(frame, at(cols.up), headY, "UP".padStart(7), head, inner)
  }
  const top = headY + 1
  const rows = Math.max(1, inner.y + inner.rows - top)
  serving.count = list.length
  serving.page = rows
  serving.index = Math.max(0, Math.min(serving.index, list.length - 1))
  if (serving.index < serving.scroll) {
    serving.scroll = serving.index
  } else if (serving.index >= serving.scroll + rows) {
    serving.scroll = serving.index - rows + 1
  }
  serving.scroll = Math.max(0, Math.min(serving.scroll, list.length - rows))
  drawn.list = { x: inner.x, y: top, columns: inner.columns, rows }
  drawn.top = top
  drawn.first = serving.scroll
  drawn.rows = rows
  const last = Math.min(list.length, serving.scroll + rows)
  for (let index = serving.scroll; index < last; index++) {
    const row = list[index]
    if (!row) {
      continue
    }
    const y = top + index - serving.scroll
    const picked = index === serving.index
    const bg = picked ? SELECTED : undefined
    if (picked) {
      text(frame, inner.x, y, " ".repeat(inner.columns), { bg }, inner)
      text(frame, inner.x, y, "▸", { fg: TEAL, bg, bold: true }, inner)
    }
    text(frame, at(cols.port), y, String(row.port).padStart(5), { fg: TEXT, bg, bold: true }, inner)
    text(
      frame,
      at(cols.proto),
      y,
      row.proto,
      { fg: row.proto === "udp" ? MUTED : FAINT, bg },
      inner,
    )
    text(
      frame,
      at(cols.reach),
      y,
      `${exposureLabel(row.exposure, cols.shortReach)}`,
      { fg: reachColor(row), bg, bold: reachColor(row) === AMBER },
      inner,
    )
    text(frame, at(cols.process), y, truncate(row.app, cols.processWidth), { fg: TEXT, bg }, inner)
    text(
      frame,
      at(cols.what),
      y,
      truncate(whatText(row), cols.whatWidth),
      { fg: whatColor(row), bg },
      inner,
    )
    const count = row.connections.length
    text(
      frame,
      at(cols.conn),
      y,
      (count ? String(count) : "·").padStart(4),
      { fg: count ? TEXT : FAINT, bg, bold: count > 0 },
      inner,
    )
    if (cols.showWho && cols.whoWidth > 0) {
      text(frame, at(cols.who), y, truncate(whoText(row), cols.whoWidth), { fg: MUTED, bg }, inner)
    }
    if (cols.showUp && row.uptime) {
      text(frame, at(cols.up), y, compactDuration(row.uptime).padStart(7), { fg: MUTED, bg }, inner)
    }
  }
  if (list.length > rows && last < list.length) {
    const more = `${list.length - last} more ↓`
    text(
      frame,
      inner.x + inner.columns - more.length,
      inner.y + inner.rows - 1,
      more,
      { fg: FAINT },
      inner,
    )
  }
}

/** A long value in lines of `width`, a word that won't fit cut across lines, at most `most` of them. */
function wrapLong(value: string, width: number, most: number) {
  const lines: string[] = []
  let line = ""
  for (const word of value.split(" ")) {
    let rest = word
    while (rest.length > width) {
      if (line) {
        lines.push(line)
        line = ""
      }
      lines.push(rest.slice(0, width))
      rest = rest.slice(width)
    }
    if (line && line.length + 1 + rest.length > width) {
      lines.push(line)
      line = rest
    } else {
      line = line ? `${line} ${rest}` : rest
    }
  }
  if (line) {
    lines.push(line)
  }
  if (lines.length > most) {
    const kept = lines.slice(0, most)
    kept[most - 1] = truncate(`${kept[most - 1] ?? ""}…`, width)
    return kept
  }
  return lines
}

/** An address and port as a person writes one: "[::1]:8080". */
function endText(end: End) {
  return `${end.address.includes(":") ? `[${end.address}]` : end.address}:${end.port}`
}

function drawDetails(frame: Frame, rect: Rect, row: Listener | undefined) {
  const inner = panel(frame, rect, "Details", TEAL)
  if (!row) {
    text(frame, inner.x + 1, inner.y, "Nothing selected.", { fg: MUTED }, inner)
    return
  }
  const area = { ...inner, x: inner.x + 1, columns: Math.max(1, inner.columns - 2) }
  const labelWidth = 12
  const valueX = area.x + labelWidth
  const valueWidth = Math.max(8, area.columns - labelWidth)
  const bottom = area.y + area.rows
  let y = area.y
  let x = text(frame, area.x, y, `:${row.port}`, { fg: TEXT, bold: true }, area)
  x = text(frame, x + 1, y, row.proto, { fg: FAINT }, area)
  x = text(frame, x + 1, y, "·", { fg: FAINT }, area)
  x = text(
    frame,
    x + 1,
    y,
    truncate(row.app, Math.max(1, area.columns - (x - area.x) - 2)),
    { fg: TEXT, bold: true },
    area,
  )
  y++
  if (whatText(row)) {
    text(frame, area.x, y++, truncate(whatText(row), area.columns), { fg: whatColor(row) }, area)
  }
  y++
  const field = (name: string, value: string, color: Color = TEXT, most = 1) => {
    if (!value || y >= bottom) {
      return
    }
    text(frame, area.x, y, name, { fg: MUTED }, area)
    for (const line of wrapLong(value, valueWidth, Math.min(most, bottom - y))) {
      text(frame, valueX, y++, line, { fg: color }, area)
    }
  }
  field("command", row.command || "unknown", row.command ? TEXT : FAINT, 4)
  field(
    "pid",
    [row.pids.join(", "), row.uptime ? `up ${compactDuration(row.uptime)}` : ""]
      .filter(Boolean)
      .join(" · "),
  )
  field("parent", row.parent, MUTED)
  for (const [at, bind] of row.binds.entries()) {
    const color =
      bind.exposure === "local"
        ? FAINT
        : bind.exposure === "all" || bind.exposure === "public"
          ? row.system
            ? MUTED
            : AMBER
          : bind.exposure === "tailnet"
            ? TEAL
            : TEXT
    field(
      at ? "" : "bound to",
      `${endText({ address: bind.address, port: row.port })}  ${exposureLabel(bind.exposure)}`,
      color,
    )
  }
  field("docker", row.docker, BLUE)
  for (const [at, serve] of row.serve.entries()) {
    field(at ? "" : "tailscale", serve, serve.includes("public") ? AMBER : TEAL)
  }
  if (row.more.length) {
    field("also", row.more.join(", "), FAINT, 2)
  }
  if (y < bottom) {
    y++
  }
  if (y < bottom) {
    const heading = row.connections.length
      ? `CONNECTIONS · ${row.connections.length}`
      : row.proto === "udp"
        ? "UDP has no connections to count"
        : "NO CONNECTIONS NOW"
    text(frame, area.x, y++, heading, { fg: FAINT, bold: true }, area)
  }
  const shown = Math.max(0, bottom - y)
  const fromWidth = Math.min(
    28,
    Math.max(0, ...row.connections.map((link) => endText(link.remote).length)),
  )
  const list = row.connections.toSorted(
    (a, b) => a.caller.localeCompare(b.caller) || a.remote.port - b.remote.port,
  )
  for (const [at, link] of list.entries()) {
    if (y >= bottom) {
      break
    }
    if (at === shown - 1 && list.length > shown) {
      text(frame, area.x, y++, `and ${list.length - at} more`, { fg: FAINT }, area)
      break
    }
    const from = truncate(endText(link.remote), fromWidth).padEnd(fromWidth)
    const end = text(frame, area.x, y, from, { fg: MUTED }, area)
    const after = text(frame, end + 1, y, `→ :${link.local.port}`, { fg: FAINT }, area)
    // A caller off this Mac is its address, already shown: say how far away it is instead.
    const caller = link.pid ? link.caller : (link.caller.match(/\(([^)]+)\)$/)?.[1] ?? link.caller)
    text(
      frame,
      after + 2,
      y++,
      truncate(caller, Math.max(1, area.x + area.columns - after - 2)),
      { fg: link.pid ? TEXT : MUTED },
      area,
    )
  }
}

function draw(frame: Frame, body: Rect) {
  const all = listeners()
  refreshServing()
  const list = shownRows()
  const found = serving.key ? list.findIndex((row) => keyOf(row) === serving.key) : -1
  if (found >= 0) {
    serving.index = found
  }
  serving.index = Math.max(0, Math.min(serving.index, list.length - 1))
  const picked = list[serving.index]
  serving.key = picked ? keyOf(picked) : serving.key
  const open = serving.open && Boolean(picked)
  let listRect = body
  let detailsRect: Rect | undefined
  if (open && body.columns >= 160) {
    const [left, right] = split(body, "columns", [
      -3,
      Math.max(56, Math.floor(body.columns * 0.36)),
    ])
    listRect = left ?? body
    detailsRect = right
  } else if (open) {
    const drawer = Math.min(16, Math.max(9, Math.floor(body.rows * 0.5)))
    if (body.rows - drawer >= 7) {
      const [top, bottom] = split(body, "rows", [-1, drawer])
      listRect = top ?? body
      detailsRect = bottom
    } else {
      detailsRect = body
      listRect = NO_RECT
    }
  }
  if (listRect.rows > 0) {
    const inner = panel(frame, listRect, "Serving", BLUE)
    drawTable(
      frame,
      { ...inner, x: inner.x + 1, columns: Math.max(1, inner.columns - 2) },
      list,
      all,
    )
  } else {
    drawn.list = NO_RECT
  }
  if (detailsRect) {
    drawDetails(frame, detailsRect, picked)
  }
}

function move(by: number) {
  serving.index = Math.max(0, Math.min(serving.count - 1, serving.index + by))
  serving.key = ""
}

function typeKey(key: Key) {
  if (matchesShortcut(key, "escape")) {
    serving.filter = ""
    serving.typing = false
    return true
  }
  if (matchesShortcut(key, "enter")) {
    serving.typing = false
    return true
  }
  if (matchesShortcut(key, "backspace")) {
    serving.filter = serving.filter.slice(0, -1)
    return true
  }
  if (key.name === "char" && key.text && !key.ctrl && !key.alt) {
    serving.filter = `${serving.filter}${key.text}`.slice(0, 40)
    serving.index = 0
    serving.key = ""
    return true
  }
  return false
}

function keys(key: Key) {
  if (serving.typing && typeKey(key)) {
    return true
  }
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    move(-1)
    return true
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    move(1)
    return true
  }
  if (matchesShortcut(key, "home")) {
    move(-serving.count)
    return true
  }
  if (matchesShortcut(key, "end")) {
    move(serving.count)
    return true
  }
  if (matchesShortcut(key, "pageup")) {
    move(-serving.page)
    return true
  }
  if (matchesShortcut(key, "pagedown")) {
    move(serving.page)
    return true
  }
  if (matchesShortcut(key, "enter")) {
    serving.open = !serving.open
    return true
  }
  if (matchesShortcut(key, "e")) {
    serving.exposedOnly = !serving.exposedOnly
    return true
  }
  if (key.text === "/") {
    serving.typing = true
    return true
  }
  if (matchesShortcut(key, "escape")) {
    if (serving.open) {
      serving.open = false
      return true
    }
    if (serving.filter) {
      serving.filter = ""
      return true
    }
  }
  return false
}

function point(x: number, y: number, action: string) {
  if (!inside(drawn.list, x, y)) {
    return false
  }
  if (action === "scroll-up" || action === "scroll-down") {
    move(action === "scroll-up" ? -1 : 1)
    return true
  }
  if (action !== "press") {
    return false
  }
  const index = drawn.first + (y - drawn.top)
  if (index >= serving.count) {
    return false
  }
  if (index === serving.index) {
    serving.open = !serving.open
  }
  serving.index = index
  serving.key = ""
  return true
}

function footer() {
  const list: [string, string][] = serving.typing
    ? [
        ["type", "filter"],
        ["⏎", "done"],
        ["esc", "clear"],
      ]
    : [
        ["↑↓", "select"],
        ["⏎", serving.open ? "close" : "details"],
        ["e", serving.exposedOnly ? "every port" : "exposed only"],
        ["/", serving.filter ? `filter: ${serving.filter}` : "filter"],
      ]
  return list
}

/** The serving page, on 7: what's listening on this Mac, and who is talking to it. */
const servingPage: Page = {
  key: "7",
  name: "serving",
  now: false,
  vitals: true,
  draw,
  keys,
  point,
  footer,
  help: [
    ["↑↓", "pick a port"],
    ["⏎", "open or close its details"],
    ["e", "show only ports that reach past this Mac"],
    ["/", "filter by port, app, model or caller"],
    ["esc", "clear the filter, or close the details"],
  ],
}

export { serving, servingPage }
