import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  paint,
  type Rect,
  split,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { bytes, monthDay, tokens, wrapText } from "../core/format.ts"
import { mac } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, RED, TEXT } from "../core/theme.ts"
import { inside, NO_RECT, ui } from "../core/ui.ts"
import {
  budget,
  estimate,
  fitOf,
  library,
  type LibraryModel,
  libraryRows,
  refreshLibrary,
  type Spare,
} from "../sources/models/library.ts"
import { unloadingOf } from "../sources/models/access.ts"
import {
  deleteModel,
  deletingOf,
  type Done,
  loadingOf,
  loadModel,
  pending,
  unloadModel,
  unloadReason,
} from "../sources/models/manage.ts"
import { statusOf } from "../sources/models/status.ts"
import { clientsOf } from "../sources/tracing/clients.ts"
import { type Page } from "./page.ts"
import { panel } from "./widgets.ts"

// The models page, on 6: can I load a bigger model? Every model on this Mac in one table, and
// for the one picked, whether it fits in memory now, what to let go if it doesn't, and what it
// is: its files, its context and how fast it has been. l loads it (letting go of what the
// planner says first), u unloads it and d deletes it, each after asking.

const SORTS = ["size", "speed", "last used", "name"]
const ROW_BG = "#1f1f1f"
const TRACK = "#262626"
const HELD = "#3a3a3a"
const SPARE = "#8a6a2a"

const at = {
  index: 0,
  first: 0,
  sort: "size",
  filter: "",
  typing: false,
  /** Whether details show: "auto" shows them wherever they don't hide the table. */
  open: "auto" as "auto" | "open" | "closed",
  /** Where the table's rows were drawn, and how many it listed, for the mouse and the keys. */
  rows: NO_RECT,
  count: 0,
  /** Whether details were drawn last frame, for what ⏎ does. */
  shown: false,
  page: 10,
}

type Row = ReturnType<typeof libraryRows>[number]

/** A size the way the page shows it: 61 GB, 9.7 GB, 64 MB. */
function size(value: number) {
  const one = bytes(value, 1)
  return Number.parseFloat(one) >= 10 ? bytes(value, 0) : one
}

function rate(value: number) {
  return value >= 100 ? value.toFixed(0) : value.toFixed(1)
}

function wait(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

function since(ms: number) {
  if (!ms) {
    return ""
  }
  const seconds = Math.max(0, (now() - ms) / 1000)
  return seconds < 60
    ? "just now"
    : seconds < 3600
      ? `${Math.floor(seconds / 60)}m ago`
      : seconds < 86400
        ? `${Math.floor(seconds / 3600)}h ago`
        : seconds < 30 * 86400
          ? `${Math.floor(seconds / 86400)}d ago`
          : monthDay(ms)
}

function home(path: string) {
  return path.startsWith(`${mac.home}/`) ? `~${path.slice(mac.home.length)}` : path
}

/** The speed the table shows: omp's, over every session, else macpulse's median run. */
function speedOf(entry: LibraryModel) {
  return entry.omp?.rate ?? entry.runs?.median ?? 0
}

function sorted(rows: Row[]) {
  const by = at.sort
  return rows.toSorted((a, b) => {
    const order =
      by === "speed"
        ? speedOf(b.entry) - speedOf(a.entry)
        : by === "last used"
          ? b.entry.lastUsed - a.entry.lastUsed
          : by === "name"
            ? 0
            : b.entry.size - a.entry.size
    return order || a.entry.name.localeCompare(b.entry.name)
  })
}

function visible(all: Row[]) {
  const words = at.filter.toLowerCase().split(/\s+/).filter(Boolean)
  const rows = all.filter((row) => {
    const haystack = [row.entry.name, ...row.entry.engines, row.entry.quant, row.entry.format]
      .join(" ")
      .toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
  return sorted(rows)
}

function move(by: number) {
  at.index = Math.max(0, Math.min(at.count - 1, at.index + by))
}

/** A table column: its heading, its width, and whether its numbers line up on the right. */
interface Column {
  id: string
  title: string
  width: number
  right: boolean
}

const COLUMNS: Column[] = [
  { id: "engine", title: "engine", width: 11, right: false },
  { id: "format", title: "format", width: 13, right: false },
  { id: "params", title: "params", width: 9, right: false },
  { id: "size", title: "size", width: 7, right: true },
  { id: "loaded", title: "loaded", width: 9, right: false },
  { id: "used", title: "last used", width: 9, right: false },
  { id: "speed", title: "tok/s", width: 6, right: true },
  { id: "ttft", title: "1st token", width: 9, right: true },
]

// What gives way first when the table is narrow.
const DROP = ["ttft", "params", "used", "format", "engine", "loaded"]
const GAP = 2
const NAME_MIN = 18

function columnsFor(width: number) {
  const shown = [...COLUMNS]
  const need = () => 2 + NAME_MIN + shown.reduce((sum, column) => sum + column.width + GAP, 0)
  for (const id of DROP) {
    if (need() <= width) {
      break
    }
    shown.splice(
      shown.findIndex((column) => column.id === id),
      1,
    )
  }
  return shown
}

const SORTED_BY: Record<string, string> = {
  size: "size",
  speed: "speed",
  "last used": "used",
  name: "name",
}

function cell(row: Row, id: string): [string, Color] {
  const entry = row.entry
  if (id === "engine") {
    return [entry.engine, MUTED]
  }
  if (id === "format") {
    return [[entry.format, entry.quant].filter(Boolean).join(" "), MUTED]
  }
  if (id === "params") {
    return [entry.params, MUTED]
  }
  if (id === "size") {
    return [entry.size ? size(entry.size) : "", TEXT]
  }
  if (id === "loaded") {
    const doing = pending.get(entry.name)
    if (doing) {
      return [`◌ ${doing.doing}`, AMBER]
    }
    return row.loaded ? [`● ${size(row.loaded.size || row.loaded.rss)}`, GREEN] : ["", FAINT]
  }
  if (id === "used") {
    return [since(entry.lastUsed), MUTED]
  }
  if (id === "speed") {
    const speed = speedOf(entry)
    return [speed ? rate(speed) : "", TEXT]
  }
  return [entry.omp?.ttft ? wait(entry.omp.ttft) : "", MUTED]
}

function drawTable(frame: Frame, rect: Rect, rows: Row[], all: number) {
  const title =
    at.filter || at.typing
      ? `Library · ${rows.length} of ${all} · /${at.filter}${at.typing ? "▏" : ""}`
      : `Library · ${all} model${all === 1 ? "" : "s"}`
  const box = panel(frame, rect, title, PINK, at.typing)
  const inner = { ...box, x: box.x + 1, columns: Math.max(0, box.columns - 2) }
  at.rows = NO_RECT
  if (inner.rows < 2) {
    return
  }
  if (!library.done && !rows.length) {
    text(frame, inner.x, inner.y + 1, "Reading the model library…", { fg: MUTED }, inner)
    return
  }
  const notes = library.sources.filter((one) => one.note)
  if (!rows.length) {
    const empty = at.filter
      ? `Nothing matches “${at.filter}”. Esc clears the filter.`
      : "No models found on this Mac."
    text(frame, inner.x, inner.y + 1, empty, { fg: MUTED }, inner)
    let y = inner.y + 3
    for (const one of at.filter ? [] : notes) {
      text(frame, inner.x, y++, one.note, { fg: FAINT }, inner)
    }
    if (!at.filter) {
      text(
        frame,
        inner.x,
        y + 1,
        "oMLX, Ollama, LM Studio and the Hugging Face cache are read here.",
        { fg: FAINT },
        inner,
      )
    }
    return
  }
  const columns = columnsFor(inner.columns)
  const fixed = columns.reduce((sum, column) => sum + column.width + GAP, 0)
  const nameWidth = Math.max(8, inner.columns - 2 - fixed)
  // The heading, the sorted column bright with an arrow.
  const sortId = SORTED_BY[at.sort] ?? "size"
  let x = inner.x + 2
  text(
    frame,
    x,
    inner.y,
    sortId === "name" ? "name ↑" : "name",
    { fg: sortId === "name" ? TEXT : FAINT, bold: sortId === "name" },
    inner,
  )
  x += nameWidth
  for (const column of columns) {
    x += GAP
    const on = column.id === sortId
    const heading = on ? (column.right ? `↓ ${column.title}` : `${column.title} ↓`) : column.title
    const start = column.right ? x + column.width - heading.length : x
    text(frame, start, inner.y, heading, { fg: on ? TEXT : FAINT, bold: on }, inner)
    x += column.width
  }
  // What each engine said takes the last line.
  const sources = library.sources.length > 0
  const listRows = Math.max(1, inner.rows - 1 - (sources ? 2 : 0))
  at.page = Math.max(1, listRows - 1)
  at.first = Math.max(0, Math.min(at.first, at.index, rows.length - listRows))
  if (at.index >= at.first + listRows) {
    at.first = at.index - listRows + 1
  }
  at.rows = {
    x: inner.x - 1,
    y: inner.y + 1,
    columns: inner.columns + 2,
    rows: listRows,
  }
  for (let line = 0; line < listRows; line++) {
    const row = rows[at.first + line]
    if (!row) {
      break
    }
    const y = inner.y + 1 + line
    const chosen = at.first + line === at.index
    if (chosen) {
      paint(frame, { x: inner.x - 1, y, columns: inner.columns + 2, rows: 1 }, { bg: ROW_BG })
    }
    const bg = chosen ? ROW_BG : undefined
    text(frame, inner.x, y, chosen ? "▸" : " ", { fg: TEXT, bg, bold: true }, inner)
    const extra = row.entry.engines.length > 1 ? ` +${row.entry.engines.length - 1}` : ""
    text(
      frame,
      inner.x + 2,
      y,
      truncate(row.entry.name, nameWidth - 1),
      { fg: chosen ? TEXT : row.loaded ? TEXT : MUTED, bg, bold: chosen },
      inner,
    )
    let cx = inner.x + 2 + nameWidth
    for (const column of columns) {
      cx += GAP
      const [value, color] = cell(row, column.id)
      const shown = truncate(
        column.id === "engine" ? row.entry.engine : value,
        column.width - (column.id === "engine" ? extra.length : 0),
      )
      const start = column.right ? cx + column.width - shown.length : cx
      const end = text(frame, start, y, shown, { fg: color, bg }, inner)
      if (column.id === "engine" && extra) {
        text(frame, end, y, extra, { fg: FAINT, bg }, inner)
      }
      cx += column.width
    }
  }
  if (rows.length > listRows) {
    const more = `${at.first + 1}–${Math.min(rows.length, at.first + listRows)} of ${rows.length}`
    text(
      frame,
      inner.x + inner.columns - more.length,
      inner.y + inner.rows - 2,
      more,
      { fg: FAINT },
      inner,
    )
  }
  if (sources) {
    drawSources(frame, inner, inner.y + inner.rows - 1)
  }
}

/** What each engine said: how many models, or why it said nothing. */
function drawSources(frame: Frame, inner: Rect, y: number) {
  let x = inner.x
  for (const one of library.sources) {
    if (x > inner.x) {
      x = text(frame, x, y, "  ·  ", { fg: FAINT }, inner)
    }
    x = one.note
      ? text(frame, x, y, one.note, { fg: FAINT }, inner)
      : text(
          frame,
          text(frame, x, y, one.engine, { fg: MUTED }, inner) + 1,
          y,
          String(one.count),
          { fg: TEXT },
          inner,
        )
  }
}

function names(list: Spare[]) {
  return list.map((one) => one.name).join(", ")
}

function said(fit: ReturnType<typeof fitOf>, color: Color, line: string) {
  return { fit, color, line }
}

/** The verdict in words and its colour. */
function verdict(row: Row) {
  const fit = fitOf(row.entry, row.loaded)
  const need = `~${size(fit.need)}`
  const room = fit.room
  if (fit.verdict === "loaded") {
    return said(fit, GREEN, `loaded · holds ${size(fit.need)}`)
  }
  if (fit.verdict === "fits") {
    return said(fit, GREEN, `fits now · needs ${need} of ${size(room.free)} free`)
  }
  if (fit.verdict === "wont") {
    const line =
      fit.need > room.cap
        ? `won't fit: needs ${need}, more than the GPU cap of ${size(room.cap)}`
        : `won't fit: needs ${need}, the GPU cap is ${size(room.cap)} and ${size(room.held)} is held by macOS and busy apps`
    return said(fit, RED, line)
  }
  const unload = fit.let.filter((one) => one.model)
  const quit = fit.let.filter((one) => !one.model)
  const freed = fit.let.reduce((sum, one) => sum + one.size, 0)
  const parts = [
    unload.length ? `unload ${names(unload)}` : "",
    quit.length ? `quit ${names(quit)}` : "",
  ].filter(Boolean)
  const line = `fits if you ${parts.join(" and ")} (${unload.length && !quit.length ? "frees " : ""}${size(freed)})`
  return said(fit, AMBER, line)
}

/** The memory bar: what's held, what could be let go, and what's free, under the GPU's cap. */
function drawBudget(frame: Frame, inner: Rect, y: number, row: Row | undefined) {
  const room = budget(row?.loaded)
  const width = inner.columns
  const scale = width / Math.max(1, room.cap)
  const free = Math.round(room.free * scale)
  const spare = Math.min(width - free, Math.round(room.spare * scale))
  const held = Math.max(0, width - free - spare)
  text(frame, inner.x, y, "█".repeat(held), { fg: HELD }, inner)
  text(frame, inner.x + held, y, "█".repeat(spare), { fg: SPARE }, inner)
  text(frame, inner.x + held + spare, y, "█".repeat(free), { fg: GREEN }, inner)
  if (row && !row.loaded) {
    const { fit, color } = verdict(row)
    const span = Math.min(width, Math.max(1, Math.round(fit.need * scale)))
    const over = fit.need > room.cap
    text(frame, inner.x, y + 1, " ".repeat(width), {}, inner)
    text(
      frame,
      inner.x + width - span,
      y + 1,
      `${over ? "◀" : "╰"}${"─".repeat(Math.max(0, span - 2))}╯`.slice(0, span),
      { fg: color },
      inner,
    )
  } else {
    text(frame, inner.x, y + 1, "─".repeat(width), { fg: TRACK }, inner)
  }
  let x = text(frame, inner.x, y + 2, "free ", { fg: MUTED }, inner)
  x = text(frame, x, y + 2, size(room.free), { fg: GREEN, bold: true }, inner)
  x = text(frame, x, y + 2, " + reclaimable ", { fg: MUTED }, inner)
  x = text(frame, x, y + 2, size(room.spare), { fg: AMBER, bold: true }, inner)
  x = text(frame, x, y + 2, " of GPU cap ", { fg: MUTED }, inner)
  text(frame, x, y + 2, size(room.cap), { fg: TEXT, bold: true }, inner)
  const spares = [...room.idle.map((one) => ({ ...one, name: `idle ${one.name}` })), ...room.apps]
  const list = spares.map((one) => `${one.name} ${size(one.size)}`).join(" · ")
  text(
    frame,
    inner.x,
    y + 3,
    truncate(list || "nothing idle to let go", width),
    { fg: FAINT },
    inner,
  )
}

function drawPlanner(frame: Frame, rect: Rect, row: Row | undefined) {
  const box = panel(frame, rect, "Fit", AMBER)
  const inner = { ...box, x: box.x + 1, columns: Math.max(0, box.columns - 2) }
  if (inner.rows < 1) {
    return
  }
  // Short on room, one line for the verdict and one for the budget.
  if (inner.rows < 6) {
    const room = budget(row?.loaded)
    if (row) {
      const { color, line } = verdict(row)
      text(frame, inner.x, inner.y, truncate(line, inner.columns), { fg: color, bold: true }, inner)
    }
    const summary = `free ${size(room.free)} + reclaimable ${size(room.spare)} of GPU cap ${size(room.cap)}`
    text(frame, inner.x, inner.y + 1, truncate(summary, inner.columns), { fg: MUTED }, inner)
    if (inner.rows >= 3 && row) {
      text(frame, inner.x, inner.y + 2, truncate(hint(row), inner.columns), { fg: FAINT }, inner)
    }
    return
  }
  drawBudget(frame, inner, inner.y, row)
  if (!row) {
    return
  }
  const { color, line } = verdict(row)
  let y = inner.y + 5
  text(
    frame,
    inner.x,
    y++,
    truncate(row.entry.name, inner.columns),
    { fg: TEXT, bold: true },
    inner,
  )
  for (const part of wrapText(line, inner.columns).slice(
    0,
    Math.max(1, inner.y + inner.rows - y - 1),
  )) {
    text(frame, inner.x, y++, part, { fg: color, bold: true }, inner)
  }
  text(frame, inner.x, y, truncate(hint(row), inner.columns), { fg: FAINT }, inner)
}

function hint(row: Row) {
  const doing = pending.get(row.entry.name)
  if (doing) {
    return `${doing.doing}… ${Math.max(0, Math.round((now() - doing.since) / 1000))}s`
  }
  if (row.loaded) {
    return `in ${row.entry.engine} now · ${statusOf(row.loaded)[0]} · u unloads it`
  }
  const engine = loadingOf(row).engine
  return engine
    ? `l loads it in ${engine}`
    : "only in the Hugging Face cache: add it to oMLX or LM Studio to load it"
}

/** Says what an action did, in the footer, once it's done. */
function tell(done: Done) {
  if (done.text) {
    ui.notice = done.text
    ui.noticeAt = now()
  }
}

function refuse(title: string, reason: string) {
  ui.confirm = { title, lines: [reason], act: "", run: () => {} }
}

/** Asks before loading the picked model, saying what it lets go first and what it needs. */
function askLoad(row: Row) {
  const way = loadingOf(row)
  const name = row.entry.name
  if (way.reason) {
    refuse(`Can't load ${name}`, way.reason)
    return
  }
  const fit = fitOf(row.entry, row.loaded)
  const freed = way.first.reduce((sum, one) => sum + one.size, 0)
  ui.confirm = {
    title: `Load ${name} in ${way.engine}?`,
    lines: [
      way.first.length
        ? `unloads ${way.first.map((one) => one.name).join(", ")} first (frees ${size(freed)})`
        : "",
      `needs about ${size(fit.need)} of ${size(fit.room.free)} free`,
      way.warn,
      way.engine === "Ollama" ? "Ollama keeps it loaded until you unload it" : "",
    ].filter(Boolean),
    act: "Load",
    run: () => {
      void loadModel(row).then(tell)
    },
  }
}

/** Asks before unloading the picked model, saying who is using it. */
function askUnload(row: Row) {
  const name = row.entry.name
  const loaded = row.loaded
  const reason = unloadReason(row)
  if (reason || !loaded) {
    refuse(`Can't unload ${name}`, reason)
    return
  }
  const way = unloadingOf(loaded)
  const callers = clientsOf(loaded)
    .split(", ")
    .filter((one) => one && !one.startsWith(`${loaded.owner} app`))
    .join(", ")
  ui.confirm = {
    title: `${way.label} ${name}?`,
    lines: [
      way.note,
      `frees about ${size(loaded.size || loaded.rss)}`,
      callers ? `in use by ${callers}: a reply in progress will fail` : "",
    ].filter(Boolean),
    act: way.label,
    run: () => {
      void unloadModel(row).then(tell)
    },
  }
}

/** Asks before deleting the picked model, listing every copy and where it goes. */
function askDelete(row: Row) {
  const name = row.entry.name
  const way = deletingOf(row)
  if (way.reason) {
    refuse(`Can't delete ${name}`, way.reason)
    return
  }
  const ollama = way.copies.some((copy) => copy.engine === "Ollama")
  const trashed = way.copies.filter((copy) => copy.engine !== "Ollama")
  ui.confirm = {
    title: `Delete ${name}? (${size(way.size)})`,
    lines: [
      ...way.copies.map((copy) => {
        const sized = copy.size ? ` · ${size(copy.size)}` : ""
        // The dialog is 72 wide and a path is one long word: its end says which model it is.
        const room = Math.max(12, 62 - copy.engine.length - sized.length)
        const where = copy.engine === "Ollama" ? copy.ref : home(copy.path)
        const cut = where.length > room ? `…${where.slice(where.length - room + 1)}` : where
        return `${copy.engine}: ${cut}${sized}`
      }),
      trashed.length ? "files go to the Trash: empty it to get the space back" : "",
      ollama ? "Ollama deletes its copy for good: ollama pull gets it back" : "",
    ].filter(Boolean),
    act: "Delete",
    run: () => {
      void deleteModel(row).then(tell)
    },
  }
}

/** The picked row, as the table shows it. */
function picked() {
  return visible(libraryRows())[at.index]
}

/** A label and its value, the value wrapped under itself; returns the next free row. */
function field(
  frame: Frame,
  inner: Rect,
  y: number,
  name: string,
  value: string,
  color: Color = TEXT,
) {
  const pad = 11
  const lines = wrapText(value, Math.max(8, inner.columns - pad))
  text(frame, inner.x, y, name, { fg: MUTED }, inner)
  for (const line of lines) {
    text(frame, inner.x + pad, y++, line, { fg: color }, inner)
  }
  return y
}

function drawDetails(frame: Frame, rect: Rect, row: Row | undefined) {
  const box = panel(frame, rect, row ? truncate(row.entry.name, rect.columns - 6) : "Details", TEXT)
  const inner = { ...box, x: box.x + 1, columns: Math.max(0, box.columns - 2) }
  if (!row) {
    text(frame, inner.x, inner.y, "Pick a model to see its details.", { fg: MUTED }, inner)
    return
  }
  const entry = row.entry
  let y = inner.y
  const what = [entry.format, entry.quant, entry.params, entry.kind].filter(Boolean).join(" · ")
  y = field(frame, inner, y, "engine", [entry.engines.join(" · "), what].filter(Boolean).join("  "))
  for (const copy of entry.copies) {
    const label = entry.copies.length > 1 ? copy.engine : "files"
    const sized = copy.size ? `${size(copy.size)}  ` : ""
    const room = Math.max(8, inner.columns - 11 - sized.length)
    const path = home(copy.path)
    const cut = path.length > room ? `…${path.slice(path.length - room + 1)}` : path
    y = field(frame, inner, y, label, `${sized}${cut}`, MUTED)
  }
  const context = [
    entry.window ? `loads ${tokens(entry.window)}` : "",
    entry.maxCtx ? `model max ${tokens(entry.maxCtx)}` : "",
  ].filter(Boolean)
  y = field(
    frame,
    inner,
    y,
    "context",
    context.join(" · ") || "not said",
    context.length ? TEXT : FAINT,
  )
  const guess = estimate(entry)
  y = field(
    frame,
    inner,
    y,
    "memory",
    row.loaded
      ? `holds ${size(row.loaded.size || row.loaded.rss)} loaded`
      : `about ${size(guess.total)}: ${size(entry.size)} on disk × 1.05, plus ~${size(guess.kv)} for the KV cache${guess.window ? ` at ${tokens(guess.window)}` : ""} (an allowance of 1 GB per 32K tokens; models vary)`,
  )
  y++
  if (entry.runs) {
    const runs = entry.runs
    y = field(
      frame,
      inner,
      y,
      "macpulse",
      `best ${rate(runs.best)} · median ${rate(runs.median)} · last ${rate(runs.last)} tok/s  (${runs.count} run${runs.count === 1 ? "" : "s"})`,
    )
  }
  if (entry.omp) {
    const omp = entry.omp
    y = field(
      frame,
      inner,
      y,
      "omp",
      `${rate(omp.rate)} tok/s${omp.ttft ? ` · first token ${wait(omp.ttft)}` : ""}  (${Math.round(omp.samples)} repl${omp.samples === 1 ? "y" : "ies"})`,
    )
  }
  if (!entry.runs && !entry.omp) {
    y = field(frame, inner, y, "speed", "not measured yet", FAINT)
  }
  y = field(
    frame,
    inner,
    y,
    "last used",
    entry.lastUsed ? `${since(entry.lastUsed)} · ${entry.usedBy}` : "not known",
    entry.lastUsed ? TEXT : FAINT,
  )
  const clients = row.loaded ? clientsOf(row.loaded) : ""
  // omp's own record says it used the model; a live omp session already names itself.
  const byOmp = (entry.omp || entry.usedBy === "omp") && !/\bomp\b/.test(clients) ? "omp" : ""
  const users = [byOmp, clients].filter(Boolean)
  y = field(
    frame,
    inner,
    y,
    "used by",
    users.join(", ") || "no one seen",
    users.length ? TEXT : FAINT,
  )
  y++
  field(frame, inner, y, "", hint(row), FAINT)
}

/** Whether details show in a layout: by choice, or on their own where they leave the table be. */
function detailsShown(besideTable: boolean) {
  return at.open === "open" || (at.open === "auto" && besideTable)
}

function closedDetails(frame: Frame, rect: Rect) {
  const box = panel(frame, rect, "Details", FAINT)
  text(frame, box.x + 1, box.y, "⏎ shows the picked model's details", { fg: FAINT }, box)
}

function draw(frame: Frame, body: Rect) {
  void refreshLibrary()
  const all = libraryRows()
  const rows = visible(all)
  at.count = rows.length
  at.index = Math.max(0, Math.min(at.index, rows.length - 1))
  const row = rows[at.index]
  at.rows = NO_RECT
  if (body.columns >= 150) {
    const side = Math.min(84, Math.floor(body.columns * 0.38))
    const [left, right] = split(body, "columns", [-1, side], 1)
    if (!left || !right) {
      return
    }
    drawTable(frame, left, rows, all.length)
    const [planner, details] = split(right, "rows", [Math.min(right.rows, 11), -1])
    if (planner) {
      drawPlanner(frame, planner, row)
    }
    if (details && details.rows >= 3) {
      at.shown = detailsShown(true)
      if (at.shown) {
        drawDetails(frame, details, row)
      } else {
        closedDetails(frame, details)
      }
    }
    return
  }
  const [planner, rest] = split(body, "rows", [body.rows >= 34 ? 11 : body.rows >= 20 ? 5 : 4, -1])
  if (planner) {
    drawPlanner(frame, planner, row)
  }
  if (!rest) {
    return
  }
  const below = rest.rows >= 26
  at.shown = detailsShown(below)
  if (!at.shown) {
    drawTable(frame, rest, rows, all.length)
    return
  }
  if (below) {
    const [table, details] = split(rest, "rows", [-1, 14])
    if (table && details) {
      drawTable(frame, table, rows, all.length)
      drawDetails(frame, details, row)
    }
    return
  }
  // Too short for both: the details take the table's place until ⏎ or Esc.
  drawDetails(frame, rest, row)
}

function toggle() {
  at.open = at.shown ? "closed" : "open"
}

function typingKeys(key: Key) {
  if (matchesShortcut(key, "escape")) {
    at.filter = ""
    at.typing = false
    return true
  }
  if (matchesShortcut(key, "enter")) {
    at.typing = false
    return true
  }
  if (matchesShortcut(key, "backspace")) {
    at.filter = at.filter.slice(0, -1)
    return true
  }
  if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
    move(matchesShortcut(key, "up") ? -1 : 1)
    return true
  }
  if (key.text && !key.ctrl && !key.alt && key.text.length === 1) {
    at.filter += key.text
    at.index = 0
    at.first = 0
  }
  return true
}

function keys(key: Key) {
  if (at.typing) {
    return typingKeys(key)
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
    move(-at.page)
    return true
  }
  if (matchesShortcut(key, "pagedown")) {
    move(at.page)
    return true
  }
  if (matchesShortcut(key, "home")) {
    at.index = 0
    return true
  }
  if (matchesShortcut(key, "end")) {
    move(at.count)
    return true
  }
  if (matchesShortcut(key, "s")) {
    at.sort = SORTS[(SORTS.indexOf(at.sort) + 1) % SORTS.length] ?? "size"
    at.index = 0
    at.first = 0
    return true
  }
  if (key.text === "/") {
    at.typing = true
    return true
  }
  if (matchesShortcut(key, "enter")) {
    toggle()
    return true
  }
  const manage = matchesShortcut(key, "l")
    ? askLoad
    : matchesShortcut(key, "u")
      ? askUnload
      : matchesShortcut(key, "d")
        ? askDelete
        : undefined
  if (manage) {
    const row = picked()
    if (row) {
      manage(row)
    }
    return true
  }
  if (matchesShortcut(key, "escape") && at.filter) {
    at.filter = ""
    return true
  }
  if (matchesShortcut(key, "escape") && at.open === "open" && !at.rows.rows) {
    at.open = "auto"
    return true
  }
  return false
}

function point(x: number, y: number, action: string) {
  if (!inside(at.rows, x, y)) {
    return false
  }
  if (action === "scroll-up" || action === "scroll-down") {
    move(action === "scroll-up" ? -1 : 1)
    return true
  }
  if (action !== "press") {
    return false
  }
  const index = at.first + (y - at.rows.y)
  if (index >= at.count) {
    return false
  }
  if (index === at.index) {
    toggle()
  } else {
    at.index = index
  }
  return true
}

function footer() {
  const typing: [string, string][] = [
    ["⏎", "done"],
    ["esc", "clear"],
  ]
  const row = picked()
  const list: [string, string][] = [
    ["↑↓", "select"],
    row?.loaded ? ["u", "unload"] : ["l", "load"],
    ["d", "delete"],
    ["s", `sort: ${at.sort}`],
    ["/", at.filter ? `filter: ${at.filter}` : "filter"],
    ["⏎", at.shown ? "close" : "details"],
  ]
  return at.typing ? typing : list
}

/** Whether the filter is being typed: then every key is a letter of it, q and the digits too. */
function modelsTyping() {
  return at.typing
}

/** The model library and fit planner, on 6. @experimental */
const modelsPage: Page = {
  key: "6",
  name: "models",
  now: false,
  vitals: true,
  draw,
  keys,
  point,
  footer,
  help: [
    ["↑↓", "pick a model"],
    ["s", "sort by size, speed, last used or name"],
    ["/", "filter by name, engine or quant; esc clears"],
    ["⏎", "show or hide the picked model's details"],
    ["l", "load it, unloading what the planner says first"],
    ["u", "unload it"],
    ["d", "delete it: files to the Trash, Ollama's for good"],
  ],
}

export { modelsPage, modelsTyping }
