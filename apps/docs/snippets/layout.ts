import { center, createTestApp, drawBox, inset, paint, split, text } from "tui"

const app = createTestApp({
  columns: 40,
  rows: 10,
  view: (frame) => {
    const box = drawBox(frame.cells, frame.rect, { title: "Panel" })
    const [header, body] = split(box, "rows", [1, -1])
    const [left, right] = split(body, "columns", [-1, -1], 1)
    paint(frame, inset(left, 1), frame.theme.muted)
    text(frame, left.x + 1, left.y + 1, "Left")
    text(frame, right.x, right.y, "Right")
    text(frame, header.x, header.y, "Header", frame.theme.heading)
    const dialog = center(frame.rect, 20, 3)
    text(frame, dialog.x, dialog.y, "Dialog")
  },
})

console.log(app.screen().join("\n"))
