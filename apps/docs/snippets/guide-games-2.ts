import { createCamera, createTilemap, drawTilemap, runApp } from "tui"

const map = createTilemap(
  [
    "##################",
    "#....#...........#",
    "#....#....*......#",
    "#.........####...#",
    "##################",
  ],
  {
    "#": { char: "█", fg: "#454545", solid: true },
    ".": { char: " " },
    "*": { char: "▄", fg: "#f5a623" },
  },
)
const camera = createCamera()

runApp({
  view: (frame) => {
    camera.follow(10, 2, frame.rect.columns, frame.rect.rows, map)
    drawTilemap(frame, map, frame.rect, camera)
  },
})
