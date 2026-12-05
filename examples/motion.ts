import {
  createCanvas,
  createChart,
  drawCanvas,
  drawMeter,
  drawSparkline,
  type Frame,
  matchesShortcut,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

const FPS = 60
const COLORS = [0xff5f5f, 0xffaf00, 0x5fd75f, 0x5fafff, 0xaf87ff, 0xff87d7]

const blocks = createCanvas()
const chart = createChart()
// Two waves, a value per column, filled each frame.
const sine: number[] = []
const cosine: number[] = []
const series = [
  { values: sine, style: { fg: "#5fafff" as const } },
  { values: cosine, style: { fg: "#ff87d7" as const } },
]
// Balls, as x, y, speed across and speed down, in pixels and pixels a second.
const balls = [0.2, 0.3, 31, 23, 0.7, 0.6, -27, 37, 0.5, 0.1, 19, -29]
const deltas: number[] = []
// The player, in pixels, moved by the arrow keys or WASD while they're held.
const player = { x: 10, y: 10 }
const SPEED = 40

function move(seconds: number) {
  for (let at = 0; at < balls.length; at += 4) {
    let x = (balls[at] ?? 0) * blocks.width + (balls[at + 2] ?? 0) * seconds
    let y = (balls[at + 1] ?? 0) * blocks.height + (balls[at + 3] ?? 0) * seconds
    if (x < 2 || x > blocks.width - 2) {
      balls[at + 2] = -(balls[at + 2] ?? 0)
      x = Math.max(2, Math.min(blocks.width - 2, x))
    }
    if (y < 2 || y > blocks.height - 2) {
      balls[at + 3] = -(balls[at + 3] ?? 0)
      y = Math.max(2, Math.min(blocks.height - 2, y))
    }
    balls[at] = blocks.width ? x / blocks.width : 0
    balls[at + 1] = blocks.height ? y / blocks.height : 0
  }
}

function view(frame: Frame) {
  const [stage, footer] = split(frame.rect, "rows", [-1, 2])
  const [left, right] = split(stage, "columns", [-1, -1], 1)
  blocks.resize(left.columns, left.rows)
  move(frame.delta / 1000)
  for (let at = 0; at < balls.length; at += 4) {
    blocks.circle(
      (balls[at] ?? 0) * blocks.width,
      (balls[at + 1] ?? 0) * blocks.height,
      3,
      COLORS[(at >> 2) % COLORS.length] ?? 0xffffff,
    )
  }
  const step = (SPEED * frame.delta) / 1000
  const across =
    (frame.held("right") || frame.held("d") ? 1 : 0) -
    (frame.held("left") || frame.held("a") ? 1 : 0)
  const down =
    (frame.held("down") || frame.held("s") ? 1 : 0) - (frame.held("up") || frame.held("w") ? 1 : 0)
  player.x = Math.max(0, Math.min(blocks.width - 3, player.x + across * step))
  player.y = Math.max(0, Math.min(blocks.height - 3, player.y + down * step))
  blocks.rect(player.x, player.y, 3, 3, 0xffffff)
  drawCanvas(frame, left, blocks)

  const points = right.columns * 2
  sine.length = points
  cosine.length = points
  for (let at = 0; at < points; at++) {
    sine[at] = Math.sin(at / 9 + frame.time / 400)
    cosine[at] = Math.cos(at / 13 - frame.time / 700) * 0.6
  }
  chart.draw(frame, right, { series, min: -1, max: 1 })

  deltas.push(frame.delta)
  if (deltas.length > frame.rect.columns) {
    deltas.shift()
  }
  const label = `${frame.fps} fps`
  text(frame, 0, footer.y, label, frame.theme.muted)
  drawMeter(
    frame,
    {
      x: label.length + 1,
      y: footer.y,
      columns: Math.max(0, footer.columns - label.length - 1),
      rows: 1,
    },
    frame.fps / FPS,
  )
  drawSparkline(frame, { ...footer, y: footer.y + 1, rows: 1 }, deltas, { max: 50 })
}

runApp({
  fps: FPS,
  heldKeys: true,
  mouse: true,
  view,
  keys: (key) => {
    // A click on the left moves the player there: a cell is a pixel across and two down.
    if (key.mouse?.action === "press" && key.mouse.x < blocks.width) {
      player.x = key.mouse.x - 1
      player.y = key.mouse.y * 2 - 1
      return true
    }
    if (matchesShortcut(key, "q")) {
      process.exit(0)
    }
    return false
  },
})
