import {
  createCanvas,
  createChart,
  createTestApp,
  drawCanvas,
  drawMeter,
  drawSparkline,
  split,
} from "tui"

const canvas = createCanvas()
const chart = createChart()

const app = createTestApp({
  columns: 40,
  rows: 11,
  view: (frame) => {
    const [top, middle, bottom, graph] = split(frame.rect, "rows", [3, 2, 3, -1])
    canvas.resize(top.columns, top.rows)
    canvas.line(0, 0, canvas.width - 1, canvas.height - 1, 0x3291ff)
    drawCanvas(frame, top, canvas)
    drawMeter(frame, middle, 0.6)
    drawSparkline(frame, bottom, [1, 4, 2, 8, 5, 9])
    chart.draw(frame, graph, { series: [{ values: [1, 4, 2, 8, 5, 9, 3] }] })
  },
})

console.log(app.screen().join("\n"))
