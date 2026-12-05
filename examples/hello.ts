import { type Frame, Input, runApp, ScrollArea, split } from "../packages/tui/src/index.ts"

const messages: string[] = []
let draft = ""

function view(frame: Frame) {
  const [log, entry] = split(frame.rect, "rows", [-1, 1])
  Input.Root(
    frame,
    {
      id: "message",
      label: "Message",
      value: draft,
      placeholder: "Type a message",
      onValueChange: (value) => {
        draft = value
      },
      onSubmit: (value) => {
        if (value.trim()) {
          messages.push(value.trim())
        }
        draft = ""
        frame.redraw()
      },
    },
    (root) => Input.Field(root, entry),
  )
  ScrollArea.Root(frame, { id: "log", label: "Log", lines: messages, stickToEnd: true }, (area) =>
    ScrollArea.Viewport(area, log),
  )
}

const app = runApp({ view })

// The start-time benchmarks draw one frame, then quit.
if (process.env.TUI_SDK_FIRST_FRAME) {
  app.exit(0)
}
