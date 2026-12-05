import { type Frame, matchesShortcut, runApp } from "../packages/tui/src/index.ts"
import {
  box,
  clear,
  FONT_HEIGHT,
  label,
  measure,
  mix,
  plot,
  present,
  resize,
  size,
} from "./shared/pixels.ts"

// A cluster as a city seen from above and to one side: nine nodes, each a slab with four pods on
// it, a cube apiece. A rolling deploy goes from node to node: each old pod sinks into its slab
// and a new one rises in its place.
const WHITE = 0xffffff
const DIM = 0x7d848e
const GREEN = 0x3ddc84
const RED = 0xff5f52
const BACK = 0x06080b

// Sizes in the city's own units: one is a pixel across and `TILT` of a pixel down the picture.
const TILT = 0.6
// In a window much wider than tall the city is seen from lower down, so it's flatter.
let tilt = TILT
// A pod's side, the gap between pods, a node's side and a street's width: smaller in a window
// under 180 pixels across.
let POD = 9
let GAP = 3
let NODE = POD * 2 + GAP * 3
let STREET = 5
const SLAB = 3
const TALL = 19
let podTall = TALL
const SIDE = 3
// Where the city's far corner is in the picture.
const ORIGIN_X = 90
const ORIGIN_Y = 36
let originX = ORIGIN_X
let originY = ORIGIN_Y
// How far the ground reaches past the city, and the row of the picture it stops above.
let around = 10
let floor = 1 << 30

// When the deploy reaches each node, in seconds: the first is done before the first frame.
const REACH = [-1.2, -0.45, 0.35, 0.95, 1.55, 2.15, 2.95, 3.55, 4.15]
// The order the nodes are reached in, by their place in the grid: nearest row last.
const ORDER = [0, 1, 3, 2, 4, 6, 5, 7, 8]
// The pod that comes up failing, by node and pod, and how long before it's replaced.
const BAD_NODE = 4
const BAD_POD = 2
const BAD_FOR = 1.25
const PODS = SIDE * SIDE * 4
// When the last pod is up.
const DONE = 5.0

let now = 0
// Which pixels a shadow has darkened this frame, so two shadows don't darken one twice.
let shadowed = new Uint8Array(1)

/** A point of the city in the picture: `x` to the right and down, `y` to the left and down. */
function screenX(x: number, y: number) {
  return originX + (x - y)
}
function screenY(x: number, y: number, z: number) {
  return originY + (x + y) * tilt - z
}

/**
 * A box standing on the city: its top a diamond, its two near sides under it. `lit` whitens it,
 * for the flash of a pod just up.
 */
function block(
  x: number,
  y: number,
  side: number,
  base: number,
  tall: number,
  top: number,
  left: number,
  right: number,
  lit: number = 0,
) {
  if (tall <= 0.3) {
    return
  }
  const nx = screenX(x, y)
  const ny = screenY(x, y, base + tall)
  const { width, height } = size()
  for (let dx = -side; dx < side; dx++) {
    const px = Math.round(nx + dx)
    if (px < 0 || px >= width) {
      continue
    }
    const lean = Math.abs(dx + 0.5) * tilt
    const from = Math.round(ny + lean)
    const to = Math.round(ny + side * 2 * tilt - lean)
    for (let py = from; py < to; py++) {
      if (py >= 0 && py < height) {
        // The top is a touch lighter along its far edges.
        const edge = py === from ? 0.22 : 0
        plot(px, py, mix(top, WHITE, Math.min(1, edge + lit)))
      }
    }
    const down = Math.round(tall)
    const face = dx < 0 ? left : right
    for (let step = 0; step < down; step++) {
      const py = to + step
      if (py >= 0 && py < height) {
        // A side darkens toward the ground, and has a light line under its top edge.
        const shade = step === 0 ? -0.18 : (step / Math.max(1, down)) * 0.32
        const color = shade < 0 ? mix(face, WHITE, -shade) : mix(face, 0, shade)
        plot(px, py, mix(color, WHITE, lit * 0.7))
      }
    }
  }
}

/** The shadow a box of this height throws across the slab it stands on, away from the light. */
function shadow(x: number, y: number, side: number, base: number, tall: number) {
  const { width, height } = size()
  const reach = Math.round(tall * 0.55)
  for (let step = 1; step <= reach; step++) {
    const nx = screenX(x + step, y + step * 0.25)
    const ny = screenY(x + step, y + step * 0.25, base)
    for (let dx = -side; dx < side; dx++) {
      const px = Math.round(nx + dx)
      const lean = Math.abs(dx + 0.5) * tilt
      for (let py = Math.round(ny + lean); py < Math.round(ny + side * 2 * tilt - lean); py++) {
        if (px >= 0 && py >= 0 && px < width && py < height && !shadowed[py * width + px]) {
          shadowed[py * width + px] = 1
          plot(px, py, 0, 0.42)
        }
      }
    }
  }
}

/** A spring let go at 0: from 0 up past 1 and back to rest there. */
function spring(time: number) {
  if (time <= 0) {
    return 0
  }
  return 1 - Math.exp(-9 * time) * Math.cos(15 * time)
}

function ease(value: number) {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}

/** A pod at this moment: how tall it stands, which version it is, and how fresh. */
function pod(node: number, index: number) {
  // Its turn comes a little after its node's: the four go one after another.
  const at = now - (REACH[ORDER.indexOf(node)] ?? 0) - index * 0.13
  const bad = node === BAD_NODE && index === BAD_POD
  if (at < 0) {
    return { tall: podTall, kind: 0, fresh: 0, ready: false }
  }
  if (at < 0.22) {
    return { tall: podTall * (1 - ease(at / 0.22)), kind: 0, fresh: 0, ready: false }
  }
  const up = at - 0.22
  if (bad && up < BAD_FOR) {
    // Up, failing, and then down again.
    const sink = ease((up - (BAD_FOR - 0.25)) / 0.25)
    return {
      tall: podTall * spring(up) * (1 - sink),
      kind: 2,
      fresh: Math.max(0, 1 - up * 4),
      ready: false,
    }
  }
  const since = bad ? up - BAD_FOR : up
  return {
    tall: podTall * spring(since),
    kind: 1,
    fresh: Math.max(0, 1 - since * 3.2),
    ready: since > 0.3,
  }
}

// A pod's top, left side and right side, by kind: the old version, the new, and one failing.
const TOPS = [0x8e949d, 0x66f2a6, 0xff8a7e]
const LEFTS = [0x5d636c, 0x2fbf70, 0xd63c30]
const RIGHTS = [0x3e434b, 0x1c8a4e, 0x96261e]

/** An arrow, drawn: the font has letters and digits only. */
function arrowTo(arrow: number, base: number) {
  box(arrow, base + 7, 9, 1, DIM)
  plot(arrow + 7, base + 6, DIM)
  plot(arrow + 7, base + 8, DIM)
  plot(arrow + 6, base + 5, DIM)
  plot(arrow + 6, base + 9, DIM)
}

function view(frame: Frame) {
  if (resize(frame)) {
    shadowed = new Uint8Array(size().width * size().height)
  }
  const { width, height } = size()
  now = frame.time / 1000
  // A window much wider than tall, as a pane of a split is, has the city flatter and the whole
  // height, with the numbers in the corners it leaves.
  const wide = height < width * 0.7
  const small = width < 176
  POD = small ? 8 : 9
  GAP = small ? 2 : 3
  NODE = POD * 2 + GAP * 3
  STREET = small ? 4 : 5
  const span0 = SIDE * NODE + (SIDE - 1) * STREET
  originX = wide || small ? Math.round(width / 2) : ORIGIN_X
  podTall = wide ? Math.max(10, Math.min(TALL, Math.round(height / 5))) : TALL
  originY = wide ? SLAB + podTall + 2 : small ? ORIGIN_Y - 3 : ORIGIN_Y
  // The near corner's slab ends just over the bar along the bottom.
  tilt = wide ? Math.max(0.2, Math.min(TILT, (height - 5 - SLAB - originY) / (span0 * 2))) : TILT
  around = wide ? 6 : 10
  floor = wide ? height - 4 : 1 << 30
  clear(BACK)
  shadowed.fill(0)

  // The ground: a wide dark plate with the streets' lines on it, fading at its edges.
  const span = SIDE * NODE + (SIDE - 1) * STREET
  for (let y = -around; y < span + around; y++) {
    for (let x = -around; x < span + around; x++) {
      const px = Math.round(screenX(x, y))
      const py = Math.round(screenY(x, y, 0))
      const line = (x + around) % 8 === 0 || (y + around) % 8 === 0
      const far = Math.max(
        0,
        Math.min(1, Math.min(x + around, y + around, span + around - x, span + around - y) / 9),
      )
      if (py < floor) {
        plot(px, py, line ? 0x1b2129 : 0x0d1116, far)
      }
      if (py + 1 < floor) {
        plot(px, py + 1, line ? 0x1b2129 : 0x0d1116, far * 0.6)
      }
    }
  }

  let ready = 0
  let failing = false
  // From the far corner to the near one, so what's nearer covers what's behind it.
  for (let sum = 0; sum <= (SIDE - 1) * 2; sum++) {
    for (let row = 0; row < SIDE; row++) {
      const column = sum - row
      if (column < 0 || column >= SIDE) {
        continue
      }
      const node = row * SIDE + column
      const x = column * (NODE + STREET)
      const y = row * (NODE + STREET)
      // The node's slab: lit along its rim while the deploy is on it.
      const turn = now - (REACH[ORDER.indexOf(node)] ?? 0)
      const busy = turn > 0 && turn < 1.1 ? Math.sin((turn / 1.1) * Math.PI) : 0
      block(
        x,
        y,
        NODE,
        0,
        SLAB,
        mix(0x232a33, GREEN, busy * 0.3),
        mix(0x161b22, GREEN, busy * 0.25),
        0x0f1318,
      )
      const pods = [0, 1, 2, 3].map((index) => pod(node, index))
      pods.forEach((item, index) => {
        const px = x + GAP + (index % 2) * (POD + GAP)
        const py = y + GAP + Math.floor(index / 2) * (POD + GAP)
        shadow(px, py, POD, SLAB, item.tall)
      })
      pods.forEach((item, index) => {
        const px = x + GAP + (index % 2) * (POD + GAP)
        const py = y + GAP + Math.floor(index / 2) * (POD + GAP)
        // Once every pod is up, a band of light crosses the city, again and again.
        const band = (px + py) / 90 - (((now - DONE) * 0.9) % 1.6)
        const sweep = now > DONE && item.kind === 1 ? 0.5 * Math.max(0, 1 - Math.abs(band) * 5) : 0
        // A failing pod blinks.
        const blink = item.kind === 2 ? 0.25 + 0.25 * Math.sin(now * 22) : 0
        block(
          px,
          py,
          POD,
          SLAB,
          item.tall,
          TOPS[item.kind] ?? 0,
          LEFTS[item.kind] ?? 0,
          RIGHTS[item.kind] ?? 0,
          Math.min(1, item.fresh * 0.8 + blink + sweep),
        )
        if (item.kind === 1 && item.ready) {
          ready++
        }
        if (item.kind === 2) {
          failing = true
        }
        // A new pod's light: a small bright dot on its left side.
        if (item.kind === 1 && item.tall > 6) {
          const lx = Math.round(screenX(px, py + POD) + 2)
          const ly = Math.round(screenY(px, py + POD, SLAB + item.tall) + 4)
          plot(lx, ly, 0xeafff2, 0.5 + 0.5 * Math.sin(now * 6 + node * 2 + index))
        }
      })
    }
  }

  const done = ready === PODS
  const state = failing ? "1 pod failing" : done ? "rolled out" : "rolling"
  const stateColor = failing ? RED : done ? GREEN : DIM
  const count = `${ready}/${PODS}`
  if (wide) {
    // A corner each: the name, the state, the versions and the count; the bar along the bottom.
    label(2, 0, "tui-web", WHITE)
    // The far corner's pods leave less room up here than the long form of the state takes.
    const short = failing ? "1 failing" : state
    label(width - measure(short) - 2, 0, short, stateColor)
    const base = height - FONT_HEIGHT - 3
    const from = label(2, base, "v41", done ? DIM : WHITE)
    arrowTo(from + 4, base)
    const to = label(from + 17, base, "v42", GREEN)
    // The count sits beside the versions: the corner is the frame rate's.
    label(to + 8, base, count, WHITE)
    box(0, height - 2, width, 2, 0x1a1f26)
    box(0, height - 2, Math.round((width * ready) / PODS), 2, GREEN)
    if (failing) {
      box(Math.round((width * ready) / PODS), height - 2, Math.ceil(width / PODS), 2, RED)
    }
    present(frame)
    return
  }
  // The header, and under the city the deploy's progress.
  const after = label(3, 1, "tui-web", WHITE)
  label(after + 4, 1, "rollout", DIM)
  const base = height - FONT_HEIGHT * 2 - 8
  const from = label(3, base, "v41", done ? DIM : WHITE)
  arrowTo(from + 4, base)
  label(from + 17, base, "v42", GREEN)
  label(width - measure(state) - 3, base, state, stateColor)
  const bar = height - FONT_HEIGHT - 3
  const end = label(3, bar, count, WHITE)
  label(end + 4, bar, "pods", DIM)
  const left = end + 4 + measure("pods") + 6
  // The bar stops short of the corner, which is the frame rate's.
  const room = width - left - 4 - measure("60 fps") - 6
  box(left, bar + 4, room, 6, 0x1a1f26)
  box(left, bar + 4, Math.round((room * ready) / PODS), 6, GREEN)
  if (failing) {
    box(left + Math.round((room * ready) / PODS), bar + 4, Math.ceil(room / PODS), 6, RED)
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
