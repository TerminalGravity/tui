import { createMarkdown, createTestApp, drawLines } from "tui"

let markdown: ReturnType<typeof createMarkdown> | null = null

const app = createTestApp({
  columns: 40,
  rows: 6,
  view: (frame) => {
    markdown ??= createMarkdown(frame.styles, frame.theme)
    const lines = markdown.lines("# tui\n\n**Typed** terminal interfaces.", frame.rect.columns)
    drawLines(frame, frame.rect, lines)
  },
})

console.log(app.screen().join("\n"))
