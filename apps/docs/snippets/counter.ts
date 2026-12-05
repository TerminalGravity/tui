import { runApp, text } from "tui"

let count = 0

runApp({
  view: (frame) => {
    text(frame, 1, 1, `Count: ${count}`, frame.theme.heading)
    text(frame, 1, 2, "Press + or - to change it. Ctrl+C quits.", frame.theme.muted)
  },
  keys: (key) => {
    if (key.name !== "char") {
      return false
    }
    if (key.text === "+") {
      count++
      return true
    }
    if (key.text === "-") {
      count--
      return true
    }
    return false
  },
})
