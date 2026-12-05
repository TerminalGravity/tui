import {
  createSpring,
  createTransition,
  drawBox,
  drawMeter,
  type Frame,
  fill,
  matchesShortcut,
  runApp,
  type Spring,
  split,
  text,
  type Transition,
} from "../packages/tui/src/index.ts"

// Projects, each with the numbers its panel counts up to.
interface Project {
  name: string
  region: string
  requests: number
  p50: number
  uptime: number
  cpu: number
  memory: number
  /** Where its row is, as it glides to a new order. */
  row: Spring
}
const table: [string, string, number, number, number, number, number][] = [
  ["storefront", "iad1", 48210, 31, 99.98, 0.62, 0.48],
  ["docs", "sfo1", 12877, 18, 99.99, 0.21, 0.3],
  ["checkout", "fra1", 30544, 44, 99.95, 0.78, 0.66],
  ["dashboard", "hnd1", 9310, 27, 99.97, 0.35, 0.52],
  ["auth", "iad1", 61022, 12, 100, 0.54, 0.4],
  ["search", "cdg1", 22405, 38, 99.9, 0.69, 0.71],
  ["images", "gru1", 17336, 23, 99.96, 0.44, 0.58],
  ["billing", "syd1", 5120, 52, 99.93, 0.27, 0.35],
  ["status", "iad1", 3204, 15, 100, 0.12, 0.22],
  ["blog", "sfo1", 7410, 21, 99.99, 0.18, 0.27],
  ["admin", "fra1", 1986, 35, 99.94, 0.24, 0.41],
  ["notifications", "hnd1", 26730, 29, 99.92, 0.58, 0.49],
  ["analytics", "cdg1", 39115, 47, 99.89, 0.83, 0.77],
  ["uploads", "gru1", 8842, 61, 99.91, 0.47, 0.63],
  ["webhooks", "syd1", 14509, 26, 99.96, 0.39, 0.33],
  ["reports", "iad1", 2671, 74, 99.9, 0.66, 0.59],
  ["feedback", "sfo1", 1132, 19, 99.98, 0.09, 0.2],
  ["onboarding", "fra1", 4378, 33, 99.97, 0.31, 0.38],
]
// As many projects as the terminal has rows for, under the header and over the footer.
const room = Math.max(4, (process.stdout.rows ?? 24) - 3)
const projects: Project[] = table
  .slice(0, room)
  .map(([name, region, requests, p50, uptime, cpu, memory], index) => ({
    name,
    region,
    requests,
    p50,
    uptime,
    cpu,
    memory,
    row: createSpring(index, { stiffness: 210, damping: 24 }),
  }))

let order = projects.slice()
let sorted = false
let picked = 0
// The highlight glides to the picked row, the panel slides in, and the numbers count.
const highlight = createSpring(0, { stiffness: 260, damping: 26 })
const panel = createSpring(0, { stiffness: 180, damping: 22 })
const numbers: Transition[] = [0, 1, 2, 3, 4].map(() => createTransition(0, { duration: 700 }))

function pick(index: number) {
  picked = Math.max(0, Math.min(order.length - 1, index))
  const project = order[picked]
  if (!project) {
    return
  }
  highlight.to(picked)
  const targets = [project.requests, project.p50, project.uptime, project.cpu, project.memory]
  numbers.forEach((number, slot) => number.to(targets[slot] ?? 0))
}

function sort() {
  const name = order[picked]?.name
  sorted = !sorted
  order = sorted ? projects.toSorted((a, b) => b.requests - a.requests) : projects.slice()
  order.forEach((project, index) => project.row.to(index))
  pick(order.findIndex((project) => project.name === name))
}

function commas(value: number) {
  return Math.round(value).toLocaleString("en-US")
}

function view(frame: Frame) {
  const theme = frame.theme
  const [header, body, footer] = split(frame.rect, "rows", [2, -1, 1])
  text(frame, 2, header.y, "◆ projects", theme.primary)
  text(frame, 15, header.y, sorted ? "by requests" : "by name", theme.muted)

  // The list: each row where its spring has it, under a highlight that glides.
  const listWidth = 30
  const list = { x: 1, y: body.y, columns: listWidth, rows: body.rows }
  const at = highlight.update(frame)
  const bar = frame.styles.style({ bg: "#1f2a44" })
  const glow = frame.styles.style({ fg: "#7aa2ff", bg: "#1f2a44", bold: true })
  fill(frame.cells, { x: list.x, y: list.y + Math.round(at), columns: listWidth, rows: 1 }, bar)
  text(frame, list.x, list.y + Math.round(at), "▌", glow)
  for (const project of projects) {
    const y = list.y + Math.round(project.row.update(frame))
    if (y >= list.y + list.rows) {
      continue
    }
    const lit = y === list.y + Math.round(at)
    text(frame, list.x + 2, y, project.name, lit ? glow : 0)
    const requests = commas(project.requests)
    text(frame, list.x + listWidth - 1 - requests.length, y, requests, lit ? glow : theme.muted)
  }

  // The panel slides in from the right edge.
  const shown = panel.update(frame)
  const width = Math.min(46, frame.rect.columns - listWidth - 4)
  const left = frame.rect.columns - Math.round(shown * (width + 1))
  if (left < frame.rect.columns - 1) {
    const project = order[picked]
    // A tall terminal gets a taller panel, with its numbers further apart.
    const roomy = body.rows >= 17
    const rect = { x: left, y: body.y, columns: width, rows: Math.min(body.rows, roomy ? 19 : 13) }
    const [first, second, third] = roomy ? [2, 6, 10] : [1, 4, 7]
    fill(frame.cells, rect, 0)
    const inside = drawBox(frame.cells, rect, {
      title: project ? `${project.name} · ${project.region}` : "",
      style: frame.styles.style({ fg: "#7aa2ff" }),
    })
    const [requests, p50, uptime, cpu, memory] = numbers.map((number) => number.update(frame))
    const big = frame.styles.style({ bold: true })
    text(frame, inside.x + 1, inside.y + first, "requests today", theme.muted)
    text(frame, inside.x + 1, inside.y + first + 1, commas(requests ?? 0), big)
    text(frame, inside.x + 22, inside.y + first, "p50", theme.muted)
    text(frame, inside.x + 22, inside.y + first + 1, `${Math.round(p50 ?? 0)} ms`, big)
    text(frame, inside.x + 1, inside.y + second, "uptime", theme.muted)
    text(frame, inside.x + 1, inside.y + second + 1, `${(uptime ?? 0).toFixed(2)}%`, big)
    const meter = inside.columns - 10
    text(frame, inside.x + 1, inside.y + third, "cpu", theme.muted)
    drawMeter(frame, { x: inside.x + 8, y: inside.y + third, columns: meter, rows: 1 }, cpu ?? 0, {
      style: { fg: "#7aa2ff" },
    })
    // In a short terminal the last row is the one under cpu.
    const last = inside.y + Math.min(roomy ? 13 : 9, inside.rows - 1)
    text(frame, inside.x + 1, last, "memory", theme.muted)
    drawMeter(frame, { x: inside.x + 8, y: last, columns: meter, rows: 1 }, memory ?? 0, {
      style: { fg: "#c58bff" },
    })
  }

  text(frame, 2, footer.y, "↑↓ pick · enter open · esc close · s sort · q quit", theme.muted)
}

/** What a key does, by its name. False when it does nothing here. */
function act(key: string) {
  if (key === "up") {
    pick(picked - 1)
  } else if (key === "down") {
    pick(picked + 1)
  } else if (key === "home") {
    pick(0)
  } else if (key === "end") {
    pick(order.length - 1)
  } else if (key === "enter" || key === "right") {
    // The numbers count up from 0 as it opens; uptime moves from where it was.
    panel.to(1)
    numbers.forEach((number, slot) => {
      if (slot !== 2) {
        number.set(0)
      }
    })
    pick(picked)
  } else if (key === "escape" || key === "left") {
    panel.to(0)
  } else if (key === "s") {
    sort()
  } else {
    return false
  }
  return true
}

const KEYS = ["up", "down", "home", "end", "enter", "right", "escape", "left", "s"]
// When someone last pressed a key.
let touched = -1e9

pick(0)
const app = runApp({
  view,
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    const name = KEYS.find((shortcut) => matchesShortcut(key, shortcut))
    if (!name) {
      return false
    }
    touched = performance.now()
    return act(name)
  },
})

// The demo: the keys someone might press, one at a time, while nobody does.
const DEMO = [
  "down",
  "down",
  "enter",
  "down",
  "down",
  "escape",
  "s",
  "down",
  "enter",
  "up",
  "escape",
  "s",
  "home",
]
const PACE = 1500
const IDLE = 6000
let next = 0

function step() {
  const idle = performance.now() - touched
  if (idle < IDLE) {
    setTimeout(step, IDLE - idle)
    return
  }
  act(DEMO[next] ?? "down")
  next = (next + 1) % DEMO.length
  app.redraw()
  setTimeout(step, PACE)
}

setTimeout(step, 500)
