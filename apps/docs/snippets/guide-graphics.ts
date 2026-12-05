import { drawShader, rgb, runApp } from "tui"

runApp({
  fps: 60,
  view: (frame) =>
    drawShader(frame, frame.rect, (x, y, time) =>
      rgb(0.5 + 0.5 * Math.sin(x / 9 + time), 0.5 + 0.5 * Math.sin(y / 7 - time), 0.8),
    ),
})
