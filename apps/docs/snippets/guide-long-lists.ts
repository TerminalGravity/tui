import { createFilter, drawMatches, type Frame, runApp, ScrollArea } from "tui"

const lines = Array.from({ length: 1_000_000 }, (_, index) => `line ${index}`)
const filter = createFilter()
let query = "42"

function view(frame: Frame) {
  filter.update(lines, query)
  ScrollArea.Root(frame, { id: "log", total: filter.count, stickToEnd: true }, (area) =>
    ScrollArea.Viewport(area, frame.rect, (viewport) => {
      const offset = viewport.api.offset()
      for (let row = 0; row < viewport.rect.rows && offset + row < filter.count; row++) {
        const line = lines[filter.at(offset + row)] ?? ""
        drawMatches(frame, viewport.rect.x, viewport.rect.y + row, line, query, 0, viewport.rect)
      }
    }),
  )
}

runApp({ view })
