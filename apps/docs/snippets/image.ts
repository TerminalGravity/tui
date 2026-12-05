import { createImage, createTestApp, drawImage } from "tui"

const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
const image = createImage(pixels, 2, 2)

const app = createTestApp({
  columns: 8,
  rows: 4,
  view: (frame) => {
    drawImage(frame, frame.rect, image)
  },
})

console.log(app.screen().join("\n"))
