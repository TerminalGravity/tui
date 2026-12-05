import {
  createTransition,
  easeInOut,
  easeOut,
  defaultTheme,
  fill,
  findMatch,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  runApp,
  Table,
  type TableColumn,
  type TableRow,
  text,
} from "../packages/tui/src/index.ts"

// The palette: one background, greys, one accent, and red for what failed.
const BG = 0x0a0a0a
const RAISED = 0x141414
const WHITE = 0xededed
const BRIGHT = 0xd4d4d4
const GREY = 0xa1a1a1
const DIM = 0x6b6b6b
const FAINT = 0x4a4a4a
const ACCENT = 0x3291ff
const RED = 0xff6166

interface Entry {
  /** Milliseconds into the day. */
  at: number
  /** 0 info, 1 warn, 2 error. */
  level: number
  method: string
  route: string
  message: string
  status: number
  /** The status as text, for the filter. */
  code: string
  ms: number
  region: string
  request: string
  /** The frame time it arrived at; the ones there from the start have -1. */
  born: number
}

const LEVELS = ["info", "warn", "error"]
const REGIONS = ["iad1", "iad1", "sfo1", "fra1", "iad1", "hnd1"]
const OK: [string, string, string][] = [
  ["GET", "/", "Rendered from cache"],
  ["GET", "/pricing", "Rendered from cache"],
  ["GET", "/docs/[...slug]", "Rendered in 38ms"],
  ["GET", "/api/search", "12 results for query"],
  ["GET", "/api/auth/session", "Session refreshed"],
  ["POST", "/api/cart", "Cart updated"],
  ["GET", "/dashboard", "Streamed 4 segments"],
  ["POST", "/api/checkout", "Order created"],
  ["GET", "/api/projects", "Listed 18 projects"],
  ["GET", "/changelog", "Revalidated in 91ms"],
]
const WARNS: [string, string, string, number][] = [
  ["GET", "/api/search", "Rate limit reached", 429],
  ["GET", "/docs/[...slug]", "Page not found", 404],
  ["POST", "/api/cart", "Slow query: 1.4s", 200],
  ["GET", "/api/auth/session", "Token expired", 401],
]
const ERRORS: [string, string, string, number][] = [
  ["GET", "/api/projects", "Upstream timed out", 504],
  ["GET", "/dashboard", "ECONNRESET db-primary", 502],
  ["POST", "/api/webhooks", "Upstream timed out", 504],
]
// The 500s: a route, what it threw, and where.
const CRASHES_BY_KIND: [string, string, string, string[]][] = [
  [
    "POST",
    "/api/checkout",
    "TypeError: Cannot read properties of undefined (reading 'items')",
    [
      "at createOrder (lib/orders.ts:42:27)",
      "at async POST (api/checkout/route.ts:18:19)",
      "at async handle (server/runtime.ts:211:9)",
    ],
  ],
  [
    "GET",
    "/api/projects",
    "Error: connect ECONNREFUSED db-primary:5432",
    [
      "at connect (lib/db/pool.ts:61:11)",
      "at async list (lib/projects.ts:14:18)",
      "at async GET (api/projects/route.ts:7:20)",
    ],
  ],
  [
    "POST",
    "/api/webhooks",
    "SyntaxError: Unexpected end of JSON input",
    [
      "at readEvent (lib/webhooks.ts:23:21)",
      "at async POST (api/webhooks/route.ts:11:17)",
      "at async handle (server/runtime.ts:211:9)",
    ],
  ],
  [
    "GET",
    "/dashboard",
    "RangeError: Invalid time value",
    [
      "at formatRange (lib/dates.ts:37:24)",
      "at UsageChart (dashboard/usage.tsx:52:15)",
      "at async render (server/render.ts:140:12)",
    ],
  ],
]
let crashes = 0

const entries: Entry[] = []
// What the filter searches: each entry as one line of text.
const lines: string[] = []
let seed = 7
// The time of the newest entry, from 14:31 on.
let clock = 14 * 3_600_000 + 31 * 60_000 + 21_000

function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}

function pick<Item>(list: readonly Item[]): Item {
  return list[Math.floor(random() * list.length)] as Item
}

function pad(value: number, digits: number) {
  return String(value).padStart(digits, "0")
}

function clockOf(at: number) {
  return `${pad(Math.floor(at / 3_600_000) % 24, 2)}:${pad(Math.floor(at / 60_000) % 60, 2)}:${pad(Math.floor(at / 1000) % 60, 2)}.${pad(at % 1000, 3)}`
}

function commas(value: number) {
  const digits = String(value)
  let out = ""
  for (let index = 0; index < digits.length; index++) {
    if (index > 0 && (digits.length - index) % 3 === 0) {
      out += ","
    }
    out += digits[index] ?? ""
  }
  return out
}

function took(ms: number) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`
}

function hex(color: number): `#${string}` {
  return `#${color.toString(16).padStart(6, "0")}`
}

/** Adds the next entry. A crash is a 500. */
function addEntry(crash: boolean, born: number) {
  clock += Math.floor(random() * 2.66)
  const roll = random()
  let level = 0
  let method: string
  let route: string
  let message: string
  let status = 200
  let ms = 4 + Math.floor(random() * 90)
  if (crash) {
    level = 2
    const kind = CRASHES_BY_KIND[crashes++ % CRASHES_BY_KIND.length]
    method = kind?.[0] ?? ""
    route = kind?.[1] ?? ""
    message = kind?.[2] ?? ""
    status = 500
    ms = 180 + Math.floor(random() * 240)
  } else if (roll < 0.027) {
    level = 2
    ;[method, route, message, status] = pick(ERRORS)
    ms = status === 504 ? 10_000 + Math.floor(random() * 40) : 900 + Math.floor(random() * 2000)
  } else if (roll < 0.11) {
    level = 1
    ;[method, route, message, status] = pick(WARNS)
    ms = status === 200 ? 1400 + Math.floor(random() * 300) : 6 + Math.floor(random() * 30)
  } else {
    ;[method, route, message] = pick(OK)
    status = random() < 0.12 ? 304 : 200
  }
  const request = `req_${Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, "0")}${Math.floor(random() * 1296)
    .toString(36)
    .padStart(2, "0")}`
  const entry: Entry = {
    at: clock,
    level,
    method,
    route,
    message,
    status,
    code: String(status),
    ms,
    region: pick(REGIONS),
    request,
    born,
  }
  entries.push(entry)
  lines.push(
    `status:${status} ${method} ${route} ${message} level:${LEVELS[level] ?? ""} ${took(ms)} region:${entry.region} ${request} ${clockOf(entry.at)}`,
  )
}

// What's there at the start: most of a minute of traffic, with a crash now and then.
const BACKLOG = 46_800
const LAST_CRASH = BACKLOG - 310
const CRASHED = [
  1912,
  1913,
  8450,
  15_071,
  21_204,
  21_205,
  28_730,
  34_011,
  40_198,
  44_620,
  LAST_CRASH,
]
let nextCrash = 0
for (let index = 0; index < BACKLOG; index++) {
  const crash = index === CRASHED[nextCrash]
  if (crash) {
    nextCrash++
  }
  addEntry(crash, -1)
}

// The stream: about this many lines a millisecond, and when the next crash comes in.
const RATE = 1.2
const CRASH_TIMES = [650, 1450, 1800, 2250, 2900]
let crashAt = 0
let due = 0
let streamed = 0
// The lines a second, measured over the last quarter of one.
let rate = Math.round(RATE * 1000)
let rateFrom = 0
let rateLines = 0

let query = ""
// The entries that match the query, oldest first, and how many entries have been tested.
let found = new Int32Array(1 << 16)
let count = 0
let scanned = 0
let matched = ""

/** Whether an entry matches: `status:`, `level:` and `region:` test that field, the rest the line. */
function matches(index: number, key: string, value: string, whole: string) {
  const entry = entries[index] as Entry
  if (key === "status") {
    return entry.code.startsWith(value)
  }
  if (key === "level") {
    return (LEVELS[entry.level] ?? "").startsWith(value)
  }
  if (key === "region") {
    return entry.region.startsWith(value)
  }
  return findMatch(lines[index] ?? "", whole) >= 0
}

/**
 * Brings the matches up to date with `next` and the entries that came in. A query that adds to
 * the last one tests only what matched it.
 */
function refilter(next: string) {
  const colon = next.indexOf(":")
  const key = colon > 0 ? next.slice(0, colon) : ""
  const value = next.slice(colon + 1)
  if (next !== matched) {
    if (matched && next.startsWith(matched)) {
      let kept = 0
      for (let at = 0; at < count; at++) {
        const index = found[at] ?? 0
        if (matches(index, key, value, next)) {
          found[kept++] = index
        }
      }
      count = kept
    } else {
      count = 0
      scanned = 0
    }
    matched = next
  }
  while (scanned < entries.length) {
    if (!next || matches(scanned, key, value, next)) {
      if (count === found.length) {
        const grown = new Int32Array(found.length * 2)
        grown.set(found)
        found = grown
      }
      found[count++] = scanned
    }
    scanned++
  }
}
// The query the matches are for, and how long finding them took.
let filtered = ""
let filterMs = 0
let selected = String(LAST_CRASH)
// The frame time the selection last changed at, for the detail to fade in from.
let changed = -1000
let shownDetail = selected
let navigate: ((key: Key) => boolean) | null = null
const pulse = createTransition(1, { duration: 1100, easing: easeInOut })
// The row the highlight is on: it eases from one to the next.
const slide = createTransition(0, { duration: 160, easing: easeOut })
let slideRow = -1
let slideFor = ""
// The frame time of the last key typed: the caret is solid just after one.
let typedAt = -1000
let now = 0

/** A color part of the way from the background to itself. */
function mix(color: number, amount: number, from: number = BG) {
  const part = (shift: number) => {
    const a = (from >> shift) & 0xff
    const b = (color >> shift) & 0xff
    return Math.round(a + (b - a) * amount) << shift
  }
  return part(16) | part(8) | part(0)
}

/** An amount from 0 to 1 in a few steps, so a fade uses a few styles. */
function stepped(amount: number, steps: number = 8) {
  return Math.round(Math.max(0, Math.min(1, amount)) * steps) / steps
}

/** Gives `size` cells of a row a style, and leaves their text. */
function restyle(frame: Frame, x: number, y: number, size: number, style: number) {
  const cells = frame.cells
  const start = y * cells.columns
  for (let column = Math.max(0, x); column < x + size && column < cells.columns; column++) {
    cells.styles[start + column] = style
  }
}

/** The part of a query that's looked for in a column: `status:500` is `500` in the status. */
function needleOf(key: string) {
  const colon = query.indexOf(":")
  if (colon < 0) {
    return query
  }
  return query.slice(0, colon) === key ? query.slice(colon + 1) : ""
}

/** What's under an entry's message: where a crash was thrown, or a line about the response. */
function traceOf(entry: Entry) {
  if (entry.status === 500) {
    return CRASHES_BY_KIND.find((kind) => kind[2] === entry.message)?.[3] ?? []
  }
  if (entry.level === 2) {
    return [
      "at fetchUpstream (lib/upstream.ts:88:13)",
      `at async ${entry.method} (${entry.route.slice(1)}/route.ts:9:16)`,
      "at async handle (server/runtime.ts:211:9)",
    ]
  }
  return [`${entry.method} ${entry.route} responded ${entry.status} in ${took(entry.ms)}`]
}

function selectedMatches() {
  const colon = query.indexOf(":")
  return matches(
    Number(selected),
    colon > 0 ? query.slice(0, colon) : "",
    query.slice(colon + 1),
    query,
  )
}

function view(frame: Frame) {
  frame.animate()
  // The stream: some twenty lines a frame.
  const passed = Math.min(100, frame.time - now)
  now = frame.time
  due += passed * RATE * (0.8 + 0.4 * random())
  while (due >= 1) {
    const crash = crashAt < CRASH_TIMES.length && frame.time >= (CRASH_TIMES[crashAt] ?? 0)
    if (crash) {
      crashAt++
    } else if (crashAt >= CRASH_TIMES.length && streamed % 1100 === 0) {
      // After the take's crashes, one a second or so.
      addEntry(true, frame.time)
      streamed++
      due--
      continue
    }
    addEntry(crash, frame.time)
    streamed++
    rateLines++
    due--
  }
  if (frame.time - rateFrom >= 250) {
    rate = Math.round((rateLines * 1000) / (frame.time - rateFrom) / 10) * 10
    rateFrom = frame.time
    rateLines = 0
  }
  // The filter runs to its end each frame; a new query's time is the one that's shown.
  const before = performance.now()
  const retyped = query !== filtered
  refilter(query)
  if (retyped) {
    filtered = query
    filterMs = performance.now() - before
  }

  const styles = frame.styles
  const columns = frame.rect.columns
  const rows = frame.rect.rows
  fill(frame.cells, frame.rect, styles.colors(BG, BG))
  const dim = styles.colors(DIM, BG)
  const faint = styles.colors(FAINT, BG)
  // The strips start two cells in, and the text two more.
  const edge = 2
  const left = 4
  const width = columns - left * 2
  const right = left + width

  // The header: where the logs are from, and how fast they come.
  let x = text(frame, left, 1, "tui-web", styles.style({ fg: hex(WHITE), bg: hex(BG), bold: true }))
  text(frame, x + 2, 1, "production", dim)
  // "Live" breathes.
  if (!pulse.moving) {
    pulse.to(pulse.target === 1 ? 0.45 : 1)
  }
  const glow = stepped(pulse.update(frame), 12)
  text(frame, right - 4, 1, "Live", styles.colors(mix(WHITE, glow), BG))
  const speed = `${commas(rate)} lines/s`
  text(frame, right - 4 - 3 - speed.length, 1, speed, dim)

  // The filter, on a raised strip, with the count at its right.
  fill(
    frame.cells,
    { x: edge, y: 3, columns: columns - edge * 2, rows: 1 },
    styles.colors(GREY, RAISED),
  )
  const tally = query
    ? `${commas(count)} of ${commas(lines.length)}`
    : `${commas(lines.length)} lines`
  const field = { x: left, y: 3, columns: width - tally.length - 3, rows: 1 }
  Input.Root(
    frame,
    {
      id: "filter",
      label: "Filter",
      value: query,
      placeholder: "Filter logs",
      onValueChange: (value) => {
        query = value
        typedAt = now
      },
    },
    (root) => Input.Field(root, field),
  )
  // The input draws in the terminal's own colors: here its text gets the strip's, and the caret
  // is drawn, blinking softly.
  restyle(
    frame,
    field.x,
    3,
    field.columns,
    query ? styles.colors(WHITE, RAISED) : styles.colors(DIM, RAISED),
  )
  const caret = frame.cursor
  if (caret) {
    const since = frame.time - typedAt
    const blink = since < 400 ? 1 : 0.5 + 0.5 * Math.cos(((since - 400) / 1100) * Math.PI * 2)
    const caretColor = mix(ACCENT, stepped(0.25 + 0.75 * blink, 12), RAISED)
    if (query) {
      text(frame, caret.x, caret.y, "▎", styles.colors(caretColor, RAISED))
    } else {
      // Over the placeholder, the caret is a bar at its left: the text moves over a cell.
      text(frame, caret.x, caret.y, "▎Filter logs", styles.colors(DIM, RAISED))
      restyle(frame, caret.x, caret.y, 1, styles.colors(caretColor, RAISED))
    }
    frame.cursor = null
  }
  const of = tally.indexOf(" of ")
  const countX = right - tally.length
  text(frame, countX, 3, tally, styles.colors(DIM, RAISED))
  if (of > 0) {
    text(
      frame,
      countX,
      3,
      tally.slice(0, of),
      styles.style({ fg: hex(WHITE), bg: hex(RAISED), bold: true }),
    )
    const cost = `filtered in ${filterMs.toFixed(filterMs < 1 ? 2 : 1)} ms`
    text(frame, right - cost.length, 4, cost, faint)
  }

  // The table shows the newest matches that fit, the newest last.
  // A short terminal gives the selected entry's rows to the table.
  const detailRows = 9
  const detailed = rows >= 26
  const tableTop = 6
  const detailTop = detailed ? rows - detailRows - 3 : rows + 1
  const tableRows = Math.max(0, detailTop - tableTop - 3)
  // A narrow one keeps the time to the second, the route and the status.
  const narrow = width < 60
  const visible = narrow ? [0, 2, 3] : [0, 1, 2, 3, 4]
  const shown = Math.min(tableRows, count)
  const first = count - shown
  const window: Entry[] = []
  const tableData: TableRow[] = []
  let selectedRow = -1
  for (let row = 0; row < shown; row++) {
    const index = found[first + row] ?? 0
    const entry = entries[index] as Entry
    window.push(entry)
    if (String(index) === selected) {
      selectedRow = row
    }
    tableData.push({
      value: String(index),
      cells: [
        narrow ? clockOf(entry.at).slice(0, 8) : clockOf(entry.at),
        LEVELS[entry.level] ?? "",
        `${entry.method} ${entry.route}`,
        String(entry.status),
        took(entry.ms),
      ],
    })
  }
  // A selected entry the filter leaves out hands over to the newest match.
  if (query && shown > 0 && !selectedMatches()) {
    selected = tableData[shown - 1]?.value ?? ""
    selectedRow = shown - 1
  }
  // The columns, each with the gap to the next in its width.
  const widths = narrow ? [9, 0, 0, 6, 0] : [15, 8, 0, 6, 9]
  widths[2] = Math.max(
    0,
    width - (visible.length - 1) - widths[0] - widths[1] - widths[3] - widths[4],
  )
  const all: TableColumn[] = [
    { label: "Time", width: widths[0] },
    { label: "Level", width: widths[1] },
    { label: "Route" },
    { label: "Status", width: widths[3], align: "right" },
    { label: "Duration", width: widths[4], align: "right" },
  ]
  Table.Root(
    frame,
    {
      id: "logs",
      label: "Logs",
      columns: visible.map((column) => all[column] ?? { label: "" }),
      rows: narrow
        ? tableData.map((row) => ({
            value: row.value,
            cells: visible.map((column) => row.cells[column] ?? ""),
          }))
        : tableData,
      value: selected,
      highlighted: selected,
      loop: false,
      onHighlight: (value) => (selected = value),
      onValueChange: (value) => (selected = value),
    },
    (root) => {
      navigate = root.api.navigate
      Table.Content(root, { x: left, y: tableTop, columns: width, rows: tableRows + 1 })
    },
  )
  // The highlight eases to a newly selected row, and goes at once with a row the list moved.
  const slideKey = `${query}\n${selected}`
  if (selectedRow >= 0) {
    if (slideRow < 0 || slideKey === slideFor || !slideFor.startsWith(`${query}\n`)) {
      slide.set(selectedRow)
    } else {
      slide.to(selectedRow)
    }
  }
  slideRow = selectedRow
  slideFor = slideKey
  const lit = slide.update(frame)
  // The table draws a row in one style. Each cell gets its own here: quiet greys, one red for a
  // failure, the match brighter and bold, and a fade for a row that just arrived.
  const needles = [
    needleOf("time"),
    needleOf("level"),
    needleOf("route"),
    needleOf("status"),
    needleOf("duration"),
  ]
  window.forEach((entry, row) => {
    const y = tableTop + 1 + row
    const on = selectedRow < 0 ? 0 : stepped(1 - Math.abs(row - lit))
    const back = mix(RAISED, on)
    const age = entry.born < 0 || !query ? 1 : (frame.time - entry.born) / 320
    const fade = 0.25 + 0.75 * stepped(age, 6)
    const failed = entry.status >= 500
    const tones = [DIM, DIM, mix(WHITE, on, BRIGHT), failed ? mix(RED, 0.82) : GREY, DIM]
    restyle(frame, edge, y, columns - edge * 2, styles.colors(back, back))
    if (on > 0) {
      text(frame, edge, y, "▎", styles.colors(mix(ACCENT, on, BG), back))
    }
    let at = left
    const cells = tableData[row]?.cells ?? []
    for (const column of visible) {
      const size = widths[column] ?? 0
      const tone = mix(tones[column] ?? GREY, fade, back)
      restyle(frame, at, y, size, styles.colors(tone, back))
      if (column === 2) {
        // The method is quieter than the path.
        restyle(frame, at, y, entry.method.length, styles.colors(mix(DIM, fade, back), back))
      }
      // The match, where the table put the cell's text.
      const needle = needles[column] ?? ""
      const value = cells[column] ?? ""
      const where = findMatch(value, needle)
      if (where >= 0) {
        const shift = column >= 3 ? size - value.length : 0
        const bright = mix(column === 3 && failed ? RED : WHITE, fade, back)
        restyle(
          frame,
          at + shift + where,
          y,
          needle.length,
          styles.style({ fg: hex(bright), bg: hex(back), bold: true }),
        )
      }
      at += size + 1
    }
  })
  if (shown === 0) {
    text(frame, left, tableTop + 2, "No lines match.", dim)
  }

  // The selected entry: its message in full, where it came from, and its fields.
  const entry = entries[Number(selected)]
  if (entry && shown > 0 && detailed) {
    if (shownDetail !== selected) {
      shownDetail = selected
      changed = frame.time
    }
    const fresh = 0.35 + 0.65 * stepped(easeOut(Math.min(1, (frame.time - changed) / 180)), 6)
    const tone = (color: number) => styles.colors(mix(color, fresh), BG)
    text(frame, left, detailTop, "Selected", dim)
    text(
      frame,
      left,
      detailTop + 2,
      entry.message,
      styles.style({ fg: hex(mix(WHITE, fresh)), bg: hex(BG), bold: true }),
    )
    const trace = traceOf(entry)
    for (let row = 0; row < trace.length && row < 3; row++) {
      text(frame, left + 2, detailTop + 3 + row, trace[row] ?? "", tone(GREY))
    }
    // The fields sit on the table's columns.
    const level = left + (widths[0] ?? 0) + 1
    const route = level + (widths[1] ?? 0) + 1
    const memory = `${96 + ((entry.ms * 37) % 160)} MB`
    text(frame, left, detailTop + 7, "Request", dim)
    text(frame, left, detailTop + 8, entry.request, tone(BRIGHT))
    text(frame, level, detailTop + 7, "Region", dim)
    text(frame, level, detailTop + 8, entry.region, tone(BRIGHT))
    text(frame, route, detailTop + 7, "Deployment", dim)
    text(frame, route, detailTop + 8, "tui-web-7fk2q9", tone(BRIGHT))
    text(frame, right - 6, detailTop + 7, "Memory", dim)
    text(frame, right - memory.length, detailTop + 8, memory, tone(BRIGHT))
  }

  x = text(frame, left, rows - 1, "↑↓", dim)
  x = text(frame, x, rows - 1, " select   ", faint)
  x = text(frame, x, rows - 1, "esc", dim)
  x = text(frame, x, rows - 1, " clear   ", faint)
  x = text(frame, x, rows - 1, "ctrl+c", dim)
  text(frame, x, rows - 1, " quit", faint)
  if (frame.time > 1000 && columns >= 50) {
    const fps = `${Math.min(60, frame.fps)} fps`
    text(frame, columns - fps.length - 1, rows - 1, fps, dim)
  }
}

runApp({
  fps: 60,
  theme: {
    ...defaultTheme,
    muted: { fg: "#6b6b6b", bg: "#0a0a0a" },
    heading: { bg: "#0a0a0a" },
    selected: { bg: "#141414" },
    highlight: { bg: "#141414" },
  },
  view,
  keys: (key) => {
    if (matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    if (matchesShortcut(key, "escape")) {
      query = ""
      return true
    }
    // The arrows move the selection while the filter keeps the focus.
    if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
      return navigate?.(key) ?? false
    }
    return false
  },
})
