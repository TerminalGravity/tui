import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The replies on the work page, end to end: one selection shared by the context chart, the
// lanes and the table, moved with the keys and the mouse, the timeline moving back to it, and
// its details. The studio-omp fixture's omp session has ten replies over nine minutes and a
// compaction between them.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/studio-omp")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { now } = await import("../../../examples/macpulse/core/clock.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { pick } = await import("../../../examples/macpulse/sources/models/model.ts")
const { turnOf, works } = await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)

/** The work page as it opens, `columns` by `rows`, with the models focused and nothing picked. */
function open(columns = 236, rows = 60) {
  ui.view = "work"
  ui.focus = "models"
  ui.help = false
  ui.confirm = null
  ui.timeline.span = 2
  ui.timeline.cursor = -1
  ui.timeline.at = 0
  ui.timeline.open = false
  ui.timeline.scroll = 0
  pick.manual = false
  const app = createTestApp({ fps: 30, view, keys, columns, rows })
  app.advance(100)
  return app
}

type App = ReturnType<typeof open>

function has(app: App, text: string) {
  return app.screen().some((line) => line.includes(text))
}

/** The table's row for the reply that ended at `time`. */
const ROW = (time: string) => `${time}    20.0s    2.0s`

/** Whether the table's row starting with `text` is drawn highlighted. */
function highlighted(app: App, text: string) {
  const at = app.find(text)
  assert.ok(at, `${text} is on screen`)
  return app.cell(at.x, at.y).bg !== "default"
}

/** The one table row drawn highlighted, by its time. */
function selectedRow(app: App) {
  const lines = app.screen()
  for (let y = 0; y < lines.length; y++) {
    const match = lines[y]?.match(/│(\d\d:\d\d:\d\d)  /)
    if (match && app.cell(1, y).bg !== "default") {
      return match[1]
    }
  }
  return ""
}

/** The axis under the lanes: "10m ago … now", or clock times once moved back. */
function axis(app: App) {
  const lines = app.screen()
  const lanes = ui.rects.timeline
  return lines[lanes.y + lanes.rows - 2] ?? ""
}

test("↑↓, home and end move one selection, and the table, the lane and the readout follow it", () => {
  const app = open()
  app.press("tab")
  assert.equal(ui.focus, "timeline")
  assert.equal(selectedRow(app), "", "nothing is selected until a key moves")
  app.press("down")
  assert.equal(selectedRow(app), "09:59:28", "the newest first")
  assert.ok(has(app, "09:59:28  omp · Harness: make the broker reconnect · took 20.0s"))
  app.press("down")
  app.press("j")
  assert.equal(selectedRow(app), "09:57:44")
  assert.ok(!highlighted(app, ROW("09:59:28")))
  app.press("up")
  assert.equal(selectedRow(app), "09:58:36")
  app.press("left")
  assert.equal(selectedRow(app), "09:57:44", "← is older too")
  app.press("end")
  assert.equal(selectedRow(app), "09:51:40", "end is the oldest")
  app.press("home")
  assert.equal(selectedRow(app), "09:59:28", "home the newest")
  app.press("up")
  assert.equal(selectedRow(app), "09:59:28", "and stays there")
  // The selected reply is drawn in teal on its lane, and marked in the chart above it.
  const rect = ui.rects.timeline
  let lane = 0
  let marked = 0
  for (let x = rect.x; x < rect.x + rect.columns; x++) {
    lane += app.cell(x, rect.y + rect.rows - 3).fg === "#0ac7b4" ? 1 : 0
    for (let y = rect.y + 1; y < rect.y + rect.rows - 3; y++) {
      const cell = app.cell(x, y)
      marked += cell.text === "│" && cell.fg === "#0ac7b4" ? 1 : 0
    }
  }
  assert.ok(lane >= 5, `the reply in teal on its lane: ${lane} cells`)
  assert.equal(marked, rect.rows - 4, "a teal line through the whole chart")
})

test("the table scrolls to keep the selection in sight, saying how many are hidden", () => {
  const app = open(120, 30)
  app.press("tab")
  app.press("down")
  assert.ok(
    app.screen().some((line) => /↓ \d+ older/.test(line)),
    "the older rows are counted",
  )
  assert.ok(!app.screen().some((line) => line.includes("newer")))
  app.press("end")
  assert.equal(selectedRow(app), "09:51:40", "the oldest scrolled into sight")
  const newer = app.screen().find((line) => /↑ \d+ newer/.test(line)) ?? ""
  assert.ok(newer.includes("time         took"), "on the header line")
  assert.ok(!has(app, ROW("09:59:28")), "the newest scrolled out")
  app.press("home")
  assert.ok(has(app, ROW("09:59:28")))
  assert.ok(!app.screen().some((line) => line.includes("newer")))
})

test("a click on a table row selects it, and a second opens its details", () => {
  const app = open()
  const row = app.find(ROW("09:56:52"))
  assert.ok(row)
  app.click(row.x + 2, row.y)
  assert.equal(ui.focus, "timeline", "the click takes the focus")
  assert.equal(selectedRow(app), "09:56:52")
  assert.ok(!has(app, "reply · 09:56:52"), "selected, not yet open")
  app.click(row.x + 2, row.y)
  assert.ok(has(app, "reply · 09:56:52"), "the second click opens it")
  assert.ok(has(app, "time         took"), "beside the table on a wide panel")
  assert.ok(has(app, "tokens    500 new · 31.0K cached (98% hit) · 1.5K out"))
  assert.ok(has(app, "prompt    system + tools: 12.4K of every prompt (6.5K tool schemas)"))
  assert.ok(has(app, "context   ▰▰▰▰▰▱▱▱▱▱ 33.0K of 64K · 50%"))
  assert.ok(has(app, "stretch   after 2 compactions · 2nd reply since the last"))
  assert.ok(has(app, "then      ran bash for 14s · ok"))
  assert.ok(has(app, "gap       18s the agent's own, between its tools and the next call"))
  // Another row shows its own details in the open pane.
  const other = app.find(ROW("09:57:44"))
  assert.ok(other)
  app.click(other.x + 2, other.y)
  assert.ok(has(app, "reply · 09:57:44"))
  assert.ok(has(app, "390 reasoning"))
})

test("a click on a lane selects the reply under it", () => {
  const app = open()
  const rect = ui.rects.timeline
  const lane = rect.y + rect.rows - 3
  // The middle of the reply that ended at 09:56:52, ten seconds before its end.
  const span = 10 * 60 * 1000
  const end = Date.parse("2026-04-20T09:56:52.000Z")
  const x = rect.x + Math.floor(((end - 10_000 - (now() - span)) / span) * rect.columns)
  app.click(x, lane)
  assert.equal(ui.focus, "timeline")
  assert.equal(selectedRow(app), "09:56:52")
  app.click(x, lane)
  assert.ok(has(app, "reply · 09:56:52"), "and again opens it")
})

test("enter opens the details, esc closes them, then lets go, then goes back to the models", () => {
  const app = open()
  app.press("tab")
  app.press("down")
  app.press("enter")
  assert.ok(has(app, "reply · 09:59:28"))
  assert.ok(has(app, "⏎ close"))
  app.press("escape")
  assert.ok(!has(app, "reply · 09:59:28"), "closed")
  assert.equal(selectedRow(app), "09:59:28", "still selected")
  app.press("escape")
  assert.equal(selectedRow(app), "", "let go")
  assert.ok(has(app, "←→ pick a reply · ⏎ details"))
  app.press("escape")
  assert.equal(ui.focus, "models")
})

test("on a narrower panel the details take the table's place", () => {
  const app = open(120, 36)
  app.press("tab")
  app.press("down")
  app.press("enter")
  assert.ok(has(app, "reply · 09:59:28"))
  assert.ok(!has(app, "time         took"))
  assert.ok(has(app, "timing    ▒▒"))
  assert.ok(has(app, "tokens    500 new · 53.5K cached (99% hit) · 1.5K out · 240 reasoning"))
})

test("selecting a reply older than the span moves the timeline back to it, with clock times", () => {
  const app = open()
  app.type("+")
  app.type("+")
  assert.ok(has(app, "replies · last 2m"))
  app.press("tab")
  app.press("end")
  assert.equal(selectedRow(app), "09:51:40")
  assert.ok(has(app, "replies · 2m to 09:52"))
  const moved = axis(app)
  for (const time of ["09:50", "09:51", "09:52"]) {
    assert.ok(moved.includes(time), `${time} on the axis: ${moved}`)
  }
  assert.ok(!moved.includes("now"))
  assert.ok(moved.includes("▲"), "the selected reply is marked on the axis")
  app.press("escape")
  assert.ok(has(app, "replies · last 2m"), "letting go comes back to now")
  assert.ok(axis(app).includes("now"))
  assert.ok(axis(app).includes("2m ago"))
})

test("a compaction can be selected and opened: before, after, what it freed, its stretch", () => {
  const app = open()
  app.press("tab")
  for (let step = 0; step < 6; step++) {
    app.press("down")
  }
  assert.equal(selectedRow(app), "09:55:25")
  assert.ok(has(app, "09:55:25  omp · Harness: make the broker reconnect · ✂ compacted 57.5K"))
  app.press("enter")
  assert.ok(has(app, "✂ compaction · 09:55:25"))
  assert.ok(has(app, "squeezed  57.5K → 24.0K · freed 33.5K (58%)"))
  assert.ok(has(app, "before    ▰▰▰▰▰▰▰▰▰▱ 57.5K of 64K"))
  assert.ok(has(app, "after     ▰▰▰▰▱▱▱▱▱▱ 24.0K of 64K"))
  assert.ok(has(app, "stretch   lasted 15m · 5 replies since the session began"))
})

test("the wheel over the table moves the selection; over the timeline it zooms", () => {
  const app = open()
  const row = app.find(ROW("09:58:36"))
  assert.ok(row)
  app.wheel(row.x, row.y, "down")
  assert.equal(ui.focus, "timeline")
  assert.equal(selectedRow(app), "09:59:28")
  app.wheel(row.x, row.y, "down")
  assert.equal(selectedRow(app), "09:58:36")
  app.wheel(row.x, row.y, "up")
  assert.equal(selectedRow(app), "09:59:28")
  const rect = ui.rects.timeline
  app.wheel(rect.x + 10, rect.y + 2, "up")
  assert.ok(has(app, "replies · 5m") || has(app, "replies · last 5m"))
})

test("the context is a light area: a coloured edge over a dim texture; the live reply pulses green", () => {
  const app = open()
  const rect = ui.rects.timeline
  const fills = new Set(["#34284d", "#4d350b", "#4d1d1f"])
  const edges = new Set(["#af87ff", "#ffb224", "#ff6166"])
  let fill = 0
  let edge = 0
  for (let y = rect.y + 1; y < rect.y + rect.rows - 3; y++) {
    for (let x = rect.x; x < rect.x + rect.columns; x++) {
      const cell = app.cell(x, y)
      fill += cell.text === "▒" && fills.has(String(cell.fg)) ? 1 : 0
      edge += edges.has(String(cell.fg)) ? 1 : 0
    }
  }
  assert.ok(fill > 0, `a dim texture (${fill}) under the edge (${edge})`)
  assert.ok(edge > 0)
  // The reply being written now runs to the lane's end.
  const live = app.cell(rect.x + rect.columns - 1, rect.y + rect.rows - 3)
  const fg = String(live.fg)
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(fg.slice(at, at + 2), 16))
  assert.ok(green > red && green > blue, `green, not white: ${live.fg}`)
})

/** A reply of the made-up second session, ending at `end`. */
const madeUp = (end: string, context: number) => ({
  end: Date.parse(end),
  ms: 6000,
  ttft: 1000,
  output: 300,
  context,
  stop: "toolUse",
  input: 200,
  cached: context - 500,
  reasoning: 0,
  prompt: context - 300,
  overhead: 9000,
  schemas: 4000,
  epoch: 0,
})

test("two sessions on one model get a lane each, and each reply is one row, even traced twice", () => {
  const first = [...works.values()][0]
  assert.ok(first)
  works.set(9001, {
    ...first,
    pid: 9001,
    name: "omp · second session",
    title: "second session",
    tag: "second session",
    rest: "second session",
    path: "/Users/demo/.omp/agent/sessions/-code-other/2026-04-20T09-57-00-000Z_02.jsonl",
    started: Date.parse("2026-04-20T09:57:00.000Z"),
    turns: [madeUp("2026-04-20T09:58:10.000Z", 9000), madeUp("2026-04-20T09:59:50.000Z", 11000)],
    compactions: [],
    tools: [],
    asks: [],
  })
  // The first session again, under another process that was traced to the same file.
  works.set(9002, { ...first, pid: 9002 })
  try {
    const app = open()
    const lines = app.screen()
    // Each lane is named by its session's tag.
    const lane = (name: string) => lines.filter((line) => line.startsWith(`│${name}`)).length
    assert.equal(lane(`${first.tag} `), 1, "the first session's lane once")
    assert.equal(lane("second session "), 1, "the second's once")
    const rows = (time: string) =>
      lines.filter((line) => line.startsWith(`│${time}  ${first.tag}`) || line.startsWith(`│${time}  second`)).length
    assert.equal(rows("09:59:28"), 1, "the first session's reply is one row")
    assert.equal(rows("09:55:25"), 1, "and its compaction")
    assert.equal(rows("09:59:50"), 1, "the second session's reply too")
    // The selection walks both sessions' rows, newest first.
    app.press("tab")
    app.press("down")
    assert.equal(selectedRow(app), "09:59:50")
    app.press("down")
    assert.equal(selectedRow(app), "09:59:28")
  } finally {
    works.delete(9001)
    works.delete(9002)
  }
})

// A reply's numbers come from the metadata after its conversation. The same keys written in the
// conversation, escaped in a message or nested in a tool's arguments, are never read.
test("a reply's tokens, cache and prompt overhead come from its metadata, never its conversation", () => {
  const fake = {
    promptTokens: 1,
    nonMessageTokens: 2,
    toolSchemaTokens: 3,
    compactionEpoch: 4,
  }
  const content = [
    {
      type: "thinking",
      thinking: `"reasoningTokens":9,"contextSnapshot":${JSON.stringify(fake)}`,
    },
    { type: "toolCall", arguments: { reasoningTokens: 8, contextSnapshot: fake } },
  ]
  const reply = JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content,
      api: "openai-completions",
      provider: "omlx",
      model: "Qwen4-35B",
      usage: {
        input: 879,
        output: 751,
        cacheRead: 49152,
        cacheWrite: 0,
        totalTokens: 50782,
        reasoningTokens: 317,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      duration: 12364.9,
      ttft: 799.3,
      completedAt: 1796842335894,
      contextSnapshot: {
        promptTokens: 50031,
        nonMessageTokens: 12384,
        toolSchemaTokens: 6464,
        compactionEpoch: 15,
      },
    },
  })
  const turn = turnOf(reply)
  assert.ok(turn)
  assert.equal(turn.input, 879)
  assert.equal(turn.cached, 49152)
  assert.equal(turn.reasoning, 317)
  assert.equal(turn.prompt, 50031)
  assert.equal(turn.overhead, 12384)
  assert.equal(turn.schemas, 6464)
  assert.equal(turn.epoch, 15)
  assert.equal(turn.context, 879 + 49152 + 751)

  // Without them in the metadata, they're unknown, whatever the conversation says.
  const bare = JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content,
      provider: "omlx",
      model: "Qwen4-35B",
      usage: { input: 10, output: 20, cacheRead: 30 },
      stopReason: "toolUse",
      duration: 1000,
      ttft: 100,
      completedAt: 5000,
    },
  })
  const plain = turnOf(bare)
  assert.ok(plain)
  assert.deepEqual(
    [plain.reasoning, plain.prompt, plain.overhead, plain.schemas, plain.epoch],
    [0, 0, 0, 0, -1],
  )
  // A snapshot cut off by the end of the line reads as none.
  const cut = turnOf(reply.slice(0, reply.lastIndexOf('"nonMessageTokens"')))
  assert.deepEqual([cut?.prompt, cut?.overhead, cut?.epoch], [0, 0, -1])
  // A hostile line: the snapshot's key in a huge reply with no metadata is no reply.
  assert.equal(
    turnOf(
      `{"type":"message","message":{"role":"assistant","content":"${'\\"contextSnapshot\\":{'.repeat(50_000)}"}}`,
    ),
    undefined,
  )
})
