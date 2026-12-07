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

export { AMBER, BLUE, FAINT, GREEN, heat, MUTED, PINK, RED, TEAL, tempColor, TEXT, VIOLET }
