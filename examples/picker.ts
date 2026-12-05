import { agentServer } from "../packages/tui/src/agent/index.ts"
import {
  center,
  Dialog,
  type Frame,
  type Rect,
  Input,
  Listbox,
  matchesShortcut,
  runApp,
  ScrollArea,
  split,
  Tabs,
  text,
} from "../packages/tui/src/index.ts"

const state = {
  query: "",
  fruits: ["Apple", "Apricot", "Banana", "Blueberry", "Cherry", "Fig", "Grape", "Kiwi", "Lemon"],
  picked: [] as string[],
  adding: false,
  draft: "",
}

function fruits(frame: Frame, body: Rect) {
  const [left, right] = split(body, "columns", [-1, -1], 1)
  const [search, results] = split(left, "rows", [1, -1])

  Input.Root(
    frame,
    {
      id: "search",
      label: "Filter",
      value: state.query,
      placeholder: "Filter",
      onValueChange: (value) => (state.query = value),
    },
    (root) => Input.Field(root, search),
  )

  const items = state.fruits
    .filter((fruit) => fruit.toLowerCase().includes(state.query.toLowerCase()))
    .map((fruit) => ({ value: fruit, label: fruit }))
  Listbox.Root(
    frame,
    {
      id: "fruits",
      label: "Fruit",
      items,
      onValueChange: (value) => {
        state.picked.push(`Picked ${value}`)
        app.redraw()
      },
    },
    (root) => Listbox.Content(root, results),
  )

  ScrollArea.Root(frame, { id: "log", lines: state.picked }, (root) =>
    ScrollArea.Viewport(root, right),
  )
}

function view(frame: Frame) {
  const [header, body, footer] = split(frame.rect, "rows", [1, -1, 1])
  Tabs.Root(
    frame,
    {
      id: "tabs",
      label: "View",
      items: [
        { value: "all", label: "All" },
        { value: "picked", label: "Picked" },
      ],
    },
    (tabs) => {
      Tabs.List(tabs, header)
      if (tabs.api.value() === "picked") {
        ScrollArea.Root(
          frame,
          { id: "log", label: "Picked", lines: state.picked, stickToEnd: true },
          (root) => ScrollArea.Viewport(root, body),
        )
      } else {
        fruits(frame, body)
      }
    },
  )
  text(
    frame,
    1,
    footer.y,
    "tab moves · ←→ switch tabs · enter picks · ctrl+o adds · ctrl+c quits",
    frame.theme.muted,
  )

  Dialog.Root(
    frame,
    {
      id: "add",
      open: state.adding,
      title: "Add a fruit",
      onOpenChange: (open) => (state.adding = open),
    },
    (root) =>
      Dialog.Content(root, center(frame.rect, 30, 3), (content) =>
        Input.Root(
          frame,
          {
            id: "draft",
            value: state.draft,
            onValueChange: (value) => (state.draft = value),
            onSubmit: (value) => {
              if (value.trim()) {
                state.fruits.push(value.trim())
              }
              state.draft = ""
              state.adding = false
            },
          },
          (field) => Input.Field(field, content.rect),
        ),
      ),
  )
}

const app = runApp({
  view,
  mouse: true,
  // `picker mcp` lets an agent use the picker running in a terminal; it may do anything a person can.
  agent: agentServer({ name: "picker", allow: () => true }),
  keys: (key) => {
    if (matchesShortcut(key, "ctrl+o")) {
      state.adding = true
      return true
    }
    return false
  },
})
