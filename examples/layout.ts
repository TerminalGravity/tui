import {
  center,
  createSpring,
  drawBox,
  type Frame,
  inset,
  matchesShortcut,
  paint,
  type Rect,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// Every rect on this screen comes from `split`, `inset` or `center`, and says which call made it
// and how big it is. The sizes move on their own, so the rects flow again every frame; the arrow
// keys move them by hand, until the keys have been still for a while.

type Hex = `#${string}`

// Where the sizes go next: the sidebar's columns, and the shares of the upper row and its left.
const PLAN = [
  { side: 24, upper: 0.45, left: 0.5 },
  { side: 34, upper: 0.36, left: 0.34 },
  { side: 16, upper: 0.5, left: 0.62 },
  { side: 28, upper: 0.4, left: 0.42 },
]
const HOLD = 2400
const IDLE = 4000

const motion = { stiffness: 80, damping: 15 }
const side = createSpring(24, motion)
const upper = createSpring(0.45, motion)
const left = createSpring(0.5, motion)
const state = { step: 0, movedAt: 0, keysAt: -IDLE }

function size(rect: Rect) {
  return `${rect.columns}×${rect.rows}`
}

/** Fills a rect and labels it: a name and its size, then the call that made it. */
function region(frame: Frame, rect: Rect, bg: Hex, fg: Hex, name: string, calls: string[]) {
  if (rect.columns < 1 || rect.rows < 1) {
    return
  }
  paint(frame, rect, { bg })
  const x = rect.x + 1
  const room = { ...rect, x, columns: rect.columns - 2 }
  text(frame, x, rect.y, name, { fg, bg, bold: true }, room)
  const dimensions = size(rect)
  const after = x + name.length + 1
  if (rect.rows === 1) {
    // One row: the call after the name, and the size at the end.
    const end = rect.x + rect.columns - dimensions.length - 1
    text(
      frame,
      after,
      rect.y,
      calls.join(" "),
      { fg, bg, dim: true },
      { ...room, columns: end - x - 1 },
    )
    text(frame, end, rect.y, dimensions, { fg, bg }, rect)
    return
  }
  text(
    frame,
    Math.max(after, rect.x + rect.columns - dimensions.length - 1),
    rect.y,
    dimensions,
    {
      fg,
      bg,
    },
    room,
  )
  calls.forEach((call, index) => {
    if (index + 1 < rect.rows) {
      text(frame, x, rect.y + 1 + index, call, { fg, bg, dim: true }, room)
    }
  })
}

function plan(frame: Frame) {
  if (frame.time - state.keysAt < IDLE || frame.time - state.movedAt < HOLD) {
    return
  }
  state.movedAt = frame.time
  state.step = (state.step + 1) % PLAN.length
  const next = PLAN[state.step] ?? PLAN[0]
  if (next) {
    side.to(next.side)
    upper.to(next.upper)
    left.to(next.left)
  }
}

function view(frame: Frame) {
  plan(frame)
  const screen = frame.rect
  const [header, middle, footer] = split(screen, "rows", [1, -1, 1])
  if (!header || !middle || !footer) {
    return
  }
  region(frame, header, "#0f2238", "#7cb7ff", "header", [`split(frame.rect, "rows", [1, -1, 1])`])
  region(frame, footer, "#1b1834", "#a99cff", "footer", ["←→ ↑↓ resize · on its own after a pause"])

  const columns = Math.round(Math.max(10, Math.min(middle.columns - 30, side.update(frame))))
  const [sidebar, body] = split(middle, "columns", [columns, -1], 1)
  if (!sidebar || !body) {
    return
  }
  region(frame, sidebar, "#29152f", "#e08cff", "sidebar", [
    "split(middle,",
    '  "columns",',
    `  [${columns}, -1], 1)`,
  ])

  const rows = Math.round(
    Math.max(3, Math.min(body.rows - 5, (body.rows - 1) * upper.update(frame))),
  )
  const [top, bottom] = split(body, "rows", [rows, -1], 1)
  if (!top || !bottom) {
    return
  }
  const across = Math.round(
    Math.max(8, Math.min(top.columns - 9, (top.columns - 1) * left.update(frame))),
  )
  const [one, two] = split(top, "columns", [across, -1], 1)
  if (one && two) {
    const calls =
      one.columns >= 26
        ? [`split(top, "columns",`, `  [${across}, -1], 1)[0]`]
        : [`[${across}, -1]`]
    region(frame, one, "#0e2b24", "#5fe0b5", "list", calls)
    region(frame, two, "#33230e", "#ffbe5c", "detail", [`split(…)[1]`])
  }

  region(frame, bottom, "#2c1119", "#ff7a99", "log", [])
  // The inset covers the rows under the name, so the call goes beside it.
  const call = `split(body, "rows", [${rows}, -1], 1)[1]`
  const end = bottom.x + bottom.columns - size(bottom).length - 2
  text(
    frame,
    bottom.x + 5,
    bottom.y,
    call,
    { fg: "#ff7a99", bg: "#2c1119", dim: true },
    {
      ...bottom,
      columns: end - bottom.x,
    },
  )
  const padded = inset(bottom, [1, 3])
  if (padded.rows >= 3 && padded.columns >= 12) {
    region(frame, padded, "#43182a", "#ffa3b8", "inset", [])
    // Its call goes on its last row, under the box centered in it.
    const bottomRow = padded.y + padded.rows - 1
    text(
      frame,
      padded.x + 1,
      bottomRow,
      "inset(log, [1, 3])",
      { fg: "#ffa3b8", bg: "#43182a", dim: true },
      padded,
    )
    const dialog = center(padded, Math.min(30, padded.columns - 4), 3)
    if (dialog.rows >= 3 && padded.rows >= 5) {
      paint(frame, dialog, { bg: "#0b0b10" })
      const inside = drawBox(frame.cells, dialog, {
        style: frame.styles.style({ fg: "#ffffff", bg: "#0b0b10" }),
        title: ` ${size(dialog)} `,
      })
      text(
        frame,
        inside.x + 1,
        inside.y,
        "center(inset, 30, 3)",
        { fg: "#ffffff", bg: "#0b0b10" },
        inside,
      )
    }
  }
}

function resize(frame: Frame, columns: number, rows: number, across: number) {
  state.keysAt = frame.time
  side.to(Math.max(8, Math.min(80, side.target + columns)))
  upper.to(Math.max(0.2, Math.min(0.8, upper.target + rows)))
  left.to(Math.max(0.15, Math.min(0.85, left.target + across)))
  return true
}

runApp({
  fps: 60,
  view,
  keys: (key, frame) => {
    if (matchesShortcut(key, "left") || matchesShortcut(key, "[")) {
      return resize(frame, -2, 0, 0)
    }
    if (matchesShortcut(key, "right") || matchesShortcut(key, "]")) {
      return resize(frame, 2, 0, 0)
    }
    if (matchesShortcut(key, "up")) {
      return resize(frame, 0, -0.05, 0)
    }
    if (matchesShortcut(key, "down")) {
      return resize(frame, 0, 0.05, 0)
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
