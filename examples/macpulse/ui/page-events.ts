import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  paint,
  type Rect,
  text,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { ago, pad, wrapText } from "../core/format.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT } from "../core/theme.ts"
import { type EventKind, events, feed, KINDS, type MacEvent } from "../sources/events.ts"
import { type Page } from "./page.ts"
import { panel } from "./widgets.ts"

// The events page, on 8: what just happened, newest first. Each line is one thing that started,
// stopped or went wrong, with its time, a mark in its kind's colour and how long ago. The counts
// on top are the filters; / filters by text.

type Filter = "all" | EventKind

const GLYPHS: Record<EventKind, string> = {
  models: "◆",
  agents: "●",
  containers: "■",
  system: "▲",
}
const COLORS: Record<EventKind, Color> = {
  models: PINK,
  agents: TEAL,
  containers: BLUE,
  system: AMBER,
}
const FILTER_KEYS: Record<string, Filter> = {
  a: "all",
  m: "models",
  g: "agents",
  c: "containers",
  s: "system",
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const SELECTED_BG = "#1f2a2a"
const ACTIVE_BG = "#262626"
const EMPTY = "Nothing has changed yet — macpulse notes here what starts, stops and goes wrong."

/** What the events page shows: its filters, the selected event and where the feed is scrolled. */
const eventsView = {
  filter: "all" as Filter,
  query: "",
  typing: false,
  selected: null as MacEvent | null,
  open: false,
  /** The event at the top of the feed; null follows the newest. */
  top: null as MacEvent | null,
}

// The filtered feed, newest first, worked out again only when the feed or the filters change.
const shown = {
  version: -1,
  filter: "",
  query: "",
  list: [] as MacEvent[],
  counts: { all: 0, models: 0, agents: 0, containers: 0, system: 0 } as Record<Filter, number>,
}

// Where things were drawn last frame, for the mouse and for paging.
const drawn = {
  rows: [] as { y: number; event: MacEvent }[],
  filters: [] as { x: number; end: number; y: number; filter: Filter }[],
  page: 10,
}

function matches(event: MacEvent, query: string) {
  if (!query) {
    return true
  }
  return (
    event.line.toLowerCase().includes(query) ||
    event.type.toLowerCase().includes(query) ||
    event.kind.includes(query)
  )
}

/** The events the filters let through, newest first, and how many of each kind match the text. */
function filtered() {
  const query = eventsView.query.trim().toLowerCase()
  if (
    shown.version === feed.version &&
    shown.filter === eventsView.filter &&
    shown.query === query
  ) {
    return shown.list
  }
  shown.version = feed.version
  shown.filter = eventsView.filter
  shown.query = query
  shown.list = []
  shown.counts = { all: 0, models: 0, agents: 0, containers: 0, system: 0 }
  for (let at = events.length - 1; at >= 0; at--) {
    const event = events[at]
    if (!event || !matches(event, query)) {
      continue
    }
    shown.counts.all++
    shown.counts[event.kind]++
    if (eventsView.filter === "all" || event.kind === eventsView.filter) {
      shown.list.push(event)
    }
  }
  return shown.list
}

function clock(at: number) {
  const time = localTime(at)
  return `${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`
}

function dayOf(at: number) {
  const time = localTime(at)
  return time.year * 10000 + time.month * 100 + time.day
}

function dayName(at: number) {
  const time = localTime(at)
  const weekday = new Date(Date.UTC(time.year, time.month, time.day)).getUTCDay()
  return `${DAYS[weekday] ?? ""} ${MONTHS[time.month] ?? ""} ${time.day}`
}

function glyphColor(event: MacEvent) {
  return event.kind === "system" && event.severity === "bad" ? RED : COLORS[event.kind]
}

function lineColor(event: MacEvent) {
  return event.severity === "bad" ? RED : event.severity === "warn" ? AMBER : TEXT
}

/** The counts that double as filters, the text filter after them, and following on the right. */
function drawStrip(frame: Frame, inner: Rect, list: MacEvent[], first: number) {
  const y = inner.y
  drawn.filters = []
  let x = inner.x + 1
  const options: Filter[] = ["all", ...KINDS]
  for (const [index, filter] of options.entries()) {
    if (index > 0) {
      x = text(frame, x, y, " · ", { fg: FAINT }, inner)
    }
    const on = eventsView.filter === filter
    const word = `${filter} ${shown.counts[filter]}`
    const start = x
    const color = filter === "all" ? TEXT : COLORS[filter]
    x = on
      ? text(frame, x, y, word, { fg: color, bg: ACTIVE_BG, bold: true, underline: true }, inner)
      : text(frame, x, y, word, { fg: shown.counts[filter] ? MUTED : FAINT }, inner)
    drawn.filters.push({ x: start, end: x, y, filter })
  }
  const right = inner.x + inner.columns - 1
  const follow = first === 0 && !eventsView.top
  const long = follow ? "● following" : `↑ ${first} newer · home follows`
  const status = right - widthOf(long) > x + 2 ? long : follow ? "●" : `↑ ${first}`
  const statusX = right - widthOf(status)
  if (eventsView.typing || eventsView.query) {
    const query = `/${eventsView.query}${eventsView.typing ? "▏" : ""}`
    const hint = eventsView.typing ? "" : "  esc clears"
    const at = x + 3
    if (at + widthOf(query) < statusX - 2) {
      const end = text(frame, at, y, query, { fg: TEXT, bold: true }, inner)
      if (end + widthOf(hint) < statusX - 2) {
        text(frame, end, y, hint, { fg: FAINT }, inner)
      }
    }
  }
  if (statusX > x + 2 && list.length) {
    text(frame, statusX, y, status, { fg: follow ? GREEN : MUTED }, inner)
  }
}

/** The calm line for an empty feed, or for filters nothing matches. */
function drawEmpty(frame: Frame, inner: Rect, y: number) {
  const query = eventsView.query.trim()
  const lines = !events.length
    ? [EMPTY]
    : query
      ? [`Nothing matches /${query}.`, "esc clears the filter."]
      : [`Nothing about ${eventsView.filter} yet.`, "a shows everything."]
  const middle = y + Math.max(0, Math.floor((inner.y + inner.rows - y) / 2) - 1)
  let row = middle
  for (const [index, line] of lines.entries()) {
    for (const part of wrapText(line, Math.max(10, inner.columns - 4))) {
      const width = widthOf(part)
      text(
        frame,
        inner.x + Math.max(0, Math.floor((inner.columns - width) / 2)),
        row++,
        part,
        { fg: index === 0 ? MUTED : FAINT },
        inner,
      )
    }
  }
}

/** The rows `list` takes from `first` on, as far as `rows` go: separators, events, details. */
function layout(list: MacEvent[], first: number, rows: number, width: number) {
  const out: {
    kind: "day" | "event" | "details"
    event: MacEvent
    text: string
  }[] = []
  const today = dayOf(now())
  for (let at = first; at < list.length && out.length < rows; at++) {
    const event = list[at]
    if (!event) {
      break
    }
    const newer = list[at - 1]
    const day = dayOf(event.at)
    if (newer ? dayOf(newer.at) !== day : day !== today) {
      out.push({ kind: "day", event, text: dayName(event.at) })
    }
    out.push({ kind: "event", event, text: "" })
    if (eventsView.open && eventsView.selected === event) {
      const details = `type ${event.type} · subject ${event.subject}${event.details ? ` · ${event.details}` : ""}`
      for (const part of wrapText(details, Math.max(10, width)).slice(0, 3)) {
        out.push({ kind: "details", event, text: part })
      }
    }
  }
  return out.slice(0, rows)
}

/** The index of the top event: the one the feed is held at, or the newest when following. */
function firstOf(list: MacEvent[]) {
  const top = eventsView.top
  if (!top) {
    return 0
  }
  const at = list.indexOf(top)
  if (at >= 0) {
    return at
  }
  // Filtered out or let go: the nearest older one.
  const older = list.findIndex((event) => event.at <= top.at)
  return older >= 0 ? older : Math.max(0, list.length - 1)
}

/** Holds the feed so the selected event is in sight. */
function keepInSight(list: MacEvent[], rows: number, width: number) {
  let first = firstOf(list)
  const selected = eventsView.selected ? list.indexOf(eventsView.selected) : -1
  if (selected >= 0) {
    if (selected < first) {
      first = selected
    }
    while (first < selected) {
      const placed = layout(list, first, rows, width)
      const last = placed.findLast((row) => row.kind === "event")
      const tail = placed.at(-1)
      const whole =
        !eventsView.open || eventsView.selected !== last?.event || tail?.kind === "details"
      if (last && list.indexOf(last.event) >= selected && (whole || placed.length < rows)) {
        break
      }
      first++
    }
  }
  first = Math.max(0, Math.min(first, list.length - 1))
  eventsView.top = first > 0 ? (list[first] ?? null) : null
  return first
}

function drawRow(frame: Frame, inner: Rect, y: number, event: MacEvent, wide: boolean) {
  const selected = eventsView.selected === event
  const bg = selected ? SELECTED_BG : undefined
  if (selected) {
    paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, { bg: SELECTED_BG })
  }
  const right = inner.x + inner.columns - 1
  const age = ago(now() - event.at)
  const ageText = wide && age !== "now" ? `${age} ago` : age
  let x = text(frame, inner.x, y, selected ? "▸" : " ", { fg: TEAL, bg }, inner)
  x = text(frame, x, y, clock(event.at), { fg: MUTED, bg }, inner) + 2
  x = text(frame, x, y, GLYPHS[event.kind], { fg: glyphColor(event), bg }, inner) + 1
  if (wide) {
    text(frame, x, y, event.kind, { fg: COLORS[event.kind], bg }, inner)
    x += 11
  }
  const room = right - x - widthOf(ageText) - 2
  text(
    frame,
    x,
    y,
    truncate(event.line, Math.max(0, room)),
    { fg: lineColor(event), bg, bold: selected || event.severity === "bad" },
    inner,
  )
  text(frame, right - widthOf(ageText), y, ageText, { fg: FAINT, bg }, inner)
  return x
}

function drawEvents(frame: Frame, body: Rect) {
  const inner = panel(frame, body, "What just happened", TEAL)
  drawn.rows = []
  drawn.filters = []
  if (inner.rows < 1 || inner.columns < 20) {
    return
  }
  const list = filtered()
  const wide = inner.columns >= 110
  const lineX = 1 + 8 + 2 + 2 + (wide ? 11 : 0)
  const feedRows = Math.max(0, inner.rows - 2)
  drawn.page = Math.max(1, feedRows - 1)
  if (eventsView.selected && !list.includes(eventsView.selected)) {
    eventsView.selected = null
    eventsView.open = false
  }
  const first = list.length ? keepInSight(list, feedRows, inner.columns - lineX) : 0
  drawStrip(frame, inner, list, first)
  if (inner.rows < 3) {
    return
  }
  text(frame, inner.x, inner.y + 1, "─".repeat(inner.columns), { fg: "#262626" }, inner)
  const top = inner.y + 2
  if (!list.length) {
    drawEmpty(frame, inner, top)
    return
  }
  let y = top
  for (const row of layout(list, first, feedRows, inner.columns - lineX)) {
    if (row.kind === "day") {
      const label = ` ${row.text} `
      text(
        frame,
        inner.x + 1,
        y,
        `──${label}${"─".repeat(Math.max(0, inner.columns - widthOf(label) - 4))}`,
        { fg: FAINT },
        inner,
      )
    } else if (row.kind === "event") {
      drawRow(frame, inner, y, row.event, wide)
      drawn.rows.push({ y, event: row.event })
    } else {
      paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, { bg: SELECTED_BG })
      text(
        frame,
        inner.x + lineX,
        y,
        truncate(row.text, inner.columns - lineX),
        { fg: MUTED, bg: SELECTED_BG },
        inner,
      )
      drawn.rows.push({ y, event: row.event })
    }
    y++
  }
}

/** Moves the selection by `by` events; with none selected, it starts at the top. */
function move(by: number) {
  const list = filtered()
  if (!list.length) {
    return
  }
  const at = eventsView.selected ? list.indexOf(eventsView.selected) : -1
  const from = at < 0 ? firstOf(list) + (by > 0 ? by - 1 : 0) : at + by
  const next = Math.max(0, Math.min(list.length - 1, from))
  if (eventsView.selected !== list[next]) {
    eventsView.open = false
  }
  eventsView.selected = list[next] ?? null
  if (next === 0) {
    eventsView.top = null
  }
}

function setFilter(filter: Filter) {
  eventsView.filter = filter
  eventsView.top = null
}

function typed(key: Key) {
  if (matchesShortcut(key, "escape")) {
    eventsView.query = ""
    eventsView.typing = false
    eventsView.top = null
    return true
  }
  if (matchesShortcut(key, "enter")) {
    eventsView.typing = false
    return true
  }
  if (matchesShortcut(key, "backspace")) {
    eventsView.query = eventsView.query.slice(0, -1)
    eventsView.top = null
    return true
  }
  if (key.text && !key.ctrl && !key.alt && widthOf(key.text) > 0 && eventsView.query.length < 40) {
    eventsView.query += key.text
    eventsView.top = null
    return true
  }
  return true
}

function eventsKeys(key: Key) {
  if (eventsView.typing) {
    return typed(key)
  }
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    move(-1)
    return true
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    move(1)
    return true
  }
  if (matchesShortcut(key, "pageup")) {
    move(-drawn.page)
    return true
  }
  if (matchesShortcut(key, "pagedown")) {
    move(drawn.page)
    return true
  }
  if (matchesShortcut(key, "home")) {
    eventsView.top = null
    eventsView.selected = null
    eventsView.open = false
    return true
  }
  if (matchesShortcut(key, "end")) {
    move(filtered().length)
    return true
  }
  if (matchesShortcut(key, "enter")) {
    if (!eventsView.selected) {
      move(1)
    }
    eventsView.open = Boolean(eventsView.selected) && !eventsView.open
    return true
  }
  if (matchesShortcut(key, "escape")) {
    if (eventsView.query) {
      eventsView.query = ""
      eventsView.top = null
      return true
    }
    if (eventsView.open) {
      eventsView.open = false
      return true
    }
    if (eventsView.selected) {
      eventsView.selected = null
      return true
    }
    return false
  }
  if (key.text === "/") {
    eventsView.typing = true
    return true
  }
  const filter = !key.ctrl && !key.alt ? FILTER_KEYS[key.text] : undefined
  if (filter) {
    setFilter(filter)
    return true
  }
  return false
}

function eventsPoint(x: number, y: number, action: string) {
  if (action === "scroll-up" || action === "scroll-down") {
    const list = filtered()
    const first = firstOf(list) + (action === "scroll-up" ? -3 : 3)
    const at = Math.max(0, Math.min(list.length - 1, first))
    eventsView.top = at > 0 ? (list[at] ?? null) : null
    if (eventsView.selected) {
      eventsView.selected = null
      eventsView.open = false
    }
    return true
  }
  if (action !== "press") {
    return false
  }
  const filter = drawn.filters.find((one) => one.y === y && x >= one.x && x < one.end)
  if (filter) {
    setFilter(filter.filter)
    return true
  }
  const row = drawn.rows.find((one) => one.y === y)
  if (!row) {
    return false
  }
  if (eventsView.selected === row.event) {
    eventsView.open = !eventsView.open
  } else {
    eventsView.selected = row.event
    eventsView.open = false
  }
  return true
}

function eventsFooter() {
  if (eventsView.typing) {
    const typing: [string, string][] = [
      ["⏎", "done"],
      ["esc", "clear"],
    ]
    return typing
  }
  const list: [string, string][] = [
    ["↑↓", "select"],
    ["⏎", eventsView.open ? "close" : "details"],
    ["a m g c s", "filter"],
    ["/", "search"],
  ]
  return list
}

/** The events page: a feed of what changed, newest first, filtered by kind or text. @experimental */
const eventsPage: Page = {
  key: "8",
  name: "events",
  now: true,
  vitals: true,
  draw: drawEvents,
  keys: eventsKeys,
  point: eventsPoint,
  footer: eventsFooter,
  help: [
    ["↑↓ PgUp PgDn", "select an event"],
    ["home", "back to the newest, following"],
    ["⏎", "the selected event's fields"],
    ["a m g c s", "all, models, agents, containers, system"],
    ["/", "filter by text; esc clears"],
  ],
}

export { eventsPage, eventsView }
