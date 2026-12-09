import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { Key, KeyName } from "../src/index.ts"

// macpulse's Who panel against a made-up Mac set straight into its state: a coding agent with
// eight projects calling a local model, a container, a model and its host, and a plain app. The
// fixture only stands in for the machine; nothing samples it.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/demo")

const { createTestApp } = await import("../src/index.ts")
const { info, state } = await import("../../../examples/macpulse/core/state.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { containers } = await import("../../../examples/macpulse/sources/docker.ts")
const { models, newModel } = await import("../../../examples/macpulse/sources/models/model.ts")
const { agentSessions } = await import("../../../examples/macpulse/sources/tracing/sessions.ts")
const { drawProcesses, whoKeys, whoPoint } = await import("../../../examples/macpulse/ui/apps.ts")

const GB = 1024 ** 3

function app(name: string, memory: number, extra: { model?: string; pids?: number[] } = {}) {
  const pids = extra.pids ?? [900]
  return {
    name,
    count: pids.length,
    cpu: 3,
    memory,
    gpu: 0,
    power: 0,
    model: extra.model ?? "",
    system: false,
    pids,
    bundle: "",
  }
}

function project(name: string, sessions: number) {
  return {
    agent: "claude",
    project: name,
    sessions,
    background: 0,
    count: sessions * 2,
    cpu: 5,
    memory: 300 * 1024 ** 2,
    gpu: 0,
  }
}

info.memory = 64 * GB
state.mem = {
  used: 40 * GB,
  wired: 4 * GB,
  compressed: GB,
  cached: 10 * GB,
  swapUsed: 0,
  swapTotal: 0,
  swapping: 0,
}
state.procs = [
  app("llama-server model", 12 * GB, { model: "tiny-7b", pids: [700] }),
  app("Ollama", GB, { pids: [710] }),
  app("claude", 2 * GB, { pids: [101, 102, 103, 104, 105, 106, 107, 108, 109, 110] }),
  app("Docker VM", 4 * GB, { pids: [800] }),
  app("Notes", GB, { pids: [820] }),
]
const model = newModel("tiny", "llama.cpp", "Ollama", "tiny-7b")
model.clients.set("claude · fix the build", 1)
models.set(model.id, model)
const names = ["api", "web", "docs", "cli", "infra", "notes", "site", "lab"]
agentSessions.set("claude", {
  sessions: 9,
  groups: names.map((name, at) => project(name, at ? 1 : 2)),
})
containers.running = [{ name: "notes-db", status: "up 3h · healthy", healthy: true }]

function render(columns = 80, rows = 30) {
  const panel = createTestApp({ view: (frame) => drawProcesses(frame, frame.rect), columns, rows })
  return panel.screen()
}

function key(name: KeyName, text = "") {
  const pressed: Key = {
    name,
    text,
    base: text || name,
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
  }
  return pressed
}

function reset() {
  ui.focus = "who"
  ui.who.index = 0
  ui.who.open = false
  ui.who.scroll = 0
  ui.who.unfolded.clear()
}

test("the sections run agents, containers, then apps", () => {
  reset()
  const lines = render()
  const agents = lines.findIndex((line) => line.includes("│ AGENTS"))
  const boxes = lines.findIndex((line) => line.includes("│ CONTAINERS"))
  const apps = lines.findIndex((line) => line.includes("│ APPS"))
  assert.ok(agents > 0 && agents < boxes && boxes < apps, `${agents} ${boxes} ${apps}`)
  assert.ok(lines[boxes + 1]?.includes("notes-db · up 3h · healthy"))
  assert.ok(lines.slice(apps).some((line) => line.includes("Docker VM")))
  assert.ok(lines[0]?.startsWith("╭ ▸Who · by memory "), lines[0])
})

test("an agent calling a local model says which", () => {
  reset()
  const line = render().find((one) => one.includes("claude"))
  assert.ok(line?.includes("→ tiny-7b"), line)
})

test("the selection moves with the keys and stays in range", () => {
  reset()
  render()
  const count = ui.who.count
  assert.ok(count > 5)
  assert.ok(whoKeys(key("down")))
  assert.equal(ui.who.index, 1)
  assert.ok(whoKeys(key("char", "j")))
  assert.equal(ui.who.index, 2)
  whoKeys(key("up"))
  whoKeys(key("char", "k"))
  whoKeys(key("up"))
  assert.equal(ui.who.index, 0)
  whoKeys(key("end"))
  whoKeys(key("down"))
  assert.equal(ui.who.index, count - 1)
  whoKeys(key("home"))
  assert.equal(ui.who.index, 0)
  const lines = render()
  assert.ok(lines.some((line) => line.startsWith("│▌") && line.includes("claude")))
})

test("Enter opens the selected row's details and Esc closes them", () => {
  reset()
  render()
  assert.ok(whoKeys(key("enter")))
  const lines = render()
  assert.ok(
    lines.some((line) => line.includes("pid 101, 102")),
    lines.join("\n"),
  )
  assert.ok(lines.some((line) => line.includes("calls") && line.includes("→ tiny-7b")))
  assert.equal(whoKeys(key("escape")), true)
  assert.equal(ui.who.open, false)
  assert.equal(whoKeys(key("escape")), false, "Esc is left for something else once closed")
  assert.ok(!render().some((line) => line.includes("pid 101")))
})

test("a click selects a row and a second click on it opens its details", () => {
  reset()
  const lines = render()
  const y = lines.findIndex((line) => line.includes("Notes "))
  assert.ok(whoPoint(10, y, "press"))
  assert.ok(ui.who.index > 0)
  assert.equal(ui.who.open, false)
  whoPoint(10, y, "press")
  assert.equal(ui.who.open, true)
  whoPoint(10, y, "scroll-up")
  // The wheel moves a row at a time.
  assert.equal(ui.who.index, ui.who.count - 2)
})

test("a group's folded projects unfold and fold again", () => {
  reset()
  const folded = render().join("\n")
  const count = ui.who.count
  assert.ok(folded.includes("▸ 4 more · infra, notes, site, lab"))
  assert.ok(whoKeys(key("right")))
  render()
  assert.equal(ui.who.count, count + 3)
  assert.ok(whoKeys(key("left")))
  render()
  assert.equal(ui.who.count, count)
})

test("the memory bar's parts add up to the total", () => {
  reset()
  const label = render().find((line) => line.includes("models ") && line.includes(" GB"))
  const match = label?.match(/models (\d+) .*apps (\d+) .*cached (\d+) .*free (\d+) \/ (\d+) GB/)
  assert.ok(match, label)
  const [held, apps, cached, free, total] = match.slice(1).map(Number)
  assert.ok(Math.abs((held ?? 0) + (apps ?? 0) + (cached ?? 0) + (free ?? 0) - (total ?? 0)) <= 1)
  assert.equal(held, 12)
  assert.equal(total, 64)
})

test("a narrow panel keeps its title whole", () => {
  reset()
  const top = render(50, 30)[0] ?? ""
  assert.ok(/^╭ ▸Who( · by memory)? ─/.test(top), top)
  assert.ok(!top.includes("…"))
  const tiny = render(16, 30)[0] ?? ""
  assert.ok(tiny.startsWith("╭ ▸Who ─"), tiny)
})
