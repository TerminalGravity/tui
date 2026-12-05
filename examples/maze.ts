import {
  createCanvas,
  drawCanvas,
  drawShader,
  type Frame,
  matchesShortcut,
  rgb,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// A walk through a vault of standing lights, in first person: a ray for every column finds the
// wall, and a shader colors every pixel of it, the floor that mirrors it, and the ceiling.

// `#` is a wall, and a digit a monolith that glows in that color.
const MAP = [
  "####################",
  "#..................#",
  "#..................#",
  "#...#....2....#....#",
  "#..................#",
  "#..................#",
  "#......#....#......#",
  "#.0..............1.#",
  "#......#....#......#",
  "#..................#",
  "#...#....0....#....#",
  "#..................#",
  "#..................#",
  "####################",
]
const ACROSS = 20
const DOWN = 14
// The corners of the walk it takes by itself, as cells, around and back to the first.
const ROUTE = [2, 2, 16, 2, 16, 5, 10, 5, 10, 9, 16, 9, 16, 11, 2, 11, 2, 9, 6, 9, 6, 5, 2, 5]
// Amber, teal and rose: the monoliths' colors, the lights along the walls, and the orbs.
const HUES = [1, 0.62, 0.24, 0.2, 0.92, 0.82, 1, 0.3, 0.62]
// Orbs that float where nobody walks: across, down, and a color.
const ORBS = [14.5, 7.5, 2, 5.5, 10.5, 1, 13.5, 3.5, 0, 6.5, 3.5, 2]
const ORB_COUNT = ORBS.length / 3

const PLANE = 1
const REACH = 4.6
const FOG = 0.1

// 0 for open floor, 1 for a wall, and 2 and up for a monolith of the color two less.
const grid = new Uint8Array(ACROSS * DOWN)
// Every light: across, down, and a color.
const lights: number[] = []
MAP.forEach((line, row) => {
  for (let column = 0; column < ACROSS; column++) {
    const mark = line[column] ?? "#"
    if (mark === "#") {
      grid[row * ACROSS + column] = 1
    } else if (mark !== ".") {
      grid[row * ACROSS + column] = 2 + Number(mark)
      lights.push(column + 0.5, row + 0.5, Number(mark))
    }
  }
})
for (let orb = 0; orb < ORB_COUNT; orb++) {
  lights.push(ORBS[orb * 3] ?? 0, ORBS[orb * 3 + 1] ?? 0, ORBS[orb * 3 + 2] ?? 0)
}
const LIGHT_COUNT = lights.length / 3

// How far along the route each corner is, and the whole way around.
const reach: number[] = [0]
const CORNERS = ROUTE.length / 2
for (let corner = 0; corner < CORNERS; corner++) {
  const next = (corner + 1) % CORNERS
  const length =
    Math.abs((ROUTE[next * 2] ?? 0) - (ROUTE[corner * 2] ?? 0)) +
    Math.abs((ROUTE[next * 2 + 1] ?? 0) - (ROUTE[corner * 2 + 1] ?? 0))
  reach.push((reach[corner] ?? 0) + length)
}
const LAP = reach[CORNERS] ?? 1

const camera = { x: 2.5, y: 2.5, angle: 0, along: 0, idle: 99999, moved: false }
const spot = { x: 0, y: 0 }
// What the frame being drawn sees with: its size in pixels, and the camera's lens.
let width = 0
let height = 0
let horizon = 0
let focal = 1
let now = 0
// What each column's ray found: how far, what, where across the wall, and the wall's light.
let depth = new Float64Array(0)
let top = new Float64Array(0)
let bottom = new Float64Array(0)
let across = new Float64Array(0)
let rayX = new Float64Array(0)
let rayY = new Float64Array(0)
let lightR = new Float64Array(0)
let lightG = new Float64Array(0)
let lightB = new Float64Array(0)
let kind = new Uint8Array(0)
let zone = new Uint8Array(0)
let block = new Uint16Array(0)
// Each orb on the screen: where, how big, and how far.
const orbX = new Float64Array(ORB_COUNT)
const orbY = new Float64Array(ORB_COUNT)
const orbSize = new Float64Array(ORB_COUNT)
const orbDepth = new Float64Array(ORB_COUNT)
// The color a helper leaves for the pixel being drawn.
let red = 0
let green = 0
let blue = 0

const map = createCanvas("blocks")

function wallAt(x: number, y: number) {
  if (x < 0 || y < 0 || x >= ACROSS || y >= DOWN) {
    return 1
  }
  return grid[Math.floor(y) * ACROSS + Math.floor(x)] ?? 1
}

function noise(seed: number) {
  const value = Math.sin(seed * 127.1) * 43758.5453
  return value - Math.floor(value)
}

/** Where the walk is, a distance along the route. */
function place(distance: number) {
  const along = ((distance % LAP) + LAP) % LAP
  let corner = 0
  while (corner < CORNERS - 1 && (reach[corner + 1] ?? 0) <= along) {
    corner++
  }
  const next = (corner + 1) % CORNERS
  const from = reach[corner] ?? 0
  const share = (along - from) / Math.max(0.001, (reach[corner + 1] ?? 0) - from)
  const x = ROUTE[corner * 2] ?? 0
  const y = ROUTE[corner * 2 + 1] ?? 0
  spot.x = x + ((ROUTE[next * 2] ?? 0) - x) * share + 0.5
  spot.y = y + ((ROUTE[next * 2 + 1] ?? 0) - y) * share + 0.5
}

/** The light that reaches a point, facing `nx, ny`, or any way when both are 0. */
function illuminate(x: number, y: number, lift: number, nx: number, ny: number) {
  red = 0.2
  green = 0.22
  blue = 0.34
  for (let light = 0; light < LIGHT_COUNT; light++) {
    const dx = (lights[light * 3] ?? 0) - x
    const dy = (lights[light * 3 + 1] ?? 0) - y
    const square = dx * dx + dy * dy + lift
    if (square >= REACH * REACH) {
      continue
    }
    const fade = 1 - square / (REACH * REACH)
    let power = fade * fade * (1.05 + 0.15 * Math.sin(now * 1.7 + light * 2.4))
    if (nx !== 0 || ny !== 0) {
      power *= 0.25 + 0.75 * Math.max(0, (nx * dx + ny * dy) / Math.sqrt(square + 0.02))
    }
    const hue = (lights[light * 3 + 2] ?? 0) * 3
    // On a surface, a light is paler than it looks itself.
    red += (0.3 + 0.7 * (HUES[hue] ?? 0)) * power
    green += (0.3 + 0.7 * (HUES[hue + 1] ?? 0)) * power
    blue += (0.3 + 0.7 * (HUES[hue + 2] ?? 0)) * power
  }
}

/** A ray for each column: the wall it meets, and the light on it. */
function cast() {
  const dirX = Math.cos(camera.angle)
  const dirY = Math.sin(camera.angle)
  const planeX = -dirY * PLANE
  const planeY = dirX * PLANE
  for (let column = 0; column < width; column++) {
    const lens = (2 * (column + 0.5)) / width - 1
    const rx = dirX + planeX * lens
    const ry = dirY + planeY * lens
    let cellX = Math.floor(camera.x)
    let cellY = Math.floor(camera.y)
    const stepX = rx < 0 ? -1 : 1
    const stepY = ry < 0 ? -1 : 1
    const deltaX = Math.abs(1 / (rx === 0 ? 0.00001 : rx))
    const deltaY = Math.abs(1 / (ry === 0 ? 0.00001 : ry))
    let sideX = (rx < 0 ? camera.x - cellX : cellX + 1 - camera.x) * deltaX
    let sideY = (ry < 0 ? camera.y - cellY : cellY + 1 - camera.y) * deltaY
    let found = 0
    let side = 0
    for (let step = 0; step < 64 && found === 0; step++) {
      if (sideX < sideY) {
        sideX += deltaX
        cellX += stepX
        side = 0
      } else {
        sideY += deltaY
        cellY += stepY
        side = 1
      }
      found = wallAt(cellX, cellY)
    }
    const far = Math.max(0.05, side === 0 ? sideX - deltaX : sideY - deltaY)
    const hitX = camera.x + rx * far
    const hitY = camera.y + ry * far
    const half = (0.5 * focal) / far
    depth[column] = far
    top[column] = horizon - half
    bottom[column] = horizon + half
    across[column] = side === 0 ? hitY - Math.floor(hitY) : hitX - Math.floor(hitX)
    rayX[column] = rx
    rayY[column] = ry
    kind[column] = found
    zone[column] = ((cellX >> 2) + (cellY >> 2) * 2 + 1) % 3
    block[column] = cellY * ACROSS + cellX
    illuminate(hitX, hitY, 0, side === 0 ? -stepX : 0, side === 1 ? -stepY : 0)
    lightR[column] = red
    lightG[column] = green
    lightB[column] = blue
  }
  // Each orb, from the world to the screen.
  const scale = 1 / (planeX * dirY - dirX * planeY)
  for (let orb = 0; orb < ORB_COUNT; orb++) {
    const dx = (ORBS[orb * 3] ?? 0) - camera.x
    const dy = (ORBS[orb * 3 + 1] ?? 0) - camera.y
    const far = scale * (-planeY * dx + planeX * dy)
    const side = scale * (dirY * dx - dirX * dy)
    orbDepth[orb] = far
    if (far > 0.15) {
      orbX[orb] = (width / 2) * (1 + side / far)
      orbY[orb] = horizon + (Math.sin(now * 1.3 + orb * 2) * 0.06 * focal) / far
      orbSize[orb] = (0.15 * focal) / far
    }
  }
}

/** The color of a column's wall, `v` of the way down it. */
function wall(column: number, v: number) {
  const u = across[column] ?? 0
  const what = kind[column] ?? 1
  if (what >= 2) {
    // A monolith: threads of light that run down it, each at its own pace.
    const hue = (what - 2) * 3
    const thread = Math.floor(u * 9)
    const pace = noise(thread + what * 17)
    const run = v * (1.2 + pace) + pace * 9 - now * (0.25 + pace * 0.5)
    const pulse = run - Math.floor(run)
    const edge = Math.abs(u * 9 - thread - 0.5)
    const glow = (0.22 + 1.5 * pulse * pulse * pulse) * (edge < 0.32 ? 1 : 0.3)
    red = (HUES[hue] ?? 0) * glow + 0.05
    green = (HUES[hue + 1] ?? 0) * glow + 0.05
    blue = (HUES[hue + 2] ?? 0) * glow + 0.06
    return
  }
  // Stone in panels, with a seam where two meet and a course a third of the way down.
  const grain = 0.72 + 0.28 * noise(Math.floor(u * 4) * 7 + Math.floor(v * 5) * 31)
  const seam = u < 0.03 || u > 0.97 || Math.abs(v - 0.36) < 0.012 ? 0.6 : 1
  // Darker toward the ceiling, where less light falls.
  const stone = grain * seam * (0.62 + 0.38 * v)
  red = 0.44 * stone * (lightR[column] ?? 0)
  green = 0.45 * stone * (lightG[column] ?? 0)
  blue = 0.58 * stone * (lightB[column] ?? 0)
  // A line of light near the floor and a fainter one near the ceiling, in the room's color.
  const hue = (zone[column] ?? 0) * 3
  const low = Math.abs(v - 0.86)
  const high = Math.abs(v - 0.1)
  const line =
    (low < 0.014 ? 1.6 : 0) +
    0.5 * Math.exp(-low * 16) +
    (high < 0.01 ? 0.7 : 0) +
    0.18 * Math.exp(-high * 22)
  // A small lit pane in some panels, so a wall up close has something to show.
  const panel = Math.floor(u * 4)
  const inside = u * 4 - panel
  const pane =
    inside > 0.3 &&
    inside < 0.7 &&
    v > 0.5 &&
    v < 0.62 &&
    noise((block[column] ?? 0) * 3.1 + panel) > 0.55
      ? 0.45 + 0.12 * Math.sin(now * 2 + panel + (block[column] ?? 0))
      : 0
  const lit = line + pane
  red += (HUES[hue] ?? 0) * lit
  green += (HUES[hue + 1] ?? 0) * lit
  blue += (HUES[hue + 2] ?? 0) * lit
}

function shade(x: number, y: number) {
  const up = top[x] ?? 0
  const down = bottom[x] ?? 0
  let r = 0
  let g = 0
  let b = 0
  let far = depth[x] ?? 1
  if (y >= up && y < down) {
    wall(x, (y + 0.5 - up) / (down - up))
    r = red
    g = green
    b = blue
  } else {
    const below = y + 0.5 - horizon
    far = (0.5 * focal) / Math.max(0.5, Math.abs(below))
    const wx = camera.x + (rayX[x] ?? 0) * far
    const wy = camera.y + (rayY[x] ?? 0) * far
    illuminate(wx, wy, 0.2, 0, 0)
    if (below > 0) {
      // The floor: dark tiles, polished enough to mirror the wall behind them.
      const tx = wx * 2
      const ty = wy * 2
      // The lines between tiles fade with distance, where they'd only shimmer.
      const grout =
        tx - Math.floor(tx) < 0.05 || ty - Math.floor(ty) < 0.05 ? Math.min(1, 0.5 + far * 0.09) : 1
      const tile = (0.8 + 0.2 * noise(Math.floor(tx) + Math.floor(ty) * 57)) * grout
      r = 0.26 * tile * red
      g = 0.27 * tile * green
      b = 0.36 * tile * blue
      const mirrored = (y - down) / (down - up)
      if (mirrored < 1) {
        wall(x, 1 - mirrored)
        const shine = 0.6 * (1 - mirrored) * (1 - mirrored) * grout
        r += red * shine
        g += green * shine
        b += blue * shine
      }
    } else {
      // The ceiling: beams a unit apart that fade with distance, and a line of pale light
      // down every other bay.
      const bx = wx - Math.floor(wx)
      const by = wy - Math.floor(wy)
      const beam = bx < 0.1 || by < 0.1 ? Math.min(1, 0.4 + far * 0.1) : 1
      const lamp = (Math.floor(wy) & 1) === 0 && Math.abs(by - 0.55) < 0.07 ? 0.6 : 0
      r = 0.16 * beam * red + lamp * 0.6
      g = 0.16 * beam * green + lamp * 0.7
      b = 0.24 * beam * blue + lamp
    }
  }
  const clear = Math.exp(-far * FOG)
  r = r * clear + 0.022 * (1 - clear)
  g = g * clear + 0.028 * (1 - clear)
  b = b * clear + 0.075 * (1 - clear)
  // The orbs in front of this column's wall: a bright core and a halo around it.
  for (let orb = 0; orb < ORB_COUNT; orb++) {
    const away = orbDepth[orb] ?? 0
    if (away <= 0.15 || away > (depth[x] ?? 0)) {
      continue
    }
    const size = orbSize[orb] ?? 1
    const dx = x + 0.5 - (orbX[orb] ?? 0)
    if (Math.abs(dx) > size * 8) {
      continue
    }
    const dy = y + 0.5 - (orbY[orb] ?? 0)
    const ratio = (dx * dx + dy * dy) / (size * size)
    const glow =
      (1.3 / (1 + ratio + ratio * ratio * 0.6) + Math.max(0, 0.4 / (1 + ratio * 0.12) - 0.046)) *
      Math.exp(-away * 0.08)
    const hue = (ORBS[orb * 3 + 2] ?? 0) * 3
    const core = ratio < 0.6 ? 0.7 : 0
    r += ((HUES[hue] ?? 0) + core) * glow
    g += ((HUES[hue + 1] ?? 0) + core) * glow
    b += ((HUES[hue + 2] ?? 0) + core) * glow
  }
  // Darker toward the corners, as a lens is.
  const cx = (x / width - 0.5) * 1.5
  const cy = (y / height - 0.5) * 1.5
  const lens = 1 - (cx * cx + cy * cy) * 0.3
  return rgb(r * lens, g * lens, b * lens)
}

function walk(frame: Frame) {
  const seconds = Math.min(0.1, frame.delta / 1000)
  const turn =
    (frame.held("right") || frame.held("d") ? 1 : 0) -
    (frame.held("left") || frame.held("a") ? 1 : 0)
  const ahead =
    (frame.held("up") || frame.held("w") ? 1 : 0) - (frame.held("down") || frame.held("s") ? 1 : 0)
  if (turn !== 0 || ahead !== 0) {
    camera.idle = 0
    camera.moved = true
  } else {
    camera.idle += frame.delta
  }
  if (camera.idle < 5000) {
    camera.angle += turn * 2.2 * seconds
    const dx = Math.cos(camera.angle) * ahead * 2.4 * seconds
    const dy = Math.sin(camera.angle) * ahead * 2.4 * seconds
    // Each way by itself, so it slides along a wall it walks into.
    if (wallAt(camera.x + dx + Math.sign(dx) * 0.22, camera.y) === 0) {
      camera.x += dx
    }
    if (wallAt(camera.x, camera.y + dy + Math.sign(dy) * 0.22) === 0) {
      camera.y += dy
    }
    return
  }
  if (camera.moved) {
    // Back to the walk, from the nearest place on it.
    camera.moved = false
    let nearest = 999
    for (let distance = 0; distance < LAP; distance += 0.25) {
      place(distance)
      const gap = Math.hypot(spot.x - camera.x, spot.y - camera.y)
      if (gap < nearest) {
        nearest = gap
        camera.along = distance
      }
    }
  }
  camera.along += 1.35 * seconds
  place(camera.along)
  const ease = 1 - Math.exp(-seconds * 5)
  camera.x += (spot.x - camera.x) * ease
  camera.y += (spot.y - camera.y) * ease
  // It looks to where it'll be in a moment, so it turns before the corner.
  place(camera.along + 2)
  const wanted = Math.atan2(spot.y - camera.y, spot.x - camera.x)
  const gap = Math.atan2(Math.sin(wanted - camera.angle), Math.cos(wanted - camera.angle))
  camera.angle += gap * (1 - Math.exp(-seconds * 2.6))
}

function plan(frame: Frame, x: number, y: number, scale: number) {
  map.resize(ACROSS * scale, (DOWN * scale) / 2)
  map.clear(0x090b18)
  for (let row = 0; row < DOWN; row++) {
    for (let column = 0; column < ACROSS; column++) {
      const what = grid[row * ACROSS + column] ?? 0
      if (what === 0) {
        continue
      }
      const hue = (what - 2) * 3
      const color =
        what === 1
          ? 0x2b3050
          : rgb((HUES[hue] ?? 0) * 0.9, (HUES[hue + 1] ?? 0) * 0.9, (HUES[hue + 2] ?? 0) * 0.9)
      map.rect(column * scale, row * scale, scale, scale, color)
    }
  }
  map.set(
    (camera.x + Math.cos(camera.angle) * 0.9) * scale,
    (camera.y + Math.sin(camera.angle) * 0.9) * scale,
    0x8f96c4,
  )
  map.set(camera.x * scale, camera.y * scale, 0xffffff)
  drawCanvas(frame, { x, y, columns: ACROSS * scale, rows: (DOWN * scale) / 2 }, map)
}

function view(frame: Frame) {
  const [stage, footer] = split(frame.rect, "rows", [-1, 1])
  if (stage.columns !== width || stage.rows * 2 !== height) {
    width = stage.columns
    height = stage.rows * 2
    depth = new Float64Array(width)
    top = new Float64Array(width)
    bottom = new Float64Array(width)
    across = new Float64Array(width)
    rayX = new Float64Array(width)
    rayY = new Float64Array(width)
    lightR = new Float64Array(width)
    lightG = new Float64Array(width)
    lightB = new Float64Array(width)
    kind = new Uint8Array(width)
    zone = new Uint8Array(width)
    block = new Uint16Array(width)
  }
  if (width < 1 || height < 2) {
    return
  }
  now = frame.time / 1000
  // A step's sway, while it walks.
  horizon = height / 2 + Math.sin(now * 5.2) * height * 0.006
  focal = width / 2 / PLANE
  walk(frame)
  cast()
  drawShader(frame, stage, (x, y) => shade(x, y))

  const scale = 1
  if (stage.columns >= 50 && stage.rows >= 14) {
    plan(frame, stage.x + stage.columns - ACROSS * scale - 2, stage.y + 1, scale)
  }
  text(frame, 2, stage.y + 1, " ◇ vault ", { fg: "#ffd9a0", bg: "#090b18", bold: true })

  const muted = frame.theme.muted
  const alone = camera.idle >= 5000
  const state = alone ? "walking by itself · press an arrow to take over" : "←→ turn · ↑↓ walk"
  text(frame, 2, footer.y, state, muted, footer)
  const label = `${width}×${height} pixels · ${frame.fps} fps`
  text(frame, footer.columns - label.length - 2, footer.y, label, muted, footer)
}

runApp({
  fps: 60,
  heldKeys: true,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
