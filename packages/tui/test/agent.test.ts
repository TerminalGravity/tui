import assert from "node:assert/strict"
import { test } from "node:test"
import { agentTools, createAgent } from "../src/agent/agent.ts"
import {
  type ChangeSource,
  createTestApp,
  Dialog,
  type Frame,
  Input,
  Listbox,
  split,
} from "../src/index.ts"

const files = [
  { value: "readme", label: "README.md" },
  { value: "license", label: "LICENSE" },
  { value: "package", label: "package.json" },
]

function setup() {
  const state = { query: "", file: "", confirming: false, token: "secret-value" }
  const sources: ChangeSource[] = []
  function view(frame: Frame) {
    const [top, middle, bottom] = split(frame.rect, "rows", [1, -1, 1])
    Input.Root(
      frame,
      {
        id: "search",
        label: "Search",
        value: state.query,
        placeholder: "Filter",
        onValueChange: (value, details) => {
          state.query = value
          sources.push(details.source)
        },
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
        onValueChange: (value, details) => {
          state.file = value
          sources.push(details.source)
        },
      },
      (root) => Listbox.Content(root, middle),
    )
    Input.Root(
      frame,
      {
        id: "token",
        agent: "secret",
        value: state.token,
        onValueChange: (value) => (state.token = value),
      },
      (root) => Input.Field(root, bottom),
    )
    Input.Root(frame, { id: "internal", agent: "hidden" }, (root) => Input.Field(root, bottom))
    Dialog.Root(
      frame,
      {
        id: "confirm",
        open: state.confirming,
        title: "Delete?",
        onOpenChange: (open) => (state.confirming = open),
      },
      (root) => Dialog.Content(root, { x: 2, y: 1, columns: 20, rows: 3 }),
    )
  }
  const app = createTestApp({ columns: 30, rows: 6, view })
  return { app, state, sources }
}

test("a snapshot lists the components with their state, items and actions", () => {
  const { app } = setup()
  const { components, screen } = createAgent(app).snapshot()
  assert.deepEqual(
    components.map((component) => component.ref),
    ["search", "files", "token", "confirm"],
    "a hidden component is left out",
  )
  const list = components[1]
  assert.equal(list.component, "listbox")
  assert.equal(list.label, "Files")
  assert.deepEqual(list.state, { value: "", highlighted: "readme" })
  assert.deepEqual(list.items, files)
  assert.deepEqual(list.actions, ["select", "highlight"])
  assert.equal(components[0].focused, true)
  assert.equal(screen[1], " README.md")
})

test("a secret component's values read redacted", () => {
  const { app } = setup()
  const agent = createAgent(app)
  const token = agent.snapshot().components[2]
  assert.deepEqual(token.state, { value: "[redacted]", placeholder: "[redacted]" })
  const result = agent.act({ steps: [{ ref: "token", action: "setValue", args: ["other"] }] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.changes, [{ ref: "token", key: "value", value: "[redacted]" }])
})

test("act runs steps through actions and keys, and its changes report the agent", () => {
  const { app, state, sources } = setup()
  const result = createAgent(app).act({
    steps: [
      { ref: "Search", action: "type", args: ["e"] },
      { ref: "files", action: "press", args: ["down", "enter"] },
    ],
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(state.query, "e")
  assert.equal(state.file, "license")
  assert.deepEqual(result.changes.at(-1), { ref: "files", key: "value", value: "license" })
  assert.ok(sources.every((source) => source === "agent"))
  assert.equal(result.snapshot.components.find((c) => c.ref === "files")?.focused, true)
})

test("a step that can't run says why, and the steps after it don't run", () => {
  const { app, state } = setup()
  const agent = createAgent(app)
  const result = agent.act({
    steps: [
      { ref: "files", action: "select", args: ["nothing"] },
      { ref: "files", action: "select", args: ["license"] },
    ],
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'files select: no item "nothing"')
  assert.equal(state.file, "")
  assert.match(
    agent.act({ steps: [{ ref: "files", action: "explode", args: [] }] }).error,
    /listbox has no action "explode"; it has select, highlight, focus, press, type/,
  )
  assert.equal(
    agent.act({ steps: [{ ref: "nowhere", action: "focus", args: [] }] }).error,
    'nowhere focus: no component "nowhere"',
  )
})

test("allow can refuse a step before it runs", () => {
  const { app, state } = setup()
  const agent = createAgent(app, { allow: (action) => action.component !== "dialog" })
  const result = agent.act({ steps: [{ ref: "confirm", action: "open", args: [] }] })
  assert.equal(result.error, "confirm open: refused")
  assert.equal(state.confirming, false)
})

test("an agent opens and closes a dialog like a person does", () => {
  const { app, state } = setup()
  const agent = createAgent(app)
  assert.equal(agent.act({ steps: [{ ref: "confirm", action: "open", args: [] }] }).ok, true)
  assert.equal(state.confirming, true)
  assert.equal(app.screen()[1], " R╭ Delete? ─────────╮")
  const closed = agent.act({ steps: [{ ref: "", action: "press", args: ["escape"] }] })
  assert.deepEqual(closed.changes, [{ ref: "confirm", key: "open", value: false }])
  assert.equal(state.confirming, false)
})

test("the tools are snapshot and act", () => {
  assert.deepEqual(
    agentTools.map((tool) => tool.name),
    ["snapshot", "act"],
  )
})
