import assert from "node:assert/strict"
import { test } from "node:test"
import { createAgent } from "../src/agent/agent.ts"
import { createTestApp, Table, type TableRow } from "../src/index.ts"

const columns = [
  { label: "Name" },
  { label: "Status", width: 8 },
  { label: "Took", width: 5, align: "right" as const },
]
const rows: TableRow[] = [
  { value: "a", cells: ["lint", "passed", "3s"] },
  { value: "b", cells: ["test-unit-and-integration", "failed", "41s"] },
  { value: "c", cells: ["build", "running", ""] },
]

test("a table lays its columns out in its width, scrolls, and picks a row", () => {
  const picked: string[] = []
  const app = createTestApp({
    columns: 26,
    rows: 3,
    view: (frame) =>
      Table.Root(
        frame,
        { id: "runs", columns, rows, onValueChange: (value) => picked.push(value) },
        (root) => Table.Content(root, frame.rect),
      ),
  })
  assert.deepEqual(app.screen(), [
    "Name        Status    Took",
    "lint        passed      3s",
    "test-unit-… failed     41s",
  ])
  app.press("end")
  assert.deepEqual(app.screen().slice(1), ["test-unit-… failed     41s", "build       running"])
  app.press("enter")
  app.press("home")
  app.press("t")
  app.press(" ")
  assert.deepEqual(picked, ["c", "b"])
})

test("an agent picks a row by its value", () => {
  const app = createTestApp({
    columns: 30,
    rows: 4,
    view: (frame) =>
      Table.Root(frame, { id: "runs", columns, rows }, (root) => Table.Content(root, frame.rect)),
  })
  const agent = createAgent(app)
  assert.equal(agent.act({ steps: [{ ref: "runs", action: "select", args: ["b"] }] }).ok, true)
  const table = agent.snapshot().components[0]
  assert.equal(table?.state.value, "b")
  assert.equal(table?.items[1]?.label, "test-unit-and-integration · failed · 41s")
})
