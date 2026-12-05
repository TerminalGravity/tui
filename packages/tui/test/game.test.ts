import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createCamera,
  createFixedStep,
  createSprite,
  createTestApp,
  createTilemap,
  drawSprite,
  drawTilemap,
  Hit,
  lerp,
  moveBody,
  overlaps,
  type Tile,
  touches,
} from "../src/index.ts"

const ROOM = ["#######", "#.....#", "#..*..#", "#.....#", "#######"]
const tiles: Record<string, Tile> = { "#": { solid: true, fg: "#888888" }, ".": { char: " " } }

test("a sprite draws its art at a rounded cell, and a space shows what's under it", () => {
  const ship = createSprite([" ^ ", "<r>"], { r: { char: "█", fg: "#ff0000" } })
  assert.equal(ship.columns, 3)
  assert.equal(ship.rows, 2)
  const app = createTestApp({
    columns: 6,
    rows: 3,
    view: (frame) => {
      frame.cells.chars.fill(".".codePointAt(0) ?? 0)
      drawSprite(frame, ship, 1.4, 0.6)
    },
  })
  assert.equal(app.screen()[0], "......")
  assert.equal(app.screen()[1], "..^...")
  assert.equal(app.screen()[2], ".<█>..")
  assert.equal(app.cell(2, 2).fg, "#ff0000")
})

test("a sprite is clipped to its rect, and leaves out characters that aren't one cell wide", () => {
  const art = createSprite(["a😀b"])
  const app = createTestApp({
    columns: 6,
    rows: 1,
    view: (frame) => {
      drawSprite(frame, art, -1, 0)
      drawSprite(frame, art, 3, 0, { x: 0, y: 0, columns: 5, rows: 1 })
    },
  })
  assert.equal(app.screen()[0], " b a")
})

test("a tilemap draws what the camera sees, and the camera stays inside the map", () => {
  const map = createTilemap(ROOM, tiles)
  const camera = createCamera()
  camera.follow(5, 3, 4, 3, map)
  assert.deepEqual([camera.x, camera.y], [3, 2])
  camera.follow(0, 0, 4, 3, map)
  assert.deepEqual([camera.x, camera.y], [0, 0])
  camera.follow(3, 2, 20, 20, map)
  assert.deepEqual([camera.x, camera.y], [0, 0])
  const app = createTestApp({
    columns: 4,
    rows: 3,
    view: (frame) => {
      camera.follow(3, 3, 4, 3, map)
      drawTilemap(frame, map, frame.rect, camera)
    },
  })
  assert.deepEqual(app.screen(), ["  *", "", "####"])
  assert.equal(app.cell(0, 2).fg, "#888888")
})

test("a tilemap finds, reads and changes its tiles, and is solid outside", () => {
  const map = createTilemap(ROOM, tiles)
  assert.deepEqual(map.find("*"), [{ x: 3, y: 2 }])
  assert.deepEqual(map.find("?"), [])
  assert.equal(map.get(3.7, 2.2), "*")
  assert.equal(map.get(-1, 0), "")
  map.set(3, 2, ".")
  map.set(99, 99, "*")
  assert.equal(map.get(3, 2), ".")
  assert.equal(map.solid(0, 0), true)
  assert.equal(map.solid(1, 1), false)
  assert.equal(map.solid(-1, 2), true)
  assert.equal(map.solid(7, 2), true)
})

test("boxes overlap only when they share some area", () => {
  const a = { x: 0, y: 0, columns: 2, rows: 2 }
  assert.equal(overlaps(a, { x: 1.5, y: 1.5, columns: 1, rows: 1 }), true)
  assert.equal(overlaps(a, { x: 2, y: 0, columns: 1, rows: 1 }), false)
  assert.equal(overlaps(a, { x: 0, y: -1, columns: 1, rows: 1 }), false)
})

test("a body stops flush against walls, and says which side it hit", () => {
  const map = createTilemap(ROOM, tiles)
  const body = { x: 2, y: 2, columns: 1, rows: 1 }
  assert.equal(moveBody(map, body, 1.25, 0), 0)
  assert.equal(body.x, 3.25)
  assert.equal(moveBody(map, body, 10, 0), Hit.right)
  assert.equal(body.x, 5)
  assert.equal(moveBody(map, body, -10, 0), Hit.left)
  assert.equal(body.x, 1)
  assert.equal(moveBody(map, body, 0, 5), Hit.bottom)
  assert.equal(body.y, 3)
  assert.equal(moveBody(map, body, 3, -0.4), 0)
  assert.equal(moveBody(map, body, 0, -9), Hit.top)
  assert.equal(body.y, 1)
  // Both at once, into the corner.
  assert.equal(moveBody(map, body, 9, 9), Hit.right | Hit.bottom)
  assert.deepEqual([body.x, body.y], [5, 3])
  assert.equal(touches(map, { x: 2.5, y: 2, columns: 1, rows: 1 }, "*"), true)
  assert.equal(touches(map, { x: 1, y: 1, columns: 1, rows: 1 }, "*"), false)
})

test("a fast body doesn't pass through a thin wall", () => {
  const map = createTilemap(["#...#...#"], tiles)
  const body = { x: 1, y: 0, columns: 1, rows: 1 }
  assert.equal(moveBody(map, body, 40, 0), Hit.right)
  assert.equal(body.x, 3)
})

test("a fixed step ticks at its rate whatever the frames, and keeps an app without fps drawing", () => {
  let ticks = 0
  let seconds = 0
  const fixed = createFixedStep(
    (step) => {
      ticks++
      seconds = step
    },
    { rate: 50 },
  )
  let alpha = -1
  const app = createTestApp({
    columns: 4,
    rows: 1,
    view: (frame) => {
      alpha = fixed.update(frame)
    },
  })
  assert.equal(ticks, 0)
  app.advance(10)
  assert.equal(ticks, 0)
  assert.ok(Math.abs(alpha - 0.5) < 1e-9)
  app.advance(35)
  assert.equal(ticks, 2)
  assert.equal(seconds, 0.02)
  assert.ok(Math.abs(alpha - 0.25) < 1e-9)
  assert.equal(fixed.ticks, 2)
  // A stall catches up at most 250 ms.
  app.advance(5000)
  assert.equal(ticks, 2 + 12)
  fixed.reset()
  assert.equal(fixed.alpha, 0)
  app.advance(1000)
  assert.equal(ticks, 14)
  app.advance(20)
  assert.equal(ticks, 15)
})

test("lerp is between its ends", () => {
  assert.equal(lerp(2, 4, 0), 2)
  assert.equal(lerp(2, 4, 0.5), 3)
  assert.equal(lerp(2, 4, 1), 4)
})
