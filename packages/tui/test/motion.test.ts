import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createSpring,
  createTestApp,
  createTransition,
  easeIn,
  easeInOut,
  easeOut,
  linear,
  text,
} from "../src/index.ts"

test("easings start at 0 and end at 1", () => {
  for (const easing of [linear, easeIn, easeOut, easeInOut]) {
    assert.equal(easing(0), 0)
    assert.equal(easing(1), 1)
  }
  assert.ok(easeOut(0.25) > 0.25 && easeIn(0.25) < 0.25)
  assert.equal(easeInOut(0.5), 0.5)
})

test("a spring moves an app without fps until it rests, and then stops drawing", () => {
  const spring = createSpring(0)
  let draws = 0
  const app = createTestApp({
    columns: 20,
    rows: 1,
    view: (frame) => {
      draws++
      text(frame, Math.round(spring.update(frame)), 0, "■")
    },
    keys: () => {
      spring.to(10)
      return true
    },
  })
  app.press("x")
  const seen: number[] = []
  for (let step = 0; step < 120 && spring.moving; step++) {
    app.advance(16)
    seen.push(spring.value)
  }
  assert.equal(spring.moving, false)
  assert.equal(spring.value, 10)
  assert.ok(seen.length > 10 && seen.length < 90, `rested after ${seen.length} frames`)
  // It went up all the way, without jumping there.
  assert.ok((seen[0] ?? 10) < 2)
  assert.ok(seen.every((value, index) => index === 0 || value >= (seen[index - 1] ?? 0) - 0.05))
  assert.equal(app.find("■")?.x, 10)
  const before = draws
  app.advance(16)
  app.advance(16)
  assert.equal(draws, before, "at rest, it asks for no frames")
})

test("a spring keeps its speed when its target changes, and a bouncy one overshoots", () => {
  const app = createTestApp({ columns: 4, rows: 1, view: () => {} })
  const frame = app.frame
  const spring = createSpring(0, { damping: 8 })
  spring.to(10)
  let most = 0
  for (let time = 0; time <= 3000; time += 16) {
    frame.time = time
    most = Math.max(most, spring.update(frame))
  }
  assert.ok(most > 10.5, `overshot to ${most}`)
  spring.to(0)
  frame.time += 16
  spring.update(frame)
  frame.time += 16
  const moving = spring.update(frame)
  spring.to(20)
  frame.time += 16
  // Still on its way down, from the speed it had: it turns, rather than jumping.
  assert.ok(spring.update(frame) <= moving + 0.5)
  spring.set(3)
  assert.deepEqual([spring.value, spring.moving, spring.velocity], [3, false, 0])
  // A frame that comes late moves it no more than 64 ms.
  spring.to(100)
  frame.time += 16
  spring.update(frame)
  frame.time += 10_000
  assert.ok(spring.update(frame) < 50)
})

test("a transition takes its duration on its curve, and starts again from where it is", () => {
  const app = createTestApp({ columns: 4, rows: 1, view: () => {} })
  const frame = app.frame
  const count = createTransition(0, { duration: 100, easing: linear })
  count.to(1000)
  frame.time = 500
  assert.equal(count.update(frame), 0)
  frame.time = 550
  assert.equal(count.update(frame), 500)
  count.to(0)
  frame.time = 560
  assert.equal(count.update(frame), 500)
  frame.time = 610
  assert.equal(count.update(frame), 250)
  frame.time = 700
  assert.equal(count.update(frame), 0)
  assert.equal(count.moving, false)
  const now = createTransition(0, { duration: 0 })
  now.to(5)
  assert.equal(now.update(frame), 5)
})
