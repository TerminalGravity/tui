import { drawShader, type Frame } from "../../packages/tui/src/index.ts"
import { FONT, FONT_HEIGHT } from "./font.ts"

// A picture in pixels, two to a cell down, that an example paints each frame and hands to
// `drawShader`: its size, and each pixel's color as 0xrrggbb.
let width = 0
let height = 0
let colors = new Int32Array(1)

// The most a picture is across and down when the frame is near square, and where it sits in the
// frame.
const MOST_ACROSS = 188
const MOST = 180
let offsetX = 0
let offsetY = 0

/**
 * Sizes the picture to the frame; true when the size changed. A near-square frame bigger than the
 * picture was drawn for has it at that size in the middle; a wide or tall one, as a split's pane
 * is, has it all.
 */
function resize(frame: Frame) {
  let across = frame.rect.columns
  let down = frame.rect.rows * 2
  if (down >= across * 0.7 && across >= down * 0.7) {
    across = Math.min(across, MOST_ACROSS)
    down = Math.min(down, MOST)
  }
  offsetX = Math.floor((frame.rect.columns - across) / 2)
  offsetY = Math.floor((frame.rect.rows - down / 2) / 2)
  if (width === across && height === down) {
    return false
  }
  width = across
  height = down
  colors = new Int32Array(width * height)
  return true
}

function size() {
  return { width, height }
}

function clear(color: number) {
  colors.fill(color)
}

/** One color mixed toward another: `cover` 0 keeps `under`, 1 gives `color`. */
function mix(under: number, color: number, cover: number) {
  const red = ((under >> 16) & 255) + (((color >> 16) & 255) - ((under >> 16) & 255)) * cover
  const green = ((under >> 8) & 255) + (((color >> 8) & 255) - ((under >> 8) & 255)) * cover
  const blue = (under & 255) + ((color & 255) - (under & 255)) * cover
  return (Math.round(red) << 16) | (Math.round(green) << 8) | Math.round(blue)
}

/** Paints a pixel, mixed over what's there by `cover`. */
function plot(x: number, y: number, color: number, cover: number = 1) {
  const px = x | 0
  const py = y | 0
  if (px < 0 || py < 0 || px >= width || py >= height || cover <= 0) {
    return
  }
  const at = py * width + px
  colors[at] = cover >= 1 ? color : mix(colors[at] ?? 0, color, cover)
}

function get(x: number, y: number) {
  return colors[(y | 0) * width + (x | 0)] ?? 0
}

function box(x: number, y: number, across: number, down: number, color: number, cover: number = 1) {
  for (let py = Math.max(0, y | 0); py < Math.min(height, (y + down) | 0); py++) {
    for (let px = Math.max(0, x | 0); px < Math.min(width, (x + across) | 0); px++) {
      plot(px, py, color, cover)
    }
  }
}

/** A filled circle with a soft edge, its middle anywhere between pixels. */
function disc(cx: number, cy: number, radius: number, color: number, cover: number = 1) {
  for (let py = Math.floor(cy - radius - 1); py <= Math.ceil(cy + radius + 1); py++) {
    for (let px = Math.floor(cx - radius - 1); px <= Math.ceil(cx + radius + 1); px++) {
      const distance = Math.hypot(px + 0.5 - cx, py + 0.5 - cy)
      const inside = Math.max(0, Math.min(1, radius + 0.5 - distance))
      if (inside > 0) {
        plot(px, py, color, inside * cover)
      }
    }
  }
}

/** How wide a label is, in pixels. */
function measure(value: string) {
  let total = 0
  for (let index = 0; index < value.length; index++) {
    total += (FONT[value.charCodeAt(index) - 32] ?? "0").charCodeAt(0) - 48
  }
  return total
}

/** Writes a label in pixels from `x`, `y`; returns where it ended. */
function label(x: number, y: number, value: string, color: number, cover: number = 1) {
  let left = Math.round(x)
  const top = Math.round(y)
  for (let index = 0; index < value.length; index++) {
    const glyph = FONT[value.charCodeAt(index) - 32] ?? "0"
    const across = glyph.charCodeAt(0) - 48
    for (let row = 0; row < FONT_HEIGHT; row++) {
      for (let column = 0; column < across; column++) {
        const depth = glyph.charCodeAt(1 + row * across + column) - 48
        if (depth > 0) {
          plot(left + column, top + row, color, (depth / 9) * cover)
        }
      }
    }
    left += across
  }
  return left
}

/** How much of a character's pixel is inked, 0 to 1; `column` and `row` are within its glyph. */
function ink(code: number, column: number, row: number) {
  const glyph = FONT[code - 32] ?? "0"
  const across = glyph.charCodeAt(0) - 48
  if (column < 0 || row < 0 || column >= across || row >= FONT_HEIGHT) {
    return 0
  }
  return (glyph.charCodeAt(1 + row * across + column) - 48) / 9
}

function shade(x: number, y: number) {
  return colors[y * width + x] ?? 0
}

/**
 * The frame rate, small in the bottom right corner of every picture: what the app measured over
 * the last second, which says nothing in the first, and the rate it asked for at most. Each
 * character is light or dark by what's under it, so it reads with nothing drawn behind it.
 */
function readout(frame: Frame) {
  if (frame.time < 1000) {
    return
  }
  const value = `${Math.min(60, frame.fps)} fps`
  let left = width - measure(value) - 3
  const top = height - FONT_HEIGHT - 2
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    const across = measure(value[index] ?? "")
    // One color a character, by the light under the whole of it.
    let light = 0
    for (let row = 0; row < FONT_HEIGHT; row++) {
      for (let column = 0; column < across; column++) {
        const under = get(left + column, top + row)
        light += ((under >> 16) & 255) * 0.3 + ((under >> 8) & 255) * 0.6 + (under & 255) * 0.1
      }
    }
    const bright = light / Math.max(1, FONT_HEIGHT * across) > 140
    const color = bright ? 0x2a2f36 : 0xc4ccd6
    const strength = bright ? 0.75 : 0.6
    for (let row = 0; row < FONT_HEIGHT; row++) {
      for (let column = 0; column < across; column++) {
        const cover = ink(code, column, row)
        if (cover > 0) {
          plot(left + column, top + row, color, cover * strength)
        }
      }
    }
    left += across
  }
}

/** Hands the picture to the terminal. */
function present(frame: Frame) {
  readout(frame)
  drawShader(
    frame,
    { x: frame.rect.x + offsetX, y: frame.rect.y + offsetY, columns: width, rows: height / 2 },
    shade,
  )
}

export { box, clear, disc, FONT_HEIGHT, get, label, measure, mix, plot, present, resize, size }
