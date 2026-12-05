import { runApp, text } from "tui"

const app = runApp({
  view: (frame) => text(frame, 0, 0, "Press Ctrl+C to stop."),
})

const code = await app.done()
console.log(`The app stopped with ${code}. The terminal is back.`)
