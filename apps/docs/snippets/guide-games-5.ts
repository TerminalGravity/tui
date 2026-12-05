import assert from "node:assert/strict"
import { test } from "node:test"
import { createFixedStep, createSprite, createTestApp, drawSprite, type Frame } from "tui"

const ball = createSprite(["●"])
const state = { x: 0 }
const fixed = createFixedStep((seconds) => {
  state.x += 10 * seconds
})

function view(frame: Frame) {
  fixed.update(frame)
  drawSprite(frame, ball, state.x, 0)
}

test("the ball moves 10 cells a second", () => {
  const app = createTestApp({ columns: 40, rows: 1, view })
  // A second, a frame at a time: one advance catches up at most 250 ms.
  for (let frame = 0; frame < 20; frame++) {
    app.advance(50)
  }
  assert.equal(app.find("●")?.x, 10)
})
