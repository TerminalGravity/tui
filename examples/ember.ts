import {
  type Color,
  createCamera,
  createFixedStep,
  createSprite,
  createTilemap,
  drawSprite,
  drawTilemap,
  type Frame,
  Hit,
  lerp,
  matchesShortcut,
  moveBody,
  overlaps,
  type Paint,
  type Rect,
  runApp,
  type Sprite,
  split,
  text,
  touches,
} from "../packages/tui/src/index.ts"

// A dark cave: fly through it, light every ember, and shoot the drones before they lunge. It
// plays by itself until a key is held, and again after a while with none.
const WHITE = "#ededed"
const GRAY = "#8f8f8f"
const AMBER = "#f5a623"
const BLUE = "#52a8ff"
const GREEN = "#3ecf8e"
const RED = "#ff5c5c"
const TEAL = "#0ac7b4"

const CAVE = [
  "################################################################################################################",
  "##################################################        #####         ########################################",
  "##########             ##############         ####        #####                    #############################",
  "########     *          ####     ##            ###        #####                        #########################",
  "########                                        #    *   #######       *               ####            #########",
  "########                  *      d        *              #######                 d  *  ####                  ###",
  "########                                                  ######                       ####              *    ##",
  "##########                          #                     ######                      #####                   ##",
  "##############           ###############                  #######              ###############      #####     ##",
  "###############     *    ################            ################         ################  *   #####     ##",
  "###############          ################            ################         ################      ####      ##",
  "###############        #################            ############                    #########                 ##",
  "###############        #######       ###             ##########                     ####               d      ##",
  "###        ###         #######       ###    d                            d                *                   ##",
  "##         ###              #     *  ####             *            *                                          ##",
  "##         ###                       #####                             ########                               ##",
  "##       #####           *           #####                 d            ######                 d              ##",
  "##        ####                       #####     ##                                  *         ##          *    ##",
  "##   @                           #########     ##                       *                    ##               ##",
  "##          *                   ###############################                              ##              ###",
  "###                  ###########################################                      #################     ####",
  "################################################################################################################",
]

const ROCK = "#1a1a1a"
const EDGE = "#454545"
const WARM = "#8a5a12"
const map = createTilemap(CAVE, {
  "#": { char: "█", fg: ROCK, solid: true },
  // Rock at the cave's edge: its side, its top and its bottom, a pixel of edge on each.
  "%": { char: "█", fg: EDGE, solid: true },
  t: { char: "▀", fg: EDGE, bg: ROCK, solid: true },
  b: { char: "▄", fg: EDGE, bg: ROCK, solid: true },
  // The same three in an ember's light.
  w: { char: "█", fg: WARM, solid: true },
  T: { char: "▀", fg: WARM, bg: ROCK, solid: true },
  B: { char: "▄", fg: WARM, bg: ROCK, solid: true },
  // An ember, unlit and lit, where the player starts, and where a drone does.
  "*": { char: " " },
  o: { char: " " },
  "@": { char: " " },
  d: { char: " " },
})
for (let y = 0; y < map.rows; y++) {
  for (let x = 0; x < map.columns; x++) {
    if (!map.solid(x, y)) {
      continue
    }
    const above = !map.solid(x, y - 1)
    const below = !map.solid(x, y + 1)
    if (!map.solid(x - 1, y) || !map.solid(x + 1, y) || (above && below)) {
      map.set(x, y, "%")
    } else if (above || below) {
      map.set(x, y, above ? "t" : "b")
    }
  }
}

// Pixel art, two pixels to a cell: `▀` in the upper pixel's color on the lower's. Each row of
// `art` is a row of pixels, and each character one of `colors`. The second sprite is the same
// picture a pixel down, to draw a thing half a cell lower.
interface Pixels {
  top: Sprite
  low: Sprite
}

function half(art: readonly string[], colors: Record<string, Color>, shift: number) {
  const palette: Record<string, Paint> = {}
  const pairs: string[] = []
  const lines: string[] = []
  for (let y = -shift; y < art.length; y += 2) {
    const upper = y < 0 ? "" : (art[y] ?? "")
    const lower = art[y + 1] ?? ""
    let line = ""
    for (let x = 0; x < Math.max(upper.length, lower.length); x++) {
      const above = upper.charAt(x).trim()
      const below = lower.charAt(x).trim()
      if (above === "" && below === "") {
        line += " "
        continue
      }
      let index = pairs.indexOf(above + "/" + below)
      if (index < 0) {
        index = pairs.length
        pairs.push(above + "/" + below)
        const fg = colors[above === "" ? below : above] ?? "default"
        palette[String.fromCharCode(65 + index)] =
          above === ""
            ? { char: "▄", fg }
            : below === ""
              ? { char: "▀", fg }
              : { char: "▀", fg, bg: colors[below] ?? "default" }
      }
      line += String.fromCharCode(65 + index)
    }
    lines.push(line)
  }
  return createSprite(lines, palette)
}

function pixels(art: readonly string[], colors: Record<string, Color>): Pixels {
  return { top: half(art, colors, 0), low: half(art, colors, 1) }
}

function mirror(art: readonly string[]) {
  return art.map((row) => Array.from(row).toReversed().join(""))
}

/** Draws pixel art with its top left at a cell across and half a cell down, rounded. */
function drawPixels(frame: Frame, art: Pixels, x: number, y: number, clip: Rect) {
  const pixel = Math.round(y * 2)
  drawSprite(frame, (pixel & 1) === 0 ? art.top : art.low, x, pixel >> 1, clip)
}

const SHIP = ["gw   ", "awwbn", "gw   "]
const shipColors: Record<string, Color> = { g: GRAY, w: WHITE, b: BLUE, n: "#c9c9c9", a: AMBER }
const shipArt = [pixels(mirror(SHIP), shipColors), pixels(SHIP, shipColors)]
const DRONE = [" ttt ", "tsest", "ttttt", " k k "]
const droneArt = pixels(DRONE, { t: TEAL, s: "#7ae8dc", e: WHITE, k: "#07776c" })
// A drone winding up to lunge: its eye goes amber, then its claws, then all of it.
const warmArt = pixels(DRONE, { t: TEAL, s: "#7ae8dc", e: AMBER, k: "#07776c" })
const hotArt = pixels(DRONE, { t: TEAL, s: AMBER, e: "#ffc65c", k: AMBER })
const madArt = pixels(DRONE, { t: "#d98a1f", s: "#ffc65c", e: "#fff3c4", k: RED })
const struckArt = pixels(DRONE, { t: WHITE, s: WHITE, e: WHITE, k: WHITE })
const EMBER = [" x ", "xcx", " x "]
const unlitArt = pixels(EMBER, { x: "#5c5c5c", c: GRAY })
const litArt = pixels(EMBER, { x: AMBER, c: "#fff3c4" })
const glowArt = pixels(EMBER, { x: "#ffc65c", c: WHITE })
const BOLT = ["aaw"]
const boltColors: Record<string, Color> = { a: AMBER, w: "#fff3c4" }
const boltArt = [pixels(mirror(BOLT), boltColors), pixels(BOLT, boltColors)]

// What a particle is drawn with as it ages: a pixel of each color, from new to old.
function ramp(colors: Color[]) {
  return colors.map((color) => pixels(["x"], { x: color }))
}
const FIRE = 0
const ICE = 1
const HURT = 2
const DUST = 3
const ramps = [
  ramp(["#fff3c4", "#ffc65c", AMBER, "#a96c0b", "#5c3a06"]),
  ramp(["#d8fffa", "#7ae8dc", TEAL, "#07776c", "#043f3a"]),
  ramp([WHITE, RED, "#b03a3a", "#5e1f1f"]),
  ramp([GRAY, "#5c5c5c", "#3d3d3d", "#2a2a2a"]),
]

// A number from 0 to 1, the same ones in every run, so the game plays the same way each time.
let seed = 7
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0
  return (seed >>> 0) / 4294967296
}

const MOST = 192
const dots = {
  x: new Float32Array(MOST),
  y: new Float32Array(MOST),
  vx: new Float32Array(MOST),
  vy: new Float32Array(MOST),
  age: new Float32Array(MOST),
  life: new Float32Array(MOST),
  ramp: new Uint8Array(MOST),
  next: 0,
}

/** A particle: where it is and how fast, in cells a second, how long it lasts, and its colors. */
function spark(x: number, y: number, vx: number, vy: number, life: number, kind: number) {
  const at = dots.next
  dots.next = (at + 1) % MOST
  dots.x[at] = x
  dots.y[at] = y
  dots.vx[at] = vx
  dots.vy[at] = vy
  dots.age[at] = 0
  dots.life[at] = life
  dots.ramp[at] = kind
}

/** Particles in every direction from a point. A cell is two pixels tall, so they go half as fast down. */
function burst(x: number, y: number, count: number, speed: number, life: number, kind: number) {
  for (let index = 0; index < count; index++) {
    const angle = ((index + random()) / count) * Math.PI * 2
    const pace = speed * (0.45 + 0.75 * random())
    spark(
      x,
      y,
      Math.cos(angle) * pace,
      Math.sin(angle) * pace * 0.5,
      life * (0.5 + 0.7 * random()),
      kind,
    )
  }
}

// The scores that rise from a hit.
const POPS = 6
const pops = {
  label: ["", "", "", "", "", ""],
  x: new Float32Array(POPS),
  y: new Float32Array(POPS),
  age: new Float32Array(POPS).fill(9),
  color: [AMBER, AMBER, AMBER, AMBER, AMBER, AMBER] as Color[],
  next: 0,
}

function pop(x: number, y: number, label: string, color: Color) {
  const at = pops.next
  pops.next = (at + 1) % POPS
  pops.label[at] = label
  pops.x[at] = x
  pops.y[at] = y
  pops.age[at] = 0
  pops.color[at] = color
}

const ACCEL = 120
const TOP_SPEED = 20
const DRAG = 7
const RELOAD = 0.15
const BOLT_SPEED = 80
const SIGHT = 18
const CHARGE = 1

const start = map.find("@")[0] ?? { x: 4, y: 4 }
// Each thing's box is a Rect of its own, which moveBody moves and stops.
const ship = {
  box: { x: start.x, y: start.y - 0.5, columns: 5, rows: 1.5 },
  fromX: start.x,
  fromY: start.y - 0.5,
  vx: 0,
  vy: 0,
  facing: 1,
  reload: 0,
  shield: 3,
  // Seconds left: of not being hurt again after a hit, and of being wrecked.
  safe: 0,
  wrecked: 0,
}
// What a drone is doing: swaying at home, flying back there, flying to the ship, winding up,
// lunging, resting after a lunge, or shattered.
const PATROL = 0
const RETURN = 1
const HUNT = 2
const CHARGING = 3
const LUNGE = 4
const REST = 5
const GONE = 6
const drones = map.find("d").map((at, index) => ({
  box: { x: at.x, y: at.y, columns: 5, rows: 2 },
  fromX: at.x,
  fromY: at.y,
  homeX: at.x,
  homeY: at.y,
  vx: index % 2 === 0 ? 5 : -5,
  vy: 0,
  state: PATROL,
  // Seconds left in its state, of the flash a hit leaves, and before it may wind up again.
  left: 0,
  struck: 0,
  calm: 0,
  hits: 2,
  // How many cells its way to the ship is, or -1 with none.
  far: -1,
  // Where it was half a second ago, and the seconds it flies another way after it got nowhere.
  markX: at.x,
  markY: at.y,
  mark: 0,
  stray: 0,
}))
const BOLTS = 8
const bolts = Array.from({ length: BOLTS }, () => ({
  box: { x: 0, y: 0, columns: 3, rows: 0.5 },
  fromX: 0,
  way: 1,
  left: 0,
}))
const embers = map.find("*")
// What the keys hold, or what the pilot of the demo does.
const pad = { x: 0, y: 0, fire: false }
// Where the camera looks, which runs ahead of the ship.
const look = { x: start.x, y: start.y, fromX: start.x, fromY: start.y }
// How far ahead of the ship it looks: `at` follows `to` on a spring that doesn't overshoot, and
// `to` turns only once a direction has been held for a moment.
const lead = { at: 7, to: 7, v: 0, way: 0, held: 0 }
let demo = true
let quiet = 0
let clock = 0
let score = 0
let scored = 9
let lit = 0
let cleared = 0
let shake = 0
let turn = 0
// The ticks the demo's pilot has faced a drone, or below 0, the ticks it still ignores them.
let patience = 0
// A cell, to test the ship against one ember.
const cell: Rect = { x: 0, y: 0, columns: 1, rows: 1 }

// The pilot's chart: how many cells the ship is from the nearest unlit ember, from each cell
// its top left can be in, and -1 where it can't be. The ship has a cell to spare across.
const fits = new Uint8Array(map.columns * map.rows)
const chart = new Int16Array(map.columns * map.rows)
const queue = new Int32Array(map.columns * map.rows)
for (let y = 0; y < map.rows; y++) {
  for (let x = 0; x < map.columns; x++) {
    let free = 1
    for (let part = 0; part < 12; part++) {
      if (map.solid(x + (part % 6), y + Math.floor(part / 6))) {
        free = 0
      }
    }
    fits[y * map.columns + x] = free
  }
}

/** Fills a chart outward from the cells already in the queue, through the cells of `open`. */
function spread(way: Int16Array, open: Uint8Array, tail: number) {
  for (let head = 0; head < tail; head++) {
    const at = queue[head] ?? 0
    const far = (way[at] ?? 0) + 1
    for (let side = 0; side < 4; side++) {
      const to = at + (side === 0 ? 1 : side === 1 ? -1 : side === 2 ? map.columns : -map.columns)
      if (to >= 0 && to < way.length && open[to] === 1 && way[to] === -1) {
        way[to] = far
        queue[tail++] = to
      }
    }
  }
}

function survey() {
  chart.fill(-1)
  let tail = 0
  for (const ember of embers) {
    if (map.get(ember.x, ember.y) !== "*") {
      continue
    }
    for (let part = 0; part < 8; part++) {
      const at = (ember.y - Math.floor(part / 4)) * map.columns + ember.x - 1 - (part % 4)
      if (at >= 0 && fits[at] === 1 && chart[at] === -1) {
        chart[at] = 0
        queue[tail++] = at
      }
    }
  }
  spread(chart, fits, tail)
}

// Where a drone's top left can be, the drones' way to the ship, and each drone's way home.
const room = new Uint8Array(map.columns * map.rows)
for (let y = 0; y < map.rows; y++) {
  for (let x = 0; x < map.columns; x++) {
    let free = 1
    for (let part = 0; part < 10; part++) {
      if (map.solid(x + (part % 5), y + Math.floor(part / 5))) {
        free = 0
      }
    }
    room[y * map.columns + x] = free
  }
}
const trail = new Int16Array(map.columns * map.rows)
const homes = drones.map((drone) => {
  const way = new Int16Array(map.columns * map.rows).fill(-1)
  const at = drone.homeY * map.columns + drone.homeX
  way[at] = 0
  queue[0] = at
  spread(way, room, 1)
  return way
})

/** Charts the drones' way to the ship, from the cell the ship is in. */
function track() {
  trail.fill(-1)
  const at = Math.floor(ship.box.y) * map.columns + Math.floor(ship.box.x)
  if (room[at] === 1) {
    trail[at] = 0
    queue[0] = at
    spread(trail, room, 1)
  }
}

// The next cell down a chart from a body's cell, and how far the body's own cell is, or -1.
const goal = { x: 0, y: 0, far: -1 }
function next(way: Int16Array, body: Rect) {
  const column = Math.floor(body.x)
  const row = Math.floor(body.y)
  goal.x = column
  goal.y = row
  goal.far = way[row * map.columns + column] ?? -1
  let best = goal.far
  for (let side = 0; side < 4 && best > 0; side++) {
    const x = column + (side === 0 ? 1 : side === 1 ? -1 : 0)
    const y = row + (side === 2 ? 1 : side === 3 ? -1 : 0)
    const far = way[y * map.columns + x] ?? -1
    if (far >= 0 && far < best) {
      best = far
      goal.x = x
      goal.y = y
    }
  }
}

/** Moves a body toward the goal, at most `speed` cells a second; it slides along what it hits. */
function glide(body: Rect, speed: number, seconds: number) {
  const reach = speed * seconds
  const dx = Math.max(-reach, Math.min(reach, goal.x - body.x))
  const dy = Math.max(-reach / 2, Math.min(reach / 2, goal.y - body.y))
  return moveBody(map, body, dx, dy)
}

/** Whether a drone's whole box has a straight, open way to the ship. */
function aimed(body: Rect) {
  const box = ship.box
  return (
    clear(body.x + 2.5, body.y + 1, box.x + 2.5, box.y + 0.75) &&
    clear(body.x + 0.2, body.y + 0.2, box.x + 0.2, box.y + 0.1) &&
    clear(body.x + 4.8, body.y + 1.8, box.x + 4.8, box.y + 1.4)
  )
}

/** Whether nothing solid is between two points. */
function clear(fromX: number, fromY: number, toX: number, toY: number) {
  const steps = Math.ceil(Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY)) * 2)
  for (let step = 1; step < steps; step++) {
    if (map.solid(lerp(fromX, toX, step / steps), lerp(fromY, toY, step / steps))) {
      return false
    }
  }
  return true
}

/** Which way to push to get to `to` from `from` at speed `v`, given how far the drag carries. */
function steer(from: number, to: number, v: number, slack: number) {
  const off = to - from - v / DRAG
  return Math.abs(off) < slack ? 0 : Math.sign(off)
}

/** The demo's pilot: it shoots a drone that sees it, and flies to the nearest unlit ember. */
function pilot() {
  const box = ship.box
  pad.x = 0
  pad.y = 0
  pad.fire = false
  // The nearest drone it can hit from about where it is; the others it flies on from.
  let target = -1
  let nearest = SIGHT
  for (let index = 0; index < drones.length; index++) {
    const drone = drones[index]
    if (!drone || drone.state === GONE) {
      continue
    }
    const dx = Math.abs(drone.box.x - box.x)
    const dy = Math.abs(drone.box.y + 0.5 - box.y)
    if (
      dx < nearest &&
      dy < 4 &&
      clear(box.x + 2.5, box.y + 0.75, drone.box.x + 2.5, drone.box.y + 1)
    ) {
      target = index
      nearest = dx
    }
  }
  // A drone it can't get a shot at for a while, it leaves for a while.
  patience = target >= 0 || patience < 0 ? patience + 1 : Math.max(0, patience - 0.25)
  if (patience > 90) {
    patience = -150
  }
  const drone = drones[target]
  if (drone) {
    const dx = drone.box.x - box.x
    const dy = drone.box.y + 0.5 - box.y
    pad.fire = dy > -0.9 && dy < 1.4 && Math.sign(dx) === ship.facing
    if (patience >= 0) {
      pad.y = steer(box.y, drone.box.y + 0.25, ship.vy, 0.3)
      if (Math.sign(dx) !== ship.facing) {
        pad.x = Math.sign(dx)
      }
      return
    }
  }
  // The cell it's in, or the one beside it that it fits in and that's nearest an ember.
  let column = Math.floor(box.x)
  let row = Math.floor(box.y)
  let best = -1
  for (let part = 0; part < 6; part++) {
    const x = Math.floor(box.x) - (part % 2)
    const y = Math.floor(box.y) + (part >> 1 === 2 ? 1 : -(part >> 1))
    const far = chart[y * map.columns + x] ?? -1
    if (far >= 0 && (best < 0 || far < best)) {
      best = far
      column = x
      row = y
    }
  }
  let toX = column
  let toY = row
  for (let side = 0; side < 4; side++) {
    const x = column + (side === 0 ? 1 : side === 1 ? -1 : 0)
    const y = row + (side === 2 ? 1 : side === 3 ? -1 : 0)
    const far = chart[y * map.columns + x] ?? -1
    if (far >= 0 && (best < 0 || far < best)) {
      best = far
      toX = x
      toY = y
    }
  }
  // Straight on while the way keeps getting shorter, so it flies at speed and brakes late.
  const stepX = toX - column
  const stepY = toY - row
  for (let ahead = 0; ahead < 12 && best > 0; ahead++) {
    const far = chart[(toY + stepY) * map.columns + toX + stepX] ?? -1
    if (far < 0 || far >= best) {
      break
    }
    best = far
    toX += stepX
    toY += stepY
  }
  pad.x = steer(box.x, toX + 0.5, ship.vx, 0.3)
  pad.y = steer(box.y, toY + 0.25, ship.vy, 0.2)
}

/** Lights the rock's edge near an ember, or puts it out: `from` and `to` are its three tiles. */
function glow(x: number, y: number, from: string, to: string) {
  for (let row = y - 3; row <= y + 3; row++) {
    for (let column = x - 7; column <= x + 7; column++) {
      const index = from.indexOf(map.get(column, row) || " ")
      if (index >= 0 && Math.hypot(column - x, (row - y) * 2) < 7.5) {
        map.set(column, row, to.charAt(index))
      }
    }
  }
}

/** Starts the cave again: with the score kept after it's all lit, or from nothing after a wreck. */
function restart(keep: boolean) {
  for (const ember of embers) {
    glow(ember.x, ember.y, "wTB", "%tb")
    map.set(ember.x, ember.y, "*")
  }
  for (const drone of drones) {
    drone.box.x = drone.homeX
    drone.box.y = drone.homeY
    drone.fromX = drone.homeX
    drone.fromY = drone.homeY
    drone.state = PATROL
    drone.hits = 2
    drone.stray = 0
    drone.calm = 0
  }
  for (const bolt of bolts) {
    bolt.left = 0
  }
  ship.box.x = start.x
  ship.box.y = start.y - 0.5
  ship.fromX = ship.box.x
  ship.fromY = ship.box.y
  ship.vx = 0
  ship.vy = 0
  ship.facing = 1
  ship.shield = 3
  ship.safe = 1.5
  ship.wrecked = 0
  lead.at = 7
  lead.to = 7
  lead.v = 0
  look.x = start.x + 2.5 + lead.at
  look.y = start.y
  look.fromX = look.x
  look.fromY = look.y
  lit = 0
  cleared = 0
  if (!keep) {
    score = 0
  }
  survey()
}

function shatter(index: number, points: number) {
  const drone = drones[index]
  if (!drone) {
    return
  }
  const x = drone.box.x + 2.5
  const y = drone.box.y + 1
  burst(x, y, 16, 26, 0.55, ICE)
  burst(x, y, 8, 14, 0.4, FIRE)
  drone.state = GONE
  drone.left = 7
  if (points > 0) {
    score += points
    scored = 0
    pop(x - 2, y - 1.5, `+${points}`, TEAL)
  }
}

function tick(seconds: number) {
  clock += seconds
  quiet += seconds
  scored += seconds
  shake = Math.max(0, shake - seconds)
  if (!demo && quiet > 12) {
    demo = true
  }
  const box = ship.box
  ship.fromX = box.x
  ship.fromY = box.y
  look.fromX = look.x
  look.fromY = look.y

  for (let at = 0; at < MOST; at++) {
    const age = (dots.age[at] ?? 0) + seconds
    dots.age[at] = age
    if (age < (dots.life[at] ?? 0)) {
      const slow = 1 - 2.5 * seconds
      dots.vx[at] = (dots.vx[at] ?? 0) * slow
      dots.vy[at] = (dots.vy[at] ?? 0) * slow + 6 * seconds
      dots.x[at] = (dots.x[at] ?? 0) + (dots.vx[at] ?? 0) * seconds
      dots.y[at] = (dots.y[at] ?? 0) + (dots.vy[at] ?? 0) * seconds
      if (map.solid(dots.x[at] ?? 0, dots.y[at] ?? 0)) {
        dots.life[at] = 0
      }
    }
  }
  for (let at = 0; at < POPS; at++) {
    pops.age[at] = (pops.age[at] ?? 0) + seconds
  }

  if (cleared > 0) {
    // Every ember is lit: sparks from each of them, then the cave starts again.
    cleared -= seconds
    const ember = embers[Math.floor(random() * embers.length)]
    if (ember && random() < 0.5) {
      burst(ember.x + 0.5, ember.y + 0.5, 6, 12, 0.6, FIRE)
    }
    if (cleared <= 0) {
      restart(true)
      return
    }
  }
  if (ship.wrecked > 0) {
    ship.wrecked -= seconds
    if (ship.wrecked <= 0) {
      restart(false)
    }
  } else {
    if (demo) {
      pilot()
    }
    ship.safe = Math.max(0, ship.safe - seconds)
    ship.reload = Math.max(0, ship.reload - seconds)
    if (pad.x !== 0) {
      ship.facing = pad.x
      ship.vx += pad.x * ACCEL * seconds
      // The engine's flame, behind the ship.
      if (random() < 0.6) {
        const tail = pad.x > 0 ? box.x - 0.5 : box.x + 5.5
        spark(tail, box.y + 0.5 + random() * 0.5, -pad.x * (6 + 8 * random()), 0, 0.22, FIRE)
      }
    } else {
      ship.vx -= ship.vx * Math.min(1, DRAG * seconds)
    }
    if (pad.y !== 0) {
      ship.vy += pad.y * ACCEL * 0.5 * seconds
    } else {
      ship.vy -= ship.vy * Math.min(1, DRAG * seconds)
    }
    ship.vx = Math.max(-TOP_SPEED, Math.min(TOP_SPEED, ship.vx))
    ship.vy = Math.max(-TOP_SPEED / 2, Math.min(TOP_SPEED / 2, ship.vy))
    const hit = moveBody(map, box, ship.vx * seconds, ship.vy * seconds)
    if (hit & (Hit.left | Hit.right)) {
      ship.vx = 0
    }
    if (hit & (Hit.top | Hit.bottom)) {
      ship.vy = 0
    }

    if (pad.fire && ship.reload === 0) {
      ship.reload = RELOAD
      for (const bolt of bolts) {
        if (bolt.left <= 0) {
          // It starts inside the ship, which is in the open, so rock beside the ship stops it.
          bolt.box.x = ship.facing > 0 ? box.x + 2 : box.x
          bolt.box.y = box.y + 0.5
          bolt.fromX = bolt.box.x
          bolt.way = ship.facing
          bolt.left = 0.5
          ship.vx -= ship.facing * 2
          break
        }
      }
    }

    if (touches(map, box, "*")) {
      for (const ember of embers) {
        cell.x = ember.x
        cell.y = ember.y
        if (map.get(ember.x, ember.y) === "*" && overlaps(box, cell)) {
          map.set(ember.x, ember.y, "o")
          glow(ember.x, ember.y, "%tb", "wTB")
          burst(ember.x + 0.5, ember.y + 0.5, 12, 16, 0.5, FIRE)
          pop(ember.x - 1, ember.y - 1.5, "+50", AMBER)
          score += 50
          scored = 0
          lit++
        }
      }
      survey()
      if (lit === embers.length) {
        cleared = 3
        score += 500
      }
    }
  }
  if (pad.x !== lead.way) {
    lead.way = pad.x
    lead.held = 0
  }
  lead.held += seconds
  if (pad.x !== 0 && lead.held > 0.25) {
    lead.to = pad.x * 7
  }
  lead.v += (9 * (lead.to - lead.at) - 6 * lead.v) * seconds
  lead.at += lead.v * seconds
  look.x = box.x + 2.5 + lead.at
  look.y += (box.y + 0.75 - look.y) * Math.min(1, 8 * seconds)

  for (const bolt of bolts) {
    if (bolt.left <= 0) {
      continue
    }
    bolt.left -= seconds
    bolt.fromX = bolt.box.x
    // A cell at a time, so it can't pass through a drone or a wall.
    for (let reach = BOLT_SPEED * seconds; reach > 0 && bolt.left > 0; reach -= 1) {
      bolt.box.x += bolt.way * Math.min(1, reach)
      const tip = bolt.way > 0 ? bolt.box.x + 2.5 : bolt.box.x + 0.5
      if (map.solid(tip, bolt.box.y)) {
        burst(tip - bolt.way, bolt.box.y + 0.25, 4, 10, 0.25, FIRE)
        bolt.left = 0
      }
      for (let index = 0; index < drones.length && bolt.left > 0; index++) {
        const drone = drones[index]
        if (!drone || drone.state === GONE || !overlaps(bolt.box, drone.box)) {
          continue
        }
        bolt.left = 0
        drone.hits--
        drone.struck = 0.09
        moveBody(map, drone.box, bolt.way * 0.8, 0)
        burst(tip, bolt.box.y + 0.25, 5, 12, 0.3, FIRE)
        if (drone.hits <= 0) {
          shatter(index, 100)
        }
      }
    }
  }

  turn++
  if (turn % 15 === 0) {
    track()
  }
  const live = ship.wrecked <= 0 && cleared <= 0
  let winding = 0
  for (const drone of drones) {
    winding += drone.state === CHARGING || drone.state === LUNGE ? 1 : 0
  }
  for (let index = 0; index < drones.length; index++) {
    const drone = drones[index]
    if (!drone) {
      continue
    }
    const body = drone.box
    drone.fromX = body.x
    drone.fromY = body.y
    drone.left -= seconds
    drone.struck -= seconds
    drone.calm -= seconds
    const dx = box.x + 2.5 - (body.x + 2.5)
    const dy = box.y + 0.75 - (body.y + 1)
    if (drone.state === GONE) {
      // It comes back where it started, once the ship is away from there.
      if (drone.left <= 0 && Math.abs(drone.homeX - box.x) > 24) {
        body.x = drone.homeX
        body.y = drone.homeY
        drone.fromX = drone.homeX
        drone.fromY = drone.homeY
        drone.state = PATROL
        drone.hits = 2
        drone.stray = 0
        burst(drone.homeX + 2.5, drone.homeY + 1, 10, 10, 0.4, ICE)
      }
      continue
    }
    drone.far = trail[Math.floor(body.y) * map.columns + Math.floor(body.x)] ?? -1
    const near = live && drone.far >= 0 && drone.far < 26
    if (drone.state === PATROL || drone.state === RETURN || drone.state === HUNT) {
      // It winds up only with room beside it and a straight, open way to the ship.
      const ready =
        near &&
        winding < 1 &&
        drone.calm <= 0 &&
        Math.abs(dx) < 15 &&
        Math.abs(dy) < 5 &&
        !map.solid(body.x - 0.6, body.y + 1) &&
        !map.solid(body.x + 5.6, body.y + 1) &&
        aimed(body)
      if (ready) {
        drone.state = CHARGING
        drone.left = CHARGE
        drone.stray = 0
        winding++
      } else if (drone.stray > 0) {
        drone.stray -= seconds
        moveBody(map, body, drone.vx * seconds, drone.vy * seconds)
      } else if (drone.state === PATROL) {
        const hit = moveBody(map, body, drone.vx * seconds, 0)
        if (hit !== 0) {
          drone.vx = -drone.vx
        } else if (Math.abs(body.x - drone.homeX) > 6) {
          drone.vx = body.x > drone.homeX ? -4 : 4
        }
        if (near) {
          drone.state = HUNT
        }
      } else {
        const hunting = drone.state === HUNT
        next(hunting ? trail : (homes[index] ?? trail), body)
        if (hunting && !(live && drone.far >= 0 && drone.far < 36)) {
          drone.state = RETURN
        } else if (!hunting && near) {
          drone.state = HUNT
        } else if (!hunting && goal.far === 0 && body.x === goal.x && body.y === goal.y) {
          drone.state = PATROL
          drone.vx = index % 2 === 0 ? 4 : -4
        } else if (goal.far < 0) {
          drone.mark = 1
        } else if (!hunting || goal.far > 9) {
          // A hunter stops some cells short, and waits there for its way to open.
          glide(body, hunting ? 7 : 5, seconds)
          drone.mark += seconds
        }
        if (drone.mark >= 0.5) {
          // It got nowhere in half a second: another way for a moment, then it tries again.
          if (Math.hypot(body.x - drone.markX, (body.y - drone.markY) * 2) < 0.5) {
            const angle = random() * Math.PI * 2
            drone.vx = Math.cos(angle) * 6
            drone.vy = Math.sin(angle) * 3
            drone.stray = 0.4
          }
          drone.markX = body.x
          drone.markY = body.y
          drone.mark = 0
        }
      }
    } else if (drone.state === CHARGING) {
      const since = CHARGE - drone.left
      if (!live || !aimed(body)) {
        // The ship got behind rock: it gives the lunge up.
        drone.state = HUNT
        drone.calm = 0.6
      } else if (since < 0.3) {
        // It draws back from the ship first.
        moveBody(map, body, -Math.sign(dx) * 5 * seconds, 0)
      } else if (drone.left <= 0) {
        // Wound up, it lunges at where the ship is now.
        const far = Math.max(1, Math.hypot(dx, dy * 2))
        drone.vx = (dx / far) * 36
        drone.vy = ((dy * 2) / far) * 18
        drone.state = LUNGE
        drone.left = 0.5
      } else if (random() < since * 0.4) {
        spark(body.x + random() * 5, body.y + 2, 0, -3 - 3 * random(), 0.35, FIRE)
      }
    } else if (drone.state === LUNGE) {
      // It slides along the rock it hits, and stops when that takes all its speed.
      const hit = moveBody(map, body, drone.vx * seconds, drone.vy * seconds)
      if (hit & (Hit.left | Hit.right)) {
        drone.vx = 0
      }
      if (hit & (Hit.top | Hit.bottom)) {
        drone.vy = 0
      }
      if (hit !== 0 && random() < 0.4) {
        burst(body.x + 2.5, body.y + 1, 3, 8, 0.3, DUST)
      }
      if (random() < 0.5) {
        spark(body.x + 2.5, body.y + 1, 0, 0, 0.25, ICE)
      }
      if (drone.left <= 0 || Math.abs(drone.vx) + Math.abs(drone.vy) < 4) {
        drone.state = REST
        drone.left = 0.9
      }
    } else if (drone.left <= 0) {
      drone.state = RETURN
      drone.calm = 0.4
      drone.mark = 0
      drone.markX = body.x
      drone.markY = body.y
    }
    if (live && drone.state !== LUNGE && overlaps(box, drone.box)) {
      // Only a lunge hurts: the ship shoves aside a drone it flies into.
      moveBody(map, body, (dx < 0 ? 10 : -10) * seconds, (dy < 0 ? 4 : -4) * seconds)
    } else if (live && ship.safe === 0 && overlaps(box, drone.box)) {
      // A lunge that gets to the ship takes a shield, and the drone with it.
      shatter(index, 0)
      ship.shield--
      ship.safe = 1.5
      ship.vx = Math.sign(dx) * 18
      shake = 0.3
      burst(box.x + 2.5, box.y + 0.75, 12, 18, 0.45, HURT)
      if (ship.shield <= 0) {
        ship.wrecked = 2
        burst(box.x + 2.5, box.y + 0.75, 24, 30, 0.8, FIRE)
        burst(box.x + 2.5, box.y + 0.75, 12, 12, 0.9, DUST)
      }
    }
  }
  // Two drones in the same place push each other apart.
  for (let index = 0; index < drones.length; index++) {
    for (let other = index + 1; other < drones.length; other++) {
      const one = drones[index]
      const two = drones[other]
      if (!one || !two || one.state === GONE || two.state === GONE) {
        continue
      }
      if (one.state === LUNGE || two.state === LUNGE) {
        continue
      }
      if (Math.abs(one.box.x - two.box.x) < 6 && Math.abs(one.box.y - two.box.y) < 2.5) {
        const way = one.box.x <= two.box.x ? -1 : 1
        moveBody(map, one.box, way * 2 * seconds, 0)
        moveBody(map, two.box, -way * 2 * seconds, 0)
      }
    }
  }
}

const fixed = createFixedStep(tick)
const camera = createCamera()
const view: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
survey()

function draw(frame: Frame) {
  const x =
    (frame.held("right") || frame.held("d") ? 1 : 0) -
    (frame.held("left") || frame.held("a") ? 1 : 0)
  const y =
    (frame.held("down") || frame.held("s") ? 1 : 0) - (frame.held("up") || frame.held("w") ? 1 : 0)
  const fire = frame.held("space")
  if (x !== 0 || y !== 0 || fire) {
    demo = false
    quiet = 0
  }
  if (!demo) {
    pad.x = x
    pad.y = y
    pad.fire = fire
  }
  const alpha = fixed.update(frame)

  const [header, stage] = split(frame.rect, "rows", [1, -1])
  // The cave sits in the middle of a screen bigger than it is.
  view.columns = Math.min(stage.columns, map.columns)
  view.rows = Math.min(stage.rows, map.rows)
  view.x = stage.x + ((stage.columns - view.columns) >> 1)
  view.y = stage.y + ((stage.rows - view.rows) >> 1)
  const jolt = shake > 0 ? Math.round(Math.sin(clock * 90) * shake * 5) : 0
  camera.follow(
    lerp(look.fromX, look.x, alpha) + jolt,
    lerp(look.fromY, look.y, alpha),
    view.columns,
    view.rows,
    map,
  )
  drawTilemap(frame, map, view, camera)
  // Where a thing of the cave is on the screen.
  const left = view.x - camera.x
  const top = view.y - camera.y

  for (let at = 0; at < MOST; at++) {
    const age = dots.age[at] ?? 0
    const life = dots.life[at] ?? 0
    if (age < life) {
      const colors = ramps[dots.ramp[at] ?? 0] ?? []
      const art = colors[Math.floor((age / life) * colors.length)]
      if (art) {
        drawPixels(frame, art, left + (dots.x[at] ?? 0), top + (dots.y[at] ?? 0), view)
      }
    }
  }
  for (const ember of embers) {
    const on = map.get(ember.x, ember.y) === "o"
    const art = !on ? unlitArt : Math.sin(clock * 6 + ember.x) > 0.4 ? glowArt : litArt
    drawPixels(frame, art, left + ember.x - 1, top + ember.y - 0.25, view)
  }
  for (const drone of drones) {
    if (drone.state === GONE) {
      continue
    }
    // Its colors turn as it winds up, and it trembles a pixel just before the lunge.
    const wound = drone.state === CHARGING ? 1 - drone.left / CHARGE : 0
    const mad = drone.state === LUNGE || wound > 0.7
    const tremble =
      wound > 0.7 && !map.solid(drone.box.x + 5.9, drone.box.y + 1) ? (turn >> 1) & 1 : 0
    const art =
      drone.struck > 0
        ? struckArt
        : mad
          ? madArt
          : wound > 0.35
            ? hotArt
            : wound > 0
              ? warmArt
              : droneArt
    drawPixels(
      frame,
      art,
      left + lerp(drone.fromX, drone.box.x, alpha) + tremble,
      top + lerp(drone.fromY, drone.box.y, alpha),
      view,
    )
  }
  for (const bolt of bolts) {
    if (bolt.left > 0) {
      const art = boltArt[bolt.way > 0 ? 1 : 0]
      if (art) {
        drawPixels(frame, art, left + lerp(bolt.fromX, bolt.box.x, alpha), top + bolt.box.y, view)
      }
    }
  }
  // The ship blinks while it can't be hurt.
  const art = shipArt[ship.facing > 0 ? 1 : 0]
  if (art && ship.wrecked <= 0 && (ship.safe === 0 || Math.sin(clock * 40) > 0)) {
    drawPixels(
      frame,
      art,
      left + lerp(ship.fromX, ship.box.x, alpha),
      top + lerp(ship.fromY, ship.box.y, alpha),
      view,
    )
  }
  for (let at = 0; at < POPS; at++) {
    const age = pops.age[at] ?? 9
    if (age < 0.8) {
      const row = Math.round(top + (pops.y[at] ?? 0) - age * 3)
      text(
        frame,
        Math.round(left + (pops.x[at] ?? 0)),
        row,
        pops.label[at] ?? "",
        {
          fg: pops.color[at] ?? AMBER,
          bold: true,
          dim: age > 0.55,
        },
        view,
      )
    }
  }

  const middle = (label: string, row: number, style: Paint) => {
    text(frame, view.x + ((view.columns - label.length) >> 1), row, label, style, view)
  }
  if (cleared > 0) {
    middle(" cave lit  +500 ", view.y + (view.rows >> 1), { fg: "#0a0a0a", bg: AMBER, bold: true })
  } else if (ship.wrecked > 0) {
    middle(" wrecked ", view.y + (view.rows >> 1), { fg: "#0a0a0a", bg: RED, bold: true })
  } else if (demo) {
    middle(" demo · hold an arrow key to fly ", view.y + view.rows - 1, {
      fg: "#a1a1a1",
      bg: "#1c1c1c",
    })
  }

  let at = text(frame, view.x + 1, header.y, "ember", { fg: AMBER, bold: true }) + 1
  for (let pip = 0; pip < 3; pip++) {
    at = text(frame, at, header.y, "▌", { fg: pip < ship.shield ? GREEN : "#2e2e2e" })
  }
  at = text(frame, at + 1, header.y, `${lit}/${embers.length}`, { fg: GRAY })
  text(frame, at + 2, header.y, `${score}`.padStart(5, "0"), {
    fg: scored < 0.25 ? "#fff3c4" : WHITE,
    bold: true,
  })
  const keys = view.columns < 60 ? "arrows · space" : "arrows fly · space fire · r again"
  text(frame, view.x + view.columns - keys.length - 1, header.y, keys, frame.theme.muted)
}

runApp({
  view: draw,
  heldKeys: true,
  fps: 60,
  keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    } else if (matchesShortcut(key, "r")) {
      restart(false)
      fixed.reset()
    } else {
      return false
    }
    return true
  },
})
