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

// A small first-person shooter in sandstone vaults lit by torches: W or up walks, the left and
// right arrows (or A and D) turn, space fires an ember bolt from a forked blaster. Teal sentinels
// swoop up the corridors with pods orbiting them, stop short to charge, then lunge; a bolt that
// finds one near the crosshair shatters it, and each one shattered adds to the score.
const FOG = 0x0b0604
const STONE = 0xd2a86e
const STONE_DARK = 0x6f5030
const FLOOR = 0x8a6a46
const CEILING = 0x4a3524
const TEAL = 0x19c3b3
const TEAL_DARK = 0x0a5f66
const ICE = 0xd8fffa
const FLAME = 0xffb23e
const CORE = 0xfff3c4
const IRON = 0x33373d
const BRASS = 0xd6a23c
const WHITE = 0xfff6e6
const DIM = 0x9a8062

// The vaults from above: `#` is stone. A corridor runs east, turns south, and opens on a hall.
const MAP = [
  "################",
  "#...........####",
  "#...........####",
  "##########..####",
  "##########..####",
  "##########..####",
  "##########..####",
  "##########..####",
  "##########..####",
  "##########..####",
  "##########..####",
  "######........##",
  "######........##",
  "######........##",
  "################",
]
const ROWS = MAP.length
const COLUMNS = (MAP[0] ?? "").length
function solid(x: number, y: number) {
  const column = Math.floor(x)
  const row = Math.floor(y)
  if (column < 0 || row < 0 || column >= COLUMNS || row >= ROWS) {
    return true
  }
  return (MAP[row] ?? "").charCodeAt(column) === 35
}

// The torches: where each hangs, just off its wall.
const TORCHES: [number, number][] = [
  [3.5, 1.12],
  [7.5, 2.88],
  [11.88, 1.6],
  [10.12, 4.5],
  [11.88, 7.5],
  [10.12, 10.2],
  [6.2, 12.5],
  [13.8, 12.5],
]
// How much torchlight reaches each spot of the floor, four spots a unit, worked out once.
const FINE = 4
const light = new Float32Array(COLUMNS * FINE * ROWS * FINE)
for (let row = 0; row < ROWS * FINE; row++) {
  for (let column = 0; column < COLUMNS * FINE; column++) {
    const x = (column + 0.5) / FINE
    const y = (row + 0.5) / FINE
    let total = 0
    for (const [tx, ty] of TORCHES) {
      const far = Math.hypot(tx - x, ty - y)
      if (far > 6) {
        continue
      }
      // Stone between the spot and the torch leaves it dark.
      let seen = true
      const steps = Math.ceil(far * 5)
      for (let part = 1; part < steps; part++) {
        if (solid(x + ((tx - x) * part) / steps, y + ((ty - y) * part) / steps)) {
          seen = false
          break
        }
      }
      if (seen) {
        total += 1.25 / (0.5 + far * far)
      }
    }
    light[row * COLUMNS * FINE + column] = total
  }
}
function lit(x: number, y: number) {
  const column = Math.max(0, Math.min(COLUMNS * FINE - 1, Math.floor(x * FINE)))
  const row = Math.max(0, Math.min(ROWS * FINE - 1, Math.floor(y * FINE)))
  return light[row * COLUMNS * FINE + column] ?? 0
}

/** A number from 0 to 1 that's always the same for the same two whole numbers. */
function hash(a: number, b: number) {
  let value = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

interface Drone {
  x: number
  y: number
  /** How high it flies, 0 the floor and 1 the ceiling. */
  z: number
  born: number
  /** When the bolt reaches it, in seconds; -1 while it flies, -2 once it has stung. */
  shot: number
  /** When it stopped short to charge, in seconds; -1 before. */
  charge: number
  seed: number
}

const player = { x: 6.3, y: 2, angle: 0, time: 0, score: 0, fired: -1, last: -1, bob: 0, hurt: -1 }
const drones: Drone[] = []
// When the next drone comes, and how many have.
let next = 1.3
let count = 0
// The last bolt: the drone it flies to, if any, and how long it takes to get there.
let target: Drone | null = null
const TRAVEL = 0.09
// How near a drone comes before it stops to charge, and how long the charge takes.
const STANDOFF = 2.4
const CHARGE = 1.7
let wants = false

// The picture: its size, the eyes' level, and how far the wall is in each column.
let width = 180
let height = 180
let horizon = 90
let depth = new Float32Array(180)
// The eyes' direction and the screen's, across.
let dirX = 1
let dirY = 0
let planeX = 0
let planeY = 0.75

function step(frame: Frame, delta: number) {
  player.time += delta
  const turn =
    (frame.held("right") || frame.held("d") ? 1 : 0) -
    (frame.held("left") || frame.held("a") ? 1 : 0)
  if (turn !== 0) {
    player.angle += turn * 2.7 * delta
  } else {
    // With no turn held the eyes settle square to the corridor, so a turn only has to pass half way.
    const square = Math.round(player.angle / (Math.PI / 2)) * (Math.PI / 2)
    player.angle += (square - player.angle) * Math.min(1, delta * 7)
  }
  const forward =
    frame.held("w") || frame.held("up") ? 1 : frame.held("s") || frame.held("down") ? -0.6 : 0
  if (forward !== 0) {
    const reach = forward * 3.4 * delta
    const nx = player.x + Math.cos(player.angle) * reach
    const ny = player.y + Math.sin(player.angle) * reach
    const pad = 0.28
    if (
      !solid(nx + Math.sign(nx - player.x) * pad, player.y - pad) &&
      !solid(nx + Math.sign(nx - player.x) * pad, player.y + pad)
    ) {
      player.x = nx
    }
    if (
      !solid(player.x - pad, ny + Math.sign(ny - player.y) * pad) &&
      !solid(player.x + pad, ny + Math.sign(ny - player.y) * pad)
    ) {
      player.y = ny
    }
    player.bob += Math.abs(reach) * 2.4
  }

  // Drones come from the hall, one after another, and fly up the corridor at the eyes.
  if (player.time >= next) {
    drones.push({
      x: 10.6 + (count % 2) * 0.8,
      y: 12.6,
      z: 0.9,
      born: player.time,
      shot: -1,
      charge: -1,
      seed: count,
    })
    count++
    next += count < 2 ? 0.6 : 1.05
  }
  // One that has stung, or has finished shattering, is forgotten.
  for (let index = drones.length - 1; index >= 0; index--) {
    const shot = drones[index]?.shot ?? -1
    if (shot === -2 || (shot >= 0 && player.time > shot + 1)) {
      drones.splice(index, 1)
    }
  }
  for (const drone of drones) {
    if (drone.shot !== -1) {
      continue
    }
    const age = player.time - drone.born
    const dx = player.x - drone.x
    const dy = player.y - drone.y
    const far = Math.hypot(dx, dy)
    const pace = 3.6 + drone.seed * 0.15
    const held = drone.charge >= 0 ? player.time - drone.charge : -1
    if (far > STANDOFF && held < 0) {
      const nx =
        drone.x + (dx / far) * pace * delta + Math.cos(age * 5 + drone.seed * 2) * 0.9 * delta
      const ny = drone.y + (dy / far) * pace * delta
      drone.x = solid(nx, drone.y) ? drone.x : nx
      drone.y = solid(drone.x, ny) ? drone.y : ny
    } else if (held < CHARGE) {
      // It stops short and charges, drifting from side to side: the time to shoot it.
      if (held < 0) {
        drone.charge = player.time
      }
      const nx = drone.x + (-dy / far) * Math.cos(age * 3 + drone.seed) * 0.7 * delta
      const ny = drone.y + (dx / far) * Math.cos(age * 3 + drone.seed) * 0.7 * delta
      drone.x = solid(nx, drone.y) ? drone.x : nx
      drone.y = solid(drone.x, ny) ? drone.y : ny
    } else if (far > 0.6) {
      // Charged, it lunges.
      const nx = drone.x + (dx / far) * 9 * delta
      const ny = drone.y + (dy / far) * 9 * delta
      drone.x = solid(nx, drone.y) ? drone.x : nx
      drone.y = solid(drone.x, ny) ? drone.y : ny
    } else {
      // One that gets to the eyes stings and is gone.
      drone.shot = -2
      player.hurt = player.time
      player.score = Math.max(0, player.score - 50)
    }
    // It swoops: high as it comes in, down to the eyes' level, bobbing.
    drone.z = 0.5 + 0.4 * Math.exp(-age * 2.2) + Math.sin(age * 6 + drone.seed) * 0.05
  }

  if (wants && player.time - player.fired > 0.22) {
    player.fired = player.time
    target = null
    // The shot takes the nearest drone close to the crosshair that no wall hides.
    let best: Drone | null = null
    let bestFar = 1e9
    for (const drone of drones) {
      if (drone.shot !== -1) {
        continue
      }
      const dx = drone.x - player.x
      const dy = drone.y - player.y
      const far = Math.hypot(dx, dy)
      const off = Math.atan2(dy, dx) - player.angle
      const wrapped = Math.atan2(Math.sin(off), Math.cos(off))
      if (Math.abs(wrapped) > 0.2 + 0.25 / Math.max(1, far) || far > bestFar) {
        continue
      }
      let seen = true
      for (let part = 1; part < far * 6; part++) {
        if (solid(player.x + (dx * part) / (far * 6), player.y + (dy * part) / (far * 6))) {
          seen = false
          break
        }
      }
      if (seen) {
        best = drone
        bestFar = far
      }
    }
    if (best) {
      // The bolt takes a moment to get there; the drone hangs where it is until it does.
      best.shot = player.time + TRAVEL
      player.score += 100
      player.last = player.time + TRAVEL
      target = best
    }
  }
  wants = false
}

/** Where a point of the vaults is on the screen, and how far in front of the eyes. */
function project(x: number, y: number, z: number) {
  const sx = x - player.x
  const sy = y - player.y
  const inverse = 1 / (planeX * dirY - dirX * planeY)
  const across = inverse * (dirY * sx - dirX * sy)
  const ahead = inverse * (-planeY * sx + planeX * sy)
  return {
    x: (width / 2) * (1 + across / ahead),
    y: horizon + ((0.5 - z) * height) / ahead,
    ahead,
  }
}

/** A stone wall's color at a spot of its face: courses of blocks, each its own shade. */
function stone(u: number, v: number, cellX: number, cellY: number) {
  const course = Math.floor(v * 4)
  const along = u * 2 + (course % 2) * 0.5
  const block = Math.floor(along)
  const inU = along - block
  const inV = v * 4 - course
  const shade = 0.72 + 0.28 * hash(block + cellX * 7 + course * 13, cellY * 5 + course)
  const grain = 0.9 + 0.1 * hash(Math.floor(u * 24) + cellX * 31, Math.floor(v * 24) + cellY * 17)
  const joint = inU < 0.06 || inV < 0.1 ? 0.42 : inU > 0.94 || inV > 0.9 ? 0.8 : 1
  // A carved band along the top course.
  const carved =
    course === 3 && Math.abs(inV - 0.5) < 0.16 && (Math.floor(u * 8) + cellX) % 2 === 0 ? 0.7 : 1
  return mix(STONE_DARK, STONE, shade * grain * joint * carved)
}

function walls(flicker: number) {
  for (let column = 0; column < width; column++) {
    const camera = (2 * (column + 0.5)) / width - 1
    const rayX = dirX + planeX * camera
    const rayY = dirY + planeY * camera
    let mapX = Math.floor(player.x)
    let mapY = Math.floor(player.y)
    const deltaX = Math.abs(1 / rayX)
    const deltaY = Math.abs(1 / rayY)
    const stepX = rayX < 0 ? -1 : 1
    const stepY = rayY < 0 ? -1 : 1
    let sideX = rayX < 0 ? (player.x - mapX) * deltaX : (mapX + 1 - player.x) * deltaX
    let sideY = rayY < 0 ? (player.y - mapY) * deltaY : (mapY + 1 - player.y) * deltaY
    let side = 0
    for (let guard = 0; guard < 64; guard++) {
      if (sideX < sideY) {
        sideX += deltaX
        mapX += stepX
        side = 0
      } else {
        sideY += deltaY
        mapY += stepY
        side = 1
      }
      if (solid(mapX, mapY)) {
        break
      }
    }
    const far = Math.max(0.05, side === 0 ? sideX - deltaX : sideY - deltaY)
    depth[column] = far
    const hitX = player.x + rayX * far
    const hitY = player.y + rayY * far
    const u = side === 0 ? hitY - Math.floor(hitY) : hitX - Math.floor(hitX)
    const tall = height / far
    const top = horizon - tall / 2
    // The light on the wall is the light on the floor just in front of it.
    const glow = lit(hitX - rayX * 0.12, hitY - rayY * 0.12) * flicker
    const bright = Math.min(1.25, (0.16 + glow) * (side === 0 ? 1 : 0.8)) / (1 + far * 0.07)
    const from = Math.max(0, Math.floor(top))
    const to = Math.min(height, Math.ceil(top + tall))
    for (let y = from; y < to; y++) {
      const v = Math.max(0, Math.min(0.999, (y + 0.5 - top) / tall))
      const color = stone(u, 1 - v, mapX, mapY)
      plot(column, y, bright >= 1 ? mix(color, CORE, (bright - 1) * 0.8) : mix(FOG, color, bright))
    }
  }
}

function floors(flicker: number) {
  const leftX = dirX - planeX
  const leftY = dirY - planeY
  const rightX = dirX + planeX
  const rightY = dirY + planeY
  for (let y = 0; y < height; y++) {
    const off = y + 0.5 - horizon
    if (Math.abs(off) < 1) {
      continue
    }
    const below = off > 0
    const far = (0.5 * height) / Math.abs(off)
    const startX = player.x + far * leftX
    const startY = player.y + far * leftY
    const stepX = (far * (rightX - leftX)) / width
    const stepY = (far * (rightY - leftY)) / width
    const fade = 1 / (1 + far * 0.07)
    for (let x = 0; x < width; x++) {
      const fx = startX + stepX * (x + 0.5)
      const fy = startY + stepY * (x + 0.5)
      const cellX = Math.floor(fx)
      const cellY = Math.floor(fy)
      const inX = fx - cellX
      const inY = fy - cellY
      let color = 0
      if (below) {
        // Flagstones, two to a unit, each its own shade.
        const tileX = Math.floor(fx * 2)
        const tileY = Math.floor(fy * 2)
        const edge = Math.min(fx * 2 - tileX, fy * 2 - tileY) < 0.07 ? 0.5 : 1
        color = mix(STONE_DARK, FLOOR, (0.7 + 0.3 * hash(tileX, tileY)) * edge)
      } else {
        // Beams across the ceiling.
        const beam = inX < 0.12 || inY < 0.12 ? 0.55 : 1
        color = mix(0x1c130c, CEILING, (0.8 + 0.2 * hash(cellX * 3, cellY * 3)) * beam)
      }
      const bright = Math.min(1, (0.14 + lit(fx, fy) * flicker * (below ? 1 : 0.7)) * fade)
      plot(x, y, mix(FOG, color, bright))
    }
  }
}

/** A torch on its wall: a bracket and a flame that licks. */
function torch(x: number, y: number, index: number) {
  const at = project(x, y, 0.62)
  if (at.ahead < 0.2) {
    return
  }
  const column = Math.round(at.x)
  if (column < 0 || column >= width || at.ahead > (depth[column] ?? 0) + 0.3) {
    return
  }
  const scale = height / at.ahead
  const lick =
    Math.sin(player.time * 17 + index * 2.1) * 0.5 + Math.sin(player.time * 29 + index) * 0.5
  box(at.x - scale * 0.02, at.y, Math.max(1, scale * 0.04), scale * 0.12, 0x24160c)
  disc(at.x, at.y - scale * 0.03, scale * 0.16, FLAME, 0.14)
  disc(at.x, at.y - scale * 0.03, scale * 0.09, FLAME, 0.3)
  disc(
    at.x + lick * scale * 0.008,
    at.y - scale * (0.035 + 0.01 * lick),
    Math.max(0.8, scale * 0.045),
    FLAME,
  )
  disc(at.x, at.y - scale * 0.02, Math.max(0.5, scale * 0.022), CORE)
}

/** A dot of a thing in the vaults, which a nearer wall hides. */
function spot(x: number, y: number, radius: number, color: number, cover: number, ahead: number) {
  const column = Math.round(x)
  if (column < 0 || column >= width || ahead > (depth[column] ?? 0)) {
    return
  }
  disc(x, y, radius, color, cover)
}

function line(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  color: number,
  cover: number,
) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY))))
  for (let part = 0; part <= steps; part++) {
    plot(
      fromX + ((toX - fromX) * part) / steps,
      fromY + ((toY - fromY) * part) / steps,
      color,
      cover,
    )
  }
}

/** A sentinel shattering: a flash, two rings that open, plates and pods flying out, sparks, the score. */
function burst(drone: Drone, x: number, y: number, radius: number, since: number) {
  if (since > 0.6) {
    return
  }
  const gone = since / 0.6
  const out = 1 - (1 - gone) ** 2.2
  // The flash, and the smoke it leaves.
  disc(x, y, radius * (1.1 + gone * 1.5), ICE, 0.95 * Math.max(0, 1 - gone * 3.2) ** 2)
  disc(x, y, radius * (1 + out * 1.4), TEAL_DARK, 0.22 * (1 - gone))
  // A round shock ring and a flat one, opening at different paces.
  for (let turn = 0; turn < 72; turn++) {
    const angle = (turn / 72) * Math.PI * 2
    const reach = radius * (1 + out * 3)
    plot(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, ICE, (1 - gone) ** 1.5)
    plot(
      x + Math.cos(angle) * (reach - 1),
      y + Math.sin(angle) * (reach - 1),
      TEAL,
      (1 - gone) ** 1.5,
    )
    const wide = radius * (1 + out * 5)
    plot(
      x + Math.cos(angle) * wide,
      y + Math.sin(angle) * wide * 0.22,
      FLAME,
      0.8 * (1 - gone) ** 2,
    )
  }
  // The shell's plates: short bars that tumble as they fly and fall.
  for (let plate = 0; plate < 12; plate++) {
    const angle = plate * 2.399 + drone.seed * 1.7
    const reach = radius * (0.4 + out * (2.4 + 2.2 * hash(plate, drone.seed)))
    const px = x + Math.cos(angle) * reach
    const py = y + Math.sin(angle) * reach * 0.85 + gone * gone * radius * 2.4
    const tumble = angle * 3 + since * (14 + 9 * hash(plate + 7, drone.seed))
    const half = Math.max(1, radius * 0.3 * (1 - gone * 0.6))
    const color = plate % 3 === 0 ? ICE : plate % 3 === 1 ? TEAL : TEAL_DARK
    line(
      px - Math.cos(tumble) * half,
      py - Math.sin(tumble) * half,
      px + Math.cos(tumble) * half,
      py + Math.sin(tumble) * half,
      color,
      1 - gone ** 2,
    )
    line(
      px - Math.cos(tumble) * half,
      py - Math.sin(tumble) * half + 1,
      px + Math.cos(tumble) * half,
      py + Math.sin(tumble) * half + 1,
      mix(FOG, color, 0.6),
      1 - gone ** 2,
    )
  }
  // Its three pods spin away, each with a trail.
  for (let pod = 0; pod < 3; pod++) {
    const angle = (pod / 3) * Math.PI * 2 + drone.seed + 0.6
    for (let trail = 0; trail < 5; trail++) {
      const back = Math.max(0, out - trail * 0.05)
      const px = x + Math.cos(angle) * radius * (1.7 + back * 3.6)
      const py = y + Math.sin(angle) * radius * (0.5 + back * 2.2) + back * back * radius * 1.5
      disc(
        px,
        py,
        Math.max(0.8, radius * 0.2 * (1 - trail * 0.16)),
        trail === 0 ? ICE : TEAL,
        (1 - gone) * (1 - trail * 0.2),
      )
    }
  }
  // Sparks, faster than the rest.
  for (let spark = 0; spark < 16; spark++) {
    const angle = spark * 1.117 + drone.seed
    const reach = radius * out * (3 + 3.5 * hash(spark, drone.seed + 5))
    plot(
      x + Math.cos(angle) * reach,
      y + Math.sin(angle) * reach + gone * gone * radius,
      spark % 2 === 0 ? CORE : FLAME,
      1 - gone,
    )
  }
  // The eye's ember drops.
  disc(
    x,
    y + gone * gone * radius * 3,
    Math.max(0.8, radius * 0.22 * (1 - gone)),
    mix(CORE, FLAME, gone),
    1 - gone,
  )
  const text = "+100"
  const rise = y - radius * 1.3 - FONT_HEIGHT - out * 12
  label(x - measure(text) / 2 + 1, rise + 1, text, FOG, 0.6 * (1 - gone))
  label(x - measure(text) / 2, rise, text, mix(CORE, FLAME, gone), 1 - gone ** 3)
}

/**
 * A sentinel: a plated teal shell that turns, a slit eye that follows the eyes, a crest, two claws,
 * and three pods orbiting it. Stopped short, it charges: the eye goes to ember, the claws open,
 * the pods race, and rings close on it.
 */
function drawDrone(drone: Drone) {
  const at = project(drone.x, drone.y, drone.z)
  if (at.ahead < 0.15) {
    return
  }
  const scale = height / at.ahead
  const radius = scale * 0.23
  if (drone.shot >= 0 && player.time >= drone.shot) {
    burst(drone, at.x, at.y, radius, player.time - drone.shot)
    return
  }
  const fade = 1 / (1 + at.ahead * 0.05)
  const age = player.time - drone.born
  const held = drone.charge >= 0 ? Math.min(1, (player.time - drone.charge) / CHARGE) : 0
  const spin = age * 4 + held * held * 14 + drone.seed
  const tilt = Math.cos(age * 5 + drone.seed * 2) * 0.3
  const hot = mix(TEAL, FLAME, held)
  // Its glow on the air round it.
  spot(at.x, at.y, radius * (1.9 + held * 0.6), hot, (0.1 + 0.08 * held) * fade, at.ahead)
  // The pods' orbit, and the pods on its far side.
  const pods = (front: boolean) => {
    for (let dot = 0; dot < 36; dot++) {
      const angle = (dot / 36) * Math.PI * 2
      if (Math.sin(angle) > 0 !== front) {
        continue
      }
      const px = at.x + Math.cos(angle) * radius * 1.75
      const py = at.y + (Math.sin(angle) * 0.34 + Math.cos(angle) * tilt) * radius
      const column = Math.round(px)
      if (column >= 0 && column < width && at.ahead <= (depth[column] ?? 0)) {
        plot(px, py, mix(FOG, TEAL_DARK, fade), 0.7)
      }
    }
    for (let pod = 0; pod < 3; pod++) {
      const angle = spin + (pod / 3) * Math.PI * 2
      if (Math.sin(angle) > 0 !== front) {
        continue
      }
      const px = at.x + Math.cos(angle) * radius * 1.75
      const py = at.y + (Math.sin(angle) * 0.34 + Math.cos(angle) * tilt) * radius
      const big = Math.max(0.9, radius * (0.24 + 0.07 * Math.sin(angle)))
      spot(px, py, big, mix(FOG, front ? TEAL : TEAL_DARK, fade), 1, at.ahead)
      spot(
        px - big * 0.3,
        py - big * 0.3,
        Math.max(0.5, big * 0.4),
        mix(FOG, mix(ICE, FLAME, held), fade),
        1,
        at.ahead,
      )
    }
  }
  pods(false)
  const open = 0.15 + 0.85 * held + 0.08 * Math.sin(age * 7)
  const look = Math.max(-1, Math.min(1, (width / 2 - at.x) / (radius * 3))) * 0.16
  const blink = held === 0 && (age * 0.9 + drone.seed * 0.37) % 2.1 < 0.07
  const from = Math.max(0, Math.floor(at.x - radius * 1.2))
  const to = Math.min(width - 1, Math.ceil(at.x + radius * 1.2))
  for (let px = from; px <= to; px++) {
    if (at.ahead > (depth[px] ?? 0)) {
      continue
    }
    for (let py = Math.floor(at.y - radius * 1.75); py <= Math.ceil(at.y + radius * 1.7); py++) {
      const u = (px + 0.5 - at.x) / radius
      const v = (py + 0.5 - at.y) / radius
      const round = Math.hypot(u, v)
      if (round > 1) {
        // The crest above, and the two claws below, which open as it charges.
        if (v < -0.8 && Math.abs(u + (v + 0.8) * 0.25) < (1.7 + v) * 0.3) {
          plot(px, py, mix(FOG, v < -1.45 ? ICE : TEAL_DARK, fade))
        } else if (v > 0.75 && v < 1.6) {
          const claw = Math.abs(
            Math.abs(u) - (0.3 + open * 0.45) + (v - 0.75) * (0.25 + open * 0.2),
          )
          if (claw < 0.13) {
            plot(px, py, mix(FOG, v > 1.35 ? mix(ICE, FLAME, held) : TEAL_DARK, fade))
          }
        }
        continue
      }
      // The shell: lit from the upper left, with seams between its plates that turn with it.
      const shade = Math.max(0, 1 - Math.hypot(u + 0.35, v + 0.4) * 0.75)
      let color = mix(TEAL_DARK, TEAL, shade)
      const across = u / Math.sqrt(Math.max(0.04, 1 - v * v))
      const turned = Math.asin(Math.max(-1, Math.min(1, across))) + spin * 0.35
      const seam = ((turned % 0.7854) + 0.7854) % 0.7854
      if (seam < 0.1 || Math.abs(Math.abs(v) - 0.62) < 0.05) {
        color = mix(color, 0x063238, 0.75)
      }
      const eye = Math.hypot(u, v)
      if (eye < 0.5) {
        if (eye > 0.4) {
          color = 0x063238
        } else if (blink) {
          color = Math.abs(v) < 0.05 ? ICE : TEAL_DARK
        } else if (Math.abs(u - look) < 0.06 + 0.07 * (1 - held) && Math.abs(v) < 0.3) {
          color = 0x04181c
        } else {
          color = mix(mix(ICE, FLAME, held), CORE, held * (0.5 + 0.5 * Math.sin(age * 30)))
        }
      }
      plot(px, py, mix(FOG, color, fade), Math.min(1, (1 - round) * radius * 1.2 + 0.35))
    }
  }
  pods(true)
  if (held > 0) {
    // Rings close on it, and an ember grows between the claws.
    for (let ring = 0; ring < 2; ring++) {
      const closing = (held * 3 + ring / 2) % 1
      const reach = radius * (2.8 - 1.7 * closing)
      for (let turn = 0; turn < 28; turn++) {
        const angle = (turn / 28) * Math.PI * 2 + age * 2
        const px = at.x + Math.cos(angle) * reach
        const column = Math.round(px)
        if (column >= 0 && column < width && at.ahead <= (depth[column] ?? 0)) {
          plot(px, at.y + Math.sin(angle) * reach, FLAME, closing * (0.4 + 0.6 * held) * fade)
        }
      }
    }
    spot(
      at.x,
      at.y + radius * 1.35,
      Math.max(0.7, radius * 0.3 * held),
      FLAME,
      0.5 * fade,
      at.ahead,
    )
    spot(at.x, at.y + radius * 1.35, Math.max(0.5, radius * 0.16 * held), CORE, fade, at.ahead)
  }
}

/**
 * The blaster in the hands: an iron body with a brass spine and three coils, and at its mouth a
 * fork that holds an ember crystal. Firing kicks it back, runs a pulse up the coils, spreads the
 * fork, and sends a bolt to the crosshair; its vents glow for a moment after.
 */
function weapon() {
  const since = player.fired >= 0 ? player.time - player.fired : 9
  const kick = since < 0.2 ? (1 - since / 0.2) ** 2 * 9 : 0
  const heat = Math.max(0, 1 - since / 0.8)
  const sway = Math.sin(player.bob) * 2.5
  const lift = Math.abs(Math.cos(player.bob)) * 2
  const middle = width / 2 + 18 + sway
  const tip = height - 50 + kick + lift
  const foot = height
  const pulse = since / 0.12
  for (let y = Math.floor(tip); y < foot; y++) {
    const down = (y - tip) / (foot - tip)
    const half = 5 + down * 16
    const lean = (1 - down) * -10
    for (let x = Math.floor(middle + lean - half); x <= middle + lean + half; x++) {
      const across = (x - (middle + lean)) / half
      const round = 1 - across * across
      let color = mix(0x0f1114, IRON, 0.25 + round * 0.75 - (across > 0 ? 0.15 : 0))
      // Three coils round the barrel: the pulse of a shot runs up them to the mouth.
      for (let coil = 0; coil < 3; coil++) {
        if (Math.abs(down - (0.1 + coil * 0.15)) < 0.032) {
          const hot = since < 0.3 ? Math.max(0, 1 - Math.abs(pulse - (2 - coil) * 0.6) * 1.4) : 0
          color = mix(mix(0x5a3f12, BRASS, 0.35 + round * 0.65), CORE, hot)
        }
      }
      // The spine along the top, and the vents beside it, hot after a shot.
      if (Math.abs(across + 0.1) < 0.09 && down > 0.5) {
        color = mix(0x5a3f12, BRASS, 0.8)
      } else if (
        down > 0.56 &&
        down < 0.9 &&
        Math.abs(Math.abs(across + 0.1) - 0.42) < 0.09 &&
        Math.floor(down * 22) % 2 === 0
      ) {
        color = mix(0x08090b, FLAME, heat * 0.9)
      }
      plot(x, y, color)
    }
  }
  // The fork: two prongs past the mouth, brass at their points, spread by the shot.
  const mouthX = middle - 10
  const spread = 7 + (since < 0.2 ? (1 - since / 0.2) * 3 : 0)
  for (let reach = 0; reach < 22; reach++) {
    for (const side of [-1, 1]) {
      const px = mouthX + side * (spread - (reach > 14 ? (reach - 14) * 0.45 : 0)) - reach * 0.18
      const color =
        reach > 16 ? mix(0x5a3f12, BRASS, 0.9) : mix(0x0f1114, IRON, side < 0 ? 0.95 : 0.6)
      plot(px - 1, tip - reach, color)
      plot(px, tip - reach, color)
      plot(px + 1, tip - reach, mix(FOG, color, 0.7))
    }
  }
  // The crystal between them: a diamond that turns and hovers, brighter as it recharges.
  const ready = Math.min(1, since / 0.22)
  const cx = mouthX - 1.2
  const cy = tip - 11 + Math.sin(player.time * 5) * 0.8
  const turn = Math.abs(Math.cos(player.time * 3.1))
  disc(cx, cy, 8, FLAME, 0.14 + 0.12 * ready)
  for (let row = -7; row <= 7; row++) {
    const wide = (1 - Math.abs(row) / 7.5) * (1.6 + 3 * turn) * (0.45 + 0.55 * ready)
    for (let column = -Math.ceil(wide); column <= Math.ceil(wide); column++) {
      if (Math.abs(column) <= wide) {
        plot(cx + column, cy + row, mix(FLAME, CORE, row < 0 && column <= 0 ? 0.9 : 0.25))
      }
    }
  }
  // Where the bolt goes: the drone it found, or the crosshair.
  let aimX = width / 2
  let aimY = horizon
  if (target) {
    const at = project(target.x, target.y, target.z)
    aimX = at.x
    aimY = at.y
  }
  if (since < 0.11) {
    // The flash: a star at the mouth, and a spark across the fork.
    const flash = 1 - since / 0.11
    disc(cx, cy, 11 * flash + 3, FLAME, 0.5 * flash)
    disc(cx, cy, 5 * flash + 2, CORE, 0.95 * flash)
    for (let ray = 0; ray < 8; ray++) {
      const angle = (ray / 8) * Math.PI * 2 + 0.2
      const long = (ray % 2 === 0 ? 17 : 9) * flash + 2
      line(cx, cy, cx + Math.cos(angle) * long, cy + Math.sin(angle) * long, CORE, 0.9 * flash)
    }
  }
  if (since < TRAVEL) {
    // The bolt on its way: a bright head that shrinks with the distance, and its tail.
    const gone = since / TRAVEL
    for (let part = 0; part < 14; part++) {
      const t = Math.max(0, gone - part * 0.045)
      const px = cx + (aimX - cx) * t
      const py = cy + (aimY - cy) * t
      const big = (3.4 * (1 - t) + 1.2) * (1 - part / 16)
      disc(px, py, big + 1.5, FLAME, 0.35 * (1 - part / 14))
      disc(px, py, big, part < 3 ? CORE : FLAME, 1 - part / 15)
    }
  } else if (!target && since < TRAVEL + 0.16) {
    // A miss strikes the stone: a ring of sparks at the crosshair.
    const gone = (since - TRAVEL) / 0.16
    disc(aimX, aimY, 1.5 + gone * 2, CORE, 1 - gone)
    for (let spark = 0; spark < 9; spark++) {
      const angle = spark * 0.698 + player.fired
      const reach = 2 + gone * (5 + 3 * hash(spark, 3))
      plot(
        aimX + Math.cos(angle) * reach,
        aimY + Math.sin(angle) * reach + gone * gone * 3,
        spark % 2 === 0 ? CORE : FLAME,
        1 - gone,
      )
    }
  }
}

function farthestFirst(a: Drone, b: Drone) {
  return Math.hypot(b.x - player.x, b.y - player.y) - Math.hypot(a.x - player.x, a.y - player.y)
}

function view(frame: Frame) {
  resize(frame)
  const shape = size()
  width = shape.width
  height = shape.height
  if (depth.length !== width) {
    depth = new Float32Array(width)
  }
  // In steps of a sixtieth, however long the frame took.
  let left = Math.min(0.1, frame.delta / 1000)
  while (left > 0.0001) {
    const part = Math.min(1 / 60, left)
    step(frame, part)
    left -= part
  }
  dirX = Math.cos(player.angle)
  dirY = Math.sin(player.angle)
  planeX = -dirY * 0.75
  planeY = dirX * 0.75
  horizon = height / 2 + Math.sin(player.bob) * 1.6
  const flicker = 0.88 + 0.07 * Math.sin(player.time * 13) + 0.05 * Math.sin(player.time * 31 + 1)

  clear(FOG)
  floors(flicker)
  walls(flicker)
  TORCHES.forEach(([x, y], index) => torch(x, y, index))
  // From the farthest to the nearest, so the near ones cover the far.
  drones.sort(farthestFirst)
  for (const drone of drones) {
    if (drone.shot !== -2) {
      drawDrone(drone)
    }
  }
  weapon()

  // The crosshair: four ticks, wider for a moment after a shot.
  const since = player.fired >= 0 ? player.time - player.fired : 1
  const gap = 3 + (since < 0.15 ? (1 - since / 0.15) * 3 : 0)
  for (let tick = 0; tick < 3; tick++) {
    plot(width / 2 - gap - tick, horizon, WHITE, 0.9)
    plot(width / 2 + gap + tick, horizon, WHITE, 0.9)
    plot(width / 2, horizon - gap - tick, WHITE, 0.9)
    plot(width / 2, horizon + gap + tick, WHITE, 0.9)
  }
  // A sting from a drone that got through.
  const hurt = player.hurt >= 0 ? Math.max(0, 1 - (player.time - player.hurt) / 0.35) : 0
  if (hurt > 0) {
    box(0, 0, width, height, TEAL, 0.3 * hurt)
  }

  // The vault's name, the score, which jumps at each hit, and how many drones are down.
  const pop =
    player.last >= 0 && player.time >= player.last
      ? Math.max(0, 1 - (player.time - player.last) / 0.2)
      : 0
  box(0, 0, width, FONT_HEIGHT + 3, FOG, 0.6)
  const after = label(3, 1, "vault 3", WHITE)
  label(after + 4, 1, "drones", DIM)
  const score = `${player.score}`
  label(width - measure(score) - 3, 1 - Math.round(pop), score, mix(FLAME, CORE, pop))
  present(frame)
}

runApp({
  fps: 60,
  heldKeys: true,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    if ((key.base === "space" || key.text === " " || key.base === "f") && key.event !== "release") {
      wants = true
      return true
    }
    return false
  },
})
