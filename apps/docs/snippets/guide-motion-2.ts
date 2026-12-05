import { createCanvas, drawCanvas, runApp } from "tui"

const canvas = createCanvas()

runApp({
  fps: 60,
  view: (frame) => {
    canvas.resize(frame.rect.columns, frame.rect.rows)
    const x = (frame.time / 20) % canvas.width
    canvas.circle(x, canvas.height / 2, 4, 0x3291ff)
    drawCanvas(frame, frame.rect, canvas)
  },
})
