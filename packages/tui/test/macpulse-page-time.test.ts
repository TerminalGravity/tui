import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The time page, on 4: each agent session's last hour as a ribbon, the sentence of where it went,
// the cost of re-reading after compactions, picking a session, zooming and the hover readout. The
// page-time fixture has two omp sessions on one model: one at work for the whole hour with five
// compactions, one that began at 09:24, compacted twice and was stopped at 09:48.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-time")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { fixtureClock, now } = await import("../../../examples/macpulse/core/clock.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { claudeSessions } = await import("../../../examples/macpulse/sources/tracing/claude.ts")
const hour = await import("../../../examples/macpulse/sources/tracing/hour.ts")
const { beginOf, works } = await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { time, timePage } = await import("../../../examples/macpulse/ui/page-time.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)
register(timePage)

/** The time page as it opens, the hour's window, nothing picked or hovered. */
function open(columns = 236, rows = 60) {
  ui.help = false
  ui.confirm = null
  time.window = 1
  time.selected = ""
  time.hover.x = -1
  time.hover.y = -1
  time.key = ""
  const app = createTestApp({ fps: 30, view, keys, columns, rows })
  app.press("4")
  return app
}

type App = ReturnType<typeof open>

function has(app: App, text: string) {
  return app.screen().some((line) => line.includes(text))
}

function lineWith(app: App, text: string) {
  return app.screen().find((line) => line.includes(text)) ?? ""
}

/** Moves the mouse to a cell with no button held. */
function hover(app: App, x: number, y: number) {
  app.input(`\x1b[<35;${x + 1};${y + 1}M`)
}

/** The row of a session's ribbon: the one after its ticks, under its name. */
function ribbonRow(app: App, name: string) {
  const at = app.find(`│▸ ${name}`) ?? app.find(`│  ${name}`)
  assert.ok(at, `${name}'s lane is on screen`)
  return at.y + 2
}

const HARNESS = "omp · Harness: make the broker reconnect"
const DOCS = "omp · Docs: rewrite the quickstart"

test("4 opens the page: the whole hour's sentence, a ribbon for each session, and the clock", () => {
  const app = open()
  assert.equal(ui.view, "time")
  assert.ok(has(app, "Where the hour went · last hour"))
  assert.match(
    lineWith(app, "All sessions"),
    /writing \d+% · .*re-reading after compaction \d+% \(\d+(\.\d)?K tokens\)/,
  )
  assert.ok(has(app, HARNESS))
  assert.ok(has(app, DOCS))
  assert.ok(has(app, "╵09:30"))
  assert.match(lineWith(app, "╵09:30"), /now│/)
  assert.ok(has(app, "▸ omp · Harness"), "the first session is selected")
  assert.ok(has(app, "re-reading after compaction"), "the legend names the violet")
  assert.match(
    lineWith(app, "compactions made the model read"),
    /7 compactions made the model read 162K tokens again/,
  )
})

test("the shares add up to the whole, and the re-read cost is the first reply after each compaction", () => {
  const to = now()
  const from = to - 3600_000
  const lanes = hour.lanesOf(from, to)
  assert.equal(lanes.length, 2)
  for (const lane of lanes) {
    const sum = lane.totals.reduce((all, value) => all + value, 0)
    assert.ok(Math.abs(sum - (lane.to - lane.from)) < 1, "every moment is one kind")
    assert.equal(
      hour.percents(lane.totals).reduce((all, value) => all + value, 0),
      100,
    )
    // The sentence leaves out only "other", so what it names adds up to nearly all.
    const named = [...hour.sentenceOf(lane.totals, lane.rereadTokens).matchAll(/(\d+)%/g)]
      .map((match) => Number(match[1]))
      .reduce((all, value) => all + value, 0)
    assert.ok(named >= 90 && named <= 100, `${named}% named`)
  }
  let tokens = 0
  let ms = 0
  for (const work of works.values()) {
    for (const compaction of work.compactions) {
      const after = work.turns
        .filter((turn) => turn.end > compaction.at)
        .toSorted((a, b) => beginOf(a) - beginOf(b))[0]
      if (after && after.end >= from) {
        tokens += after.input + after.cached
        ms += after.ttft
      }
    }
  }
  const all = hour.together(lanes)
  assert.equal(all.rereadTokens, tokens)
  assert.equal(all.rereadMs, ms)
  assert.equal(all.compactions, 7)
  assert.ok(tokens > 100_000)
  assert.ok((all.totals[hour.REREADING] ?? 0) >= ms - 1, "the re-reads' time shows as re-reading")
})

test("↑↓ select a session, and the breakdown beside the ribbons follows", () => {
  const app = open()
  assert.match(lineWith(app, "TOP TOOLS"), /TOP TOOLS/)
  assert.ok(lineWith(app, "╭ omp · Harness").includes("╭ omp · Harness"))
  app.press("down")
  assert.ok(has(app, "▸ omp · Docs"))
  assert.ok(!has(app, "▸ omp · Harness"))
  assert.ok(has(app, "╭ omp · Docs: rewrite the quickstart"), "the breakdown is the docs session's")
  assert.ok(has(app, "still waiting"), "its wait on you since it stopped goes on")
  assert.match(lineWith(app, "· re-read "), /2 · re-read \d+(\.\d)?K tokens/)
  app.press("down")
  assert.ok(has(app, "▸ omp · Docs"), "the last stays selected")
  app.press("up")
  assert.ok(has(app, "▸ omp · Harness"))
  for (const label of [
    "writing",
    "reading prompt",
    "tools",
    "waiting on you",
    "re-reading",
    "other",
  ]) {
    assert.ok(has(app, `│${label} `), `a bar for ${label}`)
  }
  assert.ok(has(app, "LONGEST WAITS ON YOU"))
  assert.match(lineWith(app, "tokens written"), /\d+(\.\d)?K tokens written/)
})

test("clicking a ribbon selects its session", () => {
  const app = open()
  const y = ribbonRow(app, DOCS)
  app.click(150, y)
  assert.ok(has(app, "▸ omp · Docs"))
  app.click(20, ribbonRow(app, HARNESS))
  assert.ok(has(app, "▸ omp · Harness"))
})

test("+ and - zoom through 15m, 1h and 4h, and the wheel does too", () => {
  const app = open()
  app.type("+")
  assert.ok(has(app, "last 15 minutes"))
  assert.ok(has(app, "zoom 15m"))
  assert.ok(has(app, "╵09:50"))
  assert.match(
    lineWith(app, "━ test"),
    /━ test 1m \d+s ━/,
    "the longest tool runs carry their name and time",
  )
  app.type("+")
  assert.ok(has(app, "last 15 minutes"), "15m is the closest")
  app.type("-")
  app.type("-")
  assert.ok(has(app, "last 4 hours"))
  assert.ok(has(app, "╵08:00"))
  app.type("-")
  assert.ok(has(app, "last 4 hours"), "4h is the widest")
  const y = ribbonRow(app, HARNESS)
  app.wheel(100, y, "up")
  assert.ok(has(app, "last hour"))
  app.wheel(100, y, "up")
  assert.ok(has(app, "last 15 minutes"))
  app.wheel(100, y, "down")
  assert.ok(has(app, "last hour"))
})

test("hovering a ribbon says what was happening at that minute, and the key comes back after", () => {
  const app = open()
  const y = ribbonRow(app, DOCS)
  const stop = app.screen()[y]?.indexOf("×") ?? -1
  assert.ok(stop > 0, "the stopped reply is marked")
  hover(app, stop + 10, y)
  const readout = app.screen().find((line) => line.includes(`${DOCS} · waiting on you`)) ?? ""
  assert.match(
    readout,
    /│\d\d:\d\d {2}omp · Docs: rewrite the quickstart · waiting on you \d+m( \d+s)?, since 09:48/,
  )
  assert.ok(!has(app, "▾ your message"), "the readout takes the key's place")
  hover(app, 1, ribbonRow(app, HARNESS))
  assert.ok(has(app, `${HARNESS} · `))
  hover(app, 2, 2)
  assert.ok(has(app, "▾ your message"))
})

test("with no agent at work, one calm sentence says what will appear", () => {
  const saved = [...works]
  works.clear()
  try {
    const app = open()
    assert.ok(
      has(
        app,
        "No agent has worked in this window. When one does, each session gets a ribbon here.",
      ),
    )
    assert.ok(!has(app, "All sessions"))
    const narrow = open(80, 24)
    assert.ok(has(narrow, "No agent has worked in this window."))
    narrow.press("down")
    narrow.type("+")
    assert.ok(has(narrow, "last 15 minutes"))
  } finally {
    for (const [pid, work] of saved) {
      works.set(pid, work)
    }
    time.key = ""
  }
})

test("it reads at every size, with nothing past the edge and no ribbon a wall of █", () => {
  for (const [columns, rows] of [
    [236, 60],
    [160, 45],
    [120, 36],
    [80, 24],
  ]) {
    const app = open(columns, rows)
    const lines = app.screen()
    assert.ok(lines.length <= rows)
    assert.ok(has(app, "All sessions"), `${columns}x${rows} has the sentence`)
    assert.ok(has(app, "omp · Harness"), `${columns}x${rows} has the first session`)
    assert.ok(has(app, "omp · Docs"), `${columns}x${rows} has the second session`)
    assert.ok(
      lines.some((line) => /now│/.test(line)),
      `${columns}x${rows} has the clock`,
    )
    for (const line of lines) {
      assert.ok([...line].length <= columns, `${columns}x${rows}: ${line}`)
      const inside = line.slice(1, -1)
      if (inside.includes("█")) {
        const full = [...inside].filter((char) => char === "█").length
        assert.ok(full / [...inside].length <= 0.8, `${columns}x${rows}: a wall of █`)
      }
    }
    assert.equal(
      has(app, "TOP TOOLS"),
      rows >= 36,
      `${columns}x${rows}: the breakdown when there's room`,
    )
  }
})

test("a Claude Code session's states, sampled as it runs, make a ribbon of their own", () => {
  const at = fixtureClock.at
  claudeSessions.set(77, {
    pid: 77,
    path: "/Users/demo/.claude/projects/-Users-demo-code-site/a.jsonl",
    how: "newest",
    title: "fix the build",
    kind: "assistant",
    kindAt: at - 30_000,
    tool: "Bash",
    toolAt: at - 30_000,
    last: at - 30_000,
    modified: at,
    size: 1,
    mappedAt: at,
    next: "",
  })
  try {
    hour.sampleClaudeHistory(at)
    const session = claudeSessions.get(77)
    if (session) {
      session.tool = ""
      session.kind = "end"
      session.kindAt = at + 20_000
    }
    fixtureClock.at = at + 80_000
    hour.sampleClaudeHistory(at + 80_000)
    const lanes = hour.lanesOf(at + 80_000 - 3600_000, at + 80_000)
    const lane = lanes.find((one) => one.agent === "claude")
    assert.ok(lane)
    assert.equal(lane.name, "claude · fix the build")
    assert.ok((lane.totals[hour.TOOL] ?? 0) >= 30_000, "the tool ran from when it was asked for")
    assert.ok((lane.totals[hour.WAITING] ?? 0) > 0, "then it waited on you")
    assert.equal(lane.tools[0]?.label, "Bash")
    const app = open()
    assert.ok(has(app, "claude · fix the build"))
  } finally {
    claudeSessions.delete(77)
    hour.sampled.delete(77)
    fixtureClock.at = at
    time.key = ""
  }
})

/** A Claude Code session that ended its turn at `ended` and has waited on the person since. */
function waitingClaude(pid: number, title: string, ended: number) {
  claudeSessions.set(pid, {
    pid,
    path: `/Users/demo/.claude/projects/-Users-demo-code-${title}/${pid}.jsonl`,
    how: "newest",
    title,
    kind: "end",
    kindAt: ended - 60_000,
    tool: "",
    toolAt: 0,
    last: ended,
    modified: ended,
    size: 1,
    mappedAt: ended,
    next: "",
  })
}

test("sessions that only waited on you fold into one line, and the work leads", () => {
  const at = fixtureClock.at
  const before = open()
  const share = lineWith(before, "All sessions").match(/writing (\d+)%/)?.[1]
  waitingClaude(81, "tui", at - 3 * 3600_000)
  waitingClaude(82, "docs-site", at - 2 * 3600_000)
  waitingClaude(83, "notes", at - 20 * 60_000)
  try {
    hour.sampleClaudeHistory(at)
    const lanes = hour.lanesOf(at - 3600_000, at)
    const notes = lanes.find((lane) => lane.name === "claude · notes")
    assert.ok(notes)
    assert.equal(notes.waitingSince, at - 20 * 60_000, "it waited only since its last record")
    assert.equal(notes.totals[hour.WAITING], 20 * 60_000)
    assert.deepEqual(
      lanes.map((lane) => hour.activeOf(lane) > 0),
      [true, true, false, false, false],
      "the busiest first, the idle last",
    )
    const app = open()
    assert.ok(
      !app.screen().some((line) => /│[ ▸] claude · /.test(line)),
      "no ribbon for an idle session",
    )
    assert.match(
      lineWith(app, "Claude sessions"),
      /│3 Claude sessions waited on you in the last hour · longest tui 3h 0m/,
    )
    assert.ok(has(app, "▸ omp · Harness"), "the busiest session is selected")
    const all = lineWith(app, "All sessions")
    assert.equal(
      all.match(/writing (\d+)%/)?.[1],
      share,
      "waiting doesn't change the shares of work",
    )
    assert.doesNotMatch(all, /waiting on you \d+%/)
    assert.match(all, /waiting on you: 5 sessions, longest tui 3h 0m/)
    const shares = [...all.matchAll(/ (\d+)%/g)].map((match) => Number(match[1]))
    const sum = shares.reduce((total, value) => total + value, 0)
    assert.ok(sum >= 90 && sum <= 100, `the work's shares add up: ${sum}%`)
    const narrow = open(80, 24)
    assert.ok(has(narrow, "3 Claude sessions waited on you"))
  } finally {
    for (const pid of [81, 82, 83]) {
      claudeSessions.delete(pid)
      hour.sampled.delete(pid)
    }
    time.key = ""
  }
})

test("with only waiting sessions, the page says no work was done and folds them", () => {
  const at = fixtureClock.at
  const saved = [...works]
  works.clear()
  waitingClaude(84, "tui", at - 3 * 3600_000)
  try {
    hour.sampleClaudeHistory(at)
    const app = open()
    assert.ok(has(app, "No agent has worked in this window."))
    assert.ok(has(app, "1 Claude session waited on you all hour · longest tui 3h 0m"))
  } finally {
    claudeSessions.delete(84)
    hour.sampled.delete(84)
    for (const [pid, work] of saved) {
      works.set(pid, work)
    }
    time.key = ""
  }
})
