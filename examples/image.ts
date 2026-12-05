import {
  createImage,
  drawImage,
  type Frame,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

const SIZE = 384
const pixels = new Uint8Array(SIZE * SIZE * 4)

// The Mandelbrot set, colored by how fast each point escapes.
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const real = -2.1 + (x / SIZE) * 2.8
    const imaginary = -1.4 + (y / SIZE) * 2.8
    let a = 0
    let b = 0
    let step = 0
    while (step < 64 && a * a + b * b < 4) {
      const next = a * a - b * b + real
      b = 2 * a * b + imaginary
      a = next
      step++
    }
    const at = (y * SIZE + x) * 4
    const share = step / 64
    pixels[at] = step === 64 ? 10 : Math.round(255 * Math.sqrt(share))
    pixels[at + 1] = step === 64 ? 10 : Math.round(120 * share)
    pixels[at + 2] = step === 64 ? 30 : Math.round(255 * (1 - share) * 0.8 + 40)
    pixels[at + 3] = 255
  }
}
const image = createImage(pixels, SIZE, SIZE)

function view(frame: Frame) {
  const [body, footer] = split(frame.rect, "rows", [-1, 1])
  drawImage(frame, body, image)
  text(frame, 0, footer.y, `${SIZE}×${SIZE} pixels · ctrl+c quits`, frame.theme.muted)
}

runApp({ view })
