import {
  clusterAt,
  clusterEnd,
  clusterWidth,
  type Frame,
  matchesShortcut,
  runApp,
  text,
  unicodeVersion,
  widthOf,
} from "../packages/tui/src/index.ts"

// Text a terminal measures in columns, not characters: every cluster below is one cell of a
// grid, two columns wide, and the rules between them stay in line only when each width is
// right. The highlight walks the grid until you move it.

const ROWS: [string, string][] = [
  ["Wide", "日本語한국어中文字かなカナ"],
  ["Emoji", "😀🚀🎉🦊🌊🍜🎧🌵🧭🪐🫧🪿"],
  ["Joined", "👩‍💻🧑‍🚀👨‍👩‍👧🧑‍🤝‍🧑👩‍🔬🏴‍☠️❤️‍🔥🐻‍❄️👨‍🍳🧑‍🎨👩‍🚒🐦‍🔥"],
  ["Selectors", "☀️☁️☂️❄️☎️✂️✈️✏️⚙️⚠️♻️☘️"],
  ["Flags", "🇯🇵🇧🇷🇫🇷🇰🇪🇨🇦🇮🇳🇳🇿🇲🇽🇸🇪🇰🇷🇪🇬🇵🇪"],
  ["Keycaps", "1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣8️⃣9️⃣0️⃣#️⃣*️⃣"],
  [
    "Combining",
    "e\u0301n\u0303o\u0308a\u030Ac\u0327\u030Ca\u0323\u0304o\u0302\u0303g\u0306x\u0308\u0331u\u032Fy\u0304z\u030C",
  ],
]

const BLUE = "#3291ff"
const TEAL = "#45dec5"
const TINT = "#1a2b45"

/** A row's clusters, each as it's written. */
function clustersOf(value: string) {
  const out: string[] = []
  let index = 0
  while (index < value.length) {
    const end = clusterEnd(clusterAt(value, index))
    out.push(value.slice(index, end))
    index = end
  }
  return out
}

const grid = ROWS.map(([, value]) => clustersOf(value))
// How many cells of each row fit, set as it's drawn.
let across = 1
// How many lines each row of the grid takes: two in a tall terminal, with a blank one between.
let pitch = 1
const state = { row: 2, column: 0, touched: -1e9, stepped: 0 }
// How often the highlight steps on its own, and how long after a key it starts again.
const STEP = 900
const IDLE = 6000

function move(rows: number, columns: number) {
  state.row = (state.row + rows + grid.length) % grid.length
  state.column = (state.column + columns + across) % across
}

function view(frame: Frame) {
  const muted = frame.styles.style(frame.theme.muted)
  const rule = frame.styles.style({ fg: "#3d3d3d" })
  const edge = frame.styles.style({ fg: BLUE, bold: true })
  const columns = frame.rect.columns
  const label = columns < 46 ? 0 : 12
  across = Math.max(1, Math.min(12, Math.floor((columns - label - 3) / 3)))
  pitch = frame.rect.rows >= 21 ? 2 : 1
  state.column = Math.min(state.column, across - 1)

  // On its own, the highlight reads the grid like a page.
  if (frame.time - state.touched > IDLE && frame.time - state.stepped > STEP) {
    state.stepped = frame.time
    if (state.column === across - 1) {
      move(1, 1)
    } else {
      move(0, 1)
    }
  }

  text(frame, 1, 0, `Unicode ${unicodeVersion}`, { bold: true })
  const about = "one cluster a cell"
  text(frame, columns - about.length - 1, 0, about, muted)

  const left = 1 + label
  grid.forEach((clusters, row) => {
    const y = 2 + row * pitch
    if (label) {
      text(frame, 1, y, ROWS[row]?.[0] ?? "", state.row === row ? 0 : muted)
    }
    for (let column = 0; column < across; column++) {
      const cluster = clusters[column] ?? ""
      const x = left + column * 3
      const lit = state.row === row && state.column === column
      text(frame, x, y, "│", lit ? edge : rule)
      // A cell is two columns: a cluster one column wide is followed by a space.
      text(frame, x + 1, y, cluster + " ".repeat(Math.max(0, 2 - widthOf(cluster))), {
        bg: lit ? TINT : undefined,
      })
    }
    text(frame, left + across * 3, y, "│", rule)
    if (state.row === row) {
      text(frame, left + (state.column + 1) * 3, y, "│", edge)
    }
  })

  // The cluster under the highlight: what it's made of, and what it takes.
  const cluster = grid[state.row]?.[state.column] ?? ""
  const points = Array.from(cluster, (char) =>
    (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0"),
  )
  const width = clusterWidth(clusterAt(cluster, 0))
  const y = 3 + grid.length * pitch
  let x = text(frame, 1, y, cluster, 0)
  x = Math.max(x, 1 + width) + 2
  x = text(frame, x, y, `${width}`, { fg: BLUE, bold: true })
  x = text(frame, x, y, width === 1 ? " column · " : " columns · ", muted)
  x = text(frame, x, y, `${points.length}`, { fg: TEAL, bold: true })
  x = text(frame, x, y, points.length === 1 ? " code point" : " code points", muted)
  if (x + 16 < columns) {
    x = text(frame, x, y, " · ", muted)
    x = text(frame, x, y, `${cluster.length}`, { bold: true })
    text(frame, x, y, " in .length", muted)
  }
  text(frame, 1, y + 1, points.map((point) => `U+${point}`).join(" "), muted)

  text(frame, 1, frame.rect.rows - 1, "←→ ↑↓ move · click a cell", muted)
  frame.animate()
}

runApp({
  mouse: true,
  view,
  keys: (key, frame) => {
    const mouse = key.mouse
    if (mouse) {
      const label = frame.rect.columns < 46 ? 0 : 12
      const column = Math.floor((mouse.x - 1 - label) / 3)
      const row = (mouse.y - 2) / pitch
      if (mouse.action !== "press" || !grid[row] || column < 0 || column >= across) {
        return false
      }
      state.row = row
      state.column = column
    } else if (matchesShortcut(key, "left")) {
      move(0, -1)
    } else if (matchesShortcut(key, "right")) {
      move(0, 1)
    } else if (matchesShortcut(key, "up")) {
      move(-1, 0)
    } else if (matchesShortcut(key, "down")) {
      move(1, 0)
    } else if (matchesShortcut(key, "q")) {
      process.exit(0)
    } else {
      return false
    }
    state.touched = frame.time
    return true
  },
})
