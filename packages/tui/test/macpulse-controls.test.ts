import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The dashboard's controls, end to end: the studio-omp fixture's Mac, with an omp session
// driving an oMLX model and Unsloth Studio holding another, pressed and clicked as a person
// would, and read back from the screen.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/studio-omp")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { models, pick } = await import("../../../examples/macpulse/sources/models/model.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)

/** A fresh look at the dashboard, as it is when it starts, `columns` by `rows`. */
function open(columns = 236, rows = 60) {
  ui.view = "overview"
  ui.focus = "who"
  ui.help = false
  ui.confirm = null
  ui.timeline.span = 2
  ui.timeline.cursor = -1
  ui.who.index = 0
  ui.who.open = false
  pick.manual = false
  const app = createTestApp({ fps: 30, view, keys, columns, rows })
  app.advance(100)
  return app
}

function has(lines: string[], text: string) {
  return lines.some((line) => line.includes(text))
}

test("tab moves the focus from who to the models to the replies, and the footer follows", () => {
  const app = open()
  assert.ok(has(app.screen(), "╭ ▸Who"), "who has the focus first")
  assert.ok(has(app.screen(), "s sort: memory"))
  app.press("tab")
  assert.ok(has(app.screen(), "╭ ▸Models · 2 loaded"))
  assert.ok(!has(app.screen(), "╭ ▸Who"))
  assert.ok(has(app.screen(), "u unload"))
  app.press("tab")
  assert.ok(has(app.screen(), "▸ replies · last 10m"))
  assert.ok(has(app.screen(), "+ - zoom"))
  app.press("tab")
  assert.ok(has(app.screen(), "╭ ▸Who"), "and round again")
  app.press("shift+tab")
  assert.ok(has(app.screen(), "▸ replies · last 10m"), "shift+tab goes back")
})

test("? shows every key, and any key closes it", () => {
  const app = open()
  app.type("?")
  const help = app.screen()
  assert.ok(has(help, " macpulse keys "))
  for (const line of ["unload it, after asking", "zoom the replies in and out", "pick a row"]) {
    assert.ok(has(help, line), line)
  }
  app.press("escape")
  assert.ok(!has(app.screen(), " macpulse keys "))
})

test("u asks before unloading, says who will lose a reply, and esc leaves it loaded", () => {
  const app = open()
  app.press("tab")
  app.press("u")
  const asked = app.screen()
  assert.ok(has(asked, " Are you sure? "))
  assert.ok(has(asked, "Unload Demo-35B-A3B-oQ8e-mtp?"))
  assert.ok(has(asked, "in use by omp · Harness: make the broker reconnect"))
  assert.ok(has(asked, "esc cancel    ⏎ unload"))
  // Keys meant for the dashboard do nothing while it asks.
  app.press("tab")
  assert.ok(has(app.screen(), " Are you sure? "))
  app.press("escape")
  assert.ok(!has(app.screen(), " Are you sure? "))
  assert.equal(models.size, 2, "both models are still loaded")
})

test("confirming an unload goes through the engine, and the footer says what it did", async () => {
  const app = open()
  app.press("tab")
  app.press("u")
  app.press("enter")
  await advance(100)
  const after = app.screen()
  assert.ok(!has(after, " Are you sure? "))
  assert.ok(ui.notice.length > 0, "the footer has something to say")
})

test("+ and - zoom the replies, and the arrows pick one and say what it did", () => {
  const app = open()
  app.type("+")
  assert.ok(has(app.screen(), "replies · last 5m"))
  app.type("-")
  app.type("-")
  assert.ok(has(app.screen(), "replies · last 30m"))
  app.type("+")
  app.press("tab")
  app.press("tab")
  app.press("left")
  const picked = app.screen()
  assert.ok(
    has(
      picked,
      "09:59:28  omp · Harness: make the broker reconnect · took 20.0s · first token 2.0s",
    ),
    "the newest reply is picked first",
  )
  app.press("left")
  assert.ok(has(app.screen(), "09:58:36  omp · Harness"))
  app.press("escape")
  assert.ok(has(app.screen(), "←→ pick a reply"), "let go of it")
})

test("3 shows the machine at full size and 1 comes back", () => {
  const app = open()
  assert.ok(has(app.screen(), "╭ Machine "))
  assert.ok(!has(app.screen(), "Fans & Temps"))
  app.press("3")
  const machine = app.screen()
  assert.ok(has(machine, "Fans & Temps"))
  assert.ok(has(machine, "NOW GENERATING"))
  assert.ok(!has(machine, "╭ Machine "))
  app.press("1")
  assert.ok(has(app.screen(), "╭ Machine "))
})

test("a click focuses the panel under it; in who it picks the row, and again opens it", () => {
  const app = open()
  const title = app.find("Models · 2 loaded")
  assert.ok(title)
  app.click(title.x, title.y + 3)
  assert.equal(ui.focus, "models")
  const row = app.find("Termy ×3")
  assert.ok(row)
  app.click(row.x, row.y)
  assert.equal(ui.focus, "who")
  const line = app.screen()[row.y] ?? ""
  assert.ok(line.includes("▌  Termy ×3") || line.includes("▌ Termy ×3"), line)
  app.click(row.x, row.y)
  assert.ok(has(app.screen(), "processes"), "the second click opens its details")
})

test("the wheel over the replies zooms them", () => {
  const app = open()
  const label = app.find("replies · last 10m")
  assert.ok(label)
  app.wheel(label.x + 30, label.y + 2, "up")
  assert.ok(has(app.screen(), "replies · last 5m"))
})

test("narrower windows keep the panels whole: a vitals strip, then one panel at a time", () => {
  const medium = open(120, 36).screen()
  assert.ok(!has(medium, "╭ Machine "), "no rail")
  const strip = medium.at(-2) ?? ""
  for (const part of ["CPU", "GPU", "mem"]) {
    assert.ok(strip.includes(part), `${part} in the strip: ${strip}`)
  }
  assert.ok(has(medium, "Who"))
  assert.ok(has(medium, "Models"))
  const narrow = open(90, 30)
  assert.ok(has(narrow.screen(), "Who") && !has(narrow.screen(), "Models ·"), "only who")
  narrow.press("tab")
  assert.ok(has(narrow.screen(), "Models ·") && !has(narrow.screen(), "╭ Who"), "then models")
  for (const lines of [medium, narrow.screen()]) {
    for (const line of lines) {
      assert.ok(line.length <= 120, "nothing runs past the screen")
    }
  }
})
