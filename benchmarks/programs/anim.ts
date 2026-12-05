import { type Frame, runApp, text } from "../../packages/tui/src/index.ts"

runApp({
  fps: 60,
  view: (frame: Frame) => {
    const width = frame.rect.columns
    const at = Math.floor((frame.time / 8) % Math.max(1, width - 10))
    text(frame, 0, 0, `frame ${frame.generation} t=${Math.floor(frame.time)}ms`)
    text(frame, at, 2, "██████████")
    for (let row = 4; row < frame.rect.rows; row++) {
      text(frame, 0, row, String(row % 10).repeat(Math.max(0, width - 1)))
    }
  },
})
