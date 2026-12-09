const BLUE = "#52a8ff"
const TEAL = "#0ac7b4"
const GREEN = "#62c073"
const AMBER = "#ffb224"
const RED = "#ff6166"
const PINK = "#ff87d7"
const VIOLET = "#af87ff"
const MUTED = "#8a8a8a"
const FAINT = "#4a4a4a"
const TEXT = "#ededed"

function heat(share: number) {
  return share > 0.85 ? RED : share > 0.6 ? AMBER : share > 0.3 ? TEAL : GREEN
}

// Apple Silicon starts slowing itself somewhere past 100 °C; these marks are where to start looking.
function tempColor(celsius: number) {
  return celsius >= 100 ? RED : celsius >= 90 ? AMBER : celsius >= 70 ? TEAL : GREEN
}

/** One of a colour's channels, 0 to 1, as two hex digits. */
function byte(value: number) {
  return Math.round(Math.max(0, Math.min(1, value)) * 255)
    .toString(16)
    .padStart(2, "0")
}

/**
 * A colour from red, green and blue, 0 to 1 each, as a style's "#rrggbb". The library's rgb() is a
 * packed number for shaders; a style reads a number as a palette index, so it can't take one.
 */
function hexColor(red: number, green: number, blue: number) {
  return `#${byte(red)}${byte(green)}${byte(blue)}` as `#${string}`
}

export {
  AMBER,
  BLUE,
  FAINT,
  GREEN,
  heat,
  hexColor,
  MUTED,
  PINK,
  RED,
  TEAL,
  tempColor,
  TEXT,
  VIOLET,
}
