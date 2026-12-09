import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The time page, on 4: each agent session's window as one row, its ribbon beside its name, the
// GPU, your messages and the sessions working under them on the same clock, the summary, what
// stands out, zooming to 8h and today, Enter to where a session lives, and the sidebar of what
// omp records. The page-time fixture has two omp sessions on one model: one at work for the
// whole hour with five compactions, one that began at 09:24, compacted twice and was stopped at
// 09:48; and a day of the GPU's minutes. Claude Code's history is read from synthetic
// transcripts with the same grep the page runs.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-time")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { fixtureClock, now } = await import("../../../examples/macpulse/core/clock.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { pick } = await import("../../../examples/macpulse/sources/models/model.ts")
const minutesModule = await import("../../../examples/macpulse/sources/system/minutes.ts")
const { claudeSessions } = await import("../../../examples/macpulse/sources/tracing/claude.ts")
const detail = await import("../../../examples/macpulse/sources/tracing/detail.ts")
const hour = await import("../../../examples/macpulse/sources/tracing/hour.ts")
const transcript = await import("../../../examples/macpulse/sources/tracing/transcript.ts")
const turns = await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { agentsView } = await import("../../../examples/macpulse/ui/page-agents.ts")
const { time, timePage } = await import("../../../examples/macpulse/ui/page-time.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")
const { works, beginOf } = turns

start()
await advance(6500)
register(timePage)

/** The time page as it opens, the hour's window, nothing picked or hovered. */
function open(columns = 236, rows = 60) {
  ui.help = false
  ui.confirm = null
  ui.view = "work"
  time.window = 1
  time.selected = ""
  time.scroll = 0
  time.detailScroll = 0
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

/** A session's row: its name, what it's doing, and its ribbon, all on one line. */
function rowOf(app: App, name: string) {
  const at = app.find(`│▸ ${name}`) ?? app.find(`│  ${name}`)
  assert.ok(at, `${name}'s row is on screen`)
  return at.y
}

const HARNESS = "omp · Harness"
const DOCS = "omp · Docs"

/** Greps a synthetic file with the page's own pattern, as the page does. */
function grep(pattern: string, lines: string[], flags = "-onE") {
  const dir = mkdtempSync(join(tmpdir(), "page-time-"))
  const file = join(dir, "t.jsonl")
  writeFileSync(file, `${lines.join("\n")}\n`)
  try {
    return execFileSync("grep", [flags, pattern, file]).toString()
  } catch {
    return ""
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("4 opens the page: the summary, one row a session, the lanes under them and the clock", () => {
  const app = open()
  assert.equal(ui.view, "time")
  assert.ok(has(app, "Where the hour went · last hour"))
  assert.match(
    lineWith(app, "All sessions"),
    /writing \d+% · .*re-reading after compaction \d+% \(\d+(\.\d)?K tokens\)/,
  )
  const harness = lineWith(app, `▸ ${HARNESS}`)
  assert.match(
    harness,
    /waiting +[█━░▓▒ ]*█/,
    "its name, what it's doing and its ribbon on one row",
  )
  assert.match(lineWith(app, `  ${DOCS}`), /stopped .*×/)
  for (const name of ["GPU", "you", "agents"]) {
    assert.match(lineWith(app, `│  ${name} `), new RegExp(`│  ${name} `))
  }
  assert.match(lineWith(app, "╵09:30"), /now│/)
  assert.match(
    lineWith(app, "compactions made the model read"),
    /7 compactions made the model read 162K tokens again/,
  )
  assert.ok(has(app, "re-reading after compaction   × stopped"), "the key")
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
  // The summary's shares are of the agents' working time and add up to 100.
  const app = open()
  const shares = [...lineWith(app, "All sessions").matchAll(/ (\d+)%/g)].map((m) => Number(m[1]))
  const sum = shares.reduce((total, value) => total + value, 0)
  assert.ok(sum >= 98 && sum <= 100, `${sum}%`)
})

test("the summary is never cut: it wraps at its parts at 160 and 236", () => {
  for (const [columns, rows] of [
    [236, 60],
    [160, 45],
  ]) {
    const app = open(columns, rows)
    const lines = app.screen()
    const top = lines.findIndex((line) => line.includes("All sessions"))
    const block = lines
      .slice(top, top + 3)
      .map((line) => line.slice(line.indexOf("│") + 1, line.indexOf("│", 1)))
      .join(" ")
    assert.match(block, /waiting on you: 2 sessions/, `${columns}`)
    assert.match(block, /longest Docs: rewrite the… · 11m 27s/, `${columns}: the time is whole`)
    for (const line of lines.slice(top, top + 3)) {
      assert.doesNotMatch(line, /…│/, `${columns}: ${line}`)
    }
  }
})

test("↑↓ pick a session, and the details beside the ribbons follow", () => {
  const app = open()
  assert.ok(has(app, "╭ omp · Harness"))
  app.press("down")
  assert.ok(has(app, `▸ ${DOCS}`))
  assert.ok(has(app, "╭ omp · Docs: rewrite the quickstart"))
  assert.ok(has(app, "still waiting"))
  app.press("down")
  assert.ok(has(app, `▸ ${DOCS}`), "the last stays picked")
  app.press("up")
  assert.ok(has(app, `▸ ${HARNESS}`))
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
})

test("clicking a name or a ribbon picks its session", () => {
  const app = open()
  app.click(150, rowOf(app, DOCS))
  assert.ok(has(app, `▸ ${DOCS}`))
  app.click(5, rowOf(app, HARNESS))
  assert.ok(has(app, `▸ ${HARNESS}`))
})

test("+ and - zoom through 15m, 1h, 4h, 8h and today, the clock's marks widening, and the wheel too", () => {
  const app = open()
  app.type("+")
  assert.ok(has(app, "last 15 minutes"))
  assert.ok(has(app, "zoom 15m"))
  assert.ok(has(app, "╵09:50"))
  assert.match(
    lineWith(app, "━ test"),
    /━ test \d+s ━/,
    "the longest tool runs carry their name and time",
  )
  app.type("+")
  assert.ok(has(app, "last 15 minutes"), "15m is the closest")
  app.type("-")
  app.type("-")
  assert.ok(has(app, "last 4 hours"))
  assert.ok(has(app, "╵08:00"))
  app.type("-")
  assert.ok(has(app, "last 8 hours"))
  const eight = lineWith(app, "╵04:00")
  assert.ok(eight, "8h is marked in hours")
  assert.doesNotMatch(eight, /╵\d\d:(15|30|45)/)
  app.type("-")
  assert.ok(has(app, "Where today went · today"))
  assert.ok(has(app, "zoom today"))
  assert.match(lineWith(app, "now│"), /╵0\d:00/, "today runs from midnight")
  app.type("-")
  assert.ok(has(app, "Where today went"), "today is the widest")
  const y = rowOf(app, HARNESS)
  app.wheel(100, y, "up")
  assert.ok(has(app, "last 8 hours"))
  app.wheel(100, y, "down")
  assert.ok(has(app, "today"))
})

test("hovering a ribbon says what was happening then; a lane under them says its own", () => {
  const app = open()
  const y = rowOf(app, DOCS)
  const stop = app.screen()[y]?.indexOf("×") ?? -1
  assert.ok(stop > 0, "the stopped reply is marked")
  hover(app, stop + 10, y)
  assert.match(
    lineWith(app, `${DOCS}: rewrite the quickstart · waiting on you`),
    /│\d\d:\d\d {2}omp · Docs: rewrite the quickstart · waiting on you \d+m( \d+s)?, since 09:48/,
  )
  assert.ok(!has(app, "× stopped"), "the readout takes the key's place")
  const gpu = rowOf(app, "GPU")
  hover(app, stop, gpu)
  assert.ok(app.screen().some((line) => /│\d\d:\d\d {2}GPU \d+% busy/.test(line)))
  hover(app, stop, rowOf(app, "you"))
  assert.ok(has(app, "from you"))
  hover(app, 2, 2)
  assert.ok(has(app, "× stopped"))
})

test("the lanes under the sessions sit on the sessions' clock", () => {
  const app = open()
  const lines = app.screen()
  const gpu = rowOf(app, "GPU")
  const you = rowOf(app, "you")
  const agents = rowOf(app, "agents")
  const ribbon = time.ribbon.x
  // Each of your messages is a ▾ (or a count) in its column; every column with one is one of yours.
  for (let column = 0; column < time.columns; column++) {
    const cell = lines[you]?.[ribbon + column] ?? " "
    assert.equal(cell !== " ", (time.you[column] ?? 0) > 0, `column ${column}`)
  }
  const asks = [...works.values()].reduce(
    (sum, work) => sum + work.asks.filter((ask) => ask >= time.from).length,
    0,
  )
  assert.equal(
    time.you.reduce((sum, value) => sum + value, 0),
    asks,
  )
  // A column is busy where a session's ribbon shows the model at it.
  for (let column = 0; column < time.columns; column++) {
    const busy = time.cells.filter((cells) => [1, 2, 5].includes(cells[column] ?? 0)).length
    assert.equal(time.busy[column], busy)
    assert.equal((lines[agents]?.[ribbon + column] ?? " ") !== " ", busy > 0)
  }
  assert.ok(
    time.gpu.some((value) => value > 50),
    "the saved minutes show",
  )
  assert.match(lines[gpu] ?? "", /avg \d+%/)
  assert.ok(lines.some((line) => line.slice(ribbon).startsWith(" ") || line.includes("now│")))
})

test("what stands out is said in plain words, and only what's true", () => {
  const app = open()
  assert.match(
    lineWith(app, "Your agents waited on you"),
    /Your agents waited on you \d+m \d+s in total; the longest wait was Docs: rewrite the…, 11m 27s from 09:48\./,
  )
  assert.match(
    lineWith(app, "No model was working"),
    /No model was working \d+% of the hour while sessions waited on you\./,
  )
  assert.match(
    lineWith(app, "Busiest 5 minutes"),
    /Busiest 5 minutes: \d\d:\d\d–\d\d:\d\d, 2 sessions working at once\./,
  )
  assert.match(
    lineWith(app, "compactions re-read"),
    /7 compactions re-read 162K tokens; at its trigger \(~\d+(\.\d)?K\) .* compacts about every/,
  )
  assert.match(lineWith(app, " ran "), /read ran \d+ times for \d+s; test held its session/)
  // One session, without a wait, alone with the model: nothing about waits or two at once.
  const saved = [...works]
  works.clear()
  claudeSessions.set(91, claudeSession(91, "solo", fixtureClock.at - 60_000))
  try {
    hour.sampleClaudeHistory(fixtureClock.at)
    const sampled = hour.sampled.get(91)
    if (sampled) {
      sampled.spans = [
        { from: fixtureClock.at - 20 * 60_000, to: fixtureClock.at, kind: hour.WRITING, label: "" },
      ]
    }
    time.key = ""
    const solo = open()
    assert.ok(has(solo, "claude · solo"))
    assert.ok(!has(solo, "waited on you"))
    assert.ok(!has(solo, "Busiest 5 minutes"))
    assert.ok(!has(solo, "compactions re-read"))
  } finally {
    claudeSessions.delete(91)
    hour.sampled.delete(91)
    for (const [pid, work] of saved) {
      works.set(pid, work)
    }
    time.key = ""
  }
})

test("Enter goes to where the session lives: omp's replies on 1, Claude's card on 5", () => {
  const app = open()
  pick.manual = false
  app.press("enter")
  assert.equal(ui.view, "work")
  assert.equal(ui.focus, "timeline")
  assert.ok(pick.manual)
  assert.ok(pick.id)
  claudeSessions.set(92, claudeSession(92, "fix the build", fixtureClock.at - 60_000))
  try {
    hour.sampleClaudeHistory(fixtureClock.at)
    const sampled = hour.sampled.get(92)
    if (sampled) {
      sampled.spans = [
        {
          from: fixtureClock.at - 50 * 60_000,
          to: fixtureClock.at,
          kind: hour.TOOL,
          label: "Bash",
        },
      ]
    }
    const again = open()
    for (let step = 0; step < 4 && !has(again, "▸ claude · fix the build"); step++) {
      again.press("down")
    }
    assert.ok(has(again, "▸ claude · fix the build"))
    again.press("enter")
    assert.equal(ui.view, "agents")
    assert.equal(agentsView.selected, "claude:92")
  } finally {
    claudeSessions.delete(92)
    hour.sampled.delete(92)
    time.key = ""
    ui.view = "work"
    ui.focus = "models"
  }
})

test("many sessions take a row each, scroll with ↑↓ to keep the pick in sight, and say how many more", () => {
  const at = fixtureClock.at
  const pids = Array.from({ length: 30 }, (_, index) => 200 + index)
  for (const pid of pids) {
    claudeSessions.set(pid, claudeSession(pid, `job ${pid}`, at - 60_000))
  }
  try {
    hour.sampleClaudeHistory(at)
    for (const [index, pid] of pids.entries()) {
      const one = hour.sampled.get(pid)
      if (one) {
        one.spans = [{ from: at - (index + 2) * 60_000, to: at, kind: hour.WRITING, label: "" }]
      }
    }
    const app = open(120, 36)
    const rows = app.screen().filter((line) => /│[▸ ] (claude|omp) · /.test(line))
    assert.ok(rows.length >= 5, "a row a session")
    assert.match(lineWith(app, "more"), /↓ \d+ more/)
    for (let step = 0; step < 31; step++) {
      app.press("down")
    }
    const picked = app.screen().find((line) => /│▸ /.test(line))
    assert.ok(picked, "the pick stays in sight")
    assert.match(lineWith(app, "↑"), /↑ \d+/)
    const narrow = open(80, 24)
    assert.ok(narrow.screen().every((line) => [...line].length <= 80))
  } finally {
    for (const pid of pids) {
      claudeSessions.delete(pid)
      hour.sampled.delete(pid)
    }
    time.key = ""
  }
})

test("the sidebar fills with what omp records, and scrolls when it's long", async () => {
  open(236, 60)
  // omp's own measure of the model is asked for when the sidebar first draws.
  await new Promise((resolve) => setImmediate(resolve))
  const app = open(236, 60)
  const screen = () => app.screen().join("\n")
  assert.match(screen(), /│SPEED +│/)
  assert.match(screen(), /│median +\d+ tok\/s│/)
  assert.match(screen(), /│first token +\d+(\.\d)?s median, \d+(\.\d)?s worst│/)
  assert.match(screen(), /│usual for Demo +50 tok\/s│/, "omp's own measure, from its database")
  assert.match(screen(), /│\d+ tok\/s under 40K → \d+ at 40–70K/)
  assert.match(screen(), /│fixed every prompt +12\.4K \(6\.5K tool schemas\)│/)
  assert.match(screen(), /│compacts every +~\d+m│/)
  assert.match(screen(), /│in +\d\.\dM · \d+% cached│/)
  assert.match(screen(), /│out +\d+(\.\d)?K · \d+% thinking│/)
  assert.match(screen(), /│you answered \d+ times/)
  assert.match(screen(), /│test 1 of 10 failed/)
  assert.match(screen(), /│went on to a tool +\d+│/)
  assert.match(screen(), /│2 background calls +\(composer-prediction, title\)│/)
  const before = screen()
  app.press("pagedown")
  const after = screen()
  assert.notEqual(after, before, "PgDn scrolls the details")
  assert.match(after, /│effort +high│/)
  assert.match(after, /│retitled +2×│/)
  assert.match(after, /│omp +19\.4\.9│/)
  app.press("pageup")
  assert.match(screen(), /│SPEED +│/)
})

test("each sidebar line says only what's so", () => {
  const work = [...works.values()].find((one) => one.name.includes("Harness"))
  assert.ok(work)
  const to = now()
  const from = to - 3600_000
  // Speed against context: only from six replies across two sizes.
  const few = { ...work, turns: work.turns.slice(-5) }
  assert.deepEqual(detail.contextSpeedOf(few, from, to), [])
  assert.equal(detail.contextSpeedOf(work, from, to).length, 1)
  // You: a wait of a moment isn't an answer.
  const asks = [1000, 60_000]
  assert.deepEqual(detail.youOf([{ from: 0, to: 1000, kind: 4, label: "" }], asks), [])
  const you = detail.youOf(
    [
      { from: 0, to: 1000, kind: 4, label: "" },
      { from: 0, to: 60_000, kind: 4, label: "" },
    ],
    asks,
  )
  assert.equal(you[0]?.left, "you answered 1 time")
  // Tools: failures, the longest, and those that ran beside another.
  const tools = {
    ...work,
    tools: [
      { id: "a", name: "bash", start: from + 1000, end: from + 5000, error: true },
      { id: "b", name: "bash", start: from + 2000, end: from + 3000, error: false },
      { id: "c", name: "read", start: from + 9000, end: from + 9500, error: false },
    ],
  }
  const rows = detail.toolsOf(tools, from, to, () => "09:00").map((row) => row.left)
  assert.ok(rows.includes("bash 1 of 2 failed"))
  assert.ok(rows.includes("1 ran in parallel"))
  assert.equal(rows.filter((row) => row.endsWith("at 09:00")).length, 3)
  // Endings, by how each reply stopped.
  const endings = detail.endingsOf(work, from, to).map((row) => `${row.left} ${row.right}`)
  assert.ok(endings.some((row) => /^went on to a tool \d+$/.test(row)))
  assert.ok(!endings.some((row) => row.startsWith("you stopped")), "Harness was never stopped")
  // Omp's measure of a model, summed over its providers.
  detail.readBaseline("omlx/M-1|100|1000|1|500\nother/m-1|100|1000|1|500\nbroken")
  assert.equal(detail.baseline.rates.get("m-1")?.rate, 100)
  assert.equal(detail.baseline.rates.get("m-1")?.ttft, 500)
})

test("omp's own records are read by their heads, never what they say", () => {
  const lines = [
    '{"type":"model_change","id":"1","parentId":null,"timestamp":"2026-04-20T09:00:00.000Z","runtime":{"version":"19.4.9"},"model":"omlx/A","resolvedModelIsFallback":false}',
    '{"type":"model_change","id":"2","parentId":"1","timestamp":"2026-04-20T09:10:00.000Z","runtime":{"version":"19.5.0"},"model":"omlx/B"}',
    '{"type":"thinking_level_change","id":"3","parentId":"2","timestamp":"2026-04-20T09:00:00.000Z","runtime":{"version":"19.5.0"},"thinkingLevel":"medium","configured":null}',
    '{"type":"title_change","id":"4","parentId":"3","timestamp":"2026-04-20T09:00:00.000Z","runtime":{"version":"19.5.0"},"title":"secret \\"purpose\\":\\"evil\\"","source":"auto"}',
    '{"type":"model_usage","id":"5","parentId":"4","timestamp":"2026-04-20T09:20:00.000Z","runtime":{"version":"19.5.0"},"purpose":"title","api":"x","provider":"omlx","model":"B","usage":{"input":600,"output":10,"cacheRead":0,"cacheWrite":0,"totalTokens":610,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"stop","duration":500.5,"ttft":100,"completion":{"prompt":"{\\"type\\":\\"model_usage\\",\\"purpose\\":\\"evil\\"","reply":"\\"duration\\":99999"}}',
    '{"type":"message","id":"6","parentId":"5","timestamp":"2026-04-20T09:30:00.000Z","message":{"role":"user","content":"{\\"type\\":\\"model_change\\",\\"model\\":\\"evil\\"}"}}',
  ]
  const work = { ...[...works.values()][0]! }
  turns.readSession(work, grep(turns.SESSION_HEADS, lines, "-oE"))
  assert.deepEqual(work.models, ["omlx/A", "omlx/B"])
  assert.equal(work.effort, "medium")
  assert.equal(work.retitles, 1)
  assert.equal(work.version, "19.5.0")
  assert.equal(work.side.length, 1)
  assert.deepEqual(
    {
      purpose: work.side[0]?.purpose,
      input: work.side[0]?.input,
      output: work.side[0]?.output,
      ms: work.side[0]?.ms,
    },
    { purpose: "title", input: 600, output: 10, ms: 500.5 },
  )
})

/** A Claude Code record's head and stamp, in the order Claude Code writes its keys. */
function record(fields: Record<string, unknown>) {
  return JSON.stringify(fields)
}

const T = (minute: number, second = 0) =>
  `2026-04-20T09:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`

test("a Claude Code session's history comes from its transcript's heads, hostile content and all", () => {
  const hostile =
    '{"parentUuid":null,"isSidechain":false,"type":"user","message":{ "type":"assistant","uuid":"ffff","timestamp":"2026-04-20T11:11:11.000Z" {"type":"tool_use","id":"toolu_evil","name":"Evil"'
  const lines = [
    record({
      parentUuid: null,
      isSidechain: false,
      promptId: "p",
      type: "user",
      message: { role: "user", content: hostile },
      uuid: "0001",
      timestamp: T(10),
      permissionMode: "x",
      origin: { kind: "human" },
      promptSource: "typed",
    }),
    record({
      parentUuid: "0001",
      isSidechain: false,
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: {
              command: hostile,
              fake: { type: "assistant", uuid: "eeee", timestamp: "2026-04-20T12:00:00.000Z" },
            },
          },
        ],
        stop_reason: "tool_use",
      },
      requestId: "r",
      type: "assistant",
      uuid: "0002",
      timestamp: T(11),
    }),
    record({
      parentUuid: "0002",
      isSidechain: false,
      promptId: "p",
      type: "user",
      message: {
        role: "user",
        content: [{ tool_use_id: "toolu_1", type: "tool_result", content: hostile }],
      },
      uuid: "0003",
      timestamp: T(13),
      toolUseResult: {
        uuid: "dddd",
        timestamp: "2026-04-20T12:30:00.000Z",
        tool_use_id: "toolu_2",
        stdout: hostile,
      },
    }),
    record({
      parentUuid: "0003",
      isSidechain: true,
      message: { role: "assistant", content: [], stop_reason: "end_turn" },
      type: "assistant",
      uuid: "0004",
      timestamp: T(13, 30),
    }),
    record({
      parentUuid: "0003",
      isSidechain: false,
      message: {
        role: "assistant",
        content: [{ type: "text", text: hostile }],
        stop_reason: "end_turn",
      },
      type: "assistant",
      uuid: "0005",
      timestamp: T(14),
    }),
    record({
      parentUuid: "0005",
      isSidechain: false,
      type: "system",
      subtype: "turn_duration",
      durationMs: 240000,
      messageCount: 4,
      timestamp: T(14, 1),
      uuid: "0006",
    }),
    record({
      parentUuid: "0006",
      isSidechain: false,
      promptId: "q",
      type: "user",
      message: { role: "user", content: "a task said" },
      uuid: "0007",
      timestamp: T(20),
      promptSource: "system",
    }),
    record({
      parentUuid: "0007",
      isSidechain: false,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
      },
      type: "assistant",
      uuid: "0008",
      timestamp: T(21),
    }),
    record({
      parentUuid: "0008",
      isSidechain: false,
      promptId: "s",
      type: "user",
      message: { role: "user", content: "again" },
      uuid: "0009",
      timestamp: T(30),
      promptSource: "typed",
    }),
  ]
  const output = grep(transcript.HEADS, lines)
  assert.ok(!output.includes("evil") && !output.includes("Evil"), "nothing said is in what's read")
  const heads = transcript.headsOf(output)
  assert.deepEqual(
    heads.map((head) => head.kind),
    ["user", "model", "user", "model", "end", "user", "model", "user"],
    "the subagent's record is left out",
  )
  assert.equal(heads[1]?.at, Date.parse(T(11)), "a model's own time is its last stamp")
  assert.equal(heads[2]?.at, Date.parse(T(13)), "a person's is the first after their message")
  assert.deepEqual(heads[2]?.results, ["toolu_1"])
  const at = Date.parse(T(31))
  const read = transcript.transcriptOf(output, at)
  assert.deepEqual(read.asks, [Date.parse(T(10)), Date.parse(T(30))], "only what was typed")
  const kinds = read.spans.map(
    (one) =>
      `${one.kind}:${one.label}:${(one.from - Date.parse(T(0))) / 60_000}-${(one.to - Date.parse(T(0))) / 60_000}`,
  )
  assert.ok(kinds.includes("2:model:10-11"), "the model from the message to its reply")
  assert.ok(kinds.includes("3:Bash:11-13"), "the tool from its call to its result")
  assert.ok(kinds.includes("2:model:13-14"))
  assert.ok(kinds.includes("4::14-20"), "waiting on you from the end of the turn")
  assert.ok(
    kinds.some((one) => one.startsWith("4::21-")),
    "and again, still",
  )
  // A background job's timeline gives the waits where it was blocked, and its stops.
  const job = transcript.withJob(read, [
    { at: Date.parse(T(10)), state: "working", detail: "" },
    { at: Date.parse(T(14)), state: "blocked", detail: "" },
    { at: Date.parse(T(16)), state: "done", detail: "" },
    { at: Date.parse(T(25)), state: "stopped", detail: "" },
  ])
  const waits = job.spans.filter((one) => one.kind === hour.WAITING)
  assert.deepEqual(
    waits.map((one) => [
      (one.from - Date.parse(T(0))) / 60_000,
      (one.to - Date.parse(T(0))) / 60_000,
    ]),
    [[14, 16]],
  )
  assert.deepEqual(job.stops, [Date.parse(T(25))])
  assert.ok(
    job.spans.some((one) => one.label === "Bash"),
    "the transcript's detail stays",
  )
})

test("the GPU's minutes are kept a day and read back", () => {
  const saved = { ...minutesModule.minutes, gpu: [...minutesModule.minutes.gpu] }
  try {
    const at = Date.parse("2026-04-20T10:00:00Z")
    const first = Math.floor(at / 60_000) - 3
    assert.equal(minutesModule.restoreMinutes(`macpulse-minutes 1 ${first}\ngpu 10 x 30\n`, at), 3)
    assert.deepEqual(minutesModule.minutes.gpu, [10, -1, 30])
    assert.equal(minutesModule.gpuBetween(first * 60_000, (first + 3) * 60_000), 20)
    assert.match(minutesModule.minutesText(), /^macpulse-minutes 1 \d+\ngpu 10 -1 30\n$/)
    assert.equal(minutesModule.restoreMinutes("nonsense", at), 0)
  } finally {
    Object.assign(minutesModule.minutes, saved)
  }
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
    assert.ok(has(app, "All sessions"), `${columns}x${rows} has the summary`)
    assert.ok(has(app, "omp · Harne"), `${columns}x${rows} has the first session`)
    assert.ok(has(app, "omp · Docs"), `${columns}x${rows} has the second session`)
    assert.ok(
      lines.some((line) => /now│/.test(line)),
      `${columns}x${rows} has the clock`,
    )
    for (const line of lines) {
      assert.ok([...line].length <= columns, `${columns}x${rows}: ${line}`)
      const inside = line.slice(1, -1)
      if (inside.includes("█") && /[░━▓▒]/.test(inside)) {
        const full = [...inside].filter((char) => char === "█").length
        assert.ok(full / [...inside].length <= 0.8, `${columns}x${rows}: a wall of █`)
      }
    }
  }
})

/** A Claude Code session that ended its turn at `ended` and has waited on the person since. */
// A session at rest after a turn waits on you only when its last reply asked you something.
function claudeSession(pid: number, title: string, ended: number, asks = true) {
  return {
    pid,
    path: `/Users/demo/.claude/projects/-Users-demo-code-${title.replace(/\W/g, "-")}/${pid}.jsonl`,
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
    cwd: "",
    headless: false,
    asks,
    owner: "",
  }
}

test("a Claude Code session's states, sampled as it runs, make a ribbon until its transcript is read", () => {
  const at = fixtureClock.at
  claudeSessions.set(77, {
    ...claudeSession(77, "fix the build", at - 30_000),
    kind: "assistant",
    tool: "Bash",
    toolAt: at - 30_000,
  })
  try {
    hour.sampleClaudeHistory(at)
    const session = claudeSessions.get(77)
    if (session) {
      session.tool = ""
      session.kind = "end"
      session.kindAt = at + 20_000
      session.last = at + 20_000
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
    // Once read, the transcript wins.
    transcript.transcripts.set(claudeSessions.get(77)?.path ?? "", {
      size: 1,
      readAt: at,
      reading: false,
      spans: [{ from: at - 40 * 60_000, to: at - 30 * 60_000, kind: hour.WRITING, label: "model" }],
      asks: [at - 40 * 60_000],
      job: "nightly build",
      stops: [],
    })
    const read = hour
      .lanesOf(at + 80_000 - 3600_000, at + 80_000)
      .find((one) => one.agent === "claude")
    assert.equal(read?.name, "claude · nightly build", "a background job's name")
    assert.equal(read?.totals[hour.WRITING], 10 * 60_000)
    assert.deepEqual(read?.asks, [at - 40 * 60_000])
  } finally {
    transcript.transcripts.delete(claudeSessions.get(77)?.path ?? "")
    claudeSessions.delete(77)
    hour.sampled.delete(77)
    fixtureClock.at = at
    time.key = ""
  }
})

test("sessions that only waited on you fold into one line, and the work leads", () => {
  const at = fixtureClock.at
  claudeSessions.set(81, claudeSession(81, "tui", at - 3 * 3600_000))
  claudeSessions.set(82, claudeSession(82, "docs-site", at - 2 * 3600_000))
  claudeSessions.set(83, claudeSession(83, "notes", at - 20 * 60_000))
  try {
    hour.sampleClaudeHistory(at)
    const lanes = hour.lanesOf(at - 3600_000, at)
    const notes = lanes.find((lane) => lane.name === "claude · notes")
    assert.ok(notes)
    assert.equal(notes.waitingSince, at - 20 * 60_000, "it waited only since its last record")
    const app = open()
    assert.ok(
      !app.screen().some((line) => /│[ ▸] claude · /.test(line)),
      "no row for an idle session",
    )
    assert.match(
      lineWith(app, "Claude sessions"),
      /│ {2}3 Claude sessions waited on you in the last hour · longest tui 3h 0m/,
    )
    assert.ok(has(app, `▸ ${HARNESS}`), "the busiest session is picked")
    assert.match(
      lineWith(app, "All sessions") + lineWith(app, "longest tui"),
      /waiting on you: 5 sessions .*longest tui · 3h 0m/,
    )
  } finally {
    for (const pid of [81, 82, 83]) {
      claudeSessions.delete(pid)
      hour.sampled.delete(pid)
    }
    time.key = ""
  }
})

test("a session at rest that isn't blocked on you is idle, not a wait on you", () => {
  const at = fixtureClock.at
  claudeSessions.set(81, claudeSession(81, "tui", at - 3 * 3600_000))
  // Finished: its transcript ends on a turn's end, read back as a wait, but its reply asked nothing.
  const done = claudeSession(84, "finished", at - 20 * 60_000, false)
  claudeSessions.set(84, done)
  transcript.transcripts.set(done.path, {
    size: 1,
    readAt: at,
    reading: false,
    spans: [{ from: at - 20 * 60_000, to: at + 4 * 3600_000, kind: hour.WAITING, label: "" }],
    asks: [],
    job: "",
    stops: [],
  })
  try {
    hour.sampleClaudeHistory(at)
    const finished = hour
      .lanesOf(at - 3600_000, at)
      .find((lane) => lane.name === "claude · finished")
    assert.ok(finished)
    assert.equal(finished.waitingSince, 0, "it isn't waiting on you")
    const app = open()
    assert.match(
      lineWith(app, "1 Claude session"),
      /│ {2}1 Claude session waited on you all hour · longest tui 3h 0m · 1 idle/,
    )
  } finally {
    transcript.transcripts.delete(done.path)
    for (const pid of [81, 84]) {
      claudeSessions.delete(pid)
      hour.sampled.delete(pid)
    }
    time.key = ""
  }
})
