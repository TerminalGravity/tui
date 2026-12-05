import { createTestApp, type Frame, text } from "tui"

let clicked: { x: number; y: number } | null = null

const app = createTestApp({
  columns: 20,
  rows: 2,
  mouse: true,
  view: (frame: Frame) => {
    text(frame, 0, 0, clicked ? `Clicked ${clicked.x},${clicked.y}` : "Click a cell")
  },
  keys: (key) => {
    if (key.mouse?.action === "press") {
      clicked = { x: key.mouse.x, y: key.mouse.y }
      return true
    }
    return false
  },
})

app.click(5, 1)
console.log(app.screen().join("\n"))
