import { createTestApp, drawShader, rgb } from "tui"

const app = createTestApp({
  columns: 12,
  rows: 4,
  view: (frame) => {
    drawShader(frame, frame.rect, (x, y, time) => rgb(x / 12, y / 8, time))
  },
})

app.advance(16)
console.log(app.screen().join("\n"))
