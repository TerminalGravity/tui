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

// A run down a data center's cold aisle, seen from the runner's eyes, that gets faster as it
// goes: the left and right arrows steer between three lanes, round what's been left in the aisle
// (a crash cart, a fallen cable, a rack's door swung open) and through the packets hanging in it,
// and each packet picked up adds to the score.
const BACK = 0x070b1c
const FLOOR = 0xb9c6d8
const RACK = 0x1b2236
const ICE = 0xeaf4ff
const PINK = 0xff3d9a
const FIBER = 0xffd21f
const LED_GREEN = 0x36f08a
const LED_AMBER = 0xffb02e
const LED_BLUE = 0x4aa8ff
const DIM = 0x7f8fb0
const WHITE = 0xf6faff
// The names on the signs that hang over the aisle, one every few racks.
const NAMES = ["tui-web-01", "tui-api-02", "tui-db-03", "tui-edge-04", "tui-cache-05", "tui-web-06"]
const SIGN = 12

// The aisle, in its own units: the walls this far to each side of its middle, the floor and the
// ceiling this far under and over the eyes, and the lanes' middles.
const SIDE = 1.6
const UNDER = 1
const OVER = 1.5
const LANE = 0.8
// The pace at the start, how much it gains a second, and the most it reaches.
const PACE = 9
const GAIN = 2.2
const TOP_PACE = PACE * 4
// How fast a steer crosses the aisle, and how near a cart or a packet has to be to touch.
const STEER = 3.2
const HIT = 0.5
const REACH = 0.5

/** Something in the aisle: a cart to go round (kind 0) or a packet to pick up (kind 1). */
interface Thing {
  kind: number
  /** Its lane, -1, 0 or 1, and how far down the aisle it is. */
  lane: number
  at: number
  /** When it was picked up or run into, in seconds; -1 until then. */
  met: number
}

const things: Thing[] = []
function put(kind: number, lane: number, at: number) {
  things.push({ kind, lane, at, met: -1 })
}
// The first stretch is laid out by hand; after it, a pattern repeats.
for (const at of [5, 7, 9]) {
  put(1, 0, at)
}
put(0, 0, 15)
for (const at of [14, 16, 18, 20, 22]) {
  put(1, 1, at)
}
put(0, 1, 28)
put(1, 0, 26.5)
for (const at of [29, 31, 33, 35, 37]) {
  put(1, -1, at)
}
put(0, -1, 45)
put(0, 1, 45)
for (const at of [42, 44, 46, 48, 50, 52]) {
  put(1, 0, at)
}
const START = 60
const BLOCK = 16
const BLOCKS = 40
for (let block = 0; block < BLOCKS; block++) {
  const at = START + block * BLOCK
  const open = ((block * 7 + 1) % 3) - 1
  for (let lane = -1; lane <= 1; lane++) {
    if (lane !== open && (block + lane) % 2 === 0) {
      put(0, lane, at)
    }
  }
  for (let step = -2; step <= 2; step++) {
    put(1, open, at + step * 2)
  }
}

// Kept nearest first, so they can be drawn from the far end to the near.
function nearestFirst(a: Thing, b: Thing) {
  return a.at - b.at
}
things.sort(nearestFirst)

// The runner: where across the aisle, how fast across, how far down it, and the score.
const runner = { x: 0, speed: 0, gone: 0, score: 0, last: -1, bumped: -1, time: 0 }

function pace() {
  return Math.min(TOP_PACE, PACE + GAIN * runner.time)
}

/** Moves the run on by `step` seconds, steering `steer` (-1 left, 1 right, 0 neither). */
function advance(step: number, steer: number) {
  runner.time += step
  runner.gone += pace() * step
  // With no key held it settles into the nearest lane.
  const lane = Math.max(-1, Math.min(1, Math.round(runner.x / LANE))) * LANE
  const want =
    steer !== 0 ? steer * STEER : Math.max(-STEER, Math.min(STEER, (lane - runner.x) * 9))
  runner.speed += (want - runner.speed) * Math.min(1, step * 16)
  runner.x = Math.max(-LANE - 0.15, Math.min(LANE + 0.15, runner.x + runner.speed * step))
  let moved = false
  for (const thing of things) {
    if (thing.at >= START - 4 && thing.at < runner.gone - 2) {
      // Left behind, a thing of the pattern is put down again past the last of them.
      thing.at += BLOCKS * BLOCK
      thing.met = -1
      moved = true
    }
    if (thing.met >= 0 || thing.at > runner.gone + 0.6 || thing.at < runner.gone - 1) {
      continue
    }
    const off = Math.abs(thing.lane * LANE - runner.x)
    if (thing.kind === 1 && off < REACH) {
      thing.met = runner.time
      runner.score += 10
      runner.last = runner.time
    } else if (thing.kind === 0 && off < HIT && thing.at <= runner.gone + 0.25) {
      thing.met = runner.time
      runner.score = Math.max(0, runner.score - 30)
      runner.bumped = runner.time
    }
  }
  if (moved) {
    things.sort(nearestFirst)
  }
}

// The picture's middle and horizon, and how many pixels a unit is at a unit's distance.
let middle = 90
let horizon = 80
let focal = 62

/** The aisle itself: for each pixel, whichever of the floor, the ceiling and a wall its ray meets. */
function aisle(width: number, height: number) {
  const now = runner.time
  for (let y = 0; y < height; y++) {
    const rise = (horizon - (y + 0.5)) / focal
    for (let x = 0; x < width; x++) {
      const lean = (x + 0.5 - middle) / focal
      // How far along the ray each surface is; the nearest is what's seen.
      const flat = rise < 0 ? -UNDER / rise : rise > 0 ? OVER / rise : 1e9
      const side = lean > 0 ? SIDE : -SIDE
      const wall = lean !== 0 ? (side - runner.x) / lean : 1e9
      const far = Math.min(flat, wall)
      const down = far + runner.gone
      const fog = Math.min(1, far / 36)
      let color: number
      if (wall < flat) {
        // A row of racks, one a unit: a steel frame, a door of mesh, and behind it the machines,
        // each a slot with a line of status lights.
        const up = rise * far + UNDER
        const rack = Math.floor(down)
        const along = down - rack
        const slot = up * 6.5
        const row = Math.floor(slot)
        const within = slot - row
        if (up > 2.28) {
          // Over the racks, the wall the cable ladders are fixed to.
          color = 0x0c1226
        } else if (along < 0.06 || along > 0.94 || up > 2.2) {
          color = 0x3a4766
        } else {
          color = mix(RACK, 0x0f1424, within < 0.14 ? 0.9 : 0)
          // The door's mesh: every other pixel a little lighter.
          if (((x + y) & 1) === 0) {
            color = mix(color, 0x33405e, 0.35)
          }
          if (within > 0.38 && within < 0.72) {
            const unit = rack * 13 + row * 7 + (side > 0 ? 3 : 0)
            const cell = Math.floor(along * 7)
            const spot = along * 7 - cell
            const which = (unit * 31 + cell * 17) % 13
            if (spot > 0.28 && spot < 0.66 && which < 8) {
              // Most are green, some amber, a few blue; some blink, the amber ones slowly.
              const tint =
                which === 5 ? LED_BLUE : which === 3 || which === 6 ? LED_AMBER : LED_GREEN
              const quick = (unit + cell) % 3 === 0
              const blink = quick
                ? Math.sin(now * 17 + unit * 1.7 + cell) > -0.2
                  ? 1
                  : 0.12
                : tint === LED_AMBER
                  ? 0.55 + 0.45 * Math.sin(now * 4 + unit)
                  : 1
              color = mix(color, tint, 0.95 * blink)
            }
          }
          // A plate with the rack's name on each door, too small to read: a pale tag.
          if (up > 1.86 && up < 2.02 && along > 0.3 && along < 0.7) {
            color = ICE
          }
        }
        // The aisle's light falls off toward the floor and the top.
        color = mix(color, 0x050814, 0.12 + 0.2 * Math.min(1, Math.abs(up - 1.2) / 1.3))
      } else if (rise < 0) {
        // The floor: raised tiles two units square, those down the middle perforated, a seam
        // between them, and a blue line where the racks stand.
        const across = lean * far + runner.x
        const tileDown = down * 0.5 - Math.floor(down * 0.5)
        const tileAcross = (across + SIDE) / 0.8 - Math.floor((across + SIDE) / 0.8)
        const lane = Math.floor((across + SIDE) / 0.8)
        const dark = (Math.floor(down * 0.5) + lane) % 2 === 0
        color = mix(FLOOR, 0x9fb0c8, dark ? 0.55 : 0)
        const seam = 0.018 + far * 0.003
        if (tileDown < seam * 0.5 || tileAcross < seam * 1.2) {
          color = 0x5c6c8a
        } else if (lane % 2 === 0 || Math.floor(down * 0.5) % 3 === 0) {
          // Perforations, drawn as holes while they're big enough to see.
          const hole = 9
          const hx = tileAcross * hole - Math.floor(tileAcross * hole)
          const hy = tileDown * hole - Math.floor(tileDown * hole)
          if (far < 9 && hx > 0.3 && hx < 0.7 && hy > 0.3 && hy < 0.7) {
            color = mix(color, 0x33405e, 0.8 - far * 0.07)
          } else if (far >= 9) {
            color = mix(color, 0x33405e, 0.18)
          }
        }
        if (Math.abs(across) > SIDE - 0.1) {
          color = LED_BLUE
        }
        // The strip lights overhead, in the tiles' shine.
        const strip = down * 0.2 - Math.floor(down * 0.2)
        if (Math.abs(across) < 0.5 && strip < 0.3) {
          color = mix(color, WHITE, 0.3)
        }
      } else {
        // The ceiling: a ladder of yellow fiber trays each side, a cross tray now and then, and
        // down the middle the strip lights.
        const across = lean * far + runner.x
        const strip = down * 0.2 - Math.floor(down * 0.2)
        color = 0x0c1226
        const off = Math.abs(across)
        if (off < 0.42 && strip < 0.3) {
          color = WHITE
        } else if (off < 0.62 && strip < 0.34) {
          color = mix(color, ICE, 0.45)
        } else if (off > 0.86 && off < 1.34) {
          const rung = down * 2.5 - Math.floor(down * 2.5)
          const rail = off < 0.92 || off > 1.28
          color = rail
            ? FIBER
            : rung < 0.22
              ? mix(FIBER, 0, 0.25)
              : mix(color, LED_GREEN, off > 1.02 && off < 1.14 ? 0.75 : 0)
        } else {
          const cross = down * 0.125 - Math.floor(down * 0.125)
          if (cross > 0.5 && cross < 0.56) {
            color = mix(FIBER, 0, 0.2)
          }
        }
      }
      plot(x, y, mix(color, BACK, fog * fog))
    }
  }
}

/** The cold air that comes up through the perforated tiles: faint streaks rising from the floor. */
function airflow() {
  const first = Math.floor(runner.gone)
  for (let step = 1; step < 26; step++) {
    const at = first + step
    for (let lane = -1; lane <= 1; lane++) {
      const seed = at * 7 + lane * 3
      const far = at + ((seed * 37) % 10) / 10 - runner.gone
      if (far < 0.5) {
        continue
      }
      const scale = focal / far
      const phase = (runner.time * 0.9 + ((seed * 53) % 17) / 17) % 1
      const across = lane * LANE + (((seed * 29) % 9) / 9 - 0.5) * 0.5
      const x = middle + (across - runner.x) * scale
      const y = horizon + (UNDER - phase * 0.9) * scale
      const tall = Math.max(1, 0.12 * scale)
      const cover = 0.5 * (1 - phase) * (1 - Math.min(1, far / 30))
      for (let dy = 0; dy < tall; dy++) {
        plot(x, y - dy, ICE, cover * (1 - dy / tall))
      }
    }
  }
}

/** A sign hung over the aisle with a row of racks' name on it, read as it comes near. */
function sign(index: number, far: number) {
  const scale = focal / far
  const name = NAMES[((index % NAMES.length) + NAMES.length) % NAMES.length] ?? ""
  const across = 2.5 * scale
  const tall = 0.44 * scale
  const left = middle - runner.x * scale - across / 2
  const top = horizon - 1.46 * scale
  const fog = Math.min(1, far / 36) ** 2
  // Its two rods up to the tray, the plate, and a green edge under it.
  box(left, top, across, tall, mix(0x111830, BACK, fog))
  box(
    left,
    top + tall - Math.max(1, tall * 0.12),
    across,
    Math.max(1, tall * 0.12),
    mix(LED_GREEN, BACK, fog),
  )
  const wide = measure(name)
  if (across > wide + 6 && tall > FONT_HEIGHT + 1) {
    label(
      Math.round(middle - runner.x * scale - wide / 2),
      Math.round(top + (tall - FONT_HEIGHT) / 2 - 1),
      name,
      WHITE,
    )
  } else {
    // Too far to read: the letters as a pale bar.
    box(
      left + across * 0.2,
      top + tall * 0.35,
      across * 0.6,
      Math.max(1, tall * 0.2),
      mix(ICE, BACK, fog),
      0.8,
    )
  }
}

/** Which of the three things an obstacle is: 0 a crash cart, 1 a fallen cable, 2 a rack's open door. */
function sort(thing: Thing) {
  // The first stretch has one of each: a cart mid-aisle, a door on the right, a cable and a cart.
  if (thing.at === 15) {
    return 0
  }
  if (thing.at === 28) {
    return 2
  }
  if (thing.at === 45) {
    return thing.lane < 0 ? 1 : 0
  }
  const turn = Math.floor(thing.at / 3) % 2
  return thing.lane === 0 ? (turn === 0 ? 0 : 1) : turn === 0 ? 2 : thing.lane > 0 ? 0 : 1
}

/** A crash cart: a monitor and a keyboard on a steel trolley, its screen lit. */
function cart(thing: Thing, far: number) {
  const scale = focal / far
  const left = middle + (thing.lane * LANE - 0.34 - runner.x) * scale
  const across = 0.68 * scale
  const bottom = horizon + UNDER * scale
  const fog = Math.min(1, far / 36) ** 2
  const paint = (color: number) => mix(color, BACK, fog)
  box(left - 1, bottom, across + 2, Math.max(1, scale * 0.05), 0, 0.45 * (1 - fog))
  // Legs and wheels, the shelf, the top, then the monitor on its post.
  const leg = Math.max(1, across * 0.07)
  box(left, bottom - 0.62 * scale, leg, 0.62 * scale, paint(0x8793ad))
  box(left + across - leg, bottom - 0.62 * scale, leg, 0.62 * scale, paint(0x8793ad))
  box(left, bottom - 0.3 * scale, across, Math.max(1, scale * 0.05), paint(0x6a7896))
  box(left - 1, bottom - 0.66 * scale, across + 2, Math.max(1, scale * 0.08), paint(0xaab6cc))
  box(
    left + across * 0.12,
    bottom - 0.72 * scale,
    across * 0.5,
    Math.max(1, scale * 0.05),
    paint(0x2a3350),
  )
  box(
    left + across * 0.46,
    bottom - 0.84 * scale,
    Math.max(1, across * 0.08),
    0.18 * scale,
    paint(0x55627f),
  )
  const screenTop = bottom - 1.28 * scale
  box(left + across * 0.1, screenTop, across * 0.8, 0.46 * scale, paint(0x0d1326))
  box(left + across * 0.14, screenTop + 0.03 * scale, across * 0.72, 0.4 * scale, paint(0x123a8a))
  // A prompt and a few lines on the screen.
  for (let line = 0; line < 4; line++) {
    const long = [0.5, 0.3, 0.6, 0.2][line] ?? 0.3
    box(
      left + across * 0.2,
      screenTop + (0.08 + line * 0.085) * scale,
      across * long,
      Math.max(1, scale * 0.03),
      paint(line === 3 ? WHITE : 0x9fd0ff),
    )
  }
  box(left, bottom - 0.04 * scale, leg * 1.4, Math.max(1, scale * 0.06), paint(0x10162a))
  box(
    left + across - leg * 1.4,
    bottom - 0.04 * scale,
    leg * 1.4,
    Math.max(1, scale * 0.06),
    paint(0x10162a),
  )
}

/** A fallen cable: a bundle hanging from the tray that loops across the lane, and a sign by it. */
function cable(thing: Thing, far: number) {
  const scale = focal / far
  const x = middle + (thing.lane * LANE - runner.x) * scale
  const bottom = horizon + UNDER * scale
  const fog = Math.min(1, far / 36) ** 2
  const thick = Math.max(1, scale * 0.07)
  // Down from the tray in a sag, then coiled on the floor.
  const steps = Math.max(8, Math.round(scale * 1.6))
  for (let step = 0; step <= steps; step++) {
    const part = step / steps
    const sway = Math.sin(runner.time * 2.2 + thing.at) * 0.05 * (1 - part)
    const cx = x + (Math.sin(part * 3.1) * 0.32 - 0.1 + sway) * scale
    const cy = horizon + (-OVER + part * (OVER + UNDER - 0.08)) * scale
    box(cx - thick / 2, cy, thick, Math.max(1, (scale * 2.6) / steps + 1), mix(FIBER, BACK, fog))
    if (step % 5 === 0) {
      box(cx - thick / 2, cy, thick, Math.max(1, thick * 0.6), mix(0x1a2036, BACK, fog))
    }
  }
  for (let turn = 0; turn < 3; turn++) {
    const reach = (0.34 - turn * 0.08) * scale
    for (let angle = 0; angle < 40; angle++) {
      const round = (angle / 40) * Math.PI * 2
      box(
        x + Math.cos(round) * reach - thick / 2,
        bottom - 0.05 * scale + Math.sin(round) * reach * 0.22 - thick / 2,
        thick,
        thick,
        mix(turn === 1 ? mix(FIBER, 0, 0.25) : FIBER, BACK, fog),
      )
    }
  }
  // Its loose end sparks.
  if (Math.sin(runner.time * 23 + thing.at) > 0.3) {
    disc(x + 0.3 * scale, bottom - 0.12 * scale, Math.max(1, scale * 0.06), WHITE, 0.9 * (1 - fog))
    disc(
      x + 0.3 * scale,
      bottom - 0.12 * scale,
      Math.max(2, scale * 0.14),
      LED_BLUE,
      0.35 * (1 - fog),
    )
  }
}

/** A rack's door swung open into the lane: a tall mesh panel on its hinge, swinging a little. */
function door(thing: Thing, far: number) {
  const scale = focal / far
  const side = thing.lane > 0 ? 1 : -1
  const fog = Math.min(1, far / 36) ** 2
  const paint = (color: number) => mix(color, BACK, fog)
  // It's hinged at the rack and reaches across the lane; how far swings with time.
  const swing = 0.86 + 0.14 * Math.sin(runner.time * 3 + thing.at)
  const hinge = middle + (side * SIDE - runner.x) * scale
  const tip = middle + (side * (SIDE - 1.2 * swing) - runner.x) * scale
  const left = Math.min(hinge, tip)
  const across = Math.abs(hinge - tip)
  const top = horizon + (UNDER - 2.2) * scale
  const tall = 2.2 * scale
  box(left, horizon + UNDER * scale, across, Math.max(1, scale * 0.05), 0, 0.4 * (1 - fog))
  box(left, top, across, tall, paint(0x2a3554))
  // Its mesh, its frame, a handle, and a stripe of warning tape at chest height.
  for (let y = 0; y < tall; y += 2) {
    for (let x = (y / 2) % 2; x < across; x += 2) {
      plot(left + x, top + y, paint(0x4b5a80))
    }
  }
  const frame = Math.max(1, scale * 0.05)
  box(left, top, across, frame, paint(0x8a97b4))
  box(left, top + tall - frame, across, frame, paint(0x8a97b4))
  box(left, top, frame, tall, paint(0x8a97b4))
  box(left + across - frame, top, frame, tall, paint(0x8a97b4))
  const band = Math.max(2, scale * 0.16)
  const tape = top + tall * 0.5
  for (let y = 0; y < band; y++) {
    for (let x = 0; x < across; x++) {
      const stripe = ((x + y) / Math.max(1.5, band * 0.7)) % 2 < 1
      plot(left + x, tape + y, paint(stripe ? 0x2a3350 : WHITE))
    }
  }
  box(
    side > 0 ? left + frame * 2 : left + across - frame * 4,
    top + tall * 0.42,
    frame * 2,
    tall * 0.06,
    paint(WHITE),
  )
}

/** A packet: a small bright square on its corner, hanging at chest height, with a glow. */
function packet(thing: Thing, far: number) {
  const scale = focal / far
  const x = middle + (thing.lane * LANE - runner.x) * scale
  const y = horizon + (0.42 + 0.05 * Math.sin(runner.time * 5 + thing.at)) * scale
  const reach = Math.max(1, 0.17 * scale)
  const fog = Math.min(1, far / 36) ** 2
  disc(x, y, reach * 2.1, PINK, 0.25 * (1 - fog))
  for (let dy = -Math.ceil(reach); dy <= Math.ceil(reach); dy++) {
    for (let dx = -Math.ceil(reach); dx <= Math.ceil(reach); dx++) {
      const inside = reach - (Math.abs(dx) + Math.abs(dy))
      if (inside >= 0) {
        plot(x + dx, y + dy, mix(inside > reach * 0.45 ? WHITE : PINK, BACK, fog))
      }
    }
  }
}

let previous = -1

function view(frame: Frame) {
  resize(frame)
  const { width, height } = size()
  const time = frame.time / 1000
  const steer =
    (frame.held("right") || frame.held("d") ? 1 : 0) -
    (frame.held("left") || frame.held("a") ? 1 : 0)
  // In steps no longer than a sixtieth, so a slow frame can't carry it through a cart.
  let owed = previous < 0 ? 0 : Math.min(0.25, time - previous)
  previous = time
  while (owed > 0) {
    const step = Math.min(owed, 1 / 60)
    advance(step, steer)
    owed -= step
  }

  middle = width / 2 - runner.speed * 1.2
  focal = width * 0.345
  // The eyes bob with the steps, faster as the pace climbs.
  horizon = height * 0.44 + Math.sin(runner.gone * 0.9) * 1.1
  clear(BACK)
  aisle(width, height)
  airflow()

  // The signs over the aisle, far to near, under whatever stands in it.
  const nearest = Math.floor(runner.gone / SIGN)
  for (let index = nearest + 3; index >= nearest; index--) {
    const far = index * SIGN + 4 - runner.gone
    if (far > 0.9 && far < 36) {
      sign(index, far)
    }
  }

  // From the far end to the near, so what's nearer covers what's behind.
  for (let index = things.length - 1; index >= 0; index--) {
    const thing = things[index] as Thing
    const far = thing.at - runner.gone
    if (far > 40 || far < -2) {
      continue
    }
    if (thing.kind === 1 && thing.met >= 0) {
      // A packet picked up: a ring that opens and fades where it was.
      const since = runner.time - thing.met
      if (since < 0.3) {
        const x = middle + (thing.lane * LANE - runner.x) * focal * 1.6
        const y = horizon + 0.42 * focal * 1.6
        for (let turn = 0; turn < 40; turn++) {
          const angle = (turn / 40) * Math.PI * 2
          const reach = 6 + since * 130
          plot(
            x + Math.cos(angle) * reach,
            y + Math.sin(angle) * reach * 0.8,
            WHITE,
            1 - since / 0.3,
          )
        }
      }
      continue
    }
    if (far < 0.32) {
      continue
    }
    if (thing.kind === 0) {
      const which = sort(thing)
      if (which === 0) {
        cart(thing, far)
      } else if (which === 1) {
        cable(thing, far)
      } else {
        door(thing, far)
      }
    } else {
      packet(thing, far)
    }
  }

  // A bump into something tints everything for a moment.
  const bump = runner.bumped >= 0 ? Math.max(0, 1 - (runner.time - runner.bumped) / 0.35) : 0
  if (bump > 0) {
    box(0, 0, width, height, WHITE, 0.25 * bump)
  }

  // The score, which jumps a little at each packet, and the pace.
  const pop = runner.last >= 0 ? Math.max(0, 1 - (runner.time - runner.last) / 0.18) : 0
  box(0, 0, width, FONT_HEIGHT + 3, BACK, 0.6)
  // The row's name, and the rack being passed, counted off as they go by.
  const after = label(3, 1, "tui-web", WHITE)
  const passing = (Math.floor(runner.gone) % 99) + 1
  label(after + 1, 1, `-${passing < 10 ? "0" : ""}${passing}`, FIBER)
  const score = `${runner.score}`
  label(width - measure(score) - 3, 1 - Math.round(pop), score, mix(LED_GREEN, WHITE, pop))
  const base = height - FONT_HEIGHT - 2
  // The pace and the lane marks, on a shaded row the width of the picture.
  box(0, base - 1, width, FONT_HEIGHT + 3, BACK, 0.6)
  const end = label(3, base, `${(pace() / PACE).toFixed(1)}x`, FIBER)
  label(end + 4, base, "pace", DIM)
  // Which lane it's in: three marks, the one it's over lit.
  for (let lane = -1; lane <= 1; lane++) {
    const lit = Math.max(0, 1 - Math.abs(runner.x / LANE - lane) * 1.6)
    box(width / 2 - 3 + lane * 10, base + 4, 6, 2, mix(0x2a3350, FIBER, lit))
  }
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
    return false
  },
})
