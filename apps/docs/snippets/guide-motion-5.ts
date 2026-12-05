import { runApp, text } from "tui"

let count = 0

const app = runApp({
  view: (frame) => {
    text(frame, 0, 0, `Count: ${count}`)
  },
})

setInterval(() => {
  count++
  app.redraw()
}, 1000)
