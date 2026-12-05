import {
  createFilter,
  drawMatches,
  type Frame,
  Input,
  type Key,
  matchesShortcut,
  runApp,
  ScrollArea,
  split,
  text,
} from "../packages/tui/src/index.ts"

// A log of a million lines to start with, and two thousand more a second.
const START = 1_000_000
const RATE = 2000
const LEVELS = ["INFO ", "WARN ", "ERROR"]
const SERVICES = ["api", "web", "auth", "jobs", "edge", "billing"]
const METHODS = ["GET", "GET", "GET", "POST", "PUT", "DELETE"]
const PATHS = ["/v1/projects", "/v1/deployments", "/v1/teams", "/login", "/v1/domains", "/health"]

const lines: string[] = []
// Each line's level, by the line's index.
let levels = new Uint8Array(START * 2)
let seed = 42
let clock = 0

function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}

function pad(value: number, digits: number) {
  return String(value).padStart(digits, "0")
}

function addLine() {
  clock += 1 + Math.floor(random() * 3)
  const roll = random()
  const level = roll < 0.04 ? 2 : roll < 0.13 ? 1 : 0
  const status = level === 2 ? 500 + Math.floor(random() * 4) : level === 1 ? 429 : 200
  const ms = level === 0 ? 2 + Math.floor(random() * 80) : 200 + Math.floor(random() * 4000)
  const time = `${pad(Math.floor(clock / 3_600_000) % 24, 2)}:${pad(Math.floor(clock / 60_000) % 60, 2)}:${pad(Math.floor(clock / 1000) % 60, 2)}.${pad(clock % 1000, 3)}`
  const service = SERVICES[Math.floor(random() * SERVICES.length)] ?? "api"
  const method = METHODS[Math.floor(random() * METHODS.length)] ?? "GET"
  const path = PATHS[Math.floor(random() * PATHS.length)] ?? "/"
  const id = Math.floor(random() * 0xffffff).toString(16)
  if (lines.length === levels.length) {
    const grown = new Uint8Array(levels.length * 2)
    grown.set(levels)
    levels = grown
  }
  levels[lines.length] = level
  lines.push(
    `${time} ${LEVELS[level] ?? ""} ${service.padEnd(7)} ${method.padEnd(6)} ${path}/${id} ${status} ${ms}ms`,
  )
}

const started = performance.now()
for (let index = 0; index < START; index++) {
  addLine()
}
const made = Math.round(performance.now() - started)

const filter = createFilter()
let query = ""
let owed = 0
let scroll: ((key: Key) => boolean) | null = null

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

function view(frame: Frame) {
  owed += (RATE * frame.delta) / 1000
  while (owed >= 1) {
    addLine()
    owed--
  }
  filter.update(lines, query, 6)

  const theme = frame.theme
  const [top, rule, body, footer] = split(frame.rect, "rows", [1, 1, -1, 1])
  text(frame, 0, top.y, "❯", theme.primary)
  Input.Root(
    frame,
    {
      id: "filter",
      label: "Filter",
      value: query,
      placeholder: "Filter a million lines · a capital letter matches case",
      onValueChange: (value) => (query = value),
    },
    (root) => Input.Field(root, { x: 2, y: top.y, columns: top.columns - 2, rows: 1 }),
  )
  text(frame, 0, rule.y, "─".repeat(rule.columns), theme.muted)

  const info = frame.styles.style({})
  const warn = frame.styles.style({ fg: 3 })
  const error = frame.styles.style({ fg: 1, bold: true })
  ScrollArea.Root(
    frame,
    { id: "log", label: "Log", total: filter.count, stickToEnd: true },
    (area) => {
      scroll = area.api.scroll
      ScrollArea.Viewport(area, body, (viewport) => {
        const { x, y, rows } = viewport.rect
        const offset = viewport.api.offset()
        for (let row = 0; row < rows && offset + row < filter.count; row++) {
          const index = filter.at(offset + row)
          const level = levels[index] ?? 0
          drawMatches(
            frame,
            x,
            y + row,
            lines[index] ?? "",
            query,
            level === 2 ? error : level === 1 ? warn : info,
            viewport.rect,
          )
        }
      })
    },
  )

  const searching = filter.done
    ? ""
    : ` · searching ${Math.floor((filter.scanned * 100) / Math.max(1, lines.length))}%`
  const status = query
    ? `${commas(filter.count)} of ${commas(lines.length)} lines${searching}`
    : `${commas(lines.length)} lines, the first million made in ${made} ms`
  text(frame, 0, footer.y, `${status} · ${frame.fps} fps`, theme.muted)
  const hint = "↑↓ pgup pgdn scroll · esc clear"
  text(frame, footer.columns - hint.length, footer.y, hint, theme.muted)
}

runApp({
  fps: 60,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "escape")) {
      query = ""
      return true
    }
    if (matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return scroll?.(key) ?? false
  },
})
