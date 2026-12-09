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
  ui.view = "work"
  ui.focus = "models"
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

/** Whether the footer shows `label`, a page's key and name, raised like an open tab. */
function raised(app: ReturnType<typeof open>, label: string) {
  const at = app.find(label)
  assert.ok(at, `${label} is on screen`)
  assert.equal(at.y, app.screen().length - 1, `${label} is in the footer`)
  return app.cell(at.x - 1, at.y).bg !== "default" && app.cell(at.x, at.y).bold
}

test("tab moves the focus from the models to the replies, and the footer follows", () => {
  const app = open()
  assert.ok(has(app.screen(), "╭ ▸Models · 2 loaded"), "the models have the focus first")
  assert.ok(has(app.screen(), "u unload"))
  app.press("tab")
  assert.ok(has(app.screen(), "▸ replies · last 10m"))
  assert.ok(!has(app.screen(), "╭ ▸Models"))
  assert.ok(has(app.screen(), "+ - zoom"))
  app.press("tab")
  assert.ok(has(app.screen(), "╭ ▸Models · 2 loaded"), "and round again")
  app.press("shift+tab")
  assert.ok(has(app.screen(), "▸ replies · last 10m"), "shift+tab goes back")
  app.press("2")
  assert.ok(has(app.screen(), "╭ ▸Who"), "who has the focus on its page")
  assert.ok(has(app.screen(), "s sort: memory"))
  app.press("tab")
  assert.ok(has(app.screen(), "╭ ▸Who"), "and keeps it")
})

test("1, 2, 3 and 9 open the pages, and the footer raises the open one", () => {
  const app = open()
  assert.ok(raised(app, "1 work"))
  for (const [key, page, name] of [
    ["2", "who", "2 who"],
    ["3", "machine", "3 machine"],
    ["9", "aura", "9 aura"],
    ["1", "work", "1 work"],
  ] as const) {
    app.press(key)
    assert.equal(ui.view, page)
    assert.ok(raised(app, name), `${name} is raised`)
    for (const other of ["1 work", "2 who", "3 machine", "9 aura"]) {
      if (other !== name) {
        assert.ok(!raised(app, other), `${other} is not raised on ${page}`)
      }
    }
  }
  app.press("2")
  assert.ok(has(app.screen(), " 2 who "))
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

test("3 shows the machine at full size, 9 the aura, and 1 comes back", () => {
  const app = open()
  assert.ok(has(app.screen(), "Models · 2 loaded"))
  assert.ok(!has(app.screen(), "Fans & Temps"))
  app.press("3")
  const machine = app.screen()
  assert.ok(has(machine, "Fans & Temps"))
  assert.ok(!has(machine, "NOW GENERATING"))
  assert.ok(!has(machine, "Models · 2 loaded"))
  app.press("9")
  const aura = app.screen()
  assert.ok(has(aura, "╭ GPU aura"))
  assert.ok(has(aura, "Fun facts"))
  assert.ok(!has(aura, "Fans & Temps"))
  app.press("1")
  assert.ok(has(app.screen(), "Models · 2 loaded"))
})

test("a click focuses the panel under it; in who it picks the row, and again opens it", () => {
  const app = open()
  app.press("tab")
  assert.equal(ui.focus, "timeline")
  const title = app.find("Models · 2 loaded")
  assert.ok(title)
  app.click(title.x, title.y + 3)
  assert.equal(ui.focus, "models")
  // Wide, the who page shows the picked row's details beside the list.
  app.press("2")
  const row = app.find("Termy ×3")
  assert.ok(row)
  app.click(row.x, row.y)
  assert.equal(ui.focus, "who")
  const line = app.screen()[row.y] ?? ""
  assert.ok(line.includes("▌  Termy ×3") || line.includes("▌ Termy ×3"), line)
  const details = app.find("╭ Details")
  assert.ok(details)
  const beside = app
    .screen()
    .map((text) => text.slice(details.x))
    .slice(details.y)
  assert.ok(has(beside, "Termy"), "the details panel shows the row")
  assert.ok(has(beside, "processes"))
  // Narrower, the second click opens them in a drawer.
  const narrow = open(120, 36)
  narrow.press("2")
  const termy = narrow.find("Termy ×3")
  assert.ok(termy)
  narrow.click(termy.x, termy.y)
  assert.ok(!has(narrow.screen(), "processes"))
  narrow.click(termy.x, termy.y)
  assert.ok(has(narrow.screen(), "processes"), "the second click opens its details")
})

test("the wheel over the replies zooms them", () => {
  const app = open()
  const label = app.find("replies · last 10m")
  assert.ok(label)
  app.wheel(label.x + 30, label.y + 2, "up")
  assert.ok(has(app.screen(), "replies · last 5m"))
})

test("narrower windows keep the panels whole: a vitals strip under work and who", () => {
  const medium = open(120, 36)
  for (const [key, title] of [
    ["1", "Models ·"],
    ["2", "╭ ▸Who"],
  ] as const) {
    medium.press(key)
    const lines = medium.screen()
    assert.ok(has(lines, title), title)
    const strip = lines.at(-2) ?? ""
    for (const part of ["CPU", "GPU", "mem"]) {
      assert.ok(strip.includes(part), `${part} in the strip: ${strip}`)
    }
    for (const line of lines) {
      assert.ok(line.length <= 120, "nothing runs past the screen")
    }
  }
  const narrow = open(90, 30)
  assert.ok(has(narrow.screen(), "Models ·"), "work shows the models")
  narrow.press("2")
  assert.ok(has(narrow.screen(), "╭ ▸Who") && !has(narrow.screen(), "Models ·"), "who shows who")
  for (const key of ["1", "2", "3", "9"]) {
    narrow.press(key)
    for (const line of narrow.screen()) {
      assert.ok(line.length <= 90, `nothing runs past the screen on ${key}`)
    }
  }
})
