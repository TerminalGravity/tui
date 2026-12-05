import { createFixedStep, createSprite, drawSprite, lerp, runApp } from "tui"

const ball = createSprite(["●"])
const state = { x: 0, from: 0, speed: 20 }

// 60 times a second, whatever the frame rate.
function tick(seconds: number) {
  state.from = state.x
  state.x += state.speed * seconds
  if (state.x > 40 || state.x < 0) {
    state.speed = -state.speed
  }
}

const fixed = createFixedStep(tick)

runApp({
  view: (frame) => {
    const alpha = fixed.update(frame)
    drawSprite(frame, ball, lerp(state.from, state.x, alpha), 1)
  },
})
