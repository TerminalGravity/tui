import { type Frame, runApp, ScrollArea, split, text } from "../../packages/tui/src/index.ts"

const lines: string[] = Array.from({ length: 10000 }, (_, index) => `line ${index} ready`)
let next = 10000

function view(frame: Frame) {
  if (frame.generation > 1) {
    lines.push(`line ${next++} ready`)
    if (lines.length > 20000) {
      lines.splice(0, 1000)
    }
  }
  const [body, footer] = split(frame.rect, "rows", [-1, 1])
  ScrollArea.Root(frame, { id: "log", label: "Log", lines, stickToEnd: true }, (root) =>
    ScrollArea.Viewport(root, body),
  )
  text(frame, 0, footer.y, `${lines.length} lines`)
}

runApp({ view, fps: 60 })
