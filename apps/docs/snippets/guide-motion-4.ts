import { runApp, text } from "tui"

const reply = "The build finished. Three tests passed."
let started = -1

runApp({
  view: (frame) => {
    if (started < 0) {
      started = frame.time
    }
    const visible = reply.slice(0, Math.floor((frame.time - started) / 24))
    const complete = visible.length === reply.length
    if (!complete) {
      frame.animate()
    }
    text(frame, 0, 0, complete ? visible : `${visible}▍`)
  },
})
