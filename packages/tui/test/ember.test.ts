import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

// The example as a module a test can step: its `runApp` is a test app, and it exports what the
// tests read.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const library = pathToFileURL(join(root, "packages/tui/src/index.ts")).href
const source =
  readFileSync(join(root, "examples/ember.ts"), "utf8")
    .replace('"../packages/tui/src/index.ts"', JSON.stringify(library))
    .replace("  runApp,\n", "  createTestApp,\n")
    .replace("\nrunApp({", "\nconst app = createTestApp({\n  columns: 75,\n  rows: 18,") +
  "\nexport { app, bolts, drones, GONE, HUNT, map, RETURN, room, ship }\n"

/** A game of its own, from its start. */
async function load(name: string) {
  const directory = mkdtempSync(join(tmpdir(), "ember-"))
  writeFileSync(join(directory, `${name}.ts`), source)
  const loaded = await import(pathToFileURL(join(directory, `${name}.ts`)).href)
  rmSync(directory, { recursive: true })
  return loaded
}
const game = await load("demo")

interface Drone {
  box: { x: number; y: number }
  homeX: number
  homeY: number
  state: number
  far: number
}
const drones: Drone[] = game.drones

test("every drone starts where it fits", () => {
  for (const drone of drones) {
    assert.equal(game.room[drone.homeY * game.map.columns + drone.homeX], 1)
  }
})

test("no drone is in rock, or flies on the spot for a second, in two minutes of the demo", () => {
  const marks = drones.map((drone) => ({ x: drone.box.x, y: drone.box.y, seconds: 0 }))
  let worst = 0
  let hurt = 0
  let shield = game.ship.shield
  for (let step = 0; step < 7200; step++) {
    game.app.advance(1000 / 60)
    hurt += game.ship.shield < shield ? 1 : 0
    shield = game.ship.shield
    drones.forEach((drone, index) => {
      const mark = marks[index]
      if (!mark || drone.state === game.GONE) {
        return
      }
      for (let part = 0; part < 4; part++) {
        const x = drone.box.x + (part % 2 === 0 ? 0.001 : 4.999)
        const y = drone.box.y + (part < 2 ? 0.001 : 1.999)
        assert.equal(game.map.solid(x, y), false, `drone ${index} in rock at step ${step}`)
      }
      // On its way home, or to the ship and not yet near it.
      const flying = drone.state === game.RETURN || (drone.state === game.HUNT && drone.far > 9)
      if (!flying || Math.hypot(drone.box.x - mark.x, (drone.box.y - mark.y) * 2) > 1) {
        mark.x = drone.box.x
        mark.y = drone.box.y
        mark.seconds = 0
      } else {
        mark.seconds += 1 / 60
        worst = Math.max(worst, mark.seconds)
      }
    })
  }
  assert.ok(worst <= 1, `a drone stayed in one place for ${worst.toFixed(2)} s`)
  assert.ok(hurt <= 6, `the demo's pilot was hit ${hurt} times`)
})

test("a bolt fired beside a wall one tile thick stops at it", async () => {
  const wall = await load("wall")
  const box: { x: number; y: number } = wall.ship.box
  const bolts: { box: { x: number }; left: number }[] = wall.bolts
  // Rock in the cell to the right of the ship, with the open cave past it.
  const column = box.x + 5
  wall.map.set(column, box.y, "#")
  wall.map.set(column, box.y + 1, "#")
  assert.equal(wall.map.solid(column + 1, box.y + 1), false)
  let fired = 0
  for (let step = 0; step < 40; step++) {
    // Space, held: without key releases a press lasts half a second.
    wall.app.input(" ")
    wall.app.advance(1000 / 60)
    fired += wall.ship.reload > 0 ? 1 : 0
    for (const bolt of bolts) {
      if (bolt.left > 0) {
        assert.ok(bolt.box.x + 3 <= column, `a bolt is past the wall at step ${step}`)
      }
    }
  }
  assert.ok(fired > 0)
})
