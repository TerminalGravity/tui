import { createSpring, fill, runApp } from "tui"

const panel = createSpring(0)

runApp({
  view: (frame) => {
    const width = Math.round(panel.update(frame) * 30)
    fill(frame.cells, { ...frame.rect, columns: width }, frame.styles.style({ bg: "#1f2a44" }))
  },
  keys: () => {
    panel.to(panel.target ? 0 : 1)
    return true
  },
})
