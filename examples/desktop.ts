import { type Frame, fill, type Key, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import {
  box,
  clear,
  disc,
  FONT_HEIGHT,
  label,
  measure,
  plot,
  present,
  resize,
  size,
} from "./shared/pixels.ts"

// A small desktop in the terminal: a menu bar and four windows that overlap, each with something
// running in it, dragged by their title bars with the mouse. The one last touched is in front.
const DESK = 0xd8d2c6
const DESK_DOT = 0xcbc4b6
const BAR = 0xf1ede5
const INK = 0x23262e
const SOFT = 0x7c7a75
const PAPER = 0xf8f5ef
const COBALT = 0x1d4fc4
const COBALT_DEEP = 0x143a94
const IDLE = 0x9aa0ad
const YELLOW = 0xffcc1a
const TITLE = FONT_HEIGHT + 3
const MENU = FONT_HEIGHT + 4

interface Pane {
  name: string
  x: number
  y: number
  across: number
  down: number
  paint: (pane: Pane, time: number) => void
}

/** A line from one pixel to another. */
function line(x0: number, y0: number, x1: number, y1: number, color: number, cover: number = 1) {
  const count = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
  for (let index = 0; index <= count; index++) {
    plot(
      Math.round(x0 + ((x1 - x0) * index) / count),
      Math.round(y0 + ((y1 - y0) * index) / count),
      color,
      cover,
    )
  }
}

/** A clock's face, its hands where the time puts them: the second hand sweeps. */
function clock(pane: Pane, time: number) {
  const cx = pane.x + pane.across / 2
  const cy = pane.y + TITLE + (pane.down - TITLE) / 2
  const radius = Math.min(pane.across, pane.down - TITLE) / 2 - 4
  disc(cx, cy, radius, INK)
  disc(cx, cy, radius - 1.5, 0xfffdf8)
  for (let hour = 0; hour < 12; hour++) {
    const angle = (hour / 12) * Math.PI * 2
    const inner = radius - (hour % 3 === 0 ? 6 : 4)
    line(
      cx + Math.sin(angle) * inner,
      cy - Math.cos(angle) * inner,
      cx + Math.sin(angle) * (radius - 3),
      cy - Math.cos(angle) * (radius - 3),
      INK,
    )
  }
  // 4:12 and counting, a minute of it to each second so the long hand is seen to move.
  const seconds = time
  const minutes = 12 + time * 1.2
  const hours = 4 + minutes / 60
  const hand = (turn: number, length: number, color: number, thick: boolean) => {
    const angle = turn * Math.PI * 2
    const tx = cx + Math.sin(angle) * length
    const ty = cy - Math.cos(angle) * length
    line(cx, cy, tx, ty, color)
    if (thick) {
      line(cx + 1, cy, tx + 1, ty, color)
      line(cx, cy + 1, tx, ty + 1, color)
    }
  }
  hand(hours / 12, radius * 0.5, INK, true)
  hand(minutes / 60, radius * 0.78, INK, true)
  hand(seconds / 6, radius * 0.84, COBALT, false)
  disc(cx + 0.5, cy + 0.5, 2.2, YELLOW)
}

/** A turning ball with land on it, lit from the upper left. */
function globe(pane: Pane, time: number) {
  const cx = pane.x + pane.across / 2
  const cy = pane.y + TITLE + (pane.down - TITLE) / 2
  const radius = Math.min(pane.across, pane.down - TITLE) / 2 - 4
  box(pane.x + 1, pane.y + TITLE, pane.across - 2, pane.down - TITLE - 1, 0x10192e)
  const turn = time * 1.1
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) {
      const far = x * x + y * y
      if (far > radius * radius) {
        continue
      }
      const nx = x / radius
      const ny = y / radius
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))
      const east = Math.atan2(nx, nz) + turn
      const north = Math.asin(ny)
      const land =
        Math.sin(east * 2 + 0.4) * Math.cos(north * 3) +
          0.6 * Math.sin(east * 5 + north * 4) +
          0.35 * Math.cos(east * 3 - north * 6) >
        0.35
      const light = Math.max(0.12, nx * -0.5 + ny * -0.55 + nz * 0.68)
      const base = land ? 0xf3ead2 : COBALT
      const edge = far > (radius - 1.2) * (radius - 1.2) ? 0.6 : 1
      const shade = Math.min(1, light * 1.25) * edge
      plot(
        cx + x,
        cy + y,
        (Math.round(((base >> 16) & 255) * shade) << 16) |
          (Math.round(((base >> 8) & 255) * shade) << 8) |
          Math.round((base & 255) * shade),
      )
    }
  }
  // A small moon going round it, in front and behind.
  const orbit = time * 2.2
  const depth = Math.cos(orbit)
  const mx = cx + Math.sin(orbit) * (radius + 3)
  const my = cy - 6 + depth * 3
  if (depth > 0 || Math.abs(Math.sin(orbit)) * (radius + 3) > radius) {
    disc(mx, my, 2.4, YELLOW)
  }
}

/** A canvas with a stroke being drawn on it, and the brush at its end. */
function paint(pane: Pane, time: number) {
  const left = pane.x + 12
  const top = pane.y + TITLE + 2
  const across = pane.across - 15
  const down = pane.down - TITLE - 5
  // The colors to pick from, down the side: the one in use is ringed.
  const swatches = [COBALT, YELLOW, INK, 0xe2533b]
  swatches.forEach((color, index) => {
    box(pane.x + 3, top + index * 9, 7, 7, index === 0 ? INK : 0xb9b4aa)
    box(pane.x + 4, top + index * 9 + 1, 5, 5, color)
  })
  box(left, top, across, down, 0xffffff)
  const at = (t: number): [number, number] => [
    left + across / 2 + Math.sin(t * 2.1) * (across / 2 - 8) * Math.cos(t * 0.35),
    top + down / 2 + Math.sin(t * 3.3 + 0.6) * (down / 2 - 7),
  ]
  // A yellow sun put down earlier, then the stroke so far.
  disc(left + across - 14, top + 13, 7, YELLOW)
  const so = 0.6 + (time % 9) * 0.62
  let tip: [number, number] = at(0)
  for (let t = 0; t <= so; t += 0.012) {
    tip = at(t)
    disc(tip[0], tip[1], 1.6, COBALT)
  }
  // The brush: a handle up and to the right of its tip.
  line(tip[0] + 1, tip[1] - 1, tip[0] + 8, tip[1] - 8, INK)
  line(tip[0] + 2, tip[1] - 1, tip[0] + 9, tip[1] - 8, INK)
  disc(tip[0], tip[1], 1.2, COBALT_DEEP)
}

/** Bars moving left as new ones come in on the right; the newest is the accent. */
function chart(pane: Pane, time: number) {
  const left = pane.x + 5
  const top = pane.y + TITLE + 4
  const across = pane.across - 10
  const down = pane.down - TITLE - 9
  for (let row = 0; row <= 3; row++) {
    box(left, top + Math.round((down * row) / 3), across, 1, 0xe2ddd2)
  }
  const pace = time * 3.2
  const first = Math.floor(pace)
  const slide = pace - first
  const wide = 6
  const count = Math.ceil(across / wide) + 1
  for (let index = 0; index < count; index++) {
    const n = first + index
    const value =
      0.5 + 0.28 * Math.sin(n * 0.7) + 0.2 * Math.sin(n * 1.9 + 1) + 0.1 * Math.sin(n * 3.1)
    const tall = Math.max(2, Math.round(value * (down - 2)))
    const x = left + Math.round((index - slide) * wide)
    const from = Math.max(left, x)
    const to = Math.min(left + across, x + wide - 2)
    if (to > from) {
      box(from, top + down - tall, to - from, tall, index >= count - 2 ? YELLOW : COBALT)
    }
  }
  box(left, top + down, across, 1, INK)
}

// Back to front: the last is on top. They open in a heap.
const panes: Pane[] = [
  { name: "chart", x: 10, y: 108, across: 86, down: 62, paint: chart },
  { name: "paint", x: 6, y: 24, across: 96, down: 80, paint },
  { name: "clock", x: 40, y: 84, across: 62, down: 76, paint: clock },
  { name: "globe", x: 74, y: 50, across: 68, down: 82, paint: globe },
]

// The pane being dragged, and where in it the pointer took hold.
let dragged: Pane | null = null
let holdX = 0
let holdY = 0
let columns = 180
let rows = 90

function mouse(key: Key) {
  const at = key.mouse
  if (!at) {
    return false
  }
  const { width, height } = size()
  const px = at.x - Math.floor((columns - width) / 2)
  const py = (at.y - Math.floor((rows - height / 2) / 2)) * 2 + 1
  if (at.action === "press") {
    for (let index = panes.length - 1; index >= 0; index--) {
      const pane = panes[index] as Pane
      if (px >= pane.x && px < pane.x + pane.across && py >= pane.y && py < pane.y + pane.down) {
        // To the front, whatever part of it was pressed; its title bar drags it.
        panes.splice(index, 1)
        panes.push(pane)
        if (py < pane.y + TITLE) {
          dragged = pane
          holdX = px - pane.x
          holdY = py - pane.y
        }
        break
      }
    }
  } else if (at.action === "drag" && dragged) {
    dragged.x = Math.max(-dragged.across + 20, Math.min(width - 20, px - holdX))
    dragged.y = Math.max(MENU, Math.min(height - TITLE, py - holdY))
  } else if (at.action === "release") {
    dragged = null
  }
  return true
}

function frameOf(pane: Pane, front: boolean, time: number) {
  // A soft shadow down and to the right, deeper under the pane in front.
  const reach = front ? 7 : 5
  for (let y = pane.y + 2; y < pane.y + pane.down + reach; y++) {
    for (let x = pane.x + 2; x < pane.x + pane.across + reach; x++) {
      const outX = Math.max(0, x - (pane.x + pane.across) + 1)
      const outY = Math.max(0, y - (pane.y + pane.down) + 1)
      const out = Math.sqrt(outX * outX + outY * outY) / reach
      if (out < 1) {
        plot(x, y, 0x1a1c22, (front ? 0.34 : 0.24) * (1 - out) * (1 - out))
      }
    }
  }
  box(pane.x - 1, pane.y - 1, pane.across + 2, pane.down + 2, INK)
  box(pane.x, pane.y, pane.across, pane.down, PAPER)
  box(pane.x, pane.y, pane.across, TITLE - 1, front ? COBALT : IDLE)
  if (front) {
    box(pane.x, pane.y, pane.across, 1, 0x4d7ae6)
  }
  box(pane.x, pane.y + TITLE - 1, pane.across, 1, INK)
  // The button that closes it, and its name.
  box(pane.x + 3, pane.y + 3, 9, 9, front ? COBALT_DEEP : 0x7c8391)
  box(pane.x + 4, pane.y + 4, 7, 7, front ? YELLOW : 0xc9ccd3)
  label(pane.x + 16, pane.y + 1, pane.name, 0xffffff)
  pane.paint(pane, time)
}

function view(frame: Frame) {
  resize(frame)
  columns = frame.rect.columns
  rows = frame.rect.rows
  const { width, height } = size()
  const time = frame.time / 1000
  if (dragged === null) {
    // Every pane's title bar stays within reach, whatever size the picture is.
    for (const pane of panes) {
      pane.x = Math.max(-pane.across + 20, Math.min(width - 20, pane.x))
      pane.y = Math.max(MENU, Math.min(height - TITLE, pane.y))
    }
  }
  clear(DESK)
  for (let y = MENU + 3; y < height; y += 6) {
    for (let x = 3 + ((y / 6) % 2) * 3; x < width; x += 6) {
      plot(x, y, DESK_DOT)
    }
  }
  panes.forEach((pane, index) => frameOf(pane, index === panes.length - 1, time))

  // The menu bar over everything: a mark, the menus, the clock's time and the frame rate.
  box(0, 0, width, MENU, BAR)
  box(0, MENU, width, 1, INK)
  box(4, 4, 9, 9, COBALT)
  box(8, 4, 5, 5, YELLOW)
  let x = 18
  for (const name of ["pane", "file", "view"]) {
    label(x, 2, name, name === "pane" ? INK : SOFT)
    x += measure(name) + 7
  }
  const minute = Math.floor(12 + time * 1.2) % 60
  const hour = ((3 + Math.floor((12 + time * 1.2) / 60)) % 12) + 1
  const shown = `${hour}:${minute < 10 ? "0" : ""}${minute}`
  label(width - measure(shown) - 4, 2, shown, INK)
  // A pane bigger than the picture keeps its colour to the edges.
  fill(frame.cells, frame.rect, frame.styles.style({ bg: "#d8d2c6" }))
  present(frame)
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
