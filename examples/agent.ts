import { createAgent } from "../packages/tui/src/agent/agent.ts"
import { createTestApp, type Frame, Input, Listbox, split } from "../packages/tui/src/index.ts"

const files = [
  { value: "readme", label: "README.md" },
  { value: "license", label: "LICENSE" },
  { value: "package", label: "package.json" },
]
const state = { query: "", file: "" }

function view(frame: Frame) {
  const [top, rest] = split(frame.rect, "rows", [1, -1])
  Input.Root(
    frame,
    {
      id: "search",
      label: "Search",
      value: state.query,
      onValueChange: (value) => (state.query = value),
    },
    (root) => Input.Field(root, top),
  )
  Listbox.Root(
    frame,
    {
      id: "files",
      label: "Files",
      items: files.filter((file) => file.label.toLowerCase().includes(state.query)),
      value: state.file,
      onValueChange: (value) => (state.file = value),
    },
    (root) => Listbox.Content(root, rest),
  )
}

const app = createTestApp({ columns: 40, rows: 5, view })
const agent = createAgent(app)
const result = agent.act({
  steps: [
    { ref: "Search", action: "type", args: ["e"] },
    { ref: "files", action: "select", args: ["license"] },
  ],
})
console.log(JSON.stringify(result, null, 2))
