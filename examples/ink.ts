import { type Frame, fill, type Key, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import { FONT_HEIGHT, label, measure, plot, present, resize, size } from "./shared/pixels.ts"

// Ink on paper, stirred with the pointer: a fluid solved on a grid each frame (the velocity is
// carried along itself, then made to neither gather nor thin anywhere), and three inks carried
// by it at twice the detail, one value a pixel each. A drop of ink falls every few seconds.
const N = 90
const ROW = N + 2
const CELLS = ROW * ROW
const M = 180
const STEP = 1 / 60
// How much of an ink is left a step later: it dries slowly, and a fresh drop falls every few
// seconds, so the paper neither empties nor fills.
const KEEP = 0.999
const DROP_EVERY = 180

let u = new Float32Array(CELLS)
let v = new Float32Array(CELLS)
let u0 = new Float32Array(CELLS)
let v0 = new Float32Array(CELLS)
const pressure = new Float32Array(CELLS)
const spread = new Float32Array(CELLS)
const curl = new Float32Array(CELLS)
// How much of each ink is at a pixel: indigo, saffron, white.
let inks = [new Float32Array(M * M), new Float32Array(M * M), new Float32Array(M * M)]
let inksNext = [new Float32Array(M * M), new Float32Array(M * M), new Float32Array(M * M)]

const PAPER = [243, 234, 214]
// What a full depth of each dark ink lets through of red, green and blue.
const INDIGO = [0.1, 0.15, 0.44]
const SAFFRON = [0.97, 0.62, 0.06]
// An ink's depth as drawn, 0 to 255, by its depth in the fluid: thin ink hardly shows.
const EDGE = new Uint8Array(256)
// What each depth of indigo, then of saffron, lets through of red, green and blue.
const THROUGH = new Float32Array(256 * 6)
for (let index = 0; index < 256; index++) {
  const depth = index / 170
  const share = Math.max(0, Math.min(1, (depth - 0.24) / 0.45))
  EDGE[index] = Math.round(255 * share * share * (3 - 2 * share))
  for (let channel = 0; channel < 3; channel++) {
    THROUGH[channel * 256 + index] = Math.pow(INDIGO[channel] ?? 1, (index / 255) * 1.25)
    THROUGH[(channel + 3) * 256 + index] = Math.pow(SAFFRON[channel] ?? 1, (index / 255) * 1.25)
  }
}
const TEXT = 0x2a2f55
const FAINT = 0x9a917c

function edges(kind: number, field: Float32Array) {
  for (let i = 1; i <= N; i++) {
    field[i] = kind === 2 ? -(field[ROW + i] ?? 0) : (field[ROW + i] ?? 0)
    field[(N + 1) * ROW + i] = kind === 2 ? -(field[N * ROW + i] ?? 0) : (field[N * ROW + i] ?? 0)
    field[i * ROW] = kind === 1 ? -(field[i * ROW + 1] ?? 0) : (field[i * ROW + 1] ?? 0)
    field[i * ROW + N + 1] = kind === 1 ? -(field[i * ROW + N] ?? 0) : (field[i * ROW + N] ?? 0)
  }
}

/** Carries `from` along the velocity into `to`: each cell takes what was upstream of it. */
function carry(
  kind: number,
  to: Float32Array,
  from: Float32Array,
  byX: Float32Array,
  byY: Float32Array,
) {
  const scale = STEP * N
  for (let j = 1; j <= N; j++) {
    for (let i = 1; i <= N; i++) {
      const at = j * ROW + i
      let x = i - scale * (byX[at] ?? 0)
      let y = j - scale * (byY[at] ?? 0)
      x = x < 0.5 ? 0.5 : x > N + 0.5 ? N + 0.5 : x
      y = y < 0.5 ? 0.5 : y > N + 0.5 ? N + 0.5 : y
      const i0 = x | 0
      const j0 = y | 0
      const s = x - i0
      const t = y - j0
      const a = j0 * ROW + i0
      to[at] =
        (1 - s) * ((1 - t) * (from[a] ?? 0) + t * (from[a + ROW] ?? 0)) +
        s * ((1 - t) * (from[a + 1] ?? 0) + t * (from[a + ROW + 1] ?? 0))
    }
  }
  edges(kind, to)
}

/** Takes out of the velocity the part that gathers or thins the fluid. */
function project(x: Float32Array, y: Float32Array) {
  const h = 1 / N
  for (let j = 1; j <= N; j++) {
    for (let i = 1; i <= N; i++) {
      const at = j * ROW + i
      spread[at] =
        -0.5 * h * ((x[at + 1] ?? 0) - (x[at - 1] ?? 0) + (y[at + ROW] ?? 0) - (y[at - ROW] ?? 0))
      pressure[at] = 0
    }
  }
  edges(0, spread)
  edges(0, pressure)
  for (let pass = 0; pass < 10; pass++) {
    for (let j = 1; j <= N; j++) {
      for (let i = 1; i <= N; i++) {
        const at = j * ROW + i
        pressure[at] =
          ((spread[at] ?? 0) +
            (pressure[at - 1] ?? 0) +
            (pressure[at + 1] ?? 0) +
            (pressure[at - ROW] ?? 0) +
            (pressure[at + ROW] ?? 0)) /
          4
      }
    }
    edges(0, pressure)
  }
  for (let j = 1; j <= N; j++) {
    for (let i = 1; i <= N; i++) {
      const at = j * ROW + i
      x[at] = (x[at] ?? 0) - (0.5 * ((pressure[at + 1] ?? 0) - (pressure[at - 1] ?? 0))) / h
      y[at] = (y[at] ?? 0) - (0.5 * ((pressure[at + ROW] ?? 0) - (pressure[at - ROW] ?? 0))) / h
    }
  }
  edges(1, x)
  edges(2, y)
}

/** Pushes the fluid round where it already turns, so small curls last. */
function sharpen(amount: number) {
  for (let j = 1; j <= N; j++) {
    for (let i = 1; i <= N; i++) {
      const at = j * ROW + i
      curl[at] =
        0.5 * ((v[at + 1] ?? 0) - (v[at - 1] ?? 0) - (u[at + ROW] ?? 0) + (u[at - ROW] ?? 0))
    }
  }
  for (let j = 2; j < N; j++) {
    for (let i = 2; i < N; i++) {
      const at = j * ROW + i
      let dx = Math.abs(curl[at + 1] ?? 0) - Math.abs(curl[at - 1] ?? 0)
      let dy = Math.abs(curl[at + ROW] ?? 0) - Math.abs(curl[at - ROW] ?? 0)
      const length = Math.sqrt(dx * dx + dy * dy) + 1e-5
      dx /= length
      dy /= length
      const turn = curl[at] ?? 0
      u[at] = (u[at] ?? 0) + amount * dy * turn
      v[at] = (v[at] ?? 0) - amount * dx * turn
    }
  }
}

/** A push on the fluid round a point, in the inks' pixels; `white` leaves white ink there. */
function push(px: number, py: number, fx: number, fy: number, white: number) {
  const cx = px / 2 + 1
  const cy = py / 2 + 1
  const reach = 5
  for (let j = Math.max(1, (cy - reach * 2) | 0); j <= Math.min(N, (cy + reach * 2) | 0); j++) {
    for (let i = Math.max(1, (cx - reach * 2) | 0); i <= Math.min(N, (cx + reach * 2) | 0); i++) {
      const fall = Math.exp(-((i - cx) * (i - cx) + (j - cy) * (j - cy)) / (reach * reach))
      const at = j * ROW + i
      u[at] = (u[at] ?? 0) + fx * fall
      v[at] = (v[at] ?? 0) + fy * fall
    }
  }
  if (white > 0) {
    blot(2, px, py, 3.2, white)
  }
}

/** A round blot of an ink. */
function blot(ink: number, cx: number, cy: number, radius: number, depth: number) {
  const field = inks[ink] as Float32Array
  for (let y = Math.max(0, (cy - radius * 2) | 0); y < Math.min(M, cy + radius * 2); y++) {
    for (let x = Math.max(0, (cx - radius * 2) | 0); x < Math.min(M, cx + radius * 2); x++) {
      const fall = Math.exp(-((x - cx) * (x - cx) + (y - cy) * (y - cy)) / (radius * radius))
      const at = y * M + x
      field[at] = Math.min(1.6, (field[at] ?? 0) + depth * fall)
    }
  }
}

/** A whirl in the fluid round a point of the grid. */
function whirl(cx: number, cy: number, radius: number, strength: number) {
  for (let j = 1; j <= N; j++) {
    for (let i = 1; i <= N; i++) {
      const dx = i - cx
      const dy = j - cy
      const fall = Math.exp(-(dx * dx + dy * dy) / (radius * radius))
      const at = j * ROW + i
      u[at] = (u[at] ?? 0) - (strength * dy * fall) / radius
      v[at] = (v[at] ?? 0) + (strength * dx * fall) / radius
    }
  }
}

function step() {
  sharpen(0.035)
  ;[u, u0] = [u0, u]
  ;[v, v0] = [v0, v]
  carry(1, u, u0, u0, v0)
  carry(2, v, v0, u0, v0)
  project(u, v)
  // The inks, at twice the detail: the velocity between the grid's cells, then what was upstream.
  const scale = STEP * N * 2
  const from0 = inks[0] as Float32Array
  const from1 = inks[1] as Float32Array
  const from2 = inks[2] as Float32Array
  const to0 = inksNext[0] as Float32Array
  const to1 = inksNext[1] as Float32Array
  const to2 = inksNext[2] as Float32Array
  for (let y = 0; y < M; y++) {
    const gy = (y + 0.5) / 2 + 0.5
    const j0 = gy | 0
    const t = gy - j0
    for (let x = 0; x < M; x++) {
      const gx = (x + 0.5) / 2 + 0.5
      const i0 = gx | 0
      const s = gx - i0
      const a = j0 * ROW + i0
      const flowX =
        (1 - s) * ((1 - t) * (u[a] ?? 0) + t * (u[a + ROW] ?? 0)) +
        s * ((1 - t) * (u[a + 1] ?? 0) + t * (u[a + ROW + 1] ?? 0))
      const flowY =
        (1 - s) * ((1 - t) * (v[a] ?? 0) + t * (v[a + ROW] ?? 0)) +
        s * ((1 - t) * (v[a + 1] ?? 0) + t * (v[a + ROW + 1] ?? 0))
      let sx = x - scale * flowX
      let sy = y - scale * flowY
      sx = sx < 0 ? 0 : sx > M - 1.001 ? M - 1.001 : sx
      sy = sy < 0 ? 0 : sy > M - 1.001 ? M - 1.001 : sy
      const x0 = sx | 0
      const y0 = sy | 0
      const p = sx - x0
      const q = sy - y0
      const b = y0 * M + x0
      const w00 = KEEP * (1 - p) * (1 - q)
      const w01 = KEEP * (1 - p) * q
      const w10 = KEEP * p * (1 - q)
      const w11 = KEEP * p * q
      const at = y * M + x
      to0[at] =
        w00 * (from0[b] ?? 0) +
        w01 * (from0[b + M] ?? 0) +
        w10 * (from0[b + 1] ?? 0) +
        w11 * (from0[b + M + 1] ?? 0)
      to1[at] =
        w00 * (from1[b] ?? 0) +
        w01 * (from1[b + M] ?? 0) +
        w10 * (from1[b + 1] ?? 0) +
        w11 * (from1[b + M + 1] ?? 0)
      to2[at] =
        w00 * (from2[b] ?? 0) +
        w01 * (from2[b + M] ?? 0) +
        w10 * (from2[b + 1] ?? 0) +
        w11 * (from2[b + M + 1] ?? 0)
    }
  }
  ;[inks, inksNext] = [inksNext, inks]
}

let started = false
/** The paper at the start: blots of ink already turning. */
function start() {
  started = true
  blot(0, 58, 62, 19, 1.3)
  blot(0, 132, 128, 16, 1.3)
  blot(0, 150, 40, 9, 1.3)
  blot(1, 122, 58, 17, 1.3)
  blot(1, 54, 126, 16, 1.3)
  blot(1, 30, 30, 8, 1.3)
  blot(1, 150, 96, 12, 1.3)
  blot(1, 96, 150, 10, 1.3)
  blot(2, 92, 92, 10, 1.3)
  blot(2, 150, 150, 7, 1.2)
  blot(2, 96, 24, 6, 1.1)
  whirl(34, 34, 16, 0.55)
  whirl(60, 56, 15, -0.5)
  whirl(48, 20, 9, 0.4)
  whirl(22, 66, 10, -0.4)
  // A moment of it before the first frame, so the blots have begun to curl.
  for (let index = 0; index < 40; index++) {
    step()
  }
}

let seed = 7
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}

let steps = 0
let drops = 0
/** A drop of indigo or saffron somewhere on the paper, and a whirl by it. */
function drop() {
  const x = 24 + random() * (M - 48)
  const y = 24 + random() * (M - 48)
  blot(drops % 2, x, y, 9 + random() * 6, 1.3)
  const turn = random() < 0.5 ? -0.45 : 0.45
  whirl(x / 2 + 1 + (random() - 0.5) * 8, y / 2 + 1 + (random() - 0.5) * 8, 10 + random() * 6, turn)
  drops++
}

// The pointer, in the inks' pixels, where it was at the last push, and whether its button is down.
let pointerX = -1
let pointerY = -1
let lastX = -1
let lastY = -1
let held = false
let columns = 180
let rows = 90

function mouse(key: Key) {
  const at = key.mouse
  if (!at) {
    return false
  }
  const { width, height } = size()
  pointerX = ((at.x - Math.floor((columns - width) / 2) + 0.5) * M) / width
  pointerY = (((at.y - Math.floor((rows - height / 2) / 2)) * 2 + 1) * M) / height
  if (at.action === "press") {
    held = true
  } else if (at.action === "release") {
    held = false
  }
  return true
}

// Paper has a grain: a little lighter and darker from pixel to pixel.
function grain(x: number, y: number) {
  let n = (x * 374761393 + y * 668265263) | 0
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n >>> 24) & 255) / 255 - 0.5
}

function view(frame: Frame) {
  resize(frame)
  columns = frame.rect.columns
  rows = frame.rect.rows
  if (!started) {
    start()
  }
  // The pointer's move since the last frame, as pushes along it.
  if (pointerX >= 0 && lastX >= 0 && (pointerX !== lastX || pointerY !== lastY)) {
    const dx = pointerX - lastX
    const dy = pointerY - lastY
    const count = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / 3))
    const force = held ? 0.045 : 0.025
    for (let index = 1; index <= count; index++) {
      const share = index / count
      push(
        lastX + dx * share,
        lastY + dy * share,
        (dx * force) / count,
        (dy * force) / count,
        held ? 0.05 : 0,
      )
    }
  }
  if (pointerX >= 0) {
    lastX = pointerX
    lastY = pointerY
  }
  steps++
  if (steps % DROP_EVERY === 0) {
    drop()
  }
  step()

  const { width, height } = size()
  const indigo = inks[0] as Float32Array
  const saffron = inks[1] as Float32Array
  const white = inks[2] as Float32Array
  for (let y = 0; y < height; y++) {
    const sy = Math.min(M - 1, Math.floor((y * M) / height))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(M - 1, Math.floor((x * M) / width))
      const at = sy * M + sx
      // An ink reads as ink where it is deep and as paper where it is thin, with a short edge between.
      const blue = EDGE[Math.min(255, ((indigo[at] ?? 0) * 170) | 0)] ?? 0
      const gold = EDGE[Math.min(255, ((saffron[at] ?? 0) * 170) | 0)] ?? 0
      const pale = (EDGE[Math.min(255, ((white[at] ?? 0) * 170) | 0)] ?? 0) / 255
      const rough = 1 + grain(x, y) * 0.035
      // Dark inks take light away, each its own share of red, green and blue; white ink covers.
      // Where two inks meet, the deeper one shows.
      const deep = blue > gold ? blue : gold
      const warm = (gold * gold) / (blue * blue + gold * gold + 1)
      let red =
        (PAPER[0] ?? 0) *
        rough *
        ((THROUGH[deep] ?? 1) * (1 - warm) + (THROUGH[768 + deep] ?? 1) * warm)
      let green =
        (PAPER[1] ?? 0) *
        rough *
        ((THROUGH[256 + deep] ?? 1) * (1 - warm) + (THROUGH[1024 + deep] ?? 1) * warm)
      let azure =
        (PAPER[2] ?? 0) *
        rough *
        ((THROUGH[512 + deep] ?? 1) * (1 - warm) + (THROUGH[1280 + deep] ?? 1) * warm)
      red += (255 - red) * pale * 0.9
      green += (255 - green) * pale * 0.9
      azure += (252 - azure) * pale * 0.9
      plot(x, y, (Math.min(255, red) << 16) | (Math.min(255, green) << 8) | Math.min(255, azure))
    }
  }
  const base = height - FONT_HEIGHT - 3
  label(4, base, "ink", TEXT, 0.9)
  label(4 + measure("ink") + 5, base, "drag to stir", FAINT, 0.9)
  // A pane bigger than the picture keeps its colour to the edges.
  fill(frame.cells, frame.rect, frame.styles.style({ bg: "#f3ead6" }))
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
