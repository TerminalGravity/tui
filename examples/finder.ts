import {
  createTransition,
  defaultTheme,
  definePrimitive,
  Dialog,
  easeInOut,
  easeOut,
  fill,
  findMatch,
  type Frame,
  Input,
  type Key,
  Listbox,
  matchesShortcut,
  runApp,
  type Rect,
  text,
  widthOf,
} from "../packages/tui/src/index.ts"

// The colors: a near-black page, a raised surface, three greys, one accent and one status color.
const PAGE = 0x0a0a0a
const SURFACE = 0x141414
const TINT = 0x212121
const WHITE = 0xffffff
const TEXT = 0xededed
const GREY = 0xa1a1a1
const FAINT = 0x6b6b6b
const FAINTER = 0x4a4a4a
const ACCENT = 0x3291ff
const GREEN = 0x3ecf8e

/** One color on the way to another, `amount` from 0 to 1. */
function mix(from: number, to: number, amount: number) {
  const t = Math.max(0, Math.min(1, amount))
  const channel = (shift: number) => {
    const a = (from >> shift) & 0xff
    const b = (to >> shift) & 0xff
    return Math.round(a + (b - a) * t) << shift
  }
  return channel(16) | channel(8) | channel(0)
}

function hex(color: number): `#${string}` {
  return `#${color.toString(16).padStart(6, "0")}`
}

/** A whole number with a comma between its thousands. */
function grouped(value: number) {
  const digits = String(value)
  let out = ""
  for (let index = 0; index < digits.length; index++) {
    if (index > 0 && (digits.length - index) % 3 === 0) {
      out += ","
    }
    out += digits.charAt(index)
  }
  return out
}

/** What the finder lists: a file of the project, or a command to run. */
interface Entry {
  value: string
  label: string
  /** Drawn dim at the row's right: a file's folder, or a command's shortcut. */
  hint: string
  /** What's searched, in lower case: a file's whole path, or a command's name. */
  low: string
  /** Where the label starts in `low`. */
  base: number
  /** What the finder says once it's picked. */
  done: string
  detail: string
}

function file(folder: string, name: string): Entry {
  return {
    value: `file:${folder}${name}`,
    label: name,
    hint: folder,
    low: (folder + name).toLowerCase(),
    base: folder.length,
    done: `Opened ${name}`,
    detail: folder,
  }
}

function command(label: string, hint: string, done: string, detail: string): Entry {
  return { value: `command:${label}`, label, hint, low: label.toLowerCase(), base: 0, done, detail }
}

const COMMANDS: Entry[] = [
  command("Open deployment logs", "ctrl+l", "Opened deployment logs", "production"),
  command("Run dev server", "ctrl+r", "Dev server started", "localhost:3000"),
  command("Deploy preview", "ctrl+shift+d", "Preview started", "tui-web → preview"),
  command("Add domain", "", "Domain added", "tui-web"),
  command("Deploy to production", "ctrl+d", "Deployment started", "tui-web → production"),
  command("Deploy to staging", "", "Deployment started", "tui-web → staging"),
  command("Redeploy last build", "", "Redeploy started", "tui-web → production"),
  command("Roll back production", "", "Rolled back", "tui-web → production"),
  command("Promote to production", "", "Promoted", "tui-web → production"),
  command("Cancel build", "", "Build canceled", "tui-web"),
  command("Inspect build output", "", "Opened build output", "tui-web"),
  command("Open project settings", "ctrl+,", "Opened settings", "tui-web"),
  command("Edit environment variables", "", "Opened environment variables", "tui-web"),
  command("Pull environment variables", "", "Pulled .env.local", "tui-web"),
  command("Link project", "", "Project linked", "tui-web"),
  command("Switch team", "", "Switched team", "tui"),
  command("Switch project", "ctrl+k", "Switched project", "tui-docs"),
  command("Invite member", "", "Invitation sent", "tui"),
  command("Create token", "", "Token created", "tui"),
  command("Verify domain", "", "Domain verified", "tui-web"),
  command("Renew certificate", "", "Certificate renewed", "tui-web"),
  command("Purge cache", "", "Cache purged", "tui-web"),
  command("Purge image cache", "", "Image cache purged", "tui-web"),
  command("Run tests", "ctrl+t", "Tests started", "tui-web"),
  command("Run type check", "", "Type check started", "tui-web"),
  command("Run linter", "", "Linter started", "tui-web"),
  command("Format changed files", "", "Formatted", "0 changes"),
  command("Build all packages", "ctrl+b", "Build started", "tui-web"),
  command("Clean build cache", "", "Build cache cleaned", "tui-web"),
  command("Install dependencies", "", "Installing", "tui-web"),
  command("Update dependencies", "", "Updating", "tui-web"),
  command("Open usage", "", "Opened usage", "tui"),
  command("Open analytics", "", "Opened analytics", "tui-web"),
  command("Open runtime logs", "", "Opened runtime logs", "tui-web"),
  command("Create cron job", "", "Cron job created", "tui-web"),
  command("Create feature flag", "", "Flag created", "tui-web"),
  command("Add redirect", "", "Redirect added", "tui-web"),
  command("Add webhook", "", "Webhook added", "tui-web"),
  command("Copy deployment URL", "ctrl+u", "Copied", "tui-sdk.dev"),
  command("Toggle maintenance mode", "", "Maintenance mode on", "tui-web"),
]

const FEATURES = [
  "deployments",
  "domains",
  "projects",
  "teams",
  "billing",
  "usage",
  "logs",
  "analytics",
  "settings",
  "tokens",
  "members",
  "integrations",
  "storage",
  "functions",
  "routes",
  "builds",
  "previews",
  "environments",
  "secrets",
  "webhooks",
  "invoices",
  "alerts",
  "checks",
  "firewall",
  "cache",
  "images",
  "cron",
  "flags",
  "audit",
  "search",
  "onboarding",
  "notifications",
  "comments",
  "releases",
  "regions",
  "certificates",
]
const ROUTE_FILES = ["page.tsx", "layout.tsx", "loading.tsx", "error.tsx", "actions.ts", "route.ts"]
const PARTS = [
  "table",
  "row",
  "form",
  "card",
  "list",
  "header",
  "dialog",
  "filters",
  "toolbar",
  "skeleton",
  "empty",
  "badge",
  "menu",
  "chart",
  "tabs",
  "item",
]
const LIB_FILES = [
  "index.ts",
  "queries.ts",
  "schema.ts",
  "types.ts",
  "utils.ts",
  "client.ts",
  "cache.ts",
  "errors.ts",
]
const SERVICE_FILES = [
  "handler.ts",
  "worker.ts",
  "queue.ts",
  "store.ts",
  "router.ts",
  "metrics.ts",
  "config.ts",
  "retry.ts",
]
const APPS = ["web", "docs", "dash", "api", "admin", "site"]
const PACKAGES = ["ui", "core", "config", "db", "auth", "email", "cli", "sdk", "flags", "kit"]
const SERVICES = ["builds", "edge", "ingest", "hooks"]

// How many entries the finder searches: the monorepo's files and the commands.
const SIZE = 12480

/** The monorepo's files: the ones worked on lately, then the rest of it, the same every run. */
function monorepo(count: number) {
  const files: Entry[] = [
    file("apps/web/app/deployments/", "page.tsx"),
    file("apps/web/lib/", "deploy.ts"),
    file("packages/ui/src/", "deploy-button.tsx"),
    file("apps/web/", "middleware.ts"),
    file("apps/web/lib/", "domains.ts"),
    file("", "vercel.json"),
    file("apps/web/app/", "layout.tsx"),
    file("packages/ui/src/", "header.tsx"),
    file("services/builds/src/", "deploy-hook.ts"),
    file("", "package.json"),
    file("", "pnpm-workspace.yaml"),
    file("", "turbo.json"),
    file("", "README.md"),
  ]
  const all: [string, string][] = []
  for (const app of APPS) {
    for (const feature of FEATURES) {
      for (const name of ROUTE_FILES) {
        all.push([`apps/${app}/app/${feature}/`, name])
        all.push([`apps/${app}/app/${feature}/[id]/`, name])
      }
      for (const part of PARTS) {
        all.push([`apps/${app}/components/${feature}/`, `${feature}-${part}.tsx`])
      }
      for (const name of LIB_FILES) {
        all.push([`apps/${app}/lib/${feature}/`, name])
      }
    }
  }
  for (const name of PACKAGES) {
    for (const feature of FEATURES) {
      for (const lib of LIB_FILES) {
        all.push([`packages/${name}/src/${feature}/`, lib])
        all.push([`packages/${name}/test/${feature}/`, lib.replace(".ts", ".test.ts")])
      }
    }
  }
  for (const name of SERVICES) {
    for (const feature of FEATURES) {
      for (const service of SERVICE_FILES) {
        all.push([`services/${name}/src/${feature}/`, service])
      }
    }
  }
  // An even pick of as many as are wanted.
  const wanted = Math.min(all.length, count - files.length)
  for (let index = 0; index < all.length; index++) {
    const before = Math.floor((index * wanted) / all.length)
    const after = Math.floor(((index + 1) * wanted) / all.length)
    const pair = all[index]
    if (after > before && pair) {
      files.push(file(pair[0], pair[1]))
    }
  }
  return files
}

const FILES = monorepo(SIZE - COMMANDS.length)
const TOTAL = FILES.length + COMMANDS.length

// How many of each group are listed at once.
const MOST_COMMANDS = 4
const MOST_FILES = 6

/** Whether `code` at a word's start would follow this character. */
function breaks(code: number) {
  return (
    code === 0x20 ||
    code === 0x2f ||
    code === 0x2d ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x5b
  )
}

/**
 * How well a query matches an entry, higher is better, or -1: the query whole in the label, then
 * whole in the path, then its letters in order. A word's start and a short label rank first.
 */
function score(entry: Entry, query: string) {
  const low = entry.low
  let at = low.indexOf(query, entry.base)
  let tier = 3000
  if (at < 0) {
    at = low.indexOf(query)
    tier = 2000
  }
  if (at >= 0) {
    const starts = at === 0 || at === entry.base || breaks(low.charCodeAt(at - 1))
    return (
      tier +
      (starts ? 500 : 0) -
      Math.min(200, (at - (tier === 3000 ? entry.base : 0)) * 4) -
      low.length
    )
  }
  let index = 0
  let first = -1
  for (let letter = 0; letter < query.length; letter++) {
    index = low.indexOf(query.charAt(letter), index)
    if (index < 0) {
      return -1
    }
    if (first < 0) {
      first = index
    }
    index++
  }
  return 1000 - Math.min(600, index - first) - low.length
}

/** A group's matches: how many there are, and the best of them, best first. */
interface Found {
  count: number
  best: Entry[]
  /** The indexes of every match, for the next query to narrow. */
  matched: Int32Array
}

function createFound(size: number): Found {
  return { count: 0, best: [], matched: new Int32Array(size) }
}

// The best matches' scores while a search runs, beside `best`.
const scores: number[] = []

/**
 * Finds a query in a group, into `found`. With `narrow`, only what matched the last query is
 * tested: a longer query matches no more than the one it adds to.
 */
function find(
  entries: readonly Entry[],
  query: string,
  most: number,
  found: Found,
  narrow: boolean,
) {
  const candidates = narrow ? found.count : entries.length
  const best = found.best
  best.length = 0
  scores.length = 0
  let count = 0
  for (let candidate = 0; candidate < candidates; candidate++) {
    const index = narrow ? (found.matched[candidate] ?? 0) : candidate
    const entry = entries[index]
    if (!entry) {
      continue
    }
    const value = query ? score(entry, query) : 0
    if (value < 0) {
      continue
    }
    found.matched[count++] = index
    if (best.length === most && value <= (scores[most - 1] ?? 0)) {
      continue
    }
    // Keeps the best few in order; ties keep the list's order.
    let slot = best.length
    while (slot > 0 && value > (scores[slot - 1] ?? 0)) {
      slot--
    }
    best.splice(slot, 0, entry)
    scores.splice(slot, 0, value)
    if (best.length > most) {
      best.length = most
      scores.length = most
    }
  }
  found.count = count
}

/** A row of the results: a group's name, one of its entries, or the space between two groups. */
interface Row {
  kind: "group" | "entry" | "gap"
  label: string
  count: number
  entry: Entry | null
}

const state = {
  open: false,
  query: "",
  /** The value of the entry the keys are on. */
  at: "",
  rows: [] as Row[],
  total: 0,
  /** How long the last search took, in milliseconds, measured. */
  took: 0,
  /** The entry that was run last, shown where the finder was. */
  ran: null as Entry | null,
}

const foundCommands = createFound(COMMANDS.length)
const foundFiles = createFound(FILES.length)

// How far the finder has opened, how tall it is, where its highlight is in rows, and how far
// new results have come in.
const veil = createTransition(0, { duration: 180, easing: easeOut })
const tall = createTransition(3, { duration: 160, easing: easeOut })
const bar = createTransition(0, { duration: 140, easing: easeInOut })
// Set by a key, so the caret is lit from the frame after it.
let touched = true
let touchedAt = 0

function search(query: string) {
  const before = performance.now()
  const low = query.toLowerCase()
  const narrow = state.query !== "" && low.startsWith(state.query.toLowerCase())
  find(COMMANDS, low, MOST_COMMANDS, foundCommands, narrow)
  find(FILES, low, MOST_FILES, foundFiles, narrow)
  state.took = performance.now() - before
  state.query = query

  const rows: Row[] = []
  const group = (label: string, found: Found) => {
    if (!found.count) {
      return
    }
    if (rows.length) {
      rows.push({ kind: "gap", label: "", count: 0, entry: null })
    }
    rows.push({ kind: "group", label, count: found.count, entry: null })
    for (const entry of found.best) {
      rows.push({ kind: "entry", label: entry.label, count: 0, entry })
    }
  }
  group("Commands", foundCommands)
  group("Files", foundFiles)
  state.rows = rows
  state.total = foundCommands.count + foundFiles.count
  const first = rows.findIndex((row) => row.entry !== null)
  state.at = rows[first]?.entry?.value ?? ""
  // The highlight starts on the best match; only the arrows slide it.
  bar.set(Math.max(0, first))
  touched = true
}

// The search row, the results with a row above and below, the key hints, and a row of padding
// at each end.
const FULL = MOST_COMMANDS + MOST_FILES + 9

// Whether the finder has opened yet: left alone, it opens itself once.
let opened = false

function show() {
  opened = true
  state.open = true
  state.ran = null
  search("")
  tall.set(FULL)
  veil.to(1)
}

function hide() {
  // It closes in one frame: the page under it is whole again in the frame the finder goes.
  state.open = false
  veil.set(0)
  if (state.ran) {
    tall.set(3)
  }
}

function run(value: string) {
  const row = state.rows.find((candidate) => candidate.entry?.value === value)
  if (!row) {
    return
  }
  state.ran = row.entry
  hide()
}

/** The rows that are results, without the group headings. */
function results() {
  const out: { label: string; value: string }[] = []
  for (const row of state.rows) {
    if (row.entry) {
      out.push({ label: row.entry.label, value: row.entry.value })
    }
  }
  return out
}

// The results' keys, kept from the frame they were drawn in.
let navigate: ((key: Key) => boolean) | null = null

/**
 * The finder's own keys, inside its dialog: the ones the search field leaves. The arrows move
 * the results' highlight while the field keeps the focus.
 */
const Finder = definePrimitive({
  name: "finder",
  state: (): Record<string, never> => ({}),
  api: (): Record<string, never> => ({}),
  slots: (part, Root) => ({
    Root,
    Keys: part("keys", {
      trap: true,
      keys: (key) => {
        if (key.name === "escape") {
          hide()
          return true
        }
        const moves =
          key.name === "up" ||
          key.name === "down" ||
          key.name === "pageup" ||
          key.name === "pagedown"
        if (moves) {
          touched = true
        }
        return moves && navigate !== null && navigate(key)
      },
    }),
  }),
})

// The project's home, behind the finder: what's live, what shipped lately, and where it's served.
const DEPLOYS: [string, string, string, string][] = [
  ["Cache headers on route handlers", "main", "Production", "2m"],
  ["Deployments table keeps its sort", "main", "Production", "41m"],
  ["Domain form validates apex records", "domains-form", "Preview", "1h"],
  ["Upgrade tui-cli to 4.2", "main", "Production", "3h"],
  ["Skeleton rows for the usage chart", "usage-chart", "Preview", "5h"],
  ["Move flags to the edge config", "edge-flags", "Preview", "1d"],
  ["Trim the middleware matcher", "main", "Production", "2d"],
]

const DOMAINS: [string, string][] = [
  ["Production", "main"],
  ["Preview", "every branch"],
  ["Development", "local"],
]

const USAGE: [string, string][] = [
  ["Requests", "1,284,902"],
  ["Build minutes", "312"],
  ["Data transfer", "48.2 GB"],
]

/** The project's home, dimmed by `shade` while the finder is over it. */
function project(frame: Frame, shade: number) {
  const { columns, rows } = frame.rect
  const ink = (color: number, bold = false) =>
    frame.styles.style({ fg: hex(mix(color, PAGE, shade * 0.55)), bg: hex(PAGE), bold })
  fill(frame.cells, frame.rect, ink(TEXT))
  const left = 2
  const right = columns - 2
  const flush = (y: number, value: string, style: number) =>
    text(frame, right - widthOf(value), y, value, style)

  text(frame, left, 1, "tui-web", ink(WHITE, true))
  flush(1, "tui / tui-web", ink(FAINT))
  text(frame, left, 2, "tui-sdk.dev", ink(FAINT))

  text(frame, left, 8, "Production", ink(FAINT))
  text(frame, left, 9, "✓", ink(GREEN))
  text(frame, left + 2, 9, "Ready", ink(TEXT, true))
  text(frame, left + 10, 9, "Cache headers on route handlers", ink(GREY))
  flush(9, "2m ago", ink(FAINT))

  text(frame, left, 12, "Recent deployments", ink(FAINT))
  DEPLOYS.forEach((deploy, index) => {
    const y = 13 + index
    text(frame, left, y, deploy[0], ink(index === 0 ? TEXT : GREY))
    text(frame, left + 40, y, deploy[1], ink(FAINT))
    text(frame, left + 56, y, deploy[2], ink(FAINT))
    flush(y, deploy[3], ink(FAINT))
  })

  text(frame, left, 22, "Environments", ink(FAINT))
  DOMAINS.forEach((domain, index) => {
    text(frame, left, 23 + index, domain[0], ink(GREY))
    text(frame, left + 56, 23 + index, domain[1], ink(FAINT))
  })

  text(frame, left, 28, "Usage this month", ink(FAINT))
  USAGE.forEach((usage, index) => {
    text(frame, left, 29 + index, usage[0], ink(GREY))
    flush(29 + index, usage[1], ink(GREY))
  })

  text(frame, left, rows - 2, "/ search    q quit", ink(FAINTER))
  flush(rows - 2, `${grouped(TOTAL)} items indexed`, ink(FAINTER))
}

/** What the search row says at its right: how much is searched, or what was found and how fast. */
function tally() {
  if (!state.query) {
    return `${grouped(TOTAL)} items`
  }
  const took = state.took < 1 ? state.took.toFixed(2) : state.took.toFixed(1)
  const found = state.total === 1 ? "1 result" : `${grouped(state.total)} results`
  return `${found} · ${took} ms`
}

/** The cells of a line that a query matched, restyled: `from` is where the line starts in `low`. */
function mark(
  frame: Frame,
  x: number,
  y: number,
  entry: Entry,
  from: number,
  length: number,
  query: string,
  style: number,
  clip: Rect,
) {
  if (!query) {
    return
  }
  const low = entry.low
  const lit = (index: number) => {
    const column = x + index - from
    if (
      index >= from &&
      index < from + length &&
      column >= clip.x &&
      column < clip.x + clip.columns
    ) {
      frame.cells.styles[y * frame.cells.columns + column] = style
    }
  }
  // The same match the score found: whole in the label, whole in the path, or letter by letter.
  let at = findMatch(low, query, entry.base)
  if (at < 0) {
    at = findMatch(low, query)
  }
  if (at >= 0) {
    for (let index = 0; index < query.length; index++) {
      lit(at + index)
    }
    return
  }
  let index = 0
  for (let letter = 0; letter < query.length; letter++) {
    index = low.indexOf(query.charAt(letter), index)
    if (index < 0) {
      return
    }
    lit(index++)
  }
}

/**
 * The finder's surface and everything on it, `alpha` of the way from the page's color: the
 * search row, the groups of results with the highlight where it has slid to, and the key hints.
 */
function surface(frame: Frame, panel: Rect, alpha: number) {
  const styles = frame.styles
  const ground = mix(PAGE, SURFACE, alpha)
  const on = (color: number, bg: number = ground, bold = false) =>
    styles.style({ fg: hex(mix(bg, color, alpha)), bg: hex(bg), bold })
  fill(frame.cells, panel, on(TEXT))
  const left = panel.x + 4
  const right = panel.x + panel.columns - 3
  const bottom = panel.y + panel.rows
  const query = state.query.toLowerCase()

  // The search row: a mark, what's typed and the caret, and the tally.
  const y = panel.y + 1
  text(frame, panel.x + 2, y, "›", on(FAINT))
  const count = tally()
  text(frame, right - widthOf(count), y, count, on(FAINT))
  const room = right - widthOf(count) - 2 - left
  if (state.query) {
    text(frame, left, y, state.query, on(WHITE), { x: left, y, columns: room, rows: 1 })
  } else {
    text(frame, left + 1, y, "Search files and commands", on(FAINT))
  }
  if (state.open) {
    // The caret: lit after a key, then easing between the accent and the surface.
    if (touched) {
      touched = false
      touchedAt = frame.time
    }
    const phase = ((frame.time - touchedAt) / 1100) * Math.PI * 2
    const lit = 0.5 + 0.5 * Math.cos(phase)
    const caret = left + Math.min(room, widthOf(state.query))
    text(frame, caret, y, "▏", on(mix(0x2a2a2a, ACCENT, lit * lit * (3 - 2 * lit))))
    frame.animate()
  }

  const top = panel.y + 3
  const list = { x: panel.x, y: top, columns: panel.columns, rows: Math.max(0, bottom - 3 - top) }
  const at = bar.update(frame)
  // New results come in from a little dimmer.
  // New results replace the old in one frame, at full strength.
  const arrived = 1
  if (!state.rows.length && list.rows > 0) {
    text(frame, left, top, "No files or commands match", on(FAINT))
  }
  state.rows.forEach((row, index) => {
    const rowY = top + index
    if (rowY >= list.y + list.rows) {
      return
    }
    if (row.kind === "group") {
      const end = text(frame, left, rowY, row.label, on(FAINT))
      text(frame, end + 2, rowY, grouped(row.count), on(FAINTER))
      return
    }
    const entry = row.entry
    if (!entry) {
      return
    }
    // How much of the highlight is on this row: its tint follows the slide.
    const cover = Math.max(0, 1 - Math.abs(index - at))
    const bg = mix(ground, mix(PAGE, TINT, alpha), cover)
    fill(
      frame.cells,
      { x: panel.x + 1, y: rowY, columns: panel.columns - 2, rows: 1 },
      on(TEXT, bg),
    )
    if (cover > 0.02) {
      text(frame, panel.x + 2, rowY, "▎", on(mix(bg, ACCENT, cover), bg))
    }
    const clip = { x: left, y: rowY, columns: right - left, rows: 1 }
    const label = mix(bg, mix(GREY, TEXT, cover), arrived)
    text(frame, left, rowY, entry.label, on(label, bg), clip)
    const bright = on(mix(bg, WHITE, arrived), bg, true)
    mark(frame, left, rowY, entry, entry.base, entry.label.length, query, bright, clip)
    // The folder or the shortcut, flush right; a folder too long loses its start.
    const space = right - left - widthOf(entry.label) - 3
    let hint = entry.hint
    let from = 0
    if (hint.length > space) {
      from = hint.length - Math.max(0, space)
      hint = hint.slice(from)
    }
    const hintX = right - hint.length
    text(frame, hintX, rowY, hint, on(mix(bg, mix(FAINT, GREY, cover * 0.5), arrived), bg), clip)
    if (entry.base > 0) {
      mark(
        frame,
        hintX,
        rowY,
        entry,
        from,
        hint.length,
        query,
        on(mix(bg, TEXT, arrived), bg),
        clip,
      )
    }
    if (from > 0) {
      text(frame, hintX, rowY, "…", on(FAINT, bg), clip)
    }
  })

  if (panel.rows >= FULL) {
    let x = left
    for (const hint of ["↑↓ navigate", "enter run", "esc close"]) {
      x = text(frame, x, bottom - 2, hint, on(FAINTER)) + 4
    }
  }
}

/** The finder's parts that take keys: the search field and the results, drawn over afterwards. */
function controls(frame: Frame, panel: Rect) {
  Finder.Root(frame, { id: "finder-keys", agent: "hidden" }, (finder) =>
    Finder.Keys(finder, panel, () => {
      const field = { x: panel.x + 4, y: panel.y + 1, columns: panel.columns - 8, rows: 1 }
      Input.Root(
        frame,
        {
          id: "search",
          label: "Search",
          value: state.query,
          onValueChange: search,
          onSubmit: () => run(state.at),
        },
        (root) => Input.Field(root, field),
      )
      // The caret is drawn with the surface.
      frame.cursor = null
      navigate = null
      if (!state.rows.length) {
        return
      }
      Listbox.Root(
        frame,
        {
          id: "results",
          label: "Results",
          items: results(),
          highlighted: state.at,
          onHighlight: (value) => {
            state.at = value
            bar.to(state.rows.findIndex((row) => row.entry?.value === value))
          },
          onValueChange: run,
        },
        (root) => {
          navigate = root.api.navigate
          state.rows.forEach((row, index) => {
            const entry = row.entry
            const y = panel.y + 3 + index
            if (entry && y < panel.y + panel.rows - 3) {
              Listbox.Item(
                root,
                { x: panel.x + 1, y, columns: panel.columns - 2, rows: 1 },
                () => {},
                entry,
              )
            }
          })
        },
      )
    }),
  )
}

function view(frame: Frame) {
  const styles = frame.styles
  const shown = veil.update(frame)
  project(frame, shown)

  const columns = Math.min(64, frame.rect.columns - 4)
  const x = Math.floor((frame.rect.columns - columns) / 2)
  const ran = state.ran
  const top = 4
  const height = Math.round(tall.update(frame))
  const panel = { x, y: top, columns, rows: Math.min(height, frame.rect.rows - top - 1) }

  Dialog.Root(
    frame,
    { id: "finder", label: "Finder", open: state.open, onOpenChange: (open) => !open && hide() },
    (root) => Dialog.Content(root, panel, () => controls(frame, panel)),
  )

  if (!ran) {
    // Also on the frame it opens in, when it's still the page's color: the dialog's own ground
    // never shows.
    if (shown > 0 || state.open) {
      surface(frame, panel, shown)
    }
    return
  }
  // What ran, on one line where the finder closes to: the results fade out, then it fades in.
  if (shown > 0.5) {
    surface(frame, panel, shown * 2 - 1)
    return
  }
  const alpha = 1 - shown * 2
  const ground = hex(SURFACE)
  const on = (color: number, bold = false) =>
    styles.style({ fg: hex(mix(SURFACE, color, alpha)), bg: ground, bold })
  fill(frame.cells, panel, on(TEXT))
  const y = panel.y + 1
  text(frame, panel.x + 2, y, "✓", on(GREEN))
  text(frame, panel.x + 4, y, ran.done, on(WHITE, true))
  text(frame, panel.x + panel.columns - 3 - widthOf(ran.detail), y, ran.detail, on(FAINT))
}

const app = runApp({
  view,
  theme: {
    ...defaultTheme,
    muted: { fg: hex(FAINT), bg: hex(SURFACE) },
    border: { fg: hex(SURFACE), bg: hex(SURFACE) },
  },
  // Only while the finder is closed: an open dialog keeps its keys.
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    if (matchesShortcut(key, "/") || matchesShortcut(key, "ctrl+p")) {
      show()
      return true
    }
    return false
  },
})

// Left alone, the finder opens itself once. Nothing else asks for a frame while the app is
// idle, so a timer does.
setTimeout(() => {
  if (!opened) {
    show()
    app.redraw()
  }
}, 700)
