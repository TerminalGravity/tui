import assert from "node:assert/strict"
import { test } from "node:test"
import { createAgent } from "../src/agent/agent.ts"
import { createTestApp, Tabs, text } from "../src/index.ts"

const items = [
  { value: "chat", label: "Chat" },
  { value: "files", label: "Files" },
  { value: "logs", label: "Logs" },
]

test("tabs open with Left, Right, Home and End, and the view draws the open one", () => {
  const opened: string[] = []
  const app = createTestApp({
    columns: 30,
    rows: 2,
    view: (frame) =>
      Tabs.Root(
        frame,
        { id: "tabs", items, loop: false, onValueChange: (value) => opened.push(value) },
        (root) => {
          Tabs.List(root, { x: 0, y: 0, columns: 30, rows: 1 })
          text(frame, 1, 1, `Showing ${root.api.value()}`)
        },
      ),
  })
  assert.deepEqual(app.screen(), [" Chat  Files  Logs", " Showing chat"])
  app.press("right")
  app.press("right")
  app.press("right")
  assert.equal(app.screen()[1], " Showing logs")
  app.press("home")
  app.press("left")
  assert.deepEqual(opened, ["files", "logs", "chat"])
  // The open tab takes the highlight while the list has the focus; the others are muted.
  const { cells, styles } = app.frame
  assert.equal(cells.styles[1], styles.style({ bold: true, inverse: true }))
  assert.equal(cells.styles[8], styles.style({ dim: true }))
})

test("tabs wrap by default", () => {
  const opened: string[] = []
  const app = createTestApp({
    columns: 30,
    rows: 1,
    view: (frame) =>
      Tabs.Root(
        frame,
        { id: "tabs", items, onValueChange: (value) => opened.push(value) },
        (root) => Tabs.List(root, frame.rect),
      ),
  })
  app.press("left")
  app.press("right")
  assert.deepEqual(opened, ["logs", "chat"])
})

test("an agent opens a tab", () => {
  const app = createTestApp({
    columns: 30,
    rows: 2,
    view: (frame) => Tabs.Root(frame, { id: "tabs", items }, (root) => Tabs.List(root, frame.rect)),
  })
  const agent = createAgent(app)
  assert.equal(agent.act({ steps: [{ ref: "tabs", action: "open", args: ["files"] }] }).ok, true)
  assert.equal(agent.snapshot().components[0]?.state.value, "files")
  assert.match(
    agent.act({ steps: [{ ref: "tabs", action: "open", args: ["x"] }] }).error,
    /no tab "x"/,
  )
})
