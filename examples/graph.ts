import {
  createCanvas,
  createFixedStep,
  fill,
  type Frame,
  type Key,
  matchesShortcut,
  runApp,
  text,
} from "../packages/tui/src/index.ts"
import { drawBraille } from "./shared/braille.ts"

// A monorepo: each package, and the packages it depends on.
const PACKAGES: [string, string[]][] = [
  ["web", ["ui", "auth", "analytics", "i18n", "hooks"]],
  ["docs", ["ui", "search", "i18n"]],
  ["admin", ["ui", "auth", "billing", "db"]],
  ["api", ["db", "auth", "queue", "cache", "email", "billing"]],
  ["mobile", ["ui", "hooks", "auth"]],
  ["cli", ["utils", "config", "logger"]],
  ["ui", ["tokens", "icons", "hooks", "utils"]],
  ["auth", ["db", "utils", "schema"]],
  ["db", ["schema", "logger"]],
  ["billing", ["db", "email"]],
  ["search", ["cache", "utils"]],
  ["hooks", ["utils"]],
  ["analytics", ["utils"]],
  ["email", ["utils"]],
  ["queue", ["logger"]],
  ["cache", ["logger"]],
  ["i18n", []],
  ["tokens", ["config"]],
  ["icons", []],
  ["utils", ["config"]],
  ["schema", []],
  ["logger", []],
  ["config", []],
]
const APPS = 6

interface Node {
  name: string
  app: boolean
  x: number
  y: number
  vx: number
  vy: number
  // Where it was a tick ago, to draw it between ticks.
  fromX: number
  fromY: number
  /** Whether it's the grabbed package or depends on it. */
  lit: boolean
}

const nodes: Node[] = PACKAGES.map(([name], index) => {
  // They start in a knot at the middle and burst apart.
  const angle = index * 2.399
  return {
    name,
    app: index < APPS,
    x: Math.cos(angle) * (2 + index * 0.25),
    y: Math.sin(angle) * (2 + index * 0.25),
    vx: 0,
    vy: 0,
    fromX: 0,
    fromY: 0,
    lit: false,
  }
})
const edges: [number, number][] = []
PACKAGES.forEach(([, needs], from) => {
  for (const name of needs) {
    edges.push([from, PACKAGES.findIndex(([other]) => other === name)])
  }
})

// The picture's size in dots, and the node in hand.
let width = 160
let height = 160
let grabbed = -1
let hovered = -1
// Where the pointer has the grabbed node go, in dots from the middle.
let pullX = 0
let pullY = 0
let affected = 0

const REST = 40
const REPEL = 15000

function tick(seconds: number) {
  const halfX = width / 2 - 8
  const halfY = height / 2 - 10
  for (const node of nodes) {
    node.fromX = node.x
    node.fromY = node.y
  }
  for (let a = 0; a < nodes.length; a++) {
    const one = nodes[a] as Node
    // Every pair pushes apart.
    for (let b = a + 1; b < nodes.length; b++) {
      const other = nodes[b] as Node
      // Labels are wide, so two on a row count as nearer than they are.
      const dx = (one.x - other.x) * 0.62
      const dy = one.y - other.y
      const d2 = Math.max(16, dx * dx + dy * dy)
      const d = Math.sqrt(d2)
      const push = (REPEL / d2) * seconds
      one.vx += (dx / d) * push
      one.vy += (dy / d) * push
      other.vx -= (dx / d) * push
      other.vy -= (dy / d) * push
    }
    // And all drift to the middle.
    one.vx -= one.x * 0.45 * seconds
    one.vy -= one.y * 0.45 * seconds
  }
  // Each edge is a spring.
  for (const [from, to] of edges) {
    const one = nodes[from] as Node
    const other = nodes[to] as Node
    const dx = other.x - one.x
    const dy = other.y - one.y
    const d = Math.max(0.01, Math.hypot(dx, dy))
    const pull = (d - REST) * 9 * seconds
    one.vx += (dx / d) * pull
    one.vy += (dy / d) * pull
    other.vx -= (dx / d) * pull
    other.vy -= (dy / d) * pull
  }
  nodes.forEach((node, index) => {
    if (index === grabbed) {
      // The node in hand follows the pointer on a stiff spring, so it glides between cells.
      node.vx += (pullX - node.x) * 320 * seconds
      node.vy += (pullY - node.y) * 320 * seconds
      node.vx *= Math.exp(-22 * seconds)
      node.vy *= Math.exp(-22 * seconds)
    } else {
      node.vx *= Math.exp(-2.6 * seconds)
      node.vy *= Math.exp(-2.6 * seconds)
    }
    node.x += node.vx * seconds
    node.y += node.vy * seconds
    if (Math.abs(node.x) > halfX) {
      node.x = Math.sign(node.x) * halfX
      node.vx *= -0.5
    }
    if (Math.abs(node.y) > halfY) {
      node.y = Math.sign(node.y) * halfY
      node.vy *= -0.5
    }
  })
}

/** Lights a package and all that depend on it, however far up. */
function light(index: number) {
  for (const node of nodes) {
    node.lit = false
  }
  affected = 0
  if (index < 0) {
    return
  }
  const queue = [index]
  ;(nodes[index] as Node).lit = true
  while (queue.length) {
    const at = queue.pop() ?? 0
    for (const [from, to] of edges) {
      const node = nodes[from] as Node
      if (to === at && !node.lit) {
        node.lit = true
        affected++
        queue.push(from)
      }
    }
  }
}

/** The node nearest a cell, if one is within reach, or -1. */
function nodeAt(column: number, row: number) {
  let best = -1
  let nearest = 15
  nodes.forEach((node, index) => {
    // A label is wide, so across counts for less than down.
    const dx = Math.max(0, Math.abs(column * 2 + 1 - (node.x + width / 2)) - node.name.length)
    const dy = Math.abs(row * 4 + 2 - (node.y + height / 2))
    const distance = Math.hypot(dx, dy)
    if (distance < nearest) {
      nearest = distance
      best = index
    }
  })
  return best
}

function mouse(key: Key) {
  const at = key.mouse
  if (!at) {
    return false
  }
  if (at.action === "press" && at.button === "left") {
    grabbed = nodeAt(at.x, at.y)
    light(grabbed)
  }
  if (grabbed >= 0 && (at.action === "press" || at.action === "drag")) {
    pullX = at.x * 2 + 1 - width / 2
    pullY = at.y * 4 + 2 - height / 2
  }
  if (at.action === "release") {
    hovered = grabbed
    grabbed = -1
  }
  if (grabbed < 0 && at.action === "move") {
    const over = nodeAt(at.x, at.y)
    if (over !== hovered) {
      hovered = over
      light(over)
    }
  }
  return true
}

const fixed = createFixedStep(tick, { rate: 120 })
const canvas = createCanvas("braille")
const EDGE = 0x566070
const EDGE_LIT = 0x3ddc84

function view(frame: Frame) {
  const columns = frame.rect.columns
  const rows = frame.rect.rows
  width = columns * 2
  height = rows * 4
  const alpha = fixed.update(frame)
  canvas.resize(columns, rows)
  const middleX = width / 2
  const middleY = height / 2

  // The lit edges first: a cell of dots has one color, its first dot's.
  for (let pass = 0; pass < 2; pass++) {
    for (const [from, to] of edges) {
      const one = nodes[from] as Node
      const other = nodes[to] as Node
      const lit = one.lit && other.lit
      if (lit !== (pass === 0)) {
        continue
      }
      canvas.line(
        middleX + one.fromX + (one.x - one.fromX) * alpha,
        middleY + one.fromY + (one.y - one.fromY) * alpha,
        middleX + other.fromX + (other.x - other.fromX) * alpha,
        middleY + other.fromY + (other.y - other.fromY) * alpha,
        lit ? EDGE_LIT : EDGE,
      )
    }
  }
  const styles = frame.styles
  // The app paints its own background, so it looks the same in a light terminal theme.
  fill(frame.cells, frame.rect, styles.style({ bg: "#0a0d12" }))
  drawBraille(frame, frame.rect, canvas, 0x0a0d12)

  const app = styles.style({ fg: "#0a0a0a", bg: "#e6e8eb", bold: true })
  const plain = styles.style({ fg: "#e6e8eb", bg: "#1b2026" })
  const lit = styles.style({ fg: "#04210f", bg: "#3ddc84", bold: true })
  const held = styles.style({ fg: "#1f1300", bg: "#ffb454", bold: true })
  const dim = styles.style({ fg: "#6b7280", bg: "#0a0d12" })
  nodes.forEach((node, index) => {
    const x = middleX + node.fromX + (node.x - node.fromX) * alpha
    const y = middleY + node.fromY + (node.y - node.fromY) * alpha
    const label = ` ${node.name} `
    const column = Math.round(x / 2 - label.length / 2)
    const row = Math.max(1, Math.min(rows - 2, Math.floor(y / 4)))
    const style = index === grabbed ? held : node.lit ? lit : node.app ? app : plain
    text(frame, Math.max(0, Math.min(columns - label.length, column)), row, label, style)
  })
  if (frame.time > 1000) {
    // Mouse reports draw frames of their own on top of the timer's: what's shown is the rate the
    // app asked for at most.
    const rate = `${Math.min(60, frame.fps)} fps`
    text(frame, columns - rate.length - 1, rows - 1, rate, dim)
  }
}

runApp({
  fps: 60,
  mouse: true,
  view,
  keys: (key) => {
    if (key.name === "mouse") {
      return mouse(key)
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
