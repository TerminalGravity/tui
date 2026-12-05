import {
  drawMeter,
  drawShader,
  drawSparkline,
  type Frame,
  matchesShortcut,
  rgb,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// The earth, a color for every pixel: sunlight, clouds, city lights on the night side, and the
// requests between regions as arcs above it.

// Land, in bands of 5° from the north pole: the longitudes each stretch of it runs between.
const LAND: number[][] = [
  [],
  [-90, -20],
  [-120, -78, -72, -18, 12, 28, 55, 68, 90, 112],
  [-165, -142, -128, -75, -58, -20, 20, 30, 52, 58, 68, 160],
  [-180, -170, -165, -62, -53, -22, 13, 180],
  [-165, -93, -78, -64, -51, -41, -24, -14, 5, 180],
  [-162, -154, -135, -93, -78, -61, -7, -2, 8, 18, 21, 138, 156, 163],
  [-130, -56, -10, 1, 4, 141, 156, 160],
  [-124, -60, -59, -53, -4, 48, 53, 140, 142, 144],
  [-124, -70, -9, 28, 41, 49, 53, 132, 140, 145],
  [-123, -76, -9, -1, 2, 10, 13, 17, 20, 24, 26, 49, 54, 122, 126, 129, 136, 141],
  [-118, -78, -9, 122, 130, 136],
  [-115, -97, -83, -80, -14, 33, 35, 121],
  [-106, -97, -91, -87, -84, -75, -17, 37, 39, 59, 69, 117, 120, 121],
  [-105, -84, -74, -69, -17, 39, 42, 55, 73, 84, 94, 109, 120, 122],
  [-91, -83, -74, -62, -17, 51, 75, 80, 99, 109, 121, 125],
  [-85, -53, -13, 49, 76, 78, 80, 82, 99, 103, 115, 119, 122, 126],
  [-80, -50, 9, 46, 97, 104, 109, 118, 120, 125],
  [-81, -42, 9, 42, 99, 106, 110, 117, 119, 123, 131, 147],
  [-81, -35, 12, 39, 106, 125, 138, 148],
  [-77, -37, 13, 40, 48, 50, 125, 137, 141, 145],
  [-73, -39, 12, 40, 44, 50, 122, 146],
  [-70, -41, 14, 35, 43, 48, 114, 150],
  [-71, -48, 15, 33, 114, 153],
  [-72, -51, 17, 30, 115, 127, 133, 152],
  [-73, -57, 140, 150, 174, 178],
  [-74, -63, 145, 148, 170, 174],
  [-75, -66, 167, 170],
  [-75, -68, -61, -58],
  [],
  [-62, -57],
  [-68, -60, 45, 160],
  [-105, -62, -20, 165],
  [-155, -60, -35, 165],
  [-180, 180],
  [-180, 180],
]
const ACROSS = 180
const BANDS = 36

// The land as a grid, softened across so a coast is a slope rather than a step.
const mask: number[] = []
for (let band = 0; band < BANDS; band++) {
  const runs = LAND[band] ?? []
  for (let column = 0; column < ACROSS; column++) {
    const longitude = -179 + column * 2
    let inside = 0
    for (let index = 0; index < runs.length; index += 2) {
      if (longitude >= (runs[index] ?? 0) && longitude <= (runs[index + 1] ?? 0)) {
        inside = 1
      }
    }
    mask.push(inside)
  }
}
for (let pass = 0; pass < 2; pass++) {
  const before = mask.slice()
  for (let band = 0; band < BANDS; band++) {
    for (let column = 0; column < ACROSS; column++) {
      const row = band * ACROSS
      const left = before[row + ((column + ACROSS - 1) % ACROSS)] ?? 0
      const right = before[row + ((column + 1) % ACROSS)] ?? 0
      mask[row + column] = (left + 2 * (before[row + column] ?? 0) + right) / 4
    }
  }
}

const REGIONS: [string, number, number][] = [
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
// Requests, as the two regions each runs between.
const ROUTES = [0, 1, 1, 3, 3, 5, 5, 6, 6, 7, 7, 0, 1, 2, 2, 4, 4, 3, 6, 8, 8, 7, 0, 8, 3, 7]
// Where people live, for the lights: latitude and longitude, in pairs.
const TOWNS = [
  37.8, -122.4, 34, -118.2, 19.4, -99.1, 41.9, -87.6, 40.7, -74, 25.8, -80.2, 45.5, -73.6, 29.8,
  -95.4, 4.7, -74.1, -12, -77, -23.5, -46.6, -22.9, -43.2, -34.6, -58.4, 51.5, -0.1, 48.9, 2.3,
  40.4, -3.7, 52.5, 13.4, 41.9, 12.5, 55.8, 37.6, 41, 29, 30, 31.2, 6.5, 3.4, -1.3, 36.8, -26.2, 28,
  35.7, 51.4, 24.9, 67, 28.6, 77.2, 19.1, 72.9, 13, 77.6, 23.8, 90.4, 13.8, 100.5, 1.4, 103.8, -6.2,
  106.8, 22.3, 114.2, 31.2, 121.5, 39.9, 116.4, 37.6, 127, 35.7, 139.7, 14.6, 121, -33.9, 151.2,
  -37.8, 145, 50.4, 30.5, 59.9, 30.3, 33.6, -7.6, 9, 38.7, -33.9, 18.4, 43.7, -79.4,
]

const RADIANS = Math.PI / 180
const TILT = 0.36
const COS_TILT = Math.cos(TILT)
const SIN_TILT = Math.sin(TILT)
// Where the sun is, from the viewer: to the left, a little above, and in front.
const SUN_X = -0.8
const SUN_Y = 0.25
const SUN_Z = 0.55
// Halfway between the sun and the viewer, for the glint on the sea.
const HALF = Math.hypot(SUN_X, SUN_Y, SUN_Z + 1)
const HALF_X = SUN_X / HALF
const HALF_Y = SUN_Y / HALF
const HALF_Z = (SUN_Z + 1) / HALF

function unitX(latitude: number, longitude: number) {
  return Math.cos(latitude * RADIANS) * Math.sin(longitude * RADIANS)
}
function unitZ(latitude: number, longitude: number) {
  return Math.cos(latitude * RADIANS) * Math.cos(longitude * RADIANS)
}

const townX: number[] = []
const townY: number[] = []
const townZ: number[] = []
for (let index = 0; index < TOWNS.length; index += 2) {
  const latitude = TOWNS[index] ?? 0
  const longitude = TOWNS[index + 1] ?? 0
  townX.push(unitX(latitude, longitude))
  townY.push(Math.sin(latitude * RADIANS))
  townZ.push(unitZ(latitude, longitude))
}

// What the frame being drawn shares with every pixel of it.
let width = 1
let height = 1
let centerX = 0
let centerY = 0
let radius = 1
let cosTurn = 1
let sinTurn = 0
let cosDrift = 1
let sinDrift = 0
// Light added on top of the picture, a value for each pixel: the arcs and the regions' rings.
const glow: number[] = []
// Where the last point landed: across, down, and how far it faces the viewer.
const at = { x: 0, y: 0, facing: 0 }
const globe = { turn: 0.45, speed: 0.00005 }

function hash(x: number, y: number, z: number) {
  let value = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177)
  value = Math.imul(value ^ (value >>> 13), 1274126177)
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296
}

function smooth(from: number, to: number, value: number) {
  const share = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return share * share * (3 - 2 * share)
}

function noise(x: number, y: number, z: number) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const z0 = Math.floor(z)
  const fx = x - x0
  const fy = y - y0
  const fz = z - z0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const sz = fz * fz * (3 - 2 * fz)
  const a = hash(x0, y0, z0)
  const b = hash(x0 + 1, y0, z0)
  const c = hash(x0, y0 + 1, z0)
  const d = hash(x0 + 1, y0 + 1, z0)
  const e = hash(x0, y0, z0 + 1)
  const f = hash(x0 + 1, y0, z0 + 1)
  const g = hash(x0, y0 + 1, z0 + 1)
  const h = hash(x0 + 1, y0 + 1, z0 + 1)
  const near = a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy
  const far = e + (f - e) * sx + (g - e + (e - f - g + h) * sx) * sy
  return near + (far - near) * sz
}

function within(value: number, from: number, to: number, soft: number) {
  return smooth(from - soft, from + soft, value) * (1 - smooth(to - soft, to + soft, value))
}

/** How dry a place is: the Sahara and Arabia, Australia, central Asia, and the smaller deserts. */
function desert(latitude: number, longitude: number) {
  return Math.max(
    within(latitude, 14, 33, 4) * within(longitude, -17, 58, 5),
    within(latitude, -31, -19, 4) * within(longitude, 116, 146, 5),
    0.85 * within(latitude, 35, 47, 5) * within(longitude, 52, 112, 8),
    0.7 * within(latitude, 25, 37, 6) * within(longitude, -116, -103, 6),
    0.8 * within(latitude, 24, 36, 3) * within(longitude, 58, 72, 4),
    0.7 * within(latitude, -30, -17, 4) * within(longitude, 12, 25, 4),
    0.6 * within(latitude, -50, -38, 4) * within(longitude, -72, -64, 3),
  )
}

/** How much land is at a place, 0 to 1, between the grid's points. */
function landAt(latitude: number, longitude: number) {
  const across = (longitude + 179) / 2
  const down = Math.max(0, Math.min(BANDS - 1, (90 - latitude) / 5 - 0.5))
  const column = Math.floor(across)
  const band = Math.min(BANDS - 2, Math.floor(down))
  const fx = across - column
  const fy = down - band
  const left = (column + ACROSS) % ACROSS
  const right = (column + 1 + ACROSS) % ACROSS
  const a = mask[band * ACROSS + left] ?? 0
  const b = mask[band * ACROSS + right] ?? 0
  const c = mask[(band + 1) * ACROSS + left] ?? 0
  const d = mask[(band + 1) * ACROSS + right] ?? 0
  return a + (b - a) * fx + (c - a + (a - b - c + d) * fx) * fy
}

function space(x: number, y: number, u: number, v: number, d2: number, time: number, lit: number) {
  const away = Math.sqrt(d2)
  // The air past the edge, brightest on the sun's side.
  const side = 0.5 + (0.5 * (u * SUN_X + v * SUN_Y)) / away
  const air = Math.max(0, Math.exp(-(away - 1) * 13) * (0.08 + 0.92 * side * side) - 0.03)
  const seed = hash(x, y, 7)
  const star =
    seed > 0.9945 ? (seed - 0.9945) * 130 * (0.5 + 0.5 * Math.sin(time * 1.7 + seed * 900)) : 0
  return rgb(star + air * 0.22 + lit * 0.45, star + air * 0.5 + lit * 0.8, star * 1.15 + air + lit)
}

function shade(x: number, y: number, time: number) {
  const u = (x + 0.5 - centerX) / radius
  const v = (centerY - y - 0.5) / radius
  const d2 = u * u + v * v
  const lit = glow[y * width + x] ?? 0
  if (d2 >= 1) {
    return space(x, y, u, v, d2, time, lit)
  }
  const z = Math.sqrt(1 - d2)
  const light = u * SUN_X + v * SUN_Y + z * SUN_Z
  const day = smooth(-0.12, 0.28, light)
  // The pixel's place on the planet: the tilt undone, then the turn.
  const y1 = v * COS_TILT + z * SIN_TILT
  const z1 = -v * SIN_TILT + z * COS_TILT
  const px = u * cosTurn - z1 * sinTurn
  const pz = u * sinTurn + z1 * cosTurn
  const latitude = Math.asin(Math.max(-1, Math.min(1, y1))) / RADIANS
  const longitude = Math.atan2(px, pz) / RADIANS
  const north = Math.abs(latitude)

  const rough = noise(px * 7, y1 * 7, pz * 7)
  const amount = landAt(latitude, longitude) + (rough - 0.5) * 0.34
  const land = smooth(0.46, 0.54, amount)
  const frozen =
    latitude < -60 || latitude > 74 || (latitude > 59 && longitude > -58 && longitude < -16)
  const pack = smooth(78, 84, north + rough * 6)

  let red = 0.012
  let green = 0.075
  let blue = 0.24
  const shallow = smooth(0.18, 0.5, amount)
  red += shallow * 0.03
  green += shallow * 0.16
  blue += shallow * 0.2
  if (land > 0) {
    const dry = Math.min(
      1,
      (desert(latitude, longitude) + 0.25 * Math.exp(-(((north - 24) / 11) ** 2))) *
        (0.55 + 0.9 * noise(px * 2.3, y1 * 2.3, pz * 2.3)),
    )
    const cold = smooth(48, 70, north)
    let r = 0.1 + 0.52 * dry + 0.3 * cold
    let g = 0.3 + 0.18 * dry + 0.12 * cold
    let b = 0.09 + 0.17 * dry + 0.3 * cold
    const relief = 0.75 + 0.5 * rough
    r *= relief
    g *= relief
    b *= relief
    if (frozen) {
      r = 0.86
      g = 0.9
      b = 0.95
    }
    red += (r - red) * land
    green += (g - green) * land
    blue += (b - blue) * land
  }
  red += (0.8 - red) * pack
  green += (0.86 - green) * pack
  blue += (0.93 - blue) * pack

  // Clouds, drifting a little faster than the ground turns.
  const cx = px * cosDrift - pz * sinDrift
  const cz = px * sinDrift + pz * cosDrift
  const cover =
    (noise(cx * 3.1, y1 * 5.2, cz * 3.1) +
      0.5 * noise(cx * 6.3, y1 * 10.4 + 9, cz * 6.3) +
      0.25 * noise(cx * 12.7, y1 * 21 + 4, cz * 12.7)) /
    1.75
  const cloud = smooth(0.55, 0.78, cover) * 0.85

  // A little light on the night side too, as the moon gives, so the planet keeps its shape.
  const sun = 0.035 + day * (0.3 + 0.7 * Math.max(0, light))
  const glint = Math.max(0, u * HALF_X + v * HALF_Y + z * HALF_Z) ** 240 * (1 - land) * (1 - cloud)
  let outRed = red * sun + glint * 0.75
  let outGreen = green * sun + glint * 0.7
  let outBlue = blue * sun + glint * 0.55
  outRed += (sun - outRed) * cloud
  outGreen += (sun - outGreen) * cloud
  outBlue += (sun * 1.02 - outBlue) * cloud

  // The night side: the towns' lights, and a little of the sea's own blue.
  const night = (1 - day) * (1 - day)
  if (night > 0.02) {
    outBlue += 0.02 * night
    if (land > 0.5 && !frozen) {
      let towns = 0
      for (let index = 0; index < townX.length; index++) {
        const near =
          px * (townX[index] ?? 0) + y1 * (townY[index] ?? 0) + pz * (townZ[index] ?? 0) - 0.988
        if (near > 0) {
          towns += near * 80
        }
      }
      const grain = hash(Math.floor(longitude * 1.3), Math.floor(latitude * 1.3), 3)
      const scattered = grain > 0.9 && north < 58 ? 0.3 : 0
      const lights = Math.min(1, towns * grain * grain * 1.6 + scattered) * night
      outRed += lights * (1 - cloud * 0.7)
      outGreen += lights * 0.7 * (1 - cloud * 0.7)
      outBlue += lights * 0.32 * (1 - cloud * 0.7)
    }
  }

  // The air, thickest toward the edge.
  const rim = (1 - z) ** 2.2 * (0.2 + 0.8 * day)
  outRed += rim * 0.2 + lit * 0.45
  outGreen += rim * 0.48 + lit * 0.8
  outBlue += rim * 0.95 + lit
  return rgb(outRed, outGreen, outBlue)
}

/** Turns a point with the planet, tips it, and puts it on the picture. */
function project(x: number, y: number, z: number) {
  const x1 = x * cosTurn + z * sinTurn
  const z1 = -x * sinTurn + z * cosTurn
  const y2 = y * COS_TILT - z1 * SIN_TILT
  at.x = centerX + x1 * radius
  at.y = centerY - y2 * radius
  at.facing = y * SIN_TILT + z1 * COS_TILT
  return at.facing > 0
}

function brighten(x: number, y: number, amount: number) {
  const column = Math.floor(x)
  const row = Math.floor(y)
  if (column < 0 || row < 0 || column >= width || row >= height) {
    return
  }
  const index = row * width + column
  glow[index] = Math.max(glow[index] ?? 0, amount)
}

/** A request on its way: the stretch of the arc behind its head, lifted off the ground. */
function arc(from: number, to: number, progress: number) {
  const [, latitudeA = 0, longitudeA = 0] = REGIONS[from] ?? []
  const [, latitudeB = 0, longitudeB = 0] = REGIONS[to] ?? []
  const ax = unitX(latitudeA, longitudeA)
  const ay = Math.sin(latitudeA * RADIANS)
  const az = unitZ(latitudeA, longitudeA)
  const bx = unitX(latitudeB, longitudeB)
  const by = Math.sin(latitudeB * RADIANS)
  const bz = unitZ(latitudeB, longitudeB)
  const angle = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)))
  const sine = Math.sin(angle)
  if (sine < 0.001) {
    return
  }
  const steps = Math.max(12, Math.round(angle * radius * 2.4))
  for (let step = 0; step <= steps; step++) {
    const along = step / steps
    const behind = progress - along
    if (behind < 0 || behind > 0.5) {
      continue
    }
    const a = Math.sin((1 - along) * angle) / sine
    const b = Math.sin(along * angle) / sine
    const lift = 1 + 0.2 * Math.sin(Math.PI * along)
    if (project((a * ax + b * bx) * lift, (a * ay + b * by) * lift, (a * az + b * bz) * lift)) {
      const amount = behind < 0.025 ? 1.3 : 0.8 * (1 - behind * 2)
      brighten(at.x, at.y, amount)
    }
  }
}

const served: number[] = []
const seen = { total: 0, clock: 0 }
function sample(time: number) {
  seen.total =
    41800 + 5200 * Math.sin(time / 9000) + 1900 * Math.sin(time / 1700) + 600 * Math.sin(time / 310)
  served.push(seen.total)
  if (served.length > 120) {
    served.shift()
  }
}
for (let index = 0; index < 120; index++) {
  sample(index * 200 - 24000)
}

function view(frame: Frame) {
  const [header, stage, footer] = split(frame.rect, "rows", [1, -1, 1])
  const wide = stage.columns >= 120
  const time = frame.time / 1000
  width = stage.columns
  height = stage.rows * 2
  globe.turn += globe.speed * frame.delta
  if (frame.held("left")) {
    globe.turn += 0.0016 * frame.delta
  }
  if (frame.held("right")) {
    globe.turn -= 0.0016 * frame.delta
  }
  cosTurn = Math.cos(globe.turn)
  sinTurn = Math.sin(globe.turn)
  cosDrift = Math.cos(time * 0.012)
  sinDrift = Math.sin(time * 0.012)
  radius = Math.min(height * 0.54, width * 0.36)
  centerX = wide ? width * 0.5 - 4 : width / 2
  centerY = height * 0.56
  seen.clock += frame.delta
  if (seen.clock >= 200) {
    seen.clock = 0
    sample(frame.time)
  }

  glow.length = width * height
  glow.fill(0)
  for (let route = 0; route < ROUTES.length; route += 2) {
    const progress = ((frame.time / 3200 + route * 0.37) % 1) * 1.5
    arc(ROUTES[route] ?? 0, ROUTES[route + 1] ?? 0, progress)
  }
  REGIONS.forEach(([, latitude, longitude], index) => {
    const x = unitX(latitude, longitude)
    const y = Math.sin(latitude * RADIANS)
    const z = unitZ(latitude, longitude)
    if (!project(x, y, z) || at.facing <= 0.05) {
      return
    }
    // Each region: a point, and a ring that widens and fades.
    brighten(at.x, at.y, 1.2)
    const phase = (time * 0.7 + index * 0.37) % 1
    const reach = 1.5 + phase * Math.max(3, radius * 0.11)
    for (let turn = 0; turn < 28; turn++) {
      const angle = (turn / 28) * Math.PI * 2
      brighten(at.x + Math.cos(angle) * reach, at.y + Math.sin(angle) * reach, (1 - phase) * 0.3)
    }
  })
  drawShader(frame, stage, shade)

  const muted = frame.styles.style(frame.theme.muted)
  const bold = frame.styles.style({ bold: true })
  text(frame, 2, header.y, "◆ edge", { fg: "#7cc4ff", bold: true })
  text(frame, 10, header.y, "requests between regions", muted)

  if (wide) {
    let sunlit = 0
    const x = stage.columns - 37
    const top = stage.y + Math.max(1, (stage.rows - REGIONS.length * 2 - 2) >> 1)
    text(frame, x, top, "Regions", muted)
    REGIONS.forEach(([name, latitude, longitude], index) => {
      const row = top + 2 + index * 2
      project(unitX(latitude, longitude), Math.sin(latitude * RADIANS), unitZ(latitude, longitude))
      // Whether the sun is up there, wherever the region is on the picture.
      const x1 = (at.x - centerX) / radius
      const y2 = (centerY - at.y) / radius
      const up = x1 * SUN_X + y2 * SUN_Y + at.facing * SUN_Z > 0
      if (up) {
        sunlit++
      }
      const share = 0.55 + 0.4 * Math.sin(frame.time / (1900 + index * 310) + index * 1.7)
      text(frame, x, row, up ? "●" : "○", { fg: up ? "#ffd27a" : "#6d7fd6" })
      text(frame, x + 2, row, name, at.facing > 0 ? bold : 0)
      drawMeter(frame, { x: x + 17, y: row, columns: 11, rows: 1 }, share, {
        style: { fg: up ? "#7cc4ff" : "#4b62c4" },
      })
      text(frame, x + 29, row, Math.round(140 + share * 1100).toLocaleString("en-US"), muted)
    })

    const left = 3
    const rows = stage.y + Math.max(1, (stage.rows - 14) >> 1)
    text(frame, left, rows, "Requests / s", muted)
    text(frame, left, rows + 1, Math.round(seen.total).toLocaleString("en-US"), bold)
    drawSparkline(frame, { x: left, y: rows + 3, columns: 26, rows: 3 }, served, {
      min: 33000,
      style: { fg: "#7cc4ff" },
    })
    text(frame, left, rows + 8, "In daylight", muted)
    text(frame, left, rows + 9, `${sunlit} of ${REGIONS.length} regions`, bold)
    text(frame, left, rows + 11, "Median latency", muted)
    text(frame, left, rows + 12, `${(27 + 3 * Math.sin(time / 5)).toFixed(1)} ms`, bold)
  }

  text(frame, 2, footer.y, "←→ turn · space pauses · q quits", muted)
  const told = `${width}×${height} pixels · ${frame.fps} fps`
  text(frame, footer.columns - told.length - 2, footer.y, told, muted)
}

runApp({
  fps: 60,
  heldKeys: true,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "space")) {
      globe.speed = globe.speed ? 0 : 0.00005
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
