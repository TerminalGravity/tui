import { createSprite, drawSprite, runApp } from "tui"

// Three pixels across and three down, in two rows of cells.
const ember = createSprite(["aca", " b "], {
  a: { char: "▄", fg: "#f5a623" },
  c: { char: "▀", fg: "#f5a623", bg: "#fff3c4" },
  b: { char: "▀", fg: "#f5a623" },
})

runApp({
  view: (frame) => {
    drawSprite(frame, ember, 2, 1)
  },
})
