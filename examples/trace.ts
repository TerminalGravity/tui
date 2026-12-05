import {
  createSpring,
  type Frame,
  type Key,
  matchesShortcut,
  runApp,
  type StyleInput,
  text,
} from "../packages/tui/src/index.ts"
import { drawSpan } from "./shared/span.ts"

// One request's trace: every span has a lane, a time it ran in milliseconds, and a name.
interface Span {
  name: string
  lane: number
  start: number
  end: number
  /** Which of `COLORS` it's drawn in. */
  color: number
  /** One of the repeated queries that make the request slow. */
  hot: boolean
}

const TOTAL = 2410
// The lanes, top to bottom: a service, and how many rows of calls within calls it has.
const SERVICES: [string, number][] = [
  ["edge", 2],
  ["api", 3],
  ["auth", 2],
  ["cache", 2],
  ["cart", 3],
  ["pricing", 3],
  ["payment", 3],
  ["gateway", 2],
  ["db", 4],
  ["queue", 2],
  ["email", 2],
  ["render", 3],
]
// Ice: whites and cyans on navy, and one coral for what's slow.
const COLORS = [
  0xeaf6ff, 0x5cc8ec, 0x9fdcf5, 0x2fb4e0, 0xbfe9f7, 0x7fb8d8, 0xd6eefa, 0x4f9fd0, 0x86d4ee,
  0x3b8fc4, 0xa9cfe6, 0x6cc0e4,
]
const HOT = 0xff6b5a
const NAVY = 0x0a1730
const BACK = [NAVY, 0x10224a]

const laneOf: number[] = []
const serviceOf: number[] = []
SERVICES.forEach(([, lanes], service) => {
  laneOf.push(serviceOf.length)
  for (let lane = 0; lane < lanes; lane++) {
    serviceOf.push(service)
  }
})
const LANES = serviceOf.length

let seed = 20261204
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}

const spans: Span[] = []
function add(
  service: number,
  depth: number,
  start: number,
  end: number,
  name: string,
  hot = false,
) {
  spans.push({ name, lane: (laneOf[service] ?? 0) + depth, start, end, color: service, hot })
}

/** Fills `from` to `to` with calls one after another, each a share of the room, with gaps. */
function run(
  service: number,
  depth: number,
  from: number,
  to: number,
  names: string[],
  each?: (start: number, end: number, index: number) => void,
) {
  const weights = names.map(() => 0.4 + random())
  const sum = weights.reduce((total, weight) => total + weight, 0)
  let at = from
  names.forEach((name, index) => {
    const room = ((to - from) * (weights[index] ?? 1)) / sum
    const start = at + room * 0.04
    const end = at + room * (0.82 + random() * 0.14)
    add(service, depth, start, end, name)
    each?.(start, end, index)
    at += room
  })
}

const EDGE = 0
const API = 1
const AUTH = 2
const CACHE = 3
const CART = 4
const PRICING = 5
const PAYMENT = 6
const GATEWAY = 7
const DB = 8
const QUEUE = 9
const EMAIL = 10
const RENDER = 11

// The repeated query: its name on a bar, and in full in the footer.
const QUERY = "SELECT order_items"
const SQL = "SELECT * FROM order_items WHERE order_id = $1"
const ITEMS = 187
let target = 0

function build() {
  add(EDGE, 0, 0, TOTAL, "GET /api/checkout")
  add(EDGE, 1, 0.4, 3.8, "tls")
  add(EDGE, 1, 4, 5.6, "route")
  add(EDGE, 1, 2403, 2409.5, "compress")
  add(API, 0, 6, 2402, "checkout.handler")
  add(API, 1, 8, 14, "parse")
  add(API, 1, 16, 58, "authenticate")
  add(API, 1, 60, 250, "loadCart")
  add(API, 1, 254, 470, "price")
  add(API, 1, 474, 1990, "charge")
  add(API, 1, 1994, 2060, "notify")
  add(API, 1, 2064, 2398, "respond")
  run(API, 2, 8, 14, ["json", "schema"])
  run(API, 2, 2064, 2398, ["serialize", "etag", "headers", "flush"])

  add(AUTH, 0, 17, 57, "session.verify")
  run(AUTH, 1, 18, 56, ["jwt.decode", "jwks", "claims", "scopes"], (start, end, index) => {
    if (index === 1) {
      add(CACHE, 0, start + 1, end - 1, "GET jwks:tui")
    }
  })

  add(CART, 0, 61, 249, "cart.get")
  run(
    CART,
    1,
    62,
    248,
    ["lock", "items", "items", "items", "coupons", "stock", "stock", "totals"],
    (start, end, index) => {
      add(
        CACHE,
        index % 2,
        start + (end - start) * 0.1,
        start + (end - start) * 0.35,
        "GET cart:8f2",
      )
      add(DB, 1, start + (end - start) * 0.4, end - (end - start) * 0.1, "SELECT cart_items")
      add(DB, 0, start + (end - start) * 0.36, start + (end - start) * 0.4, "pool.acquire")
      run(CART, 2, start + 1, end - 1, ["map", "sum"])
    },
  )

  add(PRICING, 0, 255, 469, "quote")
  run(
    PRICING,
    1,
    256,
    468,
    ["rules.load", "rules.eval", "discounts", "shipping", "tax", "round"],
    (start, end, index) => {
      run(PRICING, 2, start + 1, end - 1, ["match", "apply", "apply", "check"], (from, to) => {
        if (random() < 0.5) {
          add(DB, 3, from + (to - from) * 0.2, to - (to - from) * 0.2, "rows")
        }
      })
      if (index % 2 === 0) {
        add(DB, 1, start + (end - start) * 0.2, start + (end - start) * 0.7, "SELECT price_rules")
        add(DB, 2, start + (end - start) * 0.55, start + (end - start) * 0.68, "rows 42")
      } else {
        add(CACHE, 1, start + (end - start) * 0.1, start + (end - start) * 0.3, "GET rates:us")
      }
    },
  )

  add(PAYMENT, 0, 476, 1988, "payment.charge")
  add(PAYMENT, 1, 478, 520, "validate")
  add(PAYMENT, 1, 524, 1130, "gateway.charge")
  add(GATEWAY, 0, 530, 1124, "POST /charges")
  add(GATEWAY, 1, 532, 590, "connect")
  add(GATEWAY, 1, 594, 1118, "wait")
  add(PAYMENT, 1, 1134, 1984, "recordItems")
  const period = (1984 - 1136) / ITEMS
  for (let item = 0; item < ITEMS; item++) {
    const start = 1136 + item * period
    add(PAYMENT, 2, start, start + period * 0.95, `saveItem ${item + 1}/${ITEMS}`)
    add(DB, 0, start + 0.15, start + 0.55, "pool.acquire")
    const from = start + 0.7
    const to = from + 2.7 + random() * 0.8
    if (item === 78) {
      target = spans.length
    }
    add(DB, 1, from, to, QUERY, true)
    add(DB, 2, to - 0.9, to - 0.15, "rows 1")
    add(DB, 3, from + 0.2, from + 0.9, "parse")
    // What each item drags along with it.
    add(CACHE, 0, start + 0.1, start + 0.6, "GET item (miss)")
    add(CACHE, 1, to + 0.1, to + 0.55, "SET item")
    add(CART, 0, start + 0.05, start + period * 0.9, "stock.reserve")
    add(CART, 1, start + 0.6, to + 0.1, "lock")
    add(QUEUE, 0, to + 0.15, start + period * 0.88, "emit item.saved")
    add(QUEUE, 1, to + 0.3, to + 0.7, "publish")
  }

  add(QUEUE, 0, 1996, 2030, "enqueue order.paid")
  add(QUEUE, 1, 1998, 2012, "publish")
  add(EMAIL, 0, 2032, 2058, "receipt.render")
  run(EMAIL, 1, 2033, 2057, ["template", "inline", "send"])
  add(RENDER, 0, 2066, 2396, "ssr /checkout/done")
  run(
    RENDER,
    1,
    2068,
    2394,
    ["Layout", "Header", "Summary", "Items", "Items", "Totals", "Upsell", "Footer"],
    (start, end) => {
      run(RENDER, 2, start + 1, end - 1, ["props", "html", "css"])
    },
  )
}
build()

// The window, in cells.
const GUTTER = 9
const TOP = 2
let columns = 72
let rows = 36
let room = 62

// The view: how many columns a millisecond is wide, as its logarithm on a spring, and a moment
// that's kept at a column, which is how both zooming to the pointer and dragging work.
const widest = Math.log(9)
let narrowest = Math.log(62 / TOTAL)
const zoom = createSpring(narrowest, { stiffness: 190, damping: 27, precision: 0.0005 })
const hold = createSpring(0, { stiffness: 260, damping: 30, precision: 0.001 })
let heldTime = 0
let scale = Math.exp(narrowest)
let origin = 0

let pointerX = -1
let pointerY = -1
let dragging = false
let dragFrom = 0
let lastDragX = 0
let lastDragAt = 0
let dragSpeed = 0
let now = 0

function timeAt(column: number) {
  return origin + (column - GUTTER) / scale
}

/** Keeps the moment under the pointer where it is, or the slow query next to it. */
function anchor(column: number) {
  let time = timeAt(column + 0.5)
  let nearest = 1.5 / scale
  for (const span of spans) {
    const middle = (span.start + span.end) / 2
    if (span.hot && Math.abs(middle - time) < nearest) {
      nearest = Math.abs(middle - time)
      time = middle
    }
  }
  // What's at rest moves with it, so nothing jumps.
  const offset = column + 0.5 - GUTTER
  heldTime = time
  hold.set(offset - (timeAt(column + 0.5) - time) * scale)
  hold.to(offset)
}

function mouse(key: Key) {
  const at = key.mouse
  if (!at) {
    return false
  }
  pointerX = at.x
  pointerY = at.y
  if (at.action === "scroll-up" || at.action === "scroll-down") {
    anchor(at.x)
    const next = zoom.target + (at.action === "scroll-up" ? 0.42 : -0.42)
    zoom.to(Math.max(narrowest, Math.min(widest, next)))
  } else if (at.action === "press" && at.button === "left") {
    dragging = true
    dragFrom = at.x
    lastDragX = at.x
    lastDragAt = now
    dragSpeed = 0
    // The moment under the pointer goes where the pointer goes.
    heldTime = timeAt(at.x + 0.5)
    hold.set(at.x + 0.5 - GUTTER)
  } else if (at.action === "drag" && dragging) {
    hold.to(at.x + 0.5 - GUTTER)
    if (now > lastDragAt) {
      dragSpeed = dragSpeed * 0.5 + ((at.x - lastDragX) / (now - lastDragAt)) * 1000 * 0.5
    }
    lastDragX = at.x
    lastDragAt = now
  } else if (at.action === "release" && dragging) {
    dragging = false
    // Let go while moving, it glides on.
    if (now - lastDragAt < 120 && at.x !== dragFrom) {
      hold.to(hold.target + dragSpeed * 0.22)
    }
  }
  return true
}

function hex(color: number) {
  return `#${color.toString(16).padStart(6, "0")}` as `#${string}`
}

function mix(from: number, to: number, share: number) {
  const red = ((from >> 16) & 255) + (((to >> 16) & 255) - ((from >> 16) & 255)) * share
  const green = ((from >> 8) & 255) + (((to >> 8) & 255) - ((from >> 8) & 255)) * share
  const blue = (from & 255) + ((to & 255) - (from & 255)) * share
  return (Math.round(red) << 16) | (Math.round(green) << 8) | Math.round(blue)
}

// A bar's style for each color on each background, made once: plain, and under the pointer.
const barStyles: StyleInput[] = []
function barStyle(color: number, back: number, lit: boolean) {
  const at = (color * 2 + back) * 2 + (lit ? 1 : 0)
  let known = barStyles[at]
  if (!known) {
    const base = color === COLORS.length ? HOT : (COLORS[color] ?? 0)
    known = {
      fg: hex(lit ? mix(base, 0xffffff, color === COLORS.length ? 0.1 : 0.35) : base),
      bg: hex(BACK[back] ?? 0),
    }
    barStyles[at] = known
  }
  return known
}

// A grid line's style at each of five strengths on each background, made once.
const gridStyles: StyleInput[] = []
function gridStyle(strength: number, back: number) {
  const at = strength * 2 + (back === BACK[0] ? 0 : 1)
  let known = gridStyles[at]
  if (!known) {
    known = { fg: hex(mix(back, 0x34508a, strength / 4)), bg: hex(back) }
    gridStyles[at] = known
  }
  return known
}

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]

function clock(time: number, step: number) {
  if (step >= 1000 || (time >= 1000 && step >= 100)) {
    return `${(time / 1000).toFixed(step >= 1000 ? 0 : 1)} s`
  }
  return `${time.toFixed(step < 1 ? 1 : 0)} ms`
}

function duration(time: number) {
  return time >= 1000
    ? `${(time / 1000).toFixed(2)} s`
    : time >= 10
      ? `${time.toFixed(0)} ms`
      : `${time.toFixed(1)} ms`
}

function view(frame: Frame) {
  now = frame.time
  columns = frame.rect.columns
  rows = frame.rect.rows
  room = columns - GUTTER
  const fit = Math.log(room / TOTAL)
  if (fit !== narrowest) {
    // The timeline's width changed: the zoom keeps its distance from the whole request.
    const aim = Math.min(widest, zoom.target + fit - narrowest)
    zoom.set(Math.min(widest, zoom.value + fit - narrowest))
    zoom.to(aim)
    narrowest = fit
  }
  const styles = frame.styles
  scale = Math.exp(zoom.update(frame))
  origin = heldTime - hold.update(frame) / scale
  // Zoomed all the way out, the request fills the room.
  const loose = Math.max(0, Math.min(1, (Math.log(scale) - narrowest) / 0.4))
  origin += (0 - origin) * (1 - loose)
  const left = origin
  const right = origin + room / scale

  const navy = hex(NAVY)
  const white = styles.style({ fg: "#ffffff", bg: navy, bold: true })
  const dim = styles.style({ fg: "#7f95bd", bg: navy })
  const faint = styles.style({ fg: "#3f558a", bg: navy })
  const accent = styles.style({ fg: "#ff6b5a", bg: navy, bold: true })
  const plain = styles.style({ fg: "#c5d6ee", bg: navy })

  // The whole window is navy.
  const blank = " ".repeat(columns)
  for (let row = 0; row < rows; row++) {
    text(frame, 0, row, blank, plain)
  }

  text(frame, 1, 0, "trace", white)
  text(frame, 7, 0, "GET /api/checkout", plain)
  text(frame, 26, 0, `2.41 s · ${spans.length} spans`, dim)

  // The lanes' backgrounds and names.
  for (let lane = 0; lane < LANES && TOP + lane < rows - 2; lane++) {
    const service = serviceOf[lane] ?? 0
    const back = styles.style({ bg: hex(BACK[service % 2] ?? 0) })
    for (let column = GUTTER; column < columns; column++) {
      text(frame, column, TOP + lane, " ", back)
    }
    if (lane === (laneOf[service] ?? 0)) {
      text(frame, 1, TOP + lane, SERVICES[service]?.[0] ?? "", service === DB ? accent : dim)
    }
  }

  // The ruler: the widest step that still has room for its labels, and the next one fading in.
  const lanes = { x: GUTTER, y: TOP, columns: room, rows: Math.min(LANES, rows - 2 - TOP) }
  let level = STEPS.length - 1
  while (level > 0 && (STEPS[level - 1] ?? 1) * scale >= 11) {
    level--
  }
  for (let pass = 0; pass < 2; pass++) {
    const step = STEPS[level + 1 - pass] ?? 1000
    const spacing = step * scale
    // The finer step comes in as it gets room.
    const shown = pass === 0 ? 1 : Math.max(0, Math.min(1, (spacing - 11) / 9))
    if (level + 1 - pass >= STEPS.length || shown <= 0) {
      continue
    }
    const label = styles.style({
      fg: hex(mix(NAVY, pass === 0 ? 0xb4c6e4 : 0x7f95bd, shown)),
      bg: navy,
    })
    for (let tick = Math.ceil(left / step); tick * step <= right; tick++) {
      if (
        pass === 1 &&
        tick %
          (step === (STEPS[level] ?? 1) && (STEPS[level + 1] ?? 1) / step === 2.5
            ? 5
            : Math.round((STEPS[level + 1] ?? step) / step)) ===
          0
      ) {
        continue
      }
      const x = (tick * step - origin) * scale
      for (let lane = 0; lane < lanes.rows; lane++) {
        // A line of its own on each lane, over that lane's background.
        const back = BACK[(serviceOf[lane] ?? 0) % 2] ?? 0
        const line = gridStyle(Math.round(shown * 4), back)
        drawSpan(frame, { x: GUTTER, y: TOP + lane, columns: room, rows: 1 }, x, x + 0.125, line)
      }
      const name = clock(tick * step, step)
      const column = GUTTER + Math.floor(x)
      if (column + name.length < columns) {
        text(frame, column, 1, `▏${name}`, label)
      }
    }
  }

  // The spans in view.
  let over = -1
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index] as Span
    const row = TOP + span.lane
    if (span.end < left || span.start > right || row >= rows - 2) {
      continue
    }
    const x0 = (span.start - origin) * scale
    const x1 = (span.end - origin) * scale
    const service = serviceOf[span.lane] ?? 0
    const lit = pointerY === row && pointerX + 1 - GUTTER > x0 && pointerX - GUTTER < x1
    if (lit) {
      over = index
    }
    const style = barStyle(
      span.hot ? COLORS.length : span.color,
      service % 2,
      lit || index === target,
    )
    drawSpan(frame, { x: GUTTER, y: row, columns: room, rows: 1 }, x0, x1, style)
    // Its name, once the bar has room for it: in the bar's own color at first, then dark.
    const from = Math.max(0, Math.ceil(x0))
    const to = Math.min(room, Math.floor(x1))
    const space = to - from - 2
    if (space >= 3) {
      const whole = space >= span.name.length
      const name = whole ? span.name : `${span.name.slice(0, space - 1)}…`
      const share = Math.max(0, Math.min(1, (space - 2) / 5))
      const quantized = Math.round(share * 4) / 4
      const base = typeof style.fg === "string" ? Number.parseInt(style.fg.slice(1), 16) : 0
      const ink = styles.style({
        fg: hex(mix(base, 0x061126, quantized)),
        bg: style.fg,
        bold: span.hot,
      })
      text(frame, GUTTER + from + 1, row, name, ink)
      const took = duration(span.end - span.start)
      if (space >= name.length + took.length + 3) {
        const quiet = styles.style({ fg: hex(mix(base, 0x061126, quantized * 0.6)), bg: style.fg })
        text(frame, GUTTER + to - 1 - took.length, row, took, quiet)
      }
    }
  }

  // Where the view is in the whole request.
  const map = { x: GUTTER, y: rows - 2, columns: room, rows: 1 }
  drawSpan(frame, map, 0, room, { fg: "#1a2d5c", bg: navy })
  drawSpan(frame, map, (1136 / TOTAL) * room, (1984 / TOTAL) * room, {
    fg: "#8a3f3c",
    bg: "#1a2d5c",
  })
  const from = Math.max(0, (left / TOTAL) * room)
  const to = Math.min(room, (right / TOTAL) * room)
  drawSpan(frame, map, from, Math.max(to, from + 0.125), { fg: "#eaf6ff", bg: "#1a2d5c" })
  text(frame, 1, rows - 2, duration(room / scale).padStart(7), dim)

  const picked = over >= 0 ? over : scale > 2 ? target : -1
  const span = spans[picked]
  // The frame rate keeps the bottom right corner; the notes sit to its left.
  const rate = frame.time > 1000 ? `${Math.min(60, frame.fps)} fps` : ""
  const edge = columns - 1 - (rate ? rate.length + 3 : 0)
  if (rate) {
    text(frame, columns - rate.length - 1, rows - 1, rate, dim)
  }
  if (span) {
    const service = SERVICES[serviceOf[span.lane] ?? 0]?.[0] ?? ""
    text(frame, 1, rows - 1, service, span.hot ? accent : white)
    const name = span.hot ? SQL : span.name
    text(frame, service.length + 2, rows - 1, name, plain)
    const took = duration(span.end - span.start)
    const note = span.hot ? `${took} × ${ITEMS}` : took
    text(frame, edge - note.length, rows - 1, note, span.hot ? accent : dim)
  } else {
    const slow = `slowest: recordItems 850 ms`
    const noteAt = edge - slow.length
    if (noteAt >= 1) {
      text(frame, noteAt, rows - 1, slow, accent)
    }
    // The hint is the first of these that leaves a gap before the note.
    const free = (noteAt >= 1 ? noteAt : edge) - 3
    const hint = ["scroll to zoom · drag to pan", "scroll · drag"].find(
      (words) => words.length <= free,
    )
    if (hint) {
      text(frame, 1, rows - 1, hint, faint)
    }
  }
}

runApp({
  fps: 60,
  mouse: true,
  view,
  keys: (key) => {
    if (key.name === "mouse") {
      return mouse(key)
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
