import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The events page, end to end. The page-events fixture starts at 23:59:52 and changes over 48
// seconds: a Codex session comes and goes, a Claude Code session waits on you and resumes, omp
// compacts and three of its tools fail, an oMLX model finishes two runs and a second model loads
// and unloads, containers turn unhealthy, restart and stop, memory pressure blips once and then
// rises twice, the Mac swaps, throttles, runs on battery, and an app over 1 GB launches and quits.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-events")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { fixtureClock, now } = await import("../../../examples/macpulse/core/clock.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { state } = await import("../../../examples/macpulse/core/state.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { events, eventsText, resetEvents, restoreEvents, savedText, saveEvents } =
  await import("../../../examples/macpulse/sources/events.ts")
const { eventsPage, eventsView } = await import("../../../examples/macpulse/ui/page-events.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

register(eventsPage)
const begin = fixtureClock.at

function open(columns = 160, height = 45) {
  ui.view = "work"
  ui.help = false
  ui.confirm = null
  eventsView.filter = "all"
  eventsView.query = ""
  eventsView.typing = false
  eventsView.selected = null
  eventsView.open = false
  eventsView.top = null
  const app = createTestApp({ fps: 30, view, keys, columns, rows: height })
  app.press("8")
  app.advance(100)
  return app
}

type App = ReturnType<typeof open>

/** The feed's event rows on screen, top to bottom, as their text. */
function rows(app: App) {
  return app.screen().filter((line) => /│[ ▸]\d\d:\d\d:\d\d {2}/.test(line))
}

function count(type: string) {
  return events.filter((event) => event.type === type).length
}

function firstOf(type: string) {
  const found = events.find((event) => event.type === type)
  assert.ok(found, `${type} fired`)
  return found
}

start()

test("before the baseline is taken the feed is empty, with a calm sentence", async () => {
  await advance(3000)
  assert.equal(events.length, 0)
  const app = open()
  assert.ok(app.find("Nothing has changed yet"))
  assert.equal(rows(app).length, 0)
})

test("the first samples are only a baseline, and one event says macpulse started", async () => {
  await advance(3500)
  assert.equal(events.length, 1)
  assert.equal(events[0]?.type, "macpulse.started")
  assert.equal(events[0]?.line, "macpulse started · watching 2 agents, 2 models")
  const app = open()
  assert.match(rows(app)[0] ?? "", /23:59:58 {2}▲ system {5}macpulse started/)
  assert.ok(app.find("● following"))
})

test("each kind of change fires once, as it happens", async () => {
  await advance(48000 - 6500)
  const once = [
    "model.loaded",
    "model.unloaded",
    "model.generating",
    "compaction",
    "session.started",
    "session.ended",
    "session.waiting",
    "session.resumed",
    "tool.failed",
    "container.started",
    "container.stopped",
    "container.restarting",
    "container.unhealthy",
    "swap.started",
    "swap.stopped",
    "thermal.light",
    "thermal.ended",
    "power.battery",
    "power.ac",
    "app.launched",
    "app.quit",
  ]
  for (const type of once) {
    assert.equal(count(type), 1, type)
  }
  assert.equal(count("model.finished"), 2)
  assert.equal(count("container.recovered"), 2)
  const lines = new Set(events.map((event) => event.line))
  assert.ok(lines.has("Demo-8B-4bit loaded · 4.7 GB · MLX"))
  assert.ok(
    lines.has("omp · Harness: make the broker reconnect compacted 54.1K → 35.2K"),
    "a compaction names its session and sizes",
  )
  assert.ok(lines.has("Claude Code · Tidy the event feed is waiting on you"))
  assert.ok(lines.has("Codex · code/api started"))
  assert.ok(lines.has("web became unhealthy"))
  assert.ok(lines.has("worker keeps restarting · exit 1"))
  assert.ok(lines.has("Sketchpad launched · 1.6 GB"))
  assert.ok(lines.has("On battery · 82%"))
  assert.equal(firstOf("swap.started").severity, "bad")
  assert.equal(firstOf("container.unhealthy").kind, "containers")
  // Times only ever go forward.
  for (let at = 1; at < events.length; at++) {
    assert.ok((events[at]?.at ?? 0) >= (events[at - 1]?.at ?? 0))
  }
})

test("a one-sample blip fires nothing, and the same event waits 30 s to fire again", () => {
  // Pressure is high for one sample at 10 s, from 14 s to 21 s, and again from 28 s to 31 s.
  assert.equal(count("pressure.high"), 1)
  assert.equal(count("pressure.normal"), 1)
  assert.ok(firstOf("pressure.high").at >= begin + 15000, "the blip at 10 s didn't fire")
  // The omp session's three failed tools, read 9 s apart, fold into one event.
  const failed = firstOf("tool.failed")
  assert.equal(failed.line, "omp · Harness: make the broker reconnect: 3 tools failed · bash, edit")
})

test("fans past 80% fire once, and again when they fall back", async () => {
  state.fans = [{ rpm: 5200, max: 6000 }]
  await advance(3000)
  assert.equal(count("fans.high"), 1)
  assert.equal(firstOf("fans.high").line, "Fans above 80% · 5200 rpm")
  state.fans = [{ rpm: 2000, max: 6000 }]
  await advance(3000)
  assert.equal(count("fans.normal"), 1)
  state.fans = []
})

test("the feed is newest first, with times, kinds and ages, and a day line at midnight", () => {
  const app = open(236, 60)
  const shown = rows(app)
  const newest = events.at(-1)
  assert.ok(newest)
  assert.ok(shown[0]?.includes(newest.line), "the newest is on top")
  assert.match(shown[0] ?? "", /(now|\d+s ago) │$/)
  assert.ok(app.find("all 3"))
  app.press("end")
  assert.ok(app.find("Mon Apr 20"), "the day line above the event before midnight")
  assert.equal(eventsView.selected, events[0])
  app.press("home")
  assert.ok(app.find("● following"))
})

test("the counts filter by kind, from a key or a click", () => {
  const app = open()
  app.press("c")
  const containers = rows(app)
  assert.equal(containers.length, events.filter((event) => event.kind === "containers").length)
  assert.ok(containers.every((line) => line.includes("■")))
  app.press("g")
  assert.ok(rows(app).every((line) => line.includes("●")))
  app.press("s")
  assert.ok(rows(app).every((line) => line.includes("▲")))
  app.press("m")
  assert.ok(rows(app).every((line) => line.includes("◆")))
  app.press("a")
  assert.equal(rows(app).length, Math.min(events.length, 45 - 12))
  const label = app.find("containers ")
  assert.ok(label)
  app.click(label.x + 1, label.y)
  assert.equal(eventsView.filter, "containers")
})

test("/ filters by text, and esc clears it", () => {
  const app = open()
  app.type("/")
  app.type("worker")
  assert.ok(app.find("/worker▏"))
  const shown = rows(app)
  assert.equal(shown.length, 2)
  assert.ok(shown.every((line) => line.includes("worker")))
  app.press("enter")
  assert.ok(app.find("esc clears"))
  app.type("/")
  app.type("zzz")
  assert.ok(app.find("Nothing matches /workerzzz."))
  app.press("escape")
  assert.equal(eventsView.query, "")
  assert.ok(rows(app).length > 2)
})

test("↓ selects, enter opens the selected event's fields, and a click selects a row", () => {
  const app = open()
  app.press("down")
  app.press("down")
  const selected = eventsView.selected
  assert.ok(selected)
  assert.equal(selected, events.at(-2))
  app.press("enter")
  assert.ok(app.find(`type ${selected.type} · subject ${selected.subject}`))
  app.press("enter")
  assert.equal(app.find(`type ${selected.type} · subject`), null)
  const row = app.find(events.at(-4)?.line ?? "?")
  assert.ok(row)
  app.click(row.x, row.y)
  assert.equal(eventsView.selected, events.at(-4))
  app.click(row.x, row.y)
  assert.equal(eventsView.open, true)
  app.press("escape")
  app.press("escape")
  assert.equal(eventsView.selected, null)
})

test("the wheel scrolls the feed, and pages move by a screen", () => {
  const app = open(120, 36)
  app.wheel(20, 20, "down")
  assert.ok(app.find("↑ 3 newer"))
  app.wheel(20, 20, "up")
  assert.ok(app.find("● following"))
  app.press("pagedown")
  assert.ok(eventsView.selected)
  assert.ok(
    rows(app).some((line) => line.includes("▸")),
    "the selection stays in sight",
  )
})

test("the page reads at every size", () => {
  for (const [columns, height] of [
    [236, 60],
    [160, 45],
    [120, 36],
    [80, 24],
  ] as const) {
    const app = open(columns, height)
    const screen = app.screen()
    assert.ok(screen.length === height)
    assert.ok(app.find("What just happened"), `${columns}x${height} has its title`)
    assert.ok(app.find("all 3"), `${columns}x${height} has its counts`)
    assert.ok(rows(app).length >= 5, `${columns}x${height} shows the feed`)
    const wide = columns >= 120
    assert.equal(Boolean(app.find("containers ■") || app.find("■ containers")), wide)
  }
})

test("the feed is saved as plain lines, and a stale save isn't loaded", () => {
  const saved = eventsText(now())
  const kept = events.map((event) => event.line)
  resetEvents()
  assert.equal(events.length, 0)
  assert.equal(restoreEvents(saved, now() + 60_000), kept.length)
  assert.deepEqual(
    events.map((event) => event.line),
    kept,
  )
  resetEvents()
  assert.equal(restoreEvents(saved, now() + 2 * 3_600_000), 0)
  assert.equal(restoreEvents("not a save\n1\tmodels\tinfo\tx\ty\tz\t", now()), 0)
})

/** A save made at `at` holding these lines: time, type, subject and line. */
function saveOf(at: number, list: [number, string, string, string][]) {
  const lines = list.map(([when, type, subject, line]) =>
    [when, "system", "info", type, subject, line, ""].join("\t"),
  )
  return `macpulse-events 1 ${at}\n${lines.join("\n")}\n`
}

test("loading keeps only the newest macpulse started of the launches it holds", () => {
  resetEvents()
  const at = now()
  const saved = saveOf(at - 1000, [
    [at - 300_000, "macpulse.started", "macpulse", "macpulse started · first"],
    [at - 250_000, "app.quit", "Sketchpad", "Sketchpad quit"],
    [at - 200_000, "macpulse.started", "macpulse", "macpulse started · second"],
    [at - 100_000, "macpulse.started", "macpulse", "macpulse started · third"],
  ])
  restoreEvents(saved, at)
  assert.deepEqual(
    events.map((event) => event.line),
    ["Sketchpad quit", "macpulse started · third"],
  )
})

test("a launch within a minute of the last says nothing; a later one says it started", async () => {
  resetEvents()
  restoreEvents(
    saveOf(now(), [[now() - 10_000, "macpulse.started", "macpulse", "macpulse started · before"]]),
    now(),
  )
  await advance(8000)
  assert.equal(count("macpulse.started"), 1)
  assert.equal(firstOf("macpulse.started").line, "macpulse started · before")
  resetEvents()
  restoreEvents(
    saveOf(now(), [[now() - 120_000, "macpulse.started", "macpulse", "macpulse started · before"]]),
    now(),
  )
  await advance(8000)
  assert.equal(count("macpulse.started"), 1, "the older one gives way to the new one")
  assert.match(firstOf("macpulse.started").line, /watching \d+ agents?/)
})

test("a snapshot never saves", () => {
  // The last test's launch left the feed unsaved.
  process.env.MACPULSE_SNAPSHOT = "1"
  try {
    assert.equal(saveEvents(), false)
  } finally {
    delete process.env.MACPULSE_SNAPSHOT
  }
  assert.equal(saveEvents(), true)
})

test("a save merges with what another macpulse saved meanwhile, each event once", () => {
  resetEvents()
  const at = now()
  restoreEvents(
    saveOf(at, [
      [at - 50_000, "app.launched", "Sketchpad", "Sketchpad launched · 1.6 GB"],
      [at - 40_000, "macpulse.started", "macpulse", "macpulse started · ours"],
    ]),
    at,
  )
  const theirs = saveOf(at - 2000, [
    [at - 50_000, "app.launched", "Sketchpad", "Sketchpad launched · 1.6 GB"],
    [at - 45_000, "container.stopped", "db", "db stopped"],
    [at - 30_000, "macpulse.started", "macpulse", "macpulse started · theirs"],
  ])
  const lines = savedText(theirs, at)
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((line) => line.split("\t")[5])
  assert.deepEqual(lines, [
    "Sketchpad launched · 1.6 GB",
    "db stopped",
    "macpulse started · theirs",
  ])
  const many = saveOf(
    at,
    Array.from({ length: 250 }, (_, index): [number, string, string, string] => [
      at - 300_000 + index,
      "app.quit",
      `app ${index}`,
      `app ${index} quit`,
    ]),
  )
  assert.equal(savedText(many, at).trim().split("\n").length, 201, "a header and 200 events")
})
