import { createMarkdown, drawLines, type Frame, runApp, ScrollArea, split, text } from "tui"

const messages = ["## Build output", "", "**3 tests** passed.", "", "```", "pnpm test", "```"]
let markdown: ReturnType<typeof createMarkdown> | null = null

function view(frame: Frame) {
  markdown ??= createMarkdown(frame.styles, frame.theme)
  const md = markdown
  const [body, footer] = split(frame.rect, "rows", [-1, 1])
  ScrollArea.Root(frame, { id: "chat", total: messages.length, stickToEnd: true }, (root) =>
    ScrollArea.Viewport(root, body, (viewport) => {
      const lines = md.lines(messages.join("\n"), viewport.rect.columns)
      drawLines(frame, viewport.rect, lines, viewport.api.offset())
    }),
  )
  text(frame, 0, footer.y, "ScrollArea keeps the newest lines in view", frame.theme.muted)
}

runApp({ view })
