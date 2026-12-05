import {
  drawShader,
  type Frame,
  matchesShortcut,
  rgb,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// Ink in water: a fluid solved on a grid of the screen's pixels, two to a cell, every frame.
// Velocity is carried along itself and made free of divergence, and three dyes ride on it.

const PRESSURE_PASSES = 14
const SWIRL = 0.16
const FADE = 0.9945
const DRAG = 0.9985
// Each jet's ink, as red, green and blue: magenta, blue, amber and aqua.
const INKS = [1, 0.08, 0.5, 0.1, 0.4, 1, 1, 0.5, 0.04, 0.04, 0.9, 0.75]

let width = 0
let height = 0
let u = new Float32Array(0)
let v = new Float32Array(0)
let u0 = new Float32Array(0)
let v0 = new Float32Array(0)
let red = new Float32Array(0)
let green = new Float32Array(0)
let blue = new Float32Array(0)
let red0 = new Float32Array(0)
let green0 = new Float32Array(0)
let blue0 = new Float32Array(0)
let pressure = new Float32Array(0)
let divergence = new Float32Array(0)
let curl = new Float32Array(0)
// The dye blurred, added back as a glow around what's bright.
let glowR = new Float32Array(0)
let glowG = new Float32Array(0)
let glowB = new Float32Array(0)
let blur = new Float32Array(0)

// The pointer, in pixels, and where it was a frame ago; -1 until it has moved over the fluid.
const pointer = { x: -1, y: -1, lastX: -1, lastY: -1, moved: false, top: 0 }
let clock = 0

function resize(columns: number, rows: number) {
  if (columns === width && rows === height) {
    return
  }
  width = columns
  height = rows
  const size = Math.max(1, width * height)
  u = new Float32Array(size)
  v = new Float32Array(size)
  u0 = new Float32Array(size)
  v0 = new Float32Array(size)
  red = new Float32Array(size)
  green = new Float32Array(size)
  blue = new Float32Array(size)
  red0 = new Float32Array(size)
  green0 = new Float32Array(size)
  blue0 = new Float32Array(size)
  pressure = new Float32Array(size)
  divergence = new Float32Array(size)
  curl = new Float32Array(size)
  glowR = new Float32Array(size)
  glowG = new Float32Array(size)
  glowB = new Float32Array(size)
  blur = new Float32Array(size)
}

function clear() {
  u.fill(0)
  v.fill(0)
  red.fill(0)
  green.fill(0)
  blue.fill(0)
}

/** Carries a field along the velocity: each pixel takes the value from where it came from. */
function advect(to: Float32Array, from: Float32Array, step: number, keep: number) {
  const maxX = width - 1.001
  const maxY = height - 1.001
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = x + y * width
      const fromX = Math.max(0, Math.min(maxX, x - step * (u0[at] ?? 0)))
      const fromY = Math.max(0, Math.min(maxY, y - step * (v0[at] ?? 0)))
      const left = fromX | 0
      const top = fromY | 0
      const fx = fromX - left
      const fy = fromY - top
      const corner = left + top * width
      const above = (from[corner] ?? 0) * (1 - fx) + (from[corner + 1] ?? 0) * fx
      const below = (from[corner + width] ?? 0) * (1 - fx) + (from[corner + width + 1] ?? 0) * fx
      to[at] = (above * (1 - fy) + below * fy) * keep
    }
  }
}

/** Spins up the eddies the grid smooths away, so the ink keeps curling. */
function swirl(step: number) {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = x + y * width
      curl[at] =
        0.5 * ((v[at + 1] ?? 0) - (v[at - 1] ?? 0) - (u[at + width] ?? 0) + (u[at - width] ?? 0))
    }
  }
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const at = x + y * width
      const across = Math.abs(curl[at + 1] ?? 0) - Math.abs(curl[at - 1] ?? 0)
      const down = Math.abs(curl[at + width] ?? 0) - Math.abs(curl[at - width] ?? 0)
      const length = Math.hypot(across, down) + 0.00001
      const spin = (curl[at] ?? 0) * SWIRL * step
      u[at] = (u[at] ?? 0) + (down / length) * spin
      v[at] = (v[at] ?? 0) - (across / length) * spin
    }
  }
}

/** Takes the divergence out of the velocity, so the fluid neither piles up nor thins. */
function project() {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = x + y * width
      divergence[at] =
        -0.5 * ((u[at + 1] ?? 0) - (u[at - 1] ?? 0) + (v[at + width] ?? 0) - (v[at - width] ?? 0))
    }
  }
  pressure.fill(0)
  for (let pass = 0; pass < PRESSURE_PASSES; pass++) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const at = x + y * width
        pressure[at] =
          ((divergence[at] ?? 0) +
            (pressure[at - 1] ?? 0) +
            (pressure[at + 1] ?? 0) +
            (pressure[at - width] ?? 0) +
            (pressure[at + width] ?? 0)) *
          0.25
      }
    }
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = x + y * width
      u[at] = ((u[at] ?? 0) - 0.5 * ((pressure[at + 1] ?? 0) - (pressure[at - 1] ?? 0))) * DRAG
      v[at] =
        ((v[at] ?? 0) - 0.5 * ((pressure[at + width] ?? 0) - (pressure[at - width] ?? 0))) * DRAG
    }
  }
}

/** A drop of dye and a push, soft at its edge. */
function splat(
  x: number,
  y: number,
  pushX: number,
  pushY: number,
  ink: number,
  amount: number,
  radius: number,
) {
  const dyeR = INKS[ink * 3] ?? 1
  const dyeG = INKS[ink * 3 + 1] ?? 1
  const dyeB = INKS[ink * 3 + 2] ?? 1
  const reach = Math.ceil(radius * 2.5)
  const fromX = Math.max(1, Math.floor(x - reach))
  const toX = Math.min(width - 2, Math.ceil(x + reach))
  const fromY = Math.max(1, Math.floor(y - reach))
  const toY = Math.min(height - 2, Math.ceil(y + reach))
  for (let row = fromY; row <= toY; row++) {
    for (let column = fromX; column <= toX; column++) {
      const fall = Math.exp(-((column - x) ** 2 + (row - y) ** 2) / (radius * radius))
      const at = column + row * width
      u[at] = (u[at] ?? 0) + pushX * fall
      v[at] = (v[at] ?? 0) + pushY * fall
      red[at] = (red[at] ?? 0) + dyeR * amount * fall
      green[at] = (green[at] ?? 0) + dyeG * amount * fall
      blue[at] = (blue[at] ?? 0) + dyeB * amount * fall
    }
  }
}

/** A field blurred across and then down, a few pixels wide. */
function soften(to: Float32Array, from: Float32Array) {
  for (let y = 0; y < height; y++) {
    for (let x = 2; x < width - 2; x++) {
      const at = x + y * width
      blur[at] =
        ((from[at - 2] ?? 0) +
          (from[at + 2] ?? 0) +
          2 * ((from[at - 1] ?? 0) + (from[at + 1] ?? 0)) +
          3 * (from[at] ?? 0)) /
        9
    }
  }
  const down = width * 2
  for (let y = 2; y < height - 2; y++) {
    for (let x = 0; x < width; x++) {
      const at = x + y * width
      to[at] =
        ((blur[at - down] ?? 0) +
          (blur[at + down] ?? 0) +
          2 * ((blur[at - width] ?? 0) + (blur[at + width] ?? 0)) +
          3 * (blur[at] ?? 0)) /
        9
    }
  }
}

function simulate(step: number) {
  const time = clock / 1000
  const scale = Math.min(width, height)
  // Jets that wander around the middle and aim past it, each a hue that drifts.
  for (let jet = 0; jet < 4; jet++) {
    const around = time * (0.21 + jet * 0.045) + jet * 1.571
    const x = width / 2 + Math.cos(around) * width * 0.34
    const y = height / 2 + Math.sin(around * 1.37 + jet) * height * 0.3
    const aim = Math.atan2(height / 2 - y, width / 2 - x) + Math.sin(time * 0.53 + jet * 2.1) * 1.1
    const force = scale * 0.026 * (0.7 + 0.3 * Math.sin(time * 1.7 + jet * 1.3))
    splat(
      x,
      y,
      Math.cos(aim) * force * step,
      Math.sin(aim) * force * step,
      jet,
      0.26 * step,
      scale * 0.022,
    )
  }
  if (pointer.moved && pointer.lastX >= 0) {
    const pushX = Math.max(-12, Math.min(12, pointer.x - pointer.lastX))
    const pushY = Math.max(-12, Math.min(12, pointer.y - pointer.lastY))
    splat(
      pointer.x,
      pointer.y,
      pushX * 0.55,
      pushY * 0.55,
      Math.floor(time / 2) % 4,
      1.2,
      scale * 0.04,
    )
  }
  pointer.lastX = pointer.x
  pointer.lastY = pointer.y
  pointer.moved = false

  swirl(step)
  u0.set(u)
  v0.set(v)
  advect(u, u0, step, 1)
  advect(v, v0, step, 1)
  project()
  u0.set(u)
  v0.set(v)
  red0.set(red)
  green0.set(green)
  blue0.set(blue)
  advect(red, red0, step, FADE)
  advect(green, green0, step, FADE)
  advect(blue, blue0, step, FADE)
  soften(glowR, red)
  soften(glowG, green)
  soften(glowB, blue)
}

function shade(x: number, y: number) {
  const at = x + y * width
  const r = (red[at] ?? 0) + (glowR[at] ?? 0) * 0.5
  const g = (green[at] ?? 0) + (glowG[at] ?? 0) * 0.5
  const b = (blue[at] ?? 0) + (glowB[at] ?? 0) * 0.5
  // Brightness is curved on its own, so thin ink falls to black and thick ink keeps its hue;
  // only the thickest burns toward white.
  const most = Math.max(r, g, b, 0.0001)
  const lit = 1 - Math.exp(-most * 2.6)
  const scale = lit ** 1.35 / most
  const hot = Math.max(0, most - 1.5) * 0.25
  return rgb(r * scale + hot, g * scale + hot, b * scale + hot)
}

function view(frame: Frame) {
  const [header, stage, footer] = split(frame.rect, "rows", [1, -1, 1])
  resize(stage.columns, stage.rows * 2)
  pointer.top = stage.y
  clock += Math.min(50, frame.delta)
  simulate(Math.max(0.5, Math.min(2, frame.delta / 16.7)))
  drawShader(frame, stage, (x, y) => shade(x, y))

  const muted = frame.styles.style(frame.theme.muted)
  text(frame, 1, header.y, "≋ fluid", { fg: "#ff5fd2", bold: true })
  text(frame, 10, header.y, `${width}×${height} pixels, solved every frame`, muted)
  const rate = `${frame.fps} fps`
  text(frame, header.columns - rate.length - 1, header.y, rate, muted)
  text(frame, 1, footer.y, "move the pointer to stir · space clears · q quits", muted)
}

runApp({
  fps: 60,
  mouse: true,
  view,
  keys: (key) => {
    if (key.mouse) {
      pointer.x = key.mouse.x + 0.5
      pointer.y = (key.mouse.y - pointer.top) * 2 + 1
      pointer.moved = true
      return true
    }
    if (matchesShortcut(key, "space")) {
      clear()
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
