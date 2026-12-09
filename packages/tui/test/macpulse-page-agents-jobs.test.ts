import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// Claude Code's background agents on macpulse's agents page, against made-up jobs: two needing
// input, one working whose session runs a tool, done and stopped ones, and hostile state files.
// Every file is synthetic; the intents, replies, keys and timeline text in them must never show.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-agents-jobs")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { AMBER, GREEN } = await import("../../../examples/macpulse/core/theme.ts")
const jobs = await import("../../../examples/macpulse/sources/tracing/bgjobs.ts")
const { claudeSessions } = await import("../../../examples/macpulse/sources/tracing/claude.ts")
const { attention } = await import("../../../examples/macpulse/ui/attention.ts")
const { jobsView } = await import("../../../examples/macpulse/ui/agent-jobs.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { agentsPage, agentsView } = await import("../../../examples/macpulse/ui/page-agents.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

register(agentsPage)
start()
await advance(6500)

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function open(columns = 236, rows = 60) {
  agentsView.filter = "all"
  agentsView.open = false
  agentsView.area = "jobs"
  agentsView.selected = ""
  agentsView.dirty = true
  jobsView.selected = ""
  jobsView.showAll = false
  jobsView.scroll = 0
  const app = createTestApp({ view, keys, columns, rows })
  app.press("5")
  await tick()
  app.frame.redraw()
  return app
}

function secretFree(lines: string[]) {
  assert.doesNotMatch(lines.join("\n"), /SECRET|PRIVATE|made-up/, "no intent, reply, key or text")
}

test("state files are read for their plain fields only, and hostile ones are tamed", () => {
  assert.equal(jobs.bgJobs.size, 17, "garbled JSON and a list aren't jobs; a bare state is")
  const blocked = jobs.bgJobs.get("a1b2c3d4")
  assert.ok(blocked)
  assert.equal(blocked.state, "blocked")
  assert.equal(blocked.name, "Refund rounding")
  assert.equal(blocked.tokens, 412000)
  assert.equal(blocked.project, "billing-api · fix-refunds")
  assert.equal(blocked.worktreeBranch, "fix-refunds")
  assert.equal(blocked.endedAt, Date.parse("2026-06-11T13:52:00.000Z"))
  assert.doesNotMatch(JSON.stringify(blocked), /SECRET/, "nothing private is kept")
  const evil = jobs.bgJobs.get("f0000001")
  assert.equal(evil?.name, "Evil name here")
  assert.equal(evil?.detail.length, 240)
  assert.ok(evil?.detail.endsWith("…"))
  const bare = jobs.bgJobs.get("f0000003")
  assert.deepEqual([bare?.state, bare?.name, bare?.tokens, bare?.createdAt], ["done", "", 0, 0])
  assert.equal(jobs.jobOf("x", '{"state": 7, "name": "n"}'), undefined)
  assert.equal(jobs.jobOf("x", '{"state": "done", "tokens": "lots", "name": ["n"]}')?.tokens, 0)
  assert.equal(jobs.plainText("a‮\u0000b\n\tc", 10), "ab c")
})

test("jobs group as needs input, oldest wait first; working; done and stopped, latest first", () => {
  const groups = jobs.jobGroups()
  assert.deepEqual(
    groups.needs.map((job) => job.name),
    ["Release notes", "Refund rounding"],
  )
  assert.deepEqual(
    groups.working.map((job) => job.name),
    ["Speed up the widget build"],
  )
  assert.equal(groups.done[0]?.name, "Docs search index")
  assert.deepEqual(
    groups.stopped.map((job) => job.name),
    ["Flaky test hunt", "Old migration"],
  )
  assert.equal(groups.doneToday, 11)
})

test("a job links to its Claude Code session by transcript, both ways", () => {
  const working = jobs.bgJobs.get("11111111")
  assert.ok(working)
  const session = jobs.sessionOfJob(working)
  assert.equal(session?.pid, 5100)
  assert.equal(jobs.jobOfSession(claudeSessions.get(5100))?.id, "11111111")
  assert.equal(jobs.jobOfSession(claudeSessions.get(5200)), undefined)
  assert.equal(jobs.jobOfSession(claudeSessions.get(6021))?.id, "a1b2c3d4")
})

test("the page lists the background agents as Claude does, beside the other sessions", async () => {
  const app = await open()
  const screen = app.screen()
  secretFree(screen)
  const text = screen.join("\n")
  assert.match(text, /BACKGROUND AGENTS {2}2 needs input · 1 working · 11 done today · 2 stopped/)
  assert.match(text, /SESSIONS {2}5 sessions/, "the agents' own sessions aren't cards too")
  const row = (name: string) => screen.find((line) => line.includes(`● ${name}`)) ?? ""
  assert.match(row("Release notes"), /Needs a yes before tagging v2\.4 +51\.0K 20m/)
  assert.match(
    row("Refund rounding"),
    /Asked which rounding mode to keep; waiting on your pick +fix-refunds +412K 8m/,
  )
  assert.match(
    row("Speed up the widget build"),
    /Profiling the bundler; 2 of 4 fixes in +Bash 18s +perf\/bundler +1\.2M 3h/,
  )
  const lines = screen.map((line) => line.slice(0, 130).trim())
  const at = (value: string) => lines.findIndex((line) => line.startsWith(value))
  assert.ok(at("Needs input  2") < at("● Release notes"))
  assert.ok(at("● Refund rounding") < at("Working  1"))
  assert.ok(at("Working  1") < at("Done  14"))
  const needs = app.find("Needs input")
  assert.equal(app.cell(needs?.x ?? 0, needs?.y ?? 0).fg, AMBER)
  const live = app.find("Bash 18s")
  assert.equal(app.cell(live?.x ?? 0, live?.y ?? 0).fg, GREEN)
})

test("done jobs fold to the latest eight, and d shows them all", async () => {
  const app = await open()
  const done = () => app.screen().filter((line) => /^ {2}[✓○] /.test(line)).length
  assert.equal(done(), 8)
  assert.ok(app.find("+6 more · d shows all"))
  app.press("d")
  assert.equal(jobsView.showAll, true)
  assert.equal(done(), 14)
  assert.ok(app.find("d shows the latest only"))
  app.press("d")
  assert.equal(done(), 8)
})

test("Enter opens a job's details with its states over time; Esc closes them", async () => {
  const app = await open(160, 45)
  assert.equal(agentsView.area, "jobs")
  app.press("down")
  assert.equal(jobsView.selected, "a1b2c3d4")
  app.press("enter")
  await tick()
  app.frame.redraw()
  const screen = app.screen()
  secretFree(screen)
  const text = screen.join("\n")
  assert.match(text, /▸ Refund rounding/)
  assert.match(text, /state +needs input · 8m/)
  assert.match(text, /status +Asked which rounding mode to keep; waiting on your/)
  assert.match(text, /now +waiting on you 8m/)
  assert.match(text, /tokens +412K/)
  assert.match(text, /branch +fix-refunds/)
  assert.match(text, /session +a1b2c3d4/)
  assert.match(text, /created +13:10:00/)
  assert.match(text, /STATE CHANGES/)
  assert.match(text, /▆{10}/)
  assert.match(text, /13:52:00 +needs input +Asked which rounding mode to keep/)
  assert.match(text, /13:45:00 +working +Back to the tests/)
  assert.match(text, /13:10:00 +working +Reading the refund code/)
  const changes = await jobs.jobTimeline("a1b2c3d4")
  assert.equal(changes.length, 5, "a garbled line is skipped")
  assert.deepEqual(Object.keys(changes[0] ?? {}), ["at", "state", "detail"])
  app.press("escape")
  assert.equal(agentsView.open, false)
})

test("the list and the cards share the arrows, and the filter covers both", async () => {
  const app = await open(236, 60)
  assert.equal(agentsView.beside, true)
  assert.equal(jobsView.selected, "b2c3d4e5")
  app.press("right")
  assert.equal(agentsView.area, "cards")
  app.press("left")
  assert.equal(agentsView.area, "jobs")
  app.press("f")
  assert.deepEqual(jobsView.order, ["b2c3d4e5", "a1b2c3d4"])
  app.press("f")
  assert.deepEqual(jobsView.order, ["11111111"])
  app.press("f")
  const small = await open(120, 36)
  assert.equal(agentsView.beside, false)
  for (let step = 0; step < 20 && agentsView.area === "jobs"; step++) {
    small.press("down")
  }
  assert.equal(agentsView.area, "cards", "past the list's end, the cards")
  small.press("up")
  assert.equal(agentsView.area, "jobs")
  small.press("home")
  const row = small.find("Needs a yes before")
  assert.ok(row)
  small.click(row.x, row.y)
  assert.equal(jobsView.selected, "b2c3d4e5")
  small.click(row.x, row.y)
  assert.equal(agentsView.open, true)
  secretFree(small.screen())
})

test("the attention line counts agents needing input once, not their sessions again", () => {
  const texts = attention().map((issue) => issue.text)
  assert.ok(texts.includes("2 Claude agents need input (Release notes 20m)"))
  assert.ok(texts.includes("claude/code/widgets waiting on you 14m"))
  assert.ok(!texts.some((one) => /claude sessions waiting/.test(one)))
})

test("the page reads at every size", async () => {
  for (const [columns, rows] of [
    [236, 60],
    [160, 45],
    [120, 36],
    [80, 24],
  ]) {
    agentsView.open = false
    const app = createTestApp({ view, keys, columns, rows })
    app.press("5")
    const screen = app.screen()
    assert.ok(screen.every((line) => line.length <= (columns ?? 0)))
    assert.ok(app.find("BACKGROUND AGENTS"), `${columns}x${rows}`)
    assert.ok(app.find("Release notes"), `${columns}x${rows}`)
    secretFree(screen)
  }
})
