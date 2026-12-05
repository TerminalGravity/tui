import { type Frame, type Key, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import { clear, disc, mix, plot, present, resize, size } from "./shared/pixels.ts"

// A koi pond seen from above: a shoal glides and turns under rippling water, and a click drops
// food that they rush. Sizes are in pixels, two to a cell down.
const WATER = 0x0b1140
const DEEP = 0x060a2b
const VERMILION = 0xf0452a
const WHITE = 0xf7f1e6
const INK = 0x1a1a24
const GOLD = 0xf2b33d
const FISH = 12

interface Koi {
  x: number
  y: number
  heading: number
  speed: number
  /** How far through its tail beat it is, in radians. */
  beat: number
  /** Its turn rate, eased, so the body bends into a turn. */
  turn: number
  long: number
  /** Its base color, its patches' color, and what places the patches. */
  base: number
  patch: number
  seed: number
  /** When it last ate, in seconds: it wanders for a moment after. */
  fed: number
}

interface Pellet {
  x: number
  y: number
  born: number
  eaten: boolean
}

interface Ring {
  x: number
  y: number
  born: number
  strong: number
}

let state = 12345
function random() {
  state = (state * 1664525 + 1013904223) >>> 0
  return state / 4294967296
}

// The stones on the floor: where each is in a pond 180 pixels each way, and its radius.
const STONES: [number, number, number][] = [
  [24, 150, 9],
  [150, 28, 12],
  [162, 140, 7],
  [40, 30, 6],
]

const fish: Koi[] = []
const pellets: Pellet[] = []
const rings: Ring[] = []
let now = 0
let last = -1
let wide = 180
let tall = 180
// Where the picture sits in a pane bigger than it, in cells.
let left = 0
let top = 0

/** How far from the pond's middle the shoal circles: less in a small pond. */
function orbit() {
  return Math.min(58, Math.min(wide, tall) * 0.32)
}

function start() {
  const looks: [number, number][] = [
    [WHITE, VERMILION],
    [WHITE, VERMILION],
    [VERMILION, WHITE],
    [WHITE, VERMILION],
    [WHITE, INK],
    [VERMILION, VERMILION],
    [WHITE, VERMILION],
    [GOLD, GOLD],
    [WHITE, VERMILION],
    [VERMILION, WHITE],
    [WHITE, VERMILION],
    [WHITE, VERMILION],
  ]
  for (let index = 0; index < FISH; index++) {
    // A loose shoal on the left, turning round the pond's middle.
    const angle = 1.9 + (index % 4) * 0.55 + random() * 0.25
    const reach = (34 + Math.floor(index / 4) * 16 + random() * 6) * (orbit() / 58)
    const look = looks[index] as [number, number]
    fish.push({
      x: wide / 2 + Math.cos(angle) * reach,
      y: tall / 2 + Math.sin(angle) * reach,
      heading: angle + Math.PI / 2,
      speed: 16,
      beat: random() * 6,
      turn: 0,
      long: 30 + random() * 12,
      base: look[0],
      patch: look[1],
      seed: random() * 100,
      fed: -10,
    })
  }
}

/** Smooth noise along a fish, for its patches: 0 to 1. */
function patches(seed: number, along: number, side: number) {
  const a = Math.sin(along * 0.42 + seed * 7.1) + Math.sin(along * 0.19 + side * 0.9 + seed * 3.3)
  return a * 0.5 + 0.35 * Math.sin(side * 1.3 + seed * 5 + along * 0.11)
}

function drop(x: number, y: number) {
  for (let index = 0; index < 7; index++) {
    const angle = random() * Math.PI * 2
    const reach = index === 0 ? 0 : 3 + random() * 9
    pellets.push({
      x: x + Math.cos(angle) * reach,
      y: y + Math.sin(angle) * reach,
      born: now + index * 0.03,
      eaten: false,
    })
  }
  rings.push({ x, y, born: now, strong: 1 })
  rings.push({ x, y, born: now + 0.22, strong: 0.6 })
}

function step(dt: number) {
  const food = pellets.filter((pellet) => !pellet.eaten && pellet.born <= now)
  for (const koi of fish) {
    let wantX = 0
    let wantY = 0
    let rush = 0
    // The nearest food, if there is any.
    let best: Pellet | null = null
    let near = 1e9
    for (const pellet of food) {
      const distance = Math.hypot(pellet.x - koi.x, pellet.y - koi.y)
      if (distance < near) {
        near = distance
        best = pellet
      }
    }
    if (best) {
      wantX += ((best.x - koi.x) / (near + 0.01)) * 2.2
      wantY += ((best.y - koi.y) / (near + 0.01)) * 2.2
      rush = 1
      if (near < 8) {
        best.eaten = true
        koi.fed = now
        rings.push({ x: best.x, y: best.y, born: now, strong: 0.45 })
      }
    } else {
      // Round the pond's middle, as a shoal.
      const dx = koi.x - wide / 2
      const dy = koi.y - tall / 2
      const reach = Math.hypot(dx, dy) + 0.01
      wantX += -dy / reach + (dx / reach) * (orbit() - reach) * 0.03
      wantY += dx / reach + (dy / reach) * (orbit() - reach) * 0.03
    }
    for (const other of fish) {
      if (other === koi) {
        continue
      }
      const dx = koi.x - other.x
      const dy = koi.y - other.y
      const distance = Math.hypot(dx, dy) + 0.01
      // Apart when close; with the others' heading otherwise.
      const room = rush ? 12 : 17
      if (distance < room) {
        const push = rush ? 0.07 : 0.22
        wantX += (dx / distance) * (room - distance) * push
        wantY += (dy / distance) * (room - distance) * push
      } else if (distance < 50 && !rush) {
        wantX += Math.cos(other.heading) * 0.06
        wantY += Math.sin(other.heading) * 0.06
      }
    }
    // Off the edges.
    const edge = 16
    if (koi.x < edge) {
      wantX += (edge - koi.x) * 0.2
    }
    if (koi.x > wide - edge) {
      wantX -= (koi.x - (wide - edge)) * 0.2
    }
    if (koi.y < edge) {
      wantY += (edge - koi.y) * 0.2
    }
    if (koi.y > tall - edge) {
      wantY -= (koi.y - (tall - edge)) * 0.2
    }

    const want = Math.atan2(wantY, wantX)
    let off = want - koi.heading
    while (off > Math.PI) {
      off -= Math.PI * 2
    }
    while (off < -Math.PI) {
      off += Math.PI * 2
    }
    const most = rush ? 6.5 : 1.5
    const turning = Math.max(-most, Math.min(most, off * (rush ? 6 : 3.5)))
    koi.turn += (turning - koi.turn) * Math.min(1, dt * 7)
    koi.heading += koi.turn * dt
    const pace = rush ? 78 + (koi.seed % 7) * 3 : now - koi.fed < 1 ? 26 : 15 + (koi.seed % 5)
    koi.speed += (pace - koi.speed) * Math.min(1, dt * (rush ? 5 : 1.6))
    koi.x += Math.cos(koi.heading) * koi.speed * dt
    koi.y += Math.sin(koi.heading) * koi.speed * dt
    koi.beat += dt * (3.5 + koi.speed * 0.2)
  }
}

/** A fish's half width at a share of the way down its body. */
function girth(share: number, long: number) {
  const head = Math.sqrt(Math.min(1, share / 0.16))
  const taper = share < 0.3 ? 1 : Math.max(0.12, 1 - ((share - 0.3) / 0.7) ** 1.25 * 0.9)
  return long * 0.115 * head * taper
}

function drawKoi(koi: Koi, shadow: boolean) {
  const steps = Math.ceil(koi.long * 2)
  // The spine, from the nose back: it bends into a turn, and a wave runs down it to the tail.
  let x = koi.x
  let y = koi.y
  let angle = koi.heading + Math.PI
  const lift = shadow ? 5 : 0
  const cover = shadow ? 0.32 : 1
  let finDone = false
  for (let index = 0; index <= steps; index++) {
    const share = index / steps
    const wave = Math.sin(koi.beat - share * 5.2) * 0.9 * share ** 1.4
    const bend = -koi.turn * 0.16 * share
    const local = angle + wave * 0.55 + bend
    const nx = -Math.sin(local)
    const ny = Math.cos(local)
    const half = girth(share, koi.long)
    if (!shadow && !finDone && share >= 0.24) {
      // The pectoral fins, spread to each side.
      finDone = true
      for (const side of [-1, 1]) {
        const spread = 0.7 + 0.25 * Math.sin(koi.beat * 0.5 + side)
        for (let reach = 0; reach < koi.long * 0.2; reach += 0.5) {
          const fx = x + nx * side * (half + reach * spread) + Math.cos(local) * reach * 0.75
          const fy = y + ny * side * (half + reach * spread) + Math.sin(local) * reach * 0.75
          disc(fx, fy, 1.5 - reach / (koi.long * 0.2), mix(koi.base, 0xffffff, 0.35), 0.4)
        }
      }
    }
    for (let side = -half; side <= half; side += 0.5) {
      const px = x + nx * side + lift
      const py = y + ny * side + lift
      if (shadow) {
        plot(px, py, 0x02030f, cover * 0.5)
        continue
      }
      const edge = 1 - Math.abs(side) / (half + 0.01)
      let color = patches(koi.seed, share * koi.long, side) > 0.42 ? koi.patch : koi.base
      // Rounder in the middle than at its sides, and darker toward the tail's root.
      color = mix(color, 0x1b1030, (1 - Math.min(1, edge * 2.2)) * 0.5)
      color = mix(color, 0xffffff, Math.max(0, edge - 0.6) * 0.3)
      plot(px, py, color, Math.min(1, 0.55 + edge * 2))
    }
    if (!shadow && Math.abs(share - 0.07) < 0.5 / steps) {
      // The eyes.
      plot(x + nx * half * 0.8, y + ny * half * 0.8, INK)
      plot(x - nx * half * 0.8, y - ny * half * 0.8, INK)
    }
    x += Math.cos(local) * 0.5
    y += Math.sin(local) * 0.5
    if (index === steps) {
      // The tail fin: a fan that follows the last of the wave.
      const fan = koi.long * 0.3
      for (let reach = 0; reach < fan; reach += 0.5) {
        const spread = (reach / fan) * koi.long * 0.16
        for (let side = -spread; side <= spread; side += 0.5) {
          const sway = Math.sin(koi.beat - 5.6) * reach * 0.35
          const fx = x + Math.cos(local) * reach + nx * (side + sway) + lift
          const fy = y + Math.sin(local) * reach + ny * (side + sway) + lift
          const fork = Math.abs(side) / (spread + 0.5)
          if (reach > fan * 0.6 && fork < (reach / fan - 0.6) * 1.6) {
            continue
          }
          plot(fx, fy, shadow ? 0x02030f : mix(koi.base, 0xffffff, 0.45), shadow ? 0.14 : 0.5)
        }
      }
    }
  }
}

function view(frame: Frame) {
  resize(frame)
  const dims = size()
  wide = dims.width
  tall = dims.height
  left = Math.floor((frame.rect.columns - wide) / 2)
  top = Math.floor((frame.rect.rows - tall / 2) / 2)
  now = frame.time / 1000
  if (fish.length === 0) {
    start()
  }
  const dt = last < 0 ? 0 : Math.min(0.05, now - last)
  last = now
  if (dt > 0) {
    step(dt)
  }

  // The pond: deeper at its edges, with slow bands of light on its floor.
  clear(WATER)
  for (let y = 0; y < tall; y++) {
    for (let x = 0; x < wide; x++) {
      const out = Math.hypot(x - wide / 2, y - tall / 2) / (wide * 0.72)
      const light =
        Math.sin(x * 0.11 + Math.sin(y * 0.07 + now * 0.5) * 2.2 + now * 0.35) +
        Math.sin(y * 0.13 - Math.sin(x * 0.06 - now * 0.4) * 2.4 - now * 0.3)
      let color = mix(WATER, DEEP, Math.min(1, out * out * 1.5))
      if (light > 1.25) {
        color = mix(color, 0x3a56c8, (light - 1.25) * 0.5)
      }
      plot(x, y, color)
    }
  }
  // A few stones on the floor.
  for (const [sx, sy, sr] of STONES) {
    disc((sx * wide) / 180, (sy * tall) / 180, sr, 0x141a52, 0.8)
    disc((sx * wide) / 180 - 1.5, (sy * tall) / 180 - 1.5, sr * 0.6, 0x1b2466, 0.6)
  }

  for (const koi of fish) {
    drawKoi(koi, true)
  }
  for (const pellet of pellets) {
    if (!pellet.eaten && pellet.born <= now) {
      disc(pellet.x, pellet.y, 1.1, 0xe8c27a)
    }
  }
  // Those lower in the picture last, so the shoal overlaps the same way from frame to frame.
  for (const koi of fish) {
    drawKoi(koi, false)
  }

  // The surface: rings from what's dropped and eaten, and a glint that drifts across.
  for (const ring of rings) {
    const age = now - ring.born
    if (age < 0 || age > 1.6) {
      continue
    }
    const radius = 3 + age * 46
    const fade = (1 - age / 1.6) ** 1.5 * ring.strong
    const count = Math.ceil(radius * 7)
    for (let index = 0; index < count; index++) {
      const angle = (index / count) * Math.PI * 2
      plot(
        ring.x + Math.cos(angle) * radius,
        ring.y + Math.sin(angle) * radius,
        0xcfe0ff,
        fade * 0.75,
      )
      plot(
        ring.x + Math.cos(angle) * (radius - 1.4),
        ring.y + Math.sin(angle) * (radius - 1.4),
        0x02030f,
        fade * 0.3,
      )
    }
  }
  present(frame)
}

runApp({
  fps: 60,
  mouse: true,
  view,
  keys: (key: Key) => {
    if (key.name === "mouse") {
      if (key.mouse?.action === "press") {
        // A cell is one pixel wide and two high.
        drop(key.mouse.x - left + 0.5, (key.mouse.y - top) * 2 + 1)
      }
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
