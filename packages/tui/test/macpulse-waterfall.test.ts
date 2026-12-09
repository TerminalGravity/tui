import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The work page's trace, end to end: tool runs and the person's messages read from omp's session
// file without its content, drawn as spans on a lane with the time between them; the table's
// tool and gap columns; where the agent compacts; and a reply being written now, which goes
// silent when the model stays busy with its GPU quiet. The studio-omp fixture's session runs a
// tool after each of its nine tool-using replies, one of them failing, and has two messages.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/studio-omp")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { pick } = await import("../../../examples/macpulse/sources/models/model.ts")
const { afterOf, messageOf, toolStartOf, triggerOf, works } =
  await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)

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

function work() {
  const found = [...works.values()][0]
  assert.ok(found, "the fixture's omp session is read")
  return found
}

const TEAL = "#0ac7b4"
const AMBER = "#ffb224"

/** omp's record of a tool's result, its content looking like the record's own end. */
const result = (extra: Record<string, unknown>) =>
  JSON.stringify({
    type: "message",
    id: "143c96b3",
    parentId: "0c131baa",
    timestamp: "2026-12-09T17:16:45.377Z",
    runtime: { version: "19.4.9" },
    message: {
      role: "toolResult",
      toolCallId: "call_ab|fc_01",
      toolName: "bash",
      content: [{ type: "text", text: '"isError":true,"timestamp":1}}' }],
      details: { isError: true, timestamp: 2 },
      isError: false,
      timestamp: 1796836605377,
      ...extra,
    },
  })

test("a tool run's id, name and times come from the record's head and end, never its content", () => {
  const begun = JSON.stringify({
    type: "custom",
    customType: "tool_execution_start",
    data: {
      toolCallId: "call_ab|fc_01",
      toolName: "bash",
      startedAt: "2026-12-09T17:16:31.372Z",
      args: { command: 'echo "toolName":"fake","startedAt":"2020-01-01T00:00:00Z"' },
      intent: "private",
    },
    id: "0e08abad",
    parentId: "79ed36b5",
    timestamp: "2026-12-09T17:16:31.372Z",
    runtime: { version: "19.4.9" },
  })
  assert.deepEqual(toolStartOf(begun), {
    id: "call_ab|fc_01",
    name: "bash",
    start: Date.parse("2026-12-09T17:16:31.372Z"),
    end: 0,
    error: false,
  })
  // Arguments that look like a start, in a line that isn't one, are nothing.
  assert.equal(toolStartOf(`{"type":"custom","customType":"other","data":${begun}}`), undefined)

  assert.deepEqual(messageOf(result({})), {
    role: "toolResult",
    id: "call_ab|fc_01",
    name: "bash",
    at: 1796836605377,
    error: false,
  })
  // omp marks a result it pruned after its time: still read.
  assert.equal(messageOf(result({ prunedAt: 1796836700000 }))?.at, 1796836605377)
  // Cut short, its end is gone: no time, so no result.
  const cut = result({})
  assert.equal(messageOf(cut.slice(0, cut.lastIndexOf('"isError"')))?.at, 0)

  // A person's message: its role and time, never what was said.
  const ask = JSON.stringify({
    type: "message",
    id: "a4450c89",
    parentId: "566fff67",
    timestamp: "2026-12-09T17:16:27.417Z",
    message: {
      role: "user",
      content: '"role":"assistant","attribution":"user","timestamp":5}}',
      attribution: "user",
      timestamp: 1796836587353,
    },
  })
  assert.deepEqual(messageOf(ask), {
    role: "user",
    id: "",
    name: "",
    at: 1796836587353,
    error: false,
  })
  // A hostile line: a huge message with no head and no end.
  assert.equal(messageOf(`{"type":"message","x":"${'\\"message\\":{'.repeat(50_000)}"}`), undefined)
})

test("the fixture's tool runs pair with their results, and each reply knows what came after it", () => {
  const session = work()
  assert.equal(session.tools.length, 10)
  assert.ok(
    session.tools.every((run) => run.end > run.start),
    "every run came back",
  )
  assert.deepEqual(
    session.tools.map((run) => run.name),
    ["bash", "read", "read", "bash", "edit", "bash", "read", "bash", "edit", "bash"],
  )
  assert.equal(session.asks.length, 2)
  const turn = (end: string) => session.turns.find((one) => one.end === Date.parse(end))
  const failed = turn("2026-04-20T09:53:24.000Z")
  assert.ok(failed)
  const after = afterOf(session, failed)
  assert.equal(after.tools.length, 1)
  assert.equal(after.toolMs, 22_000)
  assert.equal(after.error, true)
  // The next reply began 32s after this one ended: 22s of tool, 10s neither.
  assert.equal(after.gap, 10_000)
  // Two reads at once count their time once.
  const reads = turn("2026-04-20T09:52:32.000Z")
  assert.ok(reads)
  assert.equal(afterOf(session, reads).toolMs, 300)
  // The last reply has no next one, so its gap isn't known, unless the model is working now.
  const last = session.turns[session.turns.length - 1]
  assert.ok(last)
  assert.equal(afterOf(session, last).gap, -1)
  assert.equal(afterOf(session, last, last.end + 30_000).gap, 30_000)
})

test("the table says which tool ran next and for how long, and the gap after it", () => {
  const app = open()
  const line = (time: string) => app.screen().find((one) => one.includes(`│${time} `)) ?? ""
  assert.match(line("09:53:24"), /36\.5K +bash 22s ✗ +10s/)
  assert.match(line("09:52:32"), /29\.0K +read ×2 0\.3s +32s/)
  assert.match(line("09:58:36"), /48\.0K +bash 26s +6s/)
  assert.match(line("09:59:28"), /55\.5K +done +30s/, "waiting on you until the request now")
  assert.ok(has(app, "all 10 replies read"), "the table says what it holds")
  assert.ok(has(app, "10 replies in the last 10m"), "and the trace's summary says its span")
  // At this width the columns go on: the prompt's tokens and where the time went.
  assert.ok(has(app, "new  cached"))
  assert.ok(has(app, "where the time went"))
})

test("each lane is a trace: reading, writing, tools labelled, waiting, and the person's messages", () => {
  const app = open()
  const rect = ui.rects.timeline
  const lane = app.screen()[rect.y + rect.rows - 3] ?? ""
  for (const label of ["bash 14s", "read 0.3s", "bash 22s", "edit 2s", "bash 26s"]) {
    assert.ok(lane.includes(label), `${label} on the lane: ${lane}`)
  }
  assert.ok(lane.includes("░"), "the time that was neither the model nor a tool")
  assert.equal([...lane].filter((char) => char === "▾").length, 2, "both messages are marked")
  const at = app.find("bash 14s")
  assert.ok(at)
  assert.equal(app.cell(at.x, at.y).fg, TEAL)
  // The failed run is red.
  const failed = app.find("bash 22s")
  assert.ok(failed)
  assert.equal(app.cell(failed.x, failed.y).fg, "#ff6166")
  // No row of the trace is mostly solid blocks.
  for (let y = rect.y + 1; y < rect.y + rect.rows - 2; y++) {
    const row = Array.from((app.screen()[y] ?? "").slice(rect.x, rect.x + rect.columns))
    const solid = row.filter((char) => char === "█").length
    assert.ok(solid <= row.length * 0.8, `row ${y - rect.y} is ${solid} of ${row.length} █`)
  }
})

test("a reply's details say which tools ran, for how long, whether they failed, and the gap", () => {
  const app = open()
  app.press("tab")
  for (let step = 0; step < 9; step++) {
    app.press("down")
  }
  app.press("enter")
  assert.ok(has(app, "reply · 09:53:24"))
  assert.ok(has(app, "then      ran bash for 22s · bash failed"))
  assert.ok(has(app, "gap       10s the agent's own"))
  // The newest: done, and then 30s waiting on the person, who wrote just before the request now.
  app.press("home")
  assert.ok(has(app, "then      done: the agent's turn ended"))
  assert.ok(has(app, "gap       30s waiting on you · you wrote at 09:59:58"))
})

test("at 160 columns the details sit beside the table and no value is cut", () => {
  const app = open(160, 45)
  app.press("tab")
  app.press("down")
  app.press("down")
  app.press("enter")
  assert.ok(has(app, "time         took"), "the table stays")
  for (const line of app.screen()) {
    assert.ok(!line.includes("…│"), `nothing cut: ${line}`)
  }
  assert.ok(has(app, "tokens    500 new · 46.0K cached (99% hit) · 1.5K out"))
  assert.ok(has(app, "omp · Harness: make the broker reconnect  →  Demo-35B-A3B-oQ8e-mtp"))
})

test("where the agent compacts: the band measures against it, and the chart draws it", () => {
  const session = work()
  const kept = session.compactions
  assert.equal(triggerOf(session), 0, "one compaction read isn't enough to tell")
  session.compactions = [
    { at: Date.parse("2026-04-20T09:50:30.000Z"), before: 52_000, after: 20_000 },
    ...kept,
  ]
  try {
    assert.equal(triggerOf(session), 54_750)
    const app = open()
    const band = app.screen()[2] ?? ""
    assert.ok(
      band.includes(
        "ctx ▰▰▰▰▰▰▰▰▰▰ 55.5K of ~54.8K before compaction · 12.4K fixed (system+tools) · model allows 64K",
      ),
      band,
    )
    const rect = ui.rects.timeline
    const chart = app
      .screen()
      .slice(rect.y + 1, rect.y + 3)
      .join("\n")
    assert.ok(chart.includes("┄"), "a dashed line where it compacts")
    assert.ok(chart.includes("compacts at ~54.8K"))
  } finally {
    session.compactions = kept
  }
  // Unknown, the band falls back to the model's window.
  const app = open()
  assert.ok((app.screen()[2] ?? "").includes("ctx ▰▰▰▰▰▰▰▰▱▱ 55.5K of 64K window · 12.4K fixed"))
})

test("the model card says the window it was loaded with, and drops filler", () => {
  const app = open()
  assert.ok(has(app, "window 64K (model max 1M)"))
  assert.ok(!has(app, "arch qwen4_moe"))
  assert.ok(!has(app, "installed ·"))
})

test("at 120 by 36 and at 80 columns the page stays whole", () => {
  for (const [columns, rows] of [
    [120, 36],
    [80, 30],
  ] as const) {
    const app = open(columns, rows)
    const lines = app.screen()
    for (const line of lines) {
      assert.ok(line.length <= columns, `nothing runs past ${columns}: ${line}`)
    }
    assert.ok(has(app, "replies · last 10m"))
    assert.ok(has(app, "▶ now"), "the reply being written")
    assert.ok(has(app, "time         took   first    out  tok/s     ctx  then"))
  }
})

// Last: it moves the clock on.
test("a reply being written is pinned on top and grows; silent past 45s with the GPU quiet", async () => {
  const app = open()
  const row = () => app.screen().find((line) => line.includes("▶ now")) ?? ""
  assert.match(row(), /▶ now +8\.\ds .*writing…/)
  assert.ok((app.screen()[1] ?? "").includes("generating · 8s"))
  await advance(10_000)
  app.advance(100)
  assert.match(row(), /▶ now +18\.\ds/, "took grows")
  assert.ok(!row().includes("silent"))
  // The fixture's model stays busy with its GPU at 0%: past 45s, that's silence.
  await advance(40_000)
  app.advance(100)
  assert.match(row(), /silent 5\ds/)
  const silent = app.find("silent")
  assert.ok(silent)
  assert.equal(app.cell(silent.x, silent.y).fg, AMBER)
  const band = app.screen()[1] ?? ""
  assert.match(band, /stalled\? silent 5\ds/)
  const stalled = app.find("stalled?")
  assert.ok(stalled)
  assert.equal(app.cell(stalled.x, stalled.y).fg, AMBER)
})
