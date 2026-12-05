import { runApp, text } from "tui"

const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

runApp({
  view: (frame) => {
    const busy = frame.time < 2000
    if (busy) {
      frame.animate()
    }
    const index = Math.floor(frame.time / 80) % FRAMES.length
    text(frame, 0, 0, `${FRAMES[index] ?? ""} Working`)
  },
})
