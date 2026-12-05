import {
  createRenderer,
  drawBox,
  drawMeter,
  drawSparkline,
  type Frame,
  matchesShortcut,
  type Rect,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// The whole screen is drawn again every frame, and the renderer sends only the cells that
// changed. This lights up each cell that did, and counts what one frame sends.

const STEPS = ["Install", "Lint", "Typecheck", "Test", "Build", "Deploy"]
const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
// How long a changed cell stays lit, in milliseconds, and how many shades it fades through.
const FADE = 700
const SHADES = 8
// One deployment, start to finish, in milliseconds.
const RUN = 9000

// The last frame's cells, to tell what changed. The renderer keeps a copy of its own but doesn't
// say what it found, so this keeps another, for the picture.
let beforeChars = new Uint32Array(0)
let beforeStyles = new Uint32Array(0)
let heat = new Float32Array(0)
// A renderer of the example's own, given the app before it's lit, measures what a frame sends.
let measure: ReturnType<typeof createRenderer> | null = null
const shades: number[] = []
const history: number[] = Array.from({ length: 64 }, () => 0)
const state = {
  lit: true,
  requests: 12480,
  errors: 3,
  ticks: 0,
  seed: 7,
  changed: 0,
  sent: 0,
  full: 0,
  fullAt: -1000,
}

function random() {
  state.seed = (Math.imul(state.seed, 1664525) + 1013904223) >>> 0
  return state.seed / 4294967296
}

function hex(red: number, green: number, blue: number) {
  const value = (Math.round(red) << 16) | (Math.round(green) << 8) | Math.round(blue)
  return `#${value.toString(16).padStart(6, "0")}` as `#${string}`
}

function bytes(value: number) {
  return value < 1000 ? `${value} B` : `${(value / 1000).toFixed(1)} KB`
}

function commas(value: number) {
  return Math.round(value).toLocaleString("en-US")
}

function app(frame: Frame, rect: Rect) {
  const theme = frame.theme
  const muted = frame.styles.style(theme.muted)
  const inside = drawBox(frame.cells, rect, { title: " deploy ", style: muted })
  const x = inside.x + 1
  const width = inside.columns - 2
  const bottom = inside.y + inside.rows
  const time = frame.time

  // The header: a name that never changes, and a clock that changes once a second.
  text(frame, x, inside.y, "▲ tui/storefront", { bold: true }, inside)
  if (width >= 42) {
    text(frame, x + 17, inside.y, "production", muted, inside)
  }
  const seconds = 41 * 60 + Math.floor(time / 1000)
  const clock = `09:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
  text(frame, x + width - clock.length, inside.y, clock, muted, inside)

  // A run that fills its bar, step by step, and starts again.
  const progress = Math.min(1, (time % RUN) / (RUN - 1500))
  const current = Math.min(STEPS.length - 1, Math.floor(progress * STEPS.length))
  const done = progress >= 1
  const spin = SPINNER[Math.floor(time / 80) % SPINNER.length] ?? "⠋"
  const row = inside.y + 2
  if (row < bottom) {
    text(
      frame,
      x,
      row,
      done ? "● Ready" : `${spin} Building`,
      { fg: done ? "#5fd787" : "#ffb86b" },
      inside,
    )
    const percent = `${Math.round(progress * 100)}%`.padStart(4)
    const bar = Math.max(4, width - 18)
    drawMeter(frame, { x: x + 12, y: row, columns: bar, rows: 1 }, progress, {
      style: { fg: done ? "#5fd787" : "#ffb86b" },
    })
    text(frame, x + 13 + bar, row, percent, muted, inside)
  }

  // The steps, with the highlight on the one running, and counters beside them.
  const list = inside.y + 4
  const half = Math.min(28, Math.floor(width / 2))
  STEPS.forEach((step, index) => {
    const y = list + index
    if (y >= bottom - 1) {
      return
    }
    const finished = done || index < current
    const running = !done && index === current
    const mark = finished ? "✓" : running ? spin : "·"
    const style = running
      ? frame.styles.style({ bold: true, inverse: true })
      : frame.styles.style(finished ? {} : theme.muted)
    const line = ` ${mark} ${step}`.padEnd(half - 2)
    text(frame, x, y, line, style, inside)
    if (finished) {
      text(frame, x + 1, y, "✓", { fg: "#5fd787" }, inside)
    }
  })

  // Counters: a number that changes most frames, and one that rarely does.
  const ticks = Math.floor(time / 120)
  while (state.ticks < ticks) {
    state.ticks++
    state.requests += 2 + Math.floor(random() * 38)
    if (random() < 0.01) {
      state.errors++
    }
  }
  const counters: [string, string][] = [
    ["Requests", commas(state.requests)],
    ["Errors", String(state.errors)],
    ["p50 latency", `${(27 + 4 * Math.sin(time / 700)).toFixed(1)} ms`],
    ["Region", "iad1"],
  ]
  const right = x + half
  counters.forEach(([name, value], index) => {
    const y = list + index
    if (y >= bottom - 1 || right + 24 > x + width + 1) {
      return
    }
    text(frame, right, y, name, muted, inside)
    text(frame, right + 13, y, value.padStart(10), { bold: true }, inside)
  })

  // Text that never changes, so nothing is ever sent for it again.
  const rest =
    width >= 58
      ? "Everything else stays as it was, so nothing is sent for it."
      : width >= 42
        ? "The rest stays, so nothing is sent for it."
        : "Nothing is sent for the rest."
  text(frame, x, bottom - 1, rest, muted, inside)
}

/** Counts the cells that differ from the last frame's, and lights them. */
function compare(frame: Frame) {
  const cells = frame.cells
  const total = cells.columns * cells.rows
  if (beforeChars.length !== total) {
    beforeChars = new Uint32Array(total)
    beforeStyles = new Uint32Array(total)
    heat = new Float32Array(total)
  }
  const chars = cells.chars
  const styles = cells.styles
  const fade = frame.delta / FADE
  let changed = 0
  for (let at = 0; at < total; at++) {
    if (chars[at] !== beforeChars[at] || styles[at] !== beforeStyles[at]) {
      heat[at] = 1
      changed++
    } else if (heat[at] > 0) {
      heat[at] = Math.max(0, heat[at] - fade)
    }
  }
  beforeChars.set(chars)
  beforeStyles.set(styles)
  return changed
}

function light(frame: Frame) {
  if (shades.length === 0) {
    // From hot to nearly gone: the bright cells changed this frame.
    for (let shade = 0; shade < SHADES; shade++) {
      const share = (shade + 1) / SHADES
      shades.push(
        frame.styles.style({
          fg: share > 0.5 ? "#ffffff" : "#c2dcff",
          bg: hex(8 + 42 * share ** 1.4, 24 + 121 * share ** 1.4, 48 + 207 * share ** 1.4),
          bold: share > 0.7,
        }),
      )
    }
  }
  const styles = frame.cells.styles
  const total = frame.cells.columns * frame.cells.rows
  for (let at = 0; at < total; at++) {
    const value = heat[at]
    if (value > 0.05) {
      styles[at] = shades[Math.min(SHADES - 1, Math.floor(value * SHADES))] ?? 0
    }
  }
}

function panel(frame: Frame, rect: Rect) {
  const muted = frame.styles.style(frame.theme.muted)
  const hot = frame.styles.style({ fg: "#3291ff", bold: true })
  const cells = frame.cells.columns * frame.cells.rows
  const saved = state.full > 0 ? Math.max(0, 1 - state.sent / state.full) : 0
  const lit = state.lit ? "d hides the light" : "d lights changes"
  if (rect.columns < 30) {
    return
  }
  if (rect.rows < 8) {
    // Under the app: one line of numbers, and the keys.
    const wide = rect.columns >= 70
    const parts: [string, number][] = [
      [String(state.changed), hot],
      [` of ${commas(cells)} cells${wide ? " changed" : ""} · `, muted],
      [bytes(state.sent), hot],
      [
        ` ${wide ? "sent, " : ""}of ${bytes(state.full)}${wide ? " for the whole screen" : ""}`,
        muted,
      ],
    ]
    let x = rect.x + 1
    for (const [value, style] of parts) {
      text(frame, x, rect.y, value, style, rect)
      x += value.length
    }
    // How much of the screen this frame didn't have to send.
    const bar = Math.max(4, rect.columns - 26)
    drawMeter(frame, { x: rect.x + 1, y: rect.y + 1, columns: bar, rows: 1 }, saved, {
      style: { fg: "#5fd787" },
    })
    const share = `${Math.round(saved * 100)}% not sent`
    text(frame, rect.x + bar + 2, rect.y + 1, share, { fg: "#5fd787", bold: true }, rect)
    text(frame, rect.x + 1, rect.y + 2, `${lit} · q quits`, muted, rect)
    return
  }
  const inside = drawBox(frame.cells, rect, { title: " renderer ", style: muted })
  const x = inside.x + 1
  const width = inside.columns - 2
  const rows: [string, string, number][] = [
    ["Cells on screen", commas(cells), 0],
    ["Changed this frame", commas(state.changed), hot],
    ["", "", 0],
    ["", "", 0],
    ["Sent this frame", bytes(state.sent), hot],
    ["Whole screen", bytes(state.full), 0],
    ["Not sent", `${Math.round(saved * 100)}%`, frame.styles.style({ fg: "#5fd787", bold: true })],
  ]
  rows.forEach(([name, value, style], index) => {
    const y = inside.y + index * 2
    if (!name || y >= inside.y + inside.rows) {
      return
    }
    text(frame, x, y, name, muted, inside)
    text(
      frame,
      x + width - value.length,
      y,
      value,
      style || frame.styles.style({ bold: true }),
      inside,
    )
  })
  const spark = { x, y: inside.y + 3, columns: Math.min(history.length, width), rows: 2 }
  if (spark.y + spark.rows <= inside.y + inside.rows) {
    drawSparkline(frame, spark, history.slice(-spark.columns), {
      min: 0,
      style: { fg: "#3291ff" },
    })
  }
  text(frame, x, inside.y + inside.rows - 1, `${lit} · q quits`, muted, inside)
}

function view(frame: Frame) {
  const wide = frame.rect.columns >= 100
  const [main, side] = wide
    ? split(frame.rect, "columns", [-1, 34], 1)
    : split(frame.rect, "rows", [-1, frame.rect.rows >= 12 ? 3 : 0])
  if (!main || !side) {
    return
  }
  app(frame, main)

  // What changed is found and measured on the app alone, before anything is lit.
  state.changed = compare(frame)
  measure ??= createRenderer(frame.styles)
  state.sent = measure.render(frame.cells).length
  if (frame.time - state.fullAt > 1000) {
    state.fullAt = frame.time
    state.full = createRenderer(frame.styles).render(frame.cells).length
  }
  history.copyWithin(0, 1)
  history[history.length - 1] = state.changed
  if (state.lit) {
    light(frame)
  }
  panel(frame, side)
}

runApp({
  fps: 60,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "d")) {
      state.lit = !state.lit
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
