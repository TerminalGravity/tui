import { type Frame, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import {
  box,
  clear,
  disc,
  FONT_HEIGHT,
  label,
  measure,
  mix,
  plot,
  present,
  resize,
  size,
} from "./shared/pixels.ts"

// A weather radar over a coast: a storm with an eye and spiral bands of rain comes ashore, the
// radar's beam goes round and brightens the rain it passes, lightning lights the whole map, and
// the wind's barbs turn about the eye as it moves.
const SEA = 0x0e151c
const LAND = 0x28313b
const HILL = 0x353f4a
const COAST = 0x6b7885
const WHITE = 0xffffff
const DIM = 0x8493a1
const BARB = 0xb7c4d0
const FLASH = 0xe4eeff
// Rain from light to heavy: blues, then yellow, orange, red and a hot core.
const RAMP = [0x1d4a9c, 0x2b78e0, 0x6cc0ff, 0xf5e14e, 0xff9c2c, 0xea382b, 0xfff0dc]
const STEPS = [0.13, 0.26, 0.4, 0.54, 0.67, 0.8, 0.93]

// The radar's turn, in seconds. Where the storm's eye starts, as shares of the picture, how it
// moves at first, in pixels a second, and how long it takes to come round to where it started.
const TURN = 2.6
const EYE_X = 0.35
const EYE_Y = 0.62
const DRIFT_X = 5.2
const DRIFT_Y = -3.4
const LOOP = 80
// When lightning strikes in each ten seconds, and where on the eye's wall, as an angle and a
// distance.
const STRIKES_EVERY = 10
const STRIKES: [number, number, number][] = [
  [0.55, 0.4, 13],
  [0.7, 0.5, 14],
  [1.75, 3.6, 12],
  [2.6, 5.4, 22],
  [2.72, 5.3, 21],
  [3.5, 1.9, 13],
  [4.6, 4.4, 15],
  [4.75, 4.5, 16],
  [5.7, 0.9, 20],
  [6.9, 2.8, 13],
  [7.05, 2.9, 14],
  [8.2, 5.9, 12],
  [9.4, 3.9, 18],
]

// The map: each pixel's ground color, and its angle and distance from the radar.
let ground = new Int32Array(1)
let bearing = new Float32Array(1)
let range = new Float32Array(1)
let stationX = 0
let stationY = 0
// Ragged noise the rain is broken up by: a square that repeats.
const RAG = 128
const rag = new Float32Array(RAG * RAG)

function hash(x: number, y: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth noise, 0 to 1; `wrap` makes it repeat every that many cells. */
function noise(x: number, y: number, wrap: number) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const at = (cx: number, cy: number) =>
    wrap > 0 ? hash(((cx % wrap) + wrap) % wrap, ((cy % wrap) + wrap) % wrap) : hash(cx, cy)
  const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx
  const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx
  return top + (bottom - top) * sy
}

for (let y = 0; y < RAG; y++) {
  for (let x = 0; x < RAG; x++) {
    rag[y * RAG + x] = noise(x / 8, y / 8, 16) * 0.6 + noise(x / 3.2, y / 3.2, 40) * 0.4
  }
}

/** How high the ground is at a pixel: above zero is land. */
function height(x: number, y: number) {
  const rough =
    noise(x / 34 + 3, y / 34 + 7, 0) * 0.6 +
    noise(x / 13 + 11, y / 13 + 5, 0) * 0.28 +
    noise(x / 5 + 2, y / 5 + 9, 0) * 0.12
  // The shore runs from the top, a little left of the middle, down to the right, with a bay.
  const shore = x - 84 - (y - 90) * 0.22 + Math.sin(y / 21) * 9
  return shore / 46 + (rough - 0.5) * 1.5
}

function survey() {
  const { width, height: tall } = size()
  ground = new Int32Array(width * tall)
  bearing = new Float32Array(width * tall)
  range = new Float32Array(width * tall)
  // The radar stands on the shore, right of the middle.
  stationX = Math.round(width * 0.6)
  stationY = Math.round(tall * 0.52)
  for (let y = 0; y < tall; y++) {
    for (let x = 0; x < width; x++) {
      const here = height(x, y)
      let color = SEA
      if (here > 0) {
        color = mix(LAND, HILL, Math.min(1, here * 1.4))
        if (
          height(x - 1, y) <= 0 ||
          height(x + 1, y) <= 0 ||
          height(x, y - 1) <= 0 ||
          height(x, y + 1) <= 0
        ) {
          color = COAST
        }
      } else {
        // The sea is a little lighter near the shore.
        color = mix(SEA, 0x16212b, Math.max(0, 1 + here * 4))
      }
      const dx = x + 0.5 - stationX
      const dy = y + 0.5 - stationY
      const far = Math.hypot(dx, dy)
      // The map's own lines: a grid, and rings every thirty pixels from the radar.
      const ring = Math.abs(((far + 15) % 30) - 15) < 0.55
      if ((x % 30 === 15 || y % 30 === 15) && color !== COAST) {
        color = mix(color, 0x44515e, 0.22)
      }
      if (ring && color !== COAST) {
        color = mix(color, 0x5b6976, 0.4)
      }
      ground[y * width + x] = color
      bearing[y * width + x] = Math.atan2(dy, dx)
      range[y * width + x] = far
    }
  }
}

/** A wind barb: a shaft pointing where the wind goes, with feathers at its tail. */
function barb(x: number, y: number, angle: number, feathers: number, cover: number) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  for (let step = -4; step <= 4; step += 0.5) {
    plot(x + cos * step, y + sin * step, BARB, cover)
  }
  // The head: two short strokes back from the tip.
  for (let step = 0; step <= 2.5; step += 0.5) {
    plot(
      x + cos * 4 - Math.cos(angle - 0.6) * step,
      y + sin * 4 - Math.sin(angle - 0.6) * step,
      BARB,
      cover,
    )
    plot(
      x + cos * 4 - Math.cos(angle + 0.6) * step,
      y + sin * 4 - Math.sin(angle + 0.6) * step,
      BARB,
      cover,
    )
  }
  for (let feather = 0; feather < feathers; feather++) {
    const at = -4 + feather * 2
    for (let step = 0; step <= 3; step += 0.5) {
      plot(
        x + cos * at - Math.cos(angle + 1.1) * step,
        y + sin * at - Math.sin(angle + 1.1) * step,
        BARB,
        cover,
      )
    }
  }
}

/** How far the eye is from where it started, across or down: it goes round a long loop. */
function drift(time: number, down: boolean) {
  const turn = (time / LOOP) * Math.PI * 2
  const along = (Math.sin(turn) * LOOP) / (Math.PI * 2)
  const aside = ((1 - Math.cos(turn)) * LOOP) / (Math.PI * 2) / 2
  return down ? DRIFT_Y * along + DRIFT_X * aside : DRIFT_X * along - DRIFT_Y * aside
}

function two(value: number) {
  return value < 10 ? `0${value}` : `${value}`
}

function view(frame: Frame) {
  if (resize(frame)) {
    survey()
  }
  const { width, height: tall } = size()
  const now = frame.time / 1000
  clear(SEA)

  const eyeX = width * EYE_X + drift(now, false)
  const eyeY = tall * EYE_Y + drift(now, true)
  // Which way the storm is going.
  const calm = Math.atan2(
    drift(now + 0.5, true) - drift(now, true),
    drift(now + 0.5, false) - drift(now, false),
  )
  const beam = ((now / TURN) * Math.PI * 2 + 2.2) % (Math.PI * 2)
  const spin = now * 0.75

  // How bright the sky is from lightning just now, and the strikes still showing.
  let flash = 0
  for (const [at] of STRIKES) {
    if (now >= at) {
      flash = Math.max(flash, Math.exp(-((now - at) % STRIKES_EVERY) * 13))
    }
  }

  const driftX = now * 9
  const driftY = now * 4
  let peak = 0
  for (let y = 0; y < tall; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x
      let color = ground[at] ?? SEA
      // The storm: an eye, a wall round it, and bands that wind outward and turn.
      const dx = x + 0.5 - eyeX
      const dy = y + 0.5 - eyeY
      const far = Math.hypot(dx, dy)
      let rain = 0
      if (far < 96) {
        const angle = Math.atan2(dy, dx)
        const wall = Math.exp(-(((far - 12) / 5.5) ** 2))
        const band = 0.5 + 0.5 * Math.cos(2 * (angle + spin) - Math.log(far + 4) * 5.2)
        const reach = Math.max(0, 1 - far / 92) ** 0.8 * Math.min(1, far / 9)
        const ragged =
          rag[(((y + driftY) | 0) & (RAG - 1)) * RAG + (((x + driftX) | 0) & (RAG - 1))] ?? 0.5
        rain = Math.max(wall * (0.7 + ragged * 0.34), band ** 1.5 * reach * (0.45 + ragged * 1.05))
        // The eye itself is clear.
        rain *= Math.min(1, Math.max(0, (far - 3.5) / 3.5))
      }
      // A second, smaller shower ahead of the storm, over the land.
      const ax = x - (width * 0.86 + now * 2)
      const ay = y - (tall * 0.24 - now * 1.5)
      const ahead = Math.exp(-(ax * ax + ay * ay) / 260)
      if (ahead > 0.05) {
        const ragged =
          rag[(((y * 2 + driftY) | 0) & (RAG - 1)) * RAG + (((x * 2 + driftX) | 0) & (RAG - 1))] ??
          0.5
        rain = Math.max(rain, ahead * (0.3 + ragged * 0.75))
      }
      // The radar sees no further than its last ring.
      const out = range[at] ?? 0
      const seen = Math.min(1, Math.max(0, (Math.min(width, tall) * 0.62 - out) / 6))
      rain *= seen
      // What the beam passed most lately is brightest.
      let since = (beam - (bearing[at] ?? 0)) / (Math.PI * 2)
      since -= Math.floor(since)
      if (rain > (STEPS[0] ?? 1)) {
        let step = 0
        while (step < STEPS.length - 1 && rain > (STEPS[step + 1] ?? 9)) {
          step++
        }
        const glow = 0.58 + 0.42 * (1 - since) ** 2.2
        color = mix(color, RAMP[step] ?? 0, (step === 0 ? 0.62 : 0.9) * glow + flash * 0.1)
        if (rain > peak) {
          peak = rain
        }
      }
      // The beam: a bright edge with a short tail behind it.
      if (seen > 0 && since < 0.05) {
        color = mix(color, 0xcfe6ff, (1 - since / 0.05) ** 2 * 0.34 * seen)
      }
      if (flash > 0.02) {
        color = mix(color, FLASH, flash * 0.3)
      }
      plot(x, y, color)
    }
  }

  // The wind, on a grid: round the eye and a little inward, bending as the eye moves.
  for (let gy = 26; gy < tall - 20; gy += 24) {
    for (let gx = 14; gx < width - 6; gx += 24) {
      const dx = gx - eyeX
      const dy = gy - eyeY
      const far = Math.hypot(dx, dy)
      if (far < 9) {
        continue
      }
      const sway = Math.sin(now * 2.4 + gx * 0.13 + gy * 0.07) * 0.14
      const round = Math.atan2(dy, dx) - Math.PI / 2 - 0.35
      const pull = Math.max(0, 1 - far / 150)
      // Far from the storm the wind blows the way the storm goes.
      const angle =
        Math.atan2(
          Math.sin(round) * pull + Math.sin(calm) * (1 - pull),
          Math.cos(round) * pull + Math.cos(calm) * (1 - pull),
        ) + sway
      const speed = far < 30 ? 3 : far < 62 ? 2 : 1
      barb(gx, gy, angle, speed, 0.55 + flash * 0.4)
    }
  }

  // The radar itself.
  disc(stationX, stationY, 2.6, 0x0b1117)
  disc(stationX, stationY, 1.6, WHITE)

  // Lightning: a jagged stroke where it struck, a ring spreading from it.
  for (const [at, angle, out] of STRIKES) {
    const age = now < at ? -1 : (now - at) % STRIKES_EVERY
    if (age < 0 || age > 0.5) {
      continue
    }
    const struck = now - age
    const whereX = width * EYE_X + drift(struck, false) + Math.cos(angle + struck * 0.75) * out
    const whereY = tall * EYE_Y + drift(struck, true) + Math.sin(angle + struck * 0.75) * out
    const lit = Math.exp(-age * 9)
    disc(whereX, whereY, 5, WHITE, lit * 0.55)
    let x = whereX - 3
    let y = whereY - 9
    for (let step = 0; step < 14; step++) {
      const kink = step === 4 || step === 5 ? 1.6 : step === 9 ? -1.4 : 0.35
      x += kink
      y += step === 4 || step === 9 ? 0 : 1.2
      plot(x, y, WHITE, Math.min(1, lit * 1.6))
      plot(x + 1, y, WHITE, Math.min(1, lit * 1.2))
    }
    const ring = 5 + age * 46
    for (let turn = 0; turn < 72; turn++) {
      const a = (turn / 72) * Math.PI * 2
      plot(
        whereX + Math.cos(a) * ring,
        whereY + Math.sin(a) * ring,
        WHITE,
        Math.max(0, 0.6 - age * 1.5),
      )
    }
  }

  // A header and a footer over the map: its name and the time, the heaviest rain and the scale.
  box(0, 0, width, FONT_HEIGHT + 3, 0x0a0f14, 0.78)
  const after = label(3, 1, "harbor", WHITE)
  label(after + 4, 1, "radar", DIM)
  const seconds = 7 + Math.floor(now)
  const minutes = 42 + Math.floor(seconds / 60)
  const hours = (21 + Math.floor(minutes / 60)) % 24
  const clock = `${two(hours)}:${two(minutes % 60)}:${two(seconds % 60)}`
  label(width - measure(clock) - 3, 1, clock, DIM)
  const base = tall - FONT_HEIGHT - 3
  box(0, base - 1, width, FONT_HEIGHT + 4, 0x0a0f14, 0.78)
  const rate = `${Math.round(38 + Math.min(1.3, peak) * 34 + Math.sin(now * 3) * 2)}`
  const end = label(3, base, rate, flash > 0.3 ? 0xfff0dc : 0xff9c2c)
  label(end + 3, base, "mm/h", DIM)
  // The scale: a block a step, light rain to heavy.
  const block = 9
  // The scale sits clear of the frame rate in the corner.
  const left = width - RAMP.length * block - 3 - measure("60 fps") - 6
  RAMP.forEach((color, index) => {
    box(left + index * block, base + 3, block - 1, 7, color)
  })
  present(frame)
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
