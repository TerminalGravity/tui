import { type Frame, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import { get, label, measure, mix, plot, present, resize, size } from "./shared/pixels.ts"

// Fireworks over San Francisco Bay: shells climb, burst and rain sparks under gravity, and the
// water below the shore shows it all again, rippled. A suspension bridge is on the left; a
// pyramid, a tall rounded tower, a column on a hill and a mast stand in the city. Everything is
// worked out from the clock, so a run is the same every time.
const SKY_TOP = 0x050a1c
const SKY_LOW = 0x0f1d44
const WATER = 0x060c1f
const TOWN = 0x02040c
const GOLD = 0xffc83a
const WHITE = 0xfff6e0
const RED = 0xff3324
const DIM = 0x7f8fb8
// The bridge's orange, as it is at night.
const BRIDGE = 0x9c3423

// Where the quay meets the water, as a share of the picture's height.
const SHORE = 0.72
const GRAVITY = 46
const DRAG = 1.5

interface Shell {
  /** When it bursts, in seconds; it's launched `climb` before. */
  at: number
  /** Where it bursts, as shares of the width and of the sky's height from the top. */
  x: number
  y: number
  color: number
  /** Its second color, for the sparks' tips. */
  tip: number
  /** How fast its sparks leave, in pixels a second, and how many there are. */
  speed: number
  count: number
  /** 0 a round burst, 1 a ring, 2 a willow that hangs and falls. */
  kind: number
}

const CLIMB = 0.85
const LIFE = 2.3
// One round of the show, repeated: the first three are already up at the first frame.
const ROUND = 7.2
const SHOW: Shell[] = [
  { at: -0.42, x: 0.3, y: 0.3, color: GOLD, tip: WHITE, speed: 62, count: 150, kind: 0 },
  { at: 0.02, x: 0.68, y: 0.4, color: RED, tip: GOLD, speed: 50, count: 110, kind: 1 },
  { at: 0.55, x: 0.5, y: 0.2, color: WHITE, tip: GOLD, speed: 70, count: 170, kind: 2 },
  { at: 1.15, x: 0.2, y: 0.42, color: RED, tip: WHITE, speed: 46, count: 100, kind: 0 },
  { at: 1.5, x: 0.8, y: 0.26, color: GOLD, tip: RED, speed: 60, count: 150, kind: 0 },
  { at: 2.15, x: 0.42, y: 0.36, color: GOLD, tip: WHITE, speed: 76, count: 190, kind: 2 },
  { at: 2.6, x: 0.64, y: 0.18, color: WHITE, tip: RED, speed: 52, count: 120, kind: 1 },
  { at: 3.05, x: 0.26, y: 0.22, color: RED, tip: GOLD, speed: 64, count: 160, kind: 0 },
  { at: 3.45, x: 0.76, y: 0.4, color: WHITE, tip: GOLD, speed: 48, count: 110, kind: 0 },
  { at: 3.95, x: 0.5, y: 0.28, color: GOLD, tip: RED, speed: 80, count: 200, kind: 2 },
  { at: 4.6, x: 0.16, y: 0.3, color: WHITE, tip: GOLD, speed: 54, count: 120, kind: 1 },
  { at: 5.0, x: 0.84, y: 0.34, color: RED, tip: WHITE, speed: 58, count: 140, kind: 0 },
  { at: 5.6, x: 0.36, y: 0.2, color: GOLD, tip: WHITE, speed: 66, count: 160, kind: 0 },
  { at: 6.2, x: 0.62, y: 0.3, color: RED, tip: GOLD, speed: 72, count: 180, kind: 2 },
  { at: 6.7, x: 0.46, y: 0.42, color: WHITE, tip: RED, speed: 50, count: 110, kind: 1 },
]

/** A number from 0 to 1 that's always the same for the same two numbers. */
function chance(a: number, b: number) {
  let value = (Math.imul(a + 1, 374761393) + Math.imul(b + 1, 668265263)) | 0
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

// The light in the sky this frame, added to the sky's own: a float a pixel and color.
let light = new Float32Array(3)
let lightWidth = 0

function glow(x: number, y: number, color: number, amount: number) {
  const px = Math.round(x)
  const py = Math.round(y)
  const { width, height } = size()
  if (px < 0 || py < 0 || px >= width || py >= height) {
    return
  }
  const at = (py * lightWidth + px) * 3
  light[at] = (light[at] ?? 0) + ((color >> 16) & 255) * amount
  light[at + 1] = (light[at + 1] ?? 0) + ((color >> 8) & 255) * amount
  light[at + 2] = (light[at + 2] ?? 0) + (color & 255) * amount
}

/** A spark: a bright point with a faint one each side. */
function spark(x: number, y: number, color: number, amount: number) {
  glow(x, y, color, amount)
  glow(x + 1, y, color, amount * 0.3)
  glow(x - 1, y, color, amount * 0.3)
  glow(x, y + 1, color, amount * 0.3)
  glow(x, y - 1, color, amount * 0.3)
}

/** How far a spark has gone after `time`, having left at speed 1 and slowed by the air. */
function reach(time: number) {
  return (1 - Math.exp(-DRAG * time)) / DRAG
}

// The city's ordinary buildings: each one's left edge as a share of the width past the bridge,
// its width and its height in pixels.
const TOWN_SHAPE: [number, number, number][] = []
for (let index = 0, x = 0; x < 110; index++) {
  const across = 4 + Math.floor(chance(index, 3) * 7)
  const tall = 5 + Math.floor(chance(index, 7) ** 2 * 20)
  TOWN_SHAPE.push([x, across, tall])
  x += across + (chance(index, 11) < 0.25 ? 1 : 0)
}

/** How high the land is at a column: a headland on the left, the city's hills on the right. */
function land(x: number, width: number) {
  const headland = Math.max(0, 1 - x / (width * 0.085)) ** 0.7 * 17
  const hill = Math.max(0, 1 - Math.abs(x - width * 0.5) / 9) ** 0.8 * 9
  const ridge = Math.max(0, 1 - Math.abs(x - width * 0.93) / 16) ** 0.9 * 15
  return Math.max(headland, hill, ridge, x > width * 0.455 ? 2 : 0)
}

function view(frame: Frame) {
  if (resize(frame) || lightWidth !== size().width) {
    lightWidth = size().width
    light = new Float32Array(size().width * size().height * 3)
  }
  const { width, height } = size()
  const now = frame.time / 1000
  const shore = Math.round(height * SHORE)
  light.fill(0)

  // How much the whole sky is lit by the bursts in the air.
  let lit = 0
  for (let round = -1; round <= 0; round++) {
    const base = Math.floor(now / ROUND) + round
    for (const [index, shell] of SHOW.entries()) {
      const burst = base * ROUND + shell.at
      const age = now - burst
      const cx = shell.x * width
      const cy = shell.y * shore
      if (age < -CLIMB || age > LIFE) {
        continue
      }
      if (age < 0) {
        // Climbing: a wobbling trail from the quay to where it'll burst, slowing as it gets there.
        const done = 1 + age / CLIMB
        for (let step = 0; step < 14; step++) {
          const part = Math.max(0, done - step * 0.012)
          const eased = 1 - (1 - part) ** 2.2
          const y = shore - 3 - (shore - 3 - cy) * eased
          const x = cx + Math.sin(part * 26 + index) * 0.9 * (1 - part)
          spark(x, y, step === 0 ? WHITE : GOLD, (1 - step / 14) * 0.75)
        }
        continue
      }
      const flash = Math.max(0, 1 - age / 0.22)
      if (flash > lit) {
        lit = flash
      }
      // The flash where it burst.
      if (flash > 0) {
        for (let dy = -5; dy <= 5; dy++) {
          for (let dx = -5; dx <= 5; dx++) {
            const near = Math.max(0, 1 - Math.hypot(dx, dy) / 5.5)
            glow(cx + dx, cy + dy, WHITE, near * near * flash * 1.6)
          }
        }
      }
      const fade =
        shell.kind === 2 ? 1 - (age / LIFE) ** 2 : Math.max(0, 1 - (age / (LIFE * 0.78)) ** 2)
      if (fade <= 0) {
        continue
      }
      for (let n = 0; n < shell.count; n++) {
        const angle = chance(n, index * 31 + 1) * Math.PI * 2
        // A round burst is a ball of sparks seen from the side; a ring is its edge alone.
        const out =
          shell.kind === 1
            ? 0.94 + chance(n, index + 90) * 0.08
            : Math.sqrt(chance(n, index * 17 + 5)) * 0.8 + 0.2
        const speed = shell.speed * 1.3 * out * (shell.kind === 2 ? 0.75 : 1)
        const vx = Math.cos(angle) * speed
        const vy = Math.sin(angle) * speed * (shell.kind === 1 ? 0.55 : 1)
        const twinkle = age > 0.9 ? 0.45 + 0.55 * Math.abs(Math.sin(now * 19 + n * 2.4)) : 1
        // The spark and the trail behind it: where it was a little earlier, fainter.
        const tail = shell.kind === 2 ? 16 : 7
        for (let step = 0; step < tail; step++) {
          const then = age - step * (shell.kind === 2 ? 0.035 : 0.022)
          if (then < 0) {
            break
          }
          const x = cx + vx * reach(then)
          const y =
            cy + vy * reach(then) + GRAVITY * (shell.kind === 2 ? 1.25 : 0.8) * then * then * 0.5
          if (y >= shore - 1) {
            continue
          }
          const strength = fade * twinkle * (1 - step / tail) ** 1.6
          const color = step === 0 && age < 1.1 ? shell.tip : shell.color
          if (step === 0) {
            spark(x, y, color, strength)
          } else {
            glow(x, y, color, strength * 0.6)
          }
        }
      }
    }
  }

  // The sky: darker at the top, and a little lit by a burst.
  for (let y = 0; y < shore; y++) {
    const sky = mix(mix(SKY_TOP, SKY_LOW, (y / shore) ** 1.6), 0x9fb4ff, lit * 0.1)
    for (let x = 0; x < width; x++) {
      // A few stars, small and steady.
      const star = chance(x, y * 7 + 2) < 0.0035 && y < shore * 0.6 ? 0.35 + chance(x, y) * 0.4 : 0
      plot(x, y, star > 0 ? mix(sky, 0xc8d4ff, star) : sky)
    }
  }
  // The light, added over the sky.
  for (let y = 0; y < shore; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * lightWidth + x) * 3
      const red = light[at] ?? 0
      const green = light[at + 1] ?? 0
      const blue = light[at + 2] ?? 0
      if (red + green + blue < 1) {
        continue
      }
      const under = get(x, y)
      // Past full, a color goes toward white.
      const over = Math.max(0, Math.max(red, green, blue) - 255) * 0.5
      const r = Math.min(255, ((under >> 16) & 255) + red + over)
      const g = Math.min(255, ((under >> 8) & 255) + green + over)
      const b = Math.min(255, (under & 255) + blue + over)
      plot(x, y, (r << 16) | (g << 8) | b)
    }
  }

  const dark = mix(TOWN, 0x9fb4ff, lit * 0.06)
  const orange = mix(BRIDGE, 0xffb08a, lit * 0.25)
  // The land: a headland, the shore and two hills, black against the sky.
  for (let x = 0; x < width; x++) {
    for (let y = shore - Math.round(land(x, width)); y < shore; y++) {
      plot(x, y, dark)
    }
  }
  // The city's buildings, with a few lit windows.
  const city = Math.round(width * 0.46)
  for (const [from, across, tall] of TOWN_SHAPE) {
    const left = city + from
    for (let y = shore - tall; y < shore; y++) {
      for (let x = left; x < left + across && x < width; x++) {
        const window = (x - left) % 2 === 1 && (shore - y) % 3 === 2 && chance(x, y) < 0.28
        plot(x, y, window ? 0xd9a441 : dark)
      }
    }
  }
  // The pyramid: a narrow triangle with two wings and a spire.
  const pyramid = Math.round(width * 0.615)
  for (let up = 0; up < 62; up++) {
    const half = up > 53 ? 0 : Math.round((1 - up / 54) * 8)
    for (let dx = -half; dx <= half; dx++) {
      const window = up % 4 === 2 && up < 44 && Math.abs(dx) < half && chance(dx + 40, up) < 0.4
      plot(pyramid + dx, shore - 1 - up, window ? 0xd9a441 : dark)
    }
  }
  for (let up = 30; up < 38; up++) {
    plot(pyramid - 5, shore - 1 - up, dark)
    plot(pyramid + 5, shore - 1 - up, dark)
  }
  // The tall tower: straight sides and a rounded crown, lit at the top.
  const tower = Math.round(width * 0.77)
  for (let up = 0; up < 68; up++) {
    const half = up < 58 ? 5 : Math.round(5 * Math.sqrt(Math.max(0, 1 - ((up - 58) / 10) ** 2)))
    for (let dx = -half; dx <= half; dx++) {
      const crown = up >= 59 && up < 66 && Math.abs(dx) < half
      const window = up % 3 === 1 && up < 56 && (dx + 5) % 2 === 1 && chance(dx + 80, up) < 0.3
      plot(
        tower + dx,
        shore - 1 - up,
        crown ? mix(dark, 0xbfd0ff, 0.35 + 0.15 * Math.sin(now * 1.3)) : window ? 0xd9a441 : dark,
      )
    }
  }
  // The column on its hill: short and fluted, floodlit.
  const column = Math.round(width * 0.5)
  for (let up = 0; up < 11; up++) {
    for (let dx = -1; dx <= 1; dx++) {
      plot(column + dx, shore - 10 - up, up > 8 && dx !== 0 ? dark : mix(dark, 0xf2e2b8, 0.55))
    }
  }
  // The mast on the far hill: three legs that pinch at the waist, red and white, with lights.
  const mast = Math.round(width * 0.93)
  const foot = shore - 15
  for (let up = 0; up < 30; up++) {
    const spread = up < 18 ? 1.5 + (1 - up / 18) * 3.5 : 1.5 + ((up - 18) / 12) * 2
    const paint = Math.floor(up / 5) % 2 === 0 ? 0x8a2a22 : 0x9a9aa6
    for (const leg of [-1, 0, 1]) {
      plot(Math.round(mast + leg * spread), foot - up, mix(paint, 0xffffff, lit * 0.15))
    }
    if (up === 8 || up === 18 || up === 24) {
      for (let dx = -Math.round(spread); dx <= Math.round(spread); dx++) {
        plot(mast + dx, foot - up, 0x8a2a22)
      }
    }
  }
  for (const leg of [-1, 0, 1]) {
    plot(Math.round(mast + leg * 3.5), foot - 30, RED, 0.5 + 0.5 * Math.sin(now * 3 + leg * 2))
  }

  // The bridge: two towers, the deck, the main cables and their hangers.
  const west = Math.round(width * 0.125)
  const east = Math.round(width * 0.335)
  const end = Math.round(width * 0.455)
  const deck = shore - 10
  const top = shore - 42
  for (let x = 0; x <= end; x++) {
    // The cable sags between the towers and runs down to the deck outside them.
    let cable = deck
    if (x >= west && x <= east) {
      const along = (x - west) / (east - west)
      cable = top + (deck - 3 - top) * (1 - (2 * along - 1) ** 2)
    } else if (x < west) {
      cable = top + (deck - top) * ((west - x) / west) ** 1.15
    } else {
      cable = top + (deck - top) * Math.min(1, (x - east) / (end - east - 2)) ** 1.15
    }
    plot(x, Math.round(cable), orange)
    if (x % 3 === 0) {
      for (let y = Math.round(cable) + 1; y < deck; y++) {
        plot(x, y, orange, 0.38)
      }
    }
    plot(x, deck, orange)
    plot(x, deck + 1, mix(orange, TOWN, 0.5))
    // The road's lights.
    if (x % 6 === 2) {
      plot(x, deck - 1, 0xffd9a0, 0.8)
    }
  }
  for (const at of [west, east]) {
    for (let y = top - 2; y < shore; y++) {
      // Two legs, joined by struts above the deck and solid below it.
      const strut = y >= deck || (y - top) % 8 < 2
      plot(at - 2, y, orange)
      plot(at + 2, y, orange)
      plot(at - 1, y, orange, strut ? 1 : 0.25)
      plot(at, y, orange, strut ? 1 : 0)
      plot(at + 1, y, orange, strut ? 1 : 0.25)
    }
    plot(at, top - 3, RED, 0.5 + 0.5 * Math.sin(now * 3 + at))
  }

  // The water: the sky above it turned over, pulled out sideways by ripples and dimmer.
  for (let y = shore; y < height; y++) {
    const depth = (y - shore) / (height - shore)
    const from = shore - 1 - (y - shore) * 1.55
    for (let x = 0; x < width; x++) {
      const ripple =
        Math.sin(y * 1.7 + now * 2.6 + Math.sin(x * 0.07 + now) * 2) * (1 + depth * 3.5)
      const sx = Math.max(0, Math.min(width - 1, Math.round(x + ripple)))
      const above = from >= 0 ? get(sx, Math.round(from)) : SKY_TOP
      const band = Math.sin(y * 2.9 - now * 1.3 + x * 0.05) > 0.55 ? 0.82 : 1
      plot(x, y, mix(WATER, above, (0.85 - depth * 0.35) * band))
    }
  }
  // The shore's edge.
  for (let x = 0; x < width; x++) {
    plot(x, shore, 0x1a2550)
  }

  // The night's name and the count of shells so far, small in the corners.
  let fired = 0
  for (const shell of SHOW) {
    fired += Math.floor((now - shell.at) / ROUND) + 1
  }
  const count = `${fired}`
  const place = measure("san francisco")
  const counted = width - measure(count) - 3
  label(3, 1, "san francisco", WHITE, 0.9)
  if (3 + place + 3 + measure("new year") + 3 <= counted) {
    label(3 + place + 3, 1, "new year", DIM, 0.9)
  }
  if (3 + place + 3 <= counted) {
    label(counted, 1, count, GOLD, 0.9)
  }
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
