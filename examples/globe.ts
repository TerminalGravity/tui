import {
  createCanvas,
  drawCanvas,
  drawMeter,
  type Frame,
  matchesShortcut,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// The earth in braille dots, turning: land from a coarse map, and requests arcing between cities.

// Land, in bands of 10° from the north pole: the longitudes each stretch of it runs between.
const LAND: number[][] = [
  [],
  [-120, -70, -55, -20, 60, 110],
  [-165, -60, -50, -25, 5, 180],
  [-130, -60, -10, 0, 5, 160],
  [-125, -65, -5, 140],
  [-120, -78, -8, 140],
  [-110, -98, -15, 55, 65, 120],
  [-100, -85, -15, 45, 75, 85, 95, 108, 120, 125],
  [-78, -50, -10, 45, 95, 120],
  [-80, -35, 12, 40, 100, 150],
  [-78, -38, 12, 40, 45, 50, 125, 145],
  [-70, -45, 15, 35, 114, 153],
  [-72, -55, 18, 28, 116, 150, 172, 177],
  [-74, -66, 168, 172],
  [-72, -67],
  [50, 150],
  [-180, 180],
  [-180, 180],
]

const CITIES: [string, number, number][] = [
  ["San Francisco", 37.8, -122.4],
  ["New York", 40.7, -74],
  ["São Paulo", -23.5, -46.6],
  ["London", 51.5, -0.1],
  ["Cape Town", -33.9, 18.4],
  ["Mumbai", 19.1, 72.9],
  ["Singapore", 1.4, 103.8],
  ["Tokyo", 35.7, 139.7],
  ["Sydney", -33.9, 151.2],
]
// Requests, as the two cities each runs between.
const ROUTES = [0, 1, 1, 3, 3, 5, 5, 6, 6, 7, 7, 0, 1, 2, 2, 4, 4, 3, 6, 8, 8, 7, 0, 8, 3, 7]

const RADIANS = Math.PI / 180
const TILT = 0.38
const canvas = createCanvas("braille")
// Where the last point landed: across, down, and how far it faces the viewer.
const at = { x: 0, y: 0, facing: 0 }
const view3 = { turn: 0, speed: 0.00025, centerX: 0, centerY: 0, radius: 0 }

function isLand(latitude: number, longitude: number) {
  const band = LAND[Math.max(0, Math.min(17, Math.floor((90 - latitude) / 10)))] ?? []
  for (let index = 0; index < band.length; index += 2) {
    if (longitude >= (band[index] ?? 0) && longitude <= (band[index + 1] ?? 0)) {
      return true
    }
  }
  return false
}

/** Turns a point of the unit sphere with the globe, tips it, and puts it on the canvas. */
function project(x: number, y: number, z: number, height: number) {
  const cos = Math.cos(view3.turn)
  const sin = Math.sin(view3.turn)
  const across = (x * cos + z * sin) * height
  const depth = (-x * sin + z * cos) * height
  const up = y * height
  at.x = view3.centerX + across * view3.radius
  at.y = view3.centerY - (up * Math.cos(TILT) - depth * Math.sin(TILT)) * view3.radius
  at.facing = up * Math.sin(TILT) + depth * Math.cos(TILT)
}

function place(latitude: number, longitude: number, height = 1) {
  const level = Math.cos(latitude * RADIANS)
  project(
    level * Math.sin(longitude * RADIANS),
    Math.sin(latitude * RADIANS),
    level * Math.cos(longitude * RADIANS),
    height,
  )
}

function shade(red: number, green: number, blue: number, light: number) {
  const share = 0.45 + 0.55 * Math.max(0, Math.min(1, light))
  return (
    (Math.round(red * share) << 16) | (Math.round(green * share) << 8) | Math.round(blue * share)
  )
}

/** A request on its way: a stretch of the arc between two cities, lifted off the ground. */
function arc(from: number, to: number, progress: number) {
  const [, latitudeA = 0, longitudeA = 0] = CITIES[from] ?? []
  const [, latitudeB = 0, longitudeB = 0] = CITIES[to] ?? []
  const levelA = Math.cos(latitudeA * RADIANS)
  const levelB = Math.cos(latitudeB * RADIANS)
  const ax = levelA * Math.sin(longitudeA * RADIANS)
  const ay = Math.sin(latitudeA * RADIANS)
  const az = levelA * Math.cos(longitudeA * RADIANS)
  const bx = levelB * Math.sin(longitudeB * RADIANS)
  const by = Math.sin(latitudeB * RADIANS)
  const bz = levelB * Math.cos(longitudeB * RADIANS)
  const angle = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)))
  const sine = Math.sin(angle)
  if (sine < 0.001) {
    return
  }
  const steps = Math.max(8, Math.round(angle * view3.radius * 0.6))
  for (let step = 0; step <= steps; step++) {
    const along = step / steps
    // The tail fades in behind the head, and nothing is drawn ahead of it.
    const behind = progress - along
    if (behind < 0 || behind > 0.45) {
      continue
    }
    const a = Math.sin((1 - along) * angle) / sine
    const b = Math.sin(along * angle) / sine
    project(a * ax + b * bx, a * ay + b * by, a * az + b * bz, 1 + 0.22 * Math.sin(Math.PI * along))
    if (at.facing > 0) {
      canvas.set(at.x, at.y, behind < 0.05 ? 0xffffff : shade(140, 175, 255, 1 - behind * 1.6))
    }
  }
}

function view(frame: Frame) {
  const [header, stage, footer] = split(frame.rect, "rows", [1, -1, 1])
  canvas.resize(stage.columns, stage.rows)
  view3.turn += view3.speed * frame.delta
  if (frame.held("left")) {
    view3.turn -= 0.002 * frame.delta
  }
  if (frame.held("right")) {
    view3.turn += 0.002 * frame.delta
  }
  view3.centerX = canvas.width / 2
  view3.centerY = canvas.height / 2
  view3.radius = Math.min(canvas.width, canvas.height) / 2 - 3

  // The sea, as a few dim dots, and its edge.
  for (let latitude = -80; latitude <= 80; latitude += 10) {
    for (let longitude = -180; longitude < 180; longitude += 10) {
      place(latitude, longitude)
      if (at.facing > 0 && !isLand(latitude, longitude)) {
        canvas.set(at.x, at.y, 0x33466b)
      }
    }
  }
  for (let angle = 0; angle < 360; angle += 1.5) {
    canvas.set(
      view3.centerX + Math.cos(angle * RADIANS) * view3.radius,
      view3.centerY + Math.sin(angle * RADIANS) * view3.radius,
      0x3a4f7a,
    )
  }
  // The land: a dot every few degrees, closer together where the map is wider.
  const grain = Math.max(1.4, 105 / view3.radius)
  for (let latitude = -88; latitude <= 88; latitude += grain) {
    const step = Math.min(30, grain / Math.max(0.05, Math.cos(latitude * RADIANS)))
    for (let longitude = -180; longitude < 180; longitude += step) {
      if (!isLand(latitude, longitude)) {
        continue
      }
      place(latitude, longitude)
      if (at.facing > 0) {
        canvas.set(at.x, at.y, shade(110, 235, 185, at.facing))
      }
    }
  }
  for (let route = 0; route < ROUTES.length; route += 2) {
    const progress = ((frame.time / 2600 + route * 0.37) % 1) * 1.45
    arc(ROUTES[route] ?? 0, ROUTES[route + 1] ?? 0, progress)
  }
  drawCanvas(frame, stage, canvas)

  // Each city that faces the viewer: a ring that pulses, and its name beside it.
  const muted = frame.styles.style(frame.theme.muted)
  CITIES.forEach(([name, latitude, longitude], index) => {
    place(latitude, longitude)
    if (at.facing <= 0.15) {
      return
    }
    const column = stage.x + Math.floor(at.x / 2)
    const row = stage.y + Math.floor(at.y / 4)
    const pulse = Math.floor(frame.time / 400 + index) % 3
    text(frame, column, row, pulse === 0 ? "◉" : "●", { fg: "#ffffff", bold: true }, stage)
    if (view3.radius > 40 && at.facing > 0.45) {
      text(frame, column + 2, row, name, muted, stage)
    }
  })

  // Beside a globe with room to spare: what each city is serving.
  if (stage.columns >= 120) {
    const x = stage.columns - 36
    text(frame, x, stage.y + 1, "Requests / s", muted)
    CITIES.forEach(([name], index) => {
      const y = stage.y + 3 + index * 2
      if (y >= stage.y + stage.rows) {
        return
      }
      const share = 0.55 + 0.4 * Math.sin(frame.time / (1900 + index * 310) + index * 1.7)
      text(frame, x, y, name, 0, stage)
      drawMeter(frame, { x: x + 15, y, columns: 12, rows: 1 }, share, { style: { fg: "#6eebb9" } })
      text(frame, x + 29, y, String(Math.round(140 + share * 1100)).padStart(5), muted, stage)
    })
  }

  text(frame, 2, header.y, "◆ edge", { fg: "#5fd7aa", bold: true })
  text(frame, 10, header.y, "requests between regions", muted)
  text(frame, 2, footer.y, "←→ turn · space pauses · q quits", muted)
}

runApp({
  fps: 30,
  heldKeys: true,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "space")) {
      view3.speed = view3.speed ? 0 : 0.00025
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
