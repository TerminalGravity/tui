import { createSprite, drawSprite, runApp } from "tui"

const ship = createSprite([" ^ ", "<r>"], {
  r: { char: "█", fg: "#ff5f5f" },
  "^": { fg: "#ffd75f" },
})

runApp({
  view: (frame) => {
    drawSprite(frame, ship, frame.rect.columns / 2 - 1, frame.rect.rows / 2)
  },
})
