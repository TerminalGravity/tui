import {
  createMarkdown,
  drawLines,
  type Frame,
  type Line,
  runApp,
  ScrollArea,
  split,
  Textarea,
  text,
} from "../packages/tui/src/index.ts"

const state = { draft: "", messages: [] as string[] }
let markdown: ReturnType<typeof createMarkdown> | null = null

function view(frame: Frame) {
  markdown ??= createMarkdown(frame.styles, frame.theme)
  const md = markdown
  const columns = frame.rect.columns - 2
  Textarea.Root(
    frame,
    {
      id: "message",
      label: "Message",
      value: state.draft,
      placeholder: "Write in Markdown · shift+enter starts a line",
      onValueChange: (value) => (state.draft = value),
      onSubmit: (value) => {
        if (value.trim()) {
          state.messages.push(value.trim())
        }
        state.draft = ""
      },
    },
    (root) => {
      // The textarea grows with its text, up to 6 rows.
      const rows = Math.min(6, root.api.rows(columns))
      const [transcript, rule, input] = split(frame.rect, "rows", [-1, 1, rows])
      text(frame, 0, rule.y, "─".repeat(frame.rect.columns), frame.theme.muted)
      text(frame, 0, input.y, "❯", frame.theme.primary)
      Textarea.Field(root, { x: 2, y: input.y, columns, rows })
      // Each message's rows, a row apart; the bar takes a column.
      const lines: Line[] = []
      for (const message of state.messages) {
        lines.push(...md.lines(message, transcript.columns - 1), [])
      }
      ScrollArea.Root(
        frame,
        { id: "transcript", label: "Transcript", total: lines.length, stickToEnd: true },
        (area) =>
          ScrollArea.Viewport(area, transcript, (viewport) =>
            drawLines(frame, viewport.rect, lines, viewport.api.offset()),
          ),
      )
    },
  )
}

runApp({ view })
