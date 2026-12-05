import assert from "node:assert/strict"
import { createSpring, createTestApp, paint } from "tui"

const panel = createSpring(0)
panel.to(20)

const app = createTestApp({
  columns: 30,
  rows: 1,
  view: (frame) => {
    const width = Math.round(panel.update(frame))
    paint(frame, { x: 0, y: 0, columns: width, rows: 1 }, frame.theme.primary)
  },
})

for (let step = 0; step < 60; step++) {
  app.advance(16)
}
assert.ok(panel.value > 19)
console.log(panel.value)
