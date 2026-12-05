import { type Frame, Listbox, runApp } from "tui"
import { agentServer } from "tui/agent"

const files = ["README.md", "package.json", "src", "test"].map((value) => ({ value, label: value }))

function view(frame: Frame) {
  Listbox.Root(frame, { id: "files", label: "Files", items: files }, (root) =>
    Listbox.Content(root, frame.rect),
  )
}

runApp({
  view,
  agent: agentServer({
    name: "files",
    allow: (step) => step.component !== "dialog",
  }),
})
