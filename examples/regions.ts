import {
  createTransition,
  drawShader,
  type Frame,
  matchesShortcut,
  runApp,
  rgb,
  type Transition,
} from "../packages/tui/src/index.ts"
import { FONT, FONT_HEIGHT } from "./shared/font.ts"
import { LAND_ROWS } from "./shared/land.ts"

// The land, 360 by 180, one byte a degree.
const MAP_W = 360
const MAP_H = 180
const land = new Uint8Array(MAP_W * MAP_H)
for (let row = 0; row < MAP_H; row++) {
  const line = LAND_ROWS[row] ?? ""
  for (let index = 0; index < line.length; index++) {
    const digit = Number.parseInt(line[index] ?? "0", 16)
    for (let bit = 0; bit < 4; bit++) {
      land[row * MAP_W + index * 4 + bit] = (digit >> (3 - bit)) & 1
    }
  }
}

const RAD = Math.PI / 180
const TILT = 24 * RAD
const SIN_T = Math.sin(TILT)
const COS_T = Math.cos(TILT)
// Where the light comes from, as the viewer sees it.
const LX = -0.62
const LY = 0.38
const LZ = 0.685
// Halfway between the light and the viewer, for the sea's glint.
const HN = Math.hypot(LX, LY, LZ + 1)
const HX = LX / HN
const HY = LY / HN
const HZ = (LZ + 1) / HN

interface Region {
  name: string
  lat: number
  lon: number
  /** When its arc leaves the origin, in seconds; negative for the origin itself. */
  leaves: number
  ms: number
  /** When it went live, or -1. */
  live: number
  latency: Transition
  x: number
  y: number
  z: number
}

function region(name: string, lat: number, lon: number, leaves: number, ms: number): Region {
  return {
    name,
    lat,
    lon,
    leaves,
    ms,
    live: -1,
    latency: createTransition(0, { duration: 450 }),
    x: 0,
    y: 0,
    z: 0,
  }
}

const regions = [
  region("iad1", 38.9, -77.0, -1, 9),
  region("fra1", 50.1, 8.7, 0.25, 31),
  region("gru1", -23.5, -46.6, 0.6, 44),
  region("sfo1", 37.6, -122.4, 1.2, 18),
  region("hnd1", 35.5, 139.8, 2.0, 52),
  region("syd1", -33.9, 151.2, 2.7, 67),
]
const origin = regions[0] as Region

// The picture's size, and the globe's place in it, for the frame being drawn.
let width = 1
let height = 1
let centerX = 0
let centerY = 0
let radius = 1
// The longitude facing the viewer, in radians.
let facing = 0
// Light added over the globe: arcs, pulses and region dots.
let glow = new Float32Array(1)
// The labels, drawn in pixels so they stay large on a fine grid: each pixel's ink, 0 to 1, its
// color, and how far what's under it is dimmed.
let ink = new Float32Array(1)
let inkColor = new Int32Array(1)
let dimmed = new Float32Array(1)
// How much larger the picture is than the 90 pixels the glow's sizes were chosen at.
let scale = 1
// One sample's color.
let red = 0
let green = 0
let blue = 0

function hash(x: number, y: number) {
  let value = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

/** How much of a point is land, 0 to 1, smoothed between the map's degrees. */
function landAt(lon: number, lat: number) {
  const x = (lon / RAD + 180 + 3600) % 360
  const y = Math.max(0, Math.min(179.999, 90 - lat / RAD))
  const x0 = Math.floor(x - 0.5)
  const y0 = Math.floor(y - 0.5)
  const fx = x - 0.5 - x0
  const fy = y - 0.5 - y0
  const left = (x0 + 360) % 360
  const right = (x0 + 1) % 360
  const top = Math.max(0, y0)
  const bottom = Math.min(179, y0 + 1)
  const a = land[top * MAP_W + left] ?? 0
  const b = land[top * MAP_W + right] ?? 0
  const c = land[bottom * MAP_W + left] ?? 0
  const d = land[bottom * MAP_W + right] ?? 0
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
}

/** One sample of the picture, into `red`, `green` and `blue`. */
function sample(px: number, py: number) {
  const u = (px - centerX) / radius
  const v = (centerY - py) / radius
  const d2 = u * u + v * v
  if (d2 > 1) {
    // Space: the air's thin glow at the globe's edge, brighter on the lit side.
    const out = Math.sqrt(d2)
    const lit = 0.35 + 0.65 * Math.max(0, (u * LX + v * LY) / out + 0.3)
    const air = Math.exp(-(out - 1) * 22) * 0.55 * lit
    red = 0.16 * air
    green = 0.5 * air
    blue = 0.95 * air
    return
  }
  const z = Math.sqrt(1 - d2)
  const light = u * LX + v * LY + z * LZ
  // The point on the earth: tipped toward the viewer, then turned to the facing longitude.
  const wy = v * COS_T + z * SIN_T
  const wz = -v * SIN_T + z * COS_T
  const lon = Math.atan2(u, wz) + facing
  const lat = Math.asin(Math.max(-1, Math.min(1, wy)))
  const ground = landAt(lon, lat)
  const day = Math.max(0, Math.min(1, (light + 0.12) / 0.34))
  const sun = 0.1 + 0.95 * Math.max(0, light)
  const degrees = Math.abs(lat / RAD)
  // Land runs from green to dry, and to ice near the poles.
  const dry = 0.5 + 0.5 * Math.sin(lon * 3.1 + 1.3) * Math.sin(lat * 5.2)
  const ice = Math.max(0, Math.min(1, (degrees - 62) / 10))
  let landR = 0.14 + 0.3 * dry
  let landG = 0.33 + 0.06 * dry
  let landB = 0.15 + 0.04 * dry
  landR += (0.86 - landR) * ice
  landG += (0.9 - landG) * ice
  landB += (0.94 - landB) * ice
  const glint = Math.max(0, u * HX + v * HY + z * HZ) ** 160 * 0.22 * (1 - ground)
  const dayR = (0.015 + (landR - 0.015) * ground) * sun + glint
  const dayG = (0.11 + (landG - 0.11) * ground) * sun + glint
  const dayB = (0.26 + (landB - 0.26) * ground) * sun + glint
  // The night side: city lights on the land, away from the poles.
  const cx = Math.floor((lon / RAD) * 0.9)
  const cy = Math.floor((lat / RAD) * 0.9)
  const city = degrees < 58 && ground > 0.6 && hash(cx, cy) > 0.8 ? hash(cy, cx) * 0.7 + 0.2 : 0
  const nightR = 0.006 + 0.012 * ground + city * 1.0
  const nightG = 0.012 + 0.012 * ground + city * 0.66
  const nightB = 0.03 + 0.008 * ground + city * 0.26
  // The air, seen edge on.
  const rim = (1 - z) ** 3 * (0.12 + 0.6 * day)
  red = dayR * day + nightR * (1 - day) + 0.14 * rim
  green = dayG * day + nightG * (1 - day) + 0.45 * rim
  blue = dayB * day + nightB * (1 - day) + 0.9 * rim
}

function shade(x: number, y: number) {
  const at = y * width + x
  const edge = Math.abs(Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY) - radius)
  let r = 0
  let g = 0
  let b = 0
  if (edge < 1.5) {
    // Four samples a pixel smooth the globe's edge.
    sample(x + 0.25, y + 0.25)
    r += red
    g += green
    b += blue
    sample(x + 0.75, y + 0.25)
    r += red
    g += green
    b += blue
    sample(x + 0.25, y + 0.75)
    r += red
    g += green
    b += blue
    sample(x + 0.75, y + 0.75)
    r = (r + red) / 4
    g = (g + green) / 4
    b = (b + blue) / 4
  } else {
    sample(x + 0.5, y + 0.5)
    r = red
    g = green
    b = blue
  }
  // A few stars, where there's no globe.
  const far = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY) > radius * 1.1
  const star = far && hash(x, y) > 0.996 ? 0.1 + 0.4 * hash(y, x) : 0
  const lit = glow[at] ?? 0
  const core = Math.max(0, lit - 0.9)
  const under = 1 - (dimmed[at] ?? 0)
  r = (r + star + lit * 1.0 + core * 0.6) * under
  g = (g + star + lit * 0.6 + core * 0.7) * under
  b = (b + star + lit * 0.12 + core * 0.6) * under
  const cover = ink[at] ?? 0
  if (cover > 0) {
    const color = inkColor[at] ?? 0
    r += (((color >> 16) & 255) / 255 - r) * cover
    g += (((color >> 8) & 255) / 255 - g) * cover
    b += ((color & 255) / 255 - b) * cover
  }
  return rgb(r, g, b)
}

/** How wide a label is, in pixels. */
function measure(value: string) {
  let total = 0
  for (let index = 0; index < value.length; index++) {
    total += (FONT[value.charCodeAt(index) - 32] ?? "0").charCodeAt(0) - 48
  }
  return total
}

/** Writes a label in pixels, its top left at `x`, `y`; `backed` dims what's under it. */
function label(x: number, y: number, value: string, color: number, backed = false) {
  let left = Math.round(x)
  const top = Math.round(y)
  if (backed) {
    const right = left + measure(value) + 1
    for (let row = top - 1; row < top + FONT_HEIGHT; row++) {
      for (let column = left - 2; column < right; column++) {
        if (column >= 0 && row >= 0 && column < width && row < height) {
          dimmed[row * width + column] = 0.72
        }
      }
    }
  }
  for (let index = 0; index < value.length; index++) {
    const glyph = FONT[value.charCodeAt(index) - 32] ?? "0"
    const across = glyph.charCodeAt(0) - 48
    for (let row = 0; row < FONT_HEIGHT; row++) {
      for (let column = 0; column < across; column++) {
        const cover = glyph.charCodeAt(1 + row * across + column) - 48
        const px = left + column
        const py = top + row
        if (cover > 0 && px >= 0 && py >= 0 && px < width && py < height) {
          ink[py * width + px] = cover / 9
          inkColor[py * width + px] = color
        }
      }
    }
    left += across
  }
  return left
}

// A point of the scene as the viewer sees it: `sx`, `sy` in pixels, and whether it shows.
let sx = 0
let sy = 0
let shown = false
let depth = 0

/** Places a point given on the earth's own axes, at `lift` above the ground. */
function project(x: number, y: number, z: number, lift: number) {
  // Turned to the facing longitude, then tipped.
  const sin = Math.sin(facing)
  const cos = Math.cos(facing)
  const vx = (x * cos - z * sin) * (1 + lift)
  const tz = (x * sin + z * cos) * (1 + lift)
  const ty = y * (1 + lift)
  const vy = ty * COS_T - tz * SIN_T
  const vz = ty * SIN_T + tz * COS_T
  sx = centerX + vx * radius
  sy = centerY - vy * radius
  depth = vz
  // Only what's on the near side shows: nothing is drawn out past the globe's edge.
  shown = vz > 0.02 && vx * vx + vy * vy < 1
}

function splat(x: number, y: number, light: number, size: number) {
  const reach = size * scale
  // Dimmer toward the globe's edge, where the ground turns away.
  const amount = light * Math.max(0, Math.min(1, (depth - 0.12) * 2.6))
  const left = Math.max(0, Math.floor(x - reach))
  const right = Math.min(width - 1, Math.ceil(x + reach))
  const top = Math.max(0, Math.floor(y - reach))
  const bottom = Math.min(height - 1, Math.ceil(y + reach))
  for (let row = top; row <= bottom; row++) {
    for (let column = left; column <= right; column++) {
      const distance = Math.hypot(column + 0.5 - x, row + 0.5 - y)
      const share = Math.max(0, 1 - distance / reach)
      const at = row * width + column
      glow[at] = Math.min(2, (glow[at] ?? 0) + amount * share * share)
    }
  }
}

function place(item: Region) {
  const lat = item.lat * RAD
  const lon = item.lon * RAD
  item.x = Math.cos(lat) * Math.sin(lon)
  item.y = Math.sin(lat)
  item.z = Math.cos(lat) * Math.cos(lon)
}
regions.forEach(place)

/** A ring on the ground around a region, `spread` radians out. */
function pulse(item: Region, spread: number, amount: number) {
  // Two directions along the ground at the region.
  const n = Math.hypot(item.z, item.x)
  const ax = item.z / n
  const az = -item.x / n
  const bx = item.y * az
  const by = item.z * ax - item.x * az
  const bz = -item.y * ax
  const sin = Math.sin(spread)
  const cos = Math.cos(spread)
  for (let step = 0; step < 160; step++) {
    const angle = (step / 160) * Math.PI * 2
    const c = Math.cos(angle) * sin
    const s = Math.sin(angle) * sin
    project(
      item.x * cos + ax * c + bx * s,
      item.y * cos + by * s,
      item.z * cos + az * c + bz * s,
      0,
    )
    if (shown && depth > 0) {
      splat(sx, sy, amount / scale, 0.9)
    }
  }
}

function arc(item: Region, time: number) {
  const dot = Math.max(-1, Math.min(1, origin.x * item.x + origin.y * item.y + origin.z * item.z))
  const angle = Math.acos(dot)
  const took = 0.85 + 0.22 * angle
  const progress = (time - item.leaves) / took
  if (progress <= 0) {
    return
  }
  if (progress >= 1 && item.live < 0) {
    item.live = item.leaves + took
    item.latency.to(item.ms)
  }
  const end = Math.min(1, progress)
  const sine = Math.sin(angle)
  const steps = Math.ceil(angle * 70 * scale)
  for (let step = 0; step <= steps; step++) {
    const t = step / steps
    if (t > end) {
      break
    }
    const a = Math.sin((1 - t) * angle) / sine
    const b = Math.sin(t * angle) / sine
    const lift = Math.sin(Math.PI * t) * (0.025 + 0.04 * angle)
    project(origin.x * a + item.x * b, origin.y * a + item.y * b, origin.z * a + item.z * b, lift)
    if (!shown) {
      continue
    }
    // The line it leaves, and a bright head with a tail while it flies.
    const tail = progress < 1 ? Math.max(0, 1 - (end - t) / 0.3) : 0
    splat(sx, sy, (0.16 + tail * tail * 0.9) / scale, 1.1)
  }
  if (progress < 1) {
    const a = Math.sin((1 - end) * angle) / sine
    const b = Math.sin(end * angle) / sine
    const lift = Math.sin(Math.PI * end) * (0.025 + 0.04 * angle)
    project(origin.x * a + item.x * b, origin.y * a + item.y * b, origin.z * a + item.z * b, lift)
    if (shown) {
      splat(sx, sy, 1.6, 2.6)
    }
  }
}

const WHITE = 0xffffff
const DIM = 0x8a8f98
const AMBER = 0xffb454
const GREEN = 0x3ddc84

function view(frame: Frame) {
  const time = frame.time / 1000
  width = frame.rect.columns
  height = frame.rect.rows * 2
  if (glow.length !== width * height) {
    glow = new Float32Array(width * height)
    ink = new Float32Array(width * height)
    inkColor = new Int32Array(width * height)
    dimmed = new Float32Array(width * height)
  }
  glow.fill(0)
  ink.fill(0)
  dimmed.fill(0)
  scale = Math.min(width, height) / 90
  // The globe sits between two lines of labels above it and two below. In a small window it keeps
  // a third of the picture, under the labels.
  const band = FONT_HEIGHT * 2 + 4
  const least = Math.min(width, height)
  radius = Math.max(least * 0.3, (least - band * 2) / 2 - 2)
  centerX = width / 2
  centerY = height / 2
  facing = (-48 - 21 * time) * RAD

  for (const item of regions) {
    if (item !== origin) {
      arc(item, time)
    }
    const since = item === origin ? time + 0.4 : item.live < 0 ? -1 : time - item.live
    if (since >= 0) {
      // A strong ring as it lands, then a soft one that repeats.
      if (since < 1.1) {
        pulse(item, 0.03 + since * 0.3, (1 - since / 1.1) * 0.8)
      }
      const again = (since % 1.7) / 1.7
      pulse(item, 0.02 + again * 0.16, (1 - again) * 0.22)
    }
    project(item.x, item.y, item.z, 0)
    if (shown) {
      splat(sx, sy, since >= 0 ? 1.5 : 0.5, 1.5)
    }
  }

  // Each region's name beside its dot, while it faces the viewer.
  for (const item of regions) {
    project(item.x, item.y, item.z, 0)
    if (depth > 0.3) {
      const live = item === origin || item.live >= 0
      label(sx + 4 * scale, sy - FONT_HEIGHT / 2, item.name, live ? WHITE : DIM, true)
    }
  }

  const count = regions.filter((item) => item === origin || item.live >= 0).length
  const all = count === regions.length
  const after = label(3, 1, "tui-web", WHITE)
  label(after + 4, 1, "production", DIM)
  const tally = `${count}/${regions.length} live`
  label(width - measure(tally) - 3, 1, tally, all ? GREEN : WHITE)

  // The regions, three to a line under the globe.
  const column = Math.floor((width - 6) / 3)
  regions.forEach((item, index) => {
    const live = item === origin || item.live >= 0
    const x = 4 + (index % 3) * column
    const y = height - band + 2 + Math.floor(index / 3) * FONT_HEIGHT
    const flying = !live && time > item.leaves
    const blink = flying && Math.floor(time * 8) % 2 === 0
    const next = label(x, y, item.name, live ? GREEN : blink ? AMBER : 0x5a606a)
    if (live) {
      // Its latency in milliseconds, at the column's right.
      const ms = String(item === origin ? item.ms : Math.round(item.latency.update(frame)))
      label(Math.max(next + 3, x + column - 12 - measure(ms)), y, ms, DIM)
    }
  })

  drawShader(frame, frame.rect, shade)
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
