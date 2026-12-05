import { createTilemap, Hit, moveBody, overlaps, touches } from "tui"

const map = createTilemap(["#######", "#..*..#", "#######"], {
  "#": { solid: true },
  ".": { char: " " },
})
const player = { x: 1, y: 1, columns: 1, rows: 1 }
const drone = { x: 5, y: 1, columns: 1, rows: 1 }

const hit = moveBody(map, player, 10, 0)
if (hit & Hit.right) {
  // Flush against the wall: player.x is 5.
}
if (touches(map, player, "*") || overlaps(player, drone)) {
  // On a gem, or caught.
}
