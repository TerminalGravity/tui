import {
  createCanvas,
  createTransition,
  fill,
  type Frame,
  matchesShortcut,
  runApp,
  text,
} from "../packages/tui/src/index.ts"
import { drawBraille } from "./shared/braille.ts"

// Slices of traffic a second, and how many ridges the landscape holds.
const RATE = 8
const RIDGES = 34
// When the slow requests first arrive, in seconds, for how long, and how often they come back.
const SPIKE_AT = 1.9
const SPIKE_FOR = 0.5
const SPIKE_EVERY = 9
// Where on the latency axis the slow requests pile up, 0 to 1.
const SPIKE_U = 0.8

const AMBER = [0xff, 0xb4, 0x54]

function hash(x: number, y: number) {
  let value = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

/** How much of a slice's traffic was slow, 0 to 1, by the slice's number. */
function slow(id: number) {
  const since = id / RATE + SPIKE_EVERY / 2 - SPIKE_AT
  const offset =
    (since - Math.floor(since / SPIKE_EVERY) * SPIKE_EVERY - SPIKE_EVERY / 2) / SPIKE_FOR
  return Math.exp(-offset * offset)
}

/** A slice's histogram at a point of the latency axis, 0 to 1 across: about 0 to 1 high. */
function histogram(id: number, u: number) {
  const center = 0.36 + 0.05 * Math.sin(id * 0.23) + 0.05 * (hash(id, 1) - 0.5)
  const spread = 0.085 + 0.03 * hash(id, 2)
  const offset = (u - center) / spread
  const body = (0.62 + 0.3 * hash(id, 3)) * Math.exp(-offset * offset)
  // A long tail to the right, and the texture of real traffic, only where there is traffic.
  const tail = u > center ? 0.2 * Math.exp(-(u - center) * 7) : 0
  const cover = Math.exp(-(((u - 0.47) / 0.3) ** 2))
  const noise =
    0.085 * Math.sin(u * 37 + hash(id, 4) * 6.3) +
    0.06 * Math.sin(u * 71 + hash(id, 5) * 6.3) +
    0.04 * Math.sin(u * 113 + hash(id, 6) * 6.3)
  const late = (u - SPIKE_U) / 0.045
  const spike = slow(id) * (0.9 + 0.2 * hash(id, 7)) * Math.exp(-late * late)
  return Math.max(0, body + tail + noise * cover * (0.5 + body)) + spike
}

const canvas = createCanvas("braille")
// The highest dot drawn so far in each column: what's behind it is hidden.
let horizon = new Float64Array(1)
// The colors of a ridge by how far back it is: white to grey, and amber to dim amber.
const SHADES = 14
const white: number[] = []
const amber: number[] = []
for (let step = 0; step < SHADES; step++) {
  const light = 1 - 0.8 * (step / (SHADES - 1)) ** 0.8
  const grey = Math.round(235 * light)
  white.push((grey << 16) | (grey << 8) | Math.min(255, grey + 8))
  amber.push(
    (Math.round((AMBER[0] ?? 0) * Math.min(1, light + 0.15)) << 16) |
      (Math.round((AMBER[1] ?? 0) * Math.min(1, light + 0.15)) << 8) |
      Math.round((AMBER[2] ?? 0) * Math.min(1, light + 0.15)),
  )
}

const p50 = createTransition(38, { duration: 220 })
const p99 = createTransition(182, { duration: 260 })
const rps = createTransition(12400, { duration: 220 })
let measured = -1

function commas(value: number) {
  const digits = String(Math.round(value))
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
  const time = frame.time / 1000
  const columns = frame.rect.columns
  const rows = frame.rect.rows
  frame.animate()

  // The numbers follow the newest slice, a few times a second.
  const newest = Math.floor(time * RATE)
  const tick = Math.floor(time * 5)
  if (tick !== measured) {
    measured = tick
    const hot = slow(newest)
    p50.to(36 + Math.round(hash(tick, 11) * 6) + hot * 9)
    p99.to(176 + Math.round(hash(tick, 12) * 18) + hot * 790)
    rps.to(12100 + Math.round(hash(tick, 13) * 700) - hot * 2600)
  }
  const hot = slow(newest)

  // The app paints its own background, so it looks the same in a light terminal theme.
  fill(frame.cells, frame.rect, frame.styles.style({ bg: "#0a0d12" }))
  const stage = { x: 0, y: 2, columns, rows: rows - 4 }
  canvas.resize(stage.columns, stage.rows)
  const width = canvas.width
  const height = canvas.height
  if (horizon.length !== width) {
    horizon = new Float64Array(width)
  }
  horizon.fill(height)

  // How far the newest slice has moved back since it arrived, 0 to 1.
  const phase = time * RATE - newest
  const front = height - 3
  const back = height * 0.17
  for (let ridge = 0; ridge <= RIDGES; ridge++) {
    const id = newest - ridge
    const depth = (ridge + phase) / RIDGES
    if (depth > 1) {
      break
    }
    // Farther ridges sit higher, closer together, narrower and lower.
    const far = (1 - 1 / (1 + 0.6 * depth)) / (1 - 1 / 1.6)
    const base = front - (front - back) * far
    const size = 1 / (1 + 0.7 * depth)
    const half = width * 0.485 * size
    const left = Math.ceil(width / 2 - half)
    const right = Math.floor(width / 2 + half)
    // A slice rises as it arrives, and sinks away at the back.
    const arrive = Math.min(1, (ridge + phase) / 1.2)
    const leave = Math.min(1, (1 - depth) * 9)
    const tall = height * 0.3 * size * arrive * arrive * (3 - 2 * arrive) * leave
    const shade = Math.min(SHADES - 1, Math.floor(depth * SHADES))
    const hotSlice = slow(id) > 0.12
    let last = -1
    for (let x = left; x <= right; x++) {
      const u = (x - left) / Math.max(1, right - left)
      const y = Math.round(base - histogram(id, u) * tall)
      const limit = horizon[x] ?? height
      const warm = hotSlice && Math.abs(u - SPIKE_U) < 0.1
      const color = (warm ? amber[shade] : white[shade]) ?? 0xffffff
      // The line runs from the last column's height to this one's, where nothing nearer hides it.
      const from = last < 0 ? y : Math.min(y, last + (y > last ? 1 : -1))
      const to = last < 0 ? y : Math.max(y, last + (y > last ? 1 : -1))
      for (let dot = from; dot <= to; dot++) {
        if (dot < limit && dot >= 0) {
          canvas.set(x, dot, color)
        }
      }
      if (y < limit) {
        horizon[x] = y
      }
      last = y
    }
  }
  const styles = frame.styles
  drawBraille(frame, stage, canvas, 0x0a0d12)

  const bright = styles.style({ fg: "#ffffff", bg: "#0a0d12", bold: true })
  const dim = styles.style({ fg: "#7d838c", bg: "#0a0d12" })
  const warm = styles.style({ fg: "#ffb454", bg: "#0a0d12", bold: true })
  // The numbers, spread across the top row.
  const third = Math.floor((columns - 2) / 3)
  text(frame, 1, 0, "p50", dim)
  text(frame, 5, 0, `${Math.round(p50.update(frame))} ms`, bright)
  text(frame, 1 + third, 0, "p99", hot > 0.2 ? warm : dim)
  text(frame, 5 + third, 0, `${Math.round(p99.update(frame))} ms`, hot > 0.2 ? warm : bright)
  const flow = `${commas(rps.update(frame))} req/s`
  text(frame, columns - flow.length - 1, 0, flow, bright)

  // The latency axis, under the nearest ridge.
  const axis = rows - 1
  const span = columns * 0.97
  const start = (columns - span) / 2
  const ticks: [number, string][] = [
    [0.02, "1ms"],
    [0.36, "40ms"],
    [0.62, "200ms"],
    [SPIKE_U, "1s"],
    [0.97, "5s"],
  ]
  for (const [u, name] of ticks) {
    const x = Math.round(start + u * span - name.length / 2)
    const lit = hot > 0.2 && u === SPIKE_U
    text(frame, Math.max(0, Math.min(columns - name.length, x)), axis, name, lit ? warm : dim)
  }
}

runApp({
  fps: 60,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
