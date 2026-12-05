import { type Frame, runApp, text } from "tui"
import { agentServer } from "tui/agent"

function view(frame: Frame) {
  text(frame, 0, 0, "Files")
}

runApp({
  view,
  agent: agentServer({ name: "files", allow: (step) => step.component !== "dialog" }),
})
