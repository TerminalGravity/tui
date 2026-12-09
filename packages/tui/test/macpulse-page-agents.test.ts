import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// macpulse's agents page against a made-up Mac: six Claude Code sessions whose transcripts carry
// usage, an omp session running a tool, a Codex session, and the quotas omp last saw. Every line
// in the fixture is synthetic, in the shapes the agents write.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-agents")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { AMBER, RED, TEAL } = await import("../../../examples/macpulse/core/theme.ts")
const usage = await import("../../../examples/macpulse/sources/tracing/claude-usage.ts")
const { claudeSessions } = await import("../../../examples/macpulse/sources/tracing/claude.ts")
const { ompNames } = await import("../../../examples/macpulse/sources/tracing/omp.ts")
const quota = await import("../../../examples/macpulse/sources/tracing/quota.ts")
const { agentSessions } = await import("../../../examples/macpulse/sources/tracing/sessions.ts")
const { works } = await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { agentsPage, agentsView } = await import("../../../examples/macpulse/ui/page-agents.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

const PROJECTS = "/Users/sky/.claude/projects"
const WIDGETS = `${PROJECTS}/-Users-sky-code-widgets/11111111-0000-4000-8000-000000000000.jsonl`
const BILLING = `${PROJECTS}/-Users-sky-code-billing-api/33333333-0000-4000-8000-000000000000.jsonl`

register(agentsPage)
start()
await advance(6500)

function make(columns: number, rows: number) {
  agentsView.filter = "all"
  agentsView.open = false
  agentsView.selected = ""
  agentsView.scroll = 0
  agentsView.dirty = true
  const app = createTestApp({ view, keys, columns, rows })
  app.press("5")
  return app
}

async function open(columns = 120, rows = 36) {
  const app = make(columns, rows)
  // The quotas are read in the background once the page draws.
  await new Promise((resolve) => setTimeout(resolve, 0))
  app.frame.redraw()
  return app
}

function noText(lines: string[]) {
  const screen = lines.join("\n")
  assert.doesNotMatch(screen, /made-up|private/, "no conversation text reaches the screen")
}

test("Claude sessions' usage is summed once a message, with the newest model", () => {
  const widgets = usage.claudeUsage.get(WIDGETS)
  assert.ok(widgets)
  assert.deepEqual(
    [widgets.input, widgets.created, widgets.cached, widgets.output, widgets.messages],
    [27, 43700, 978000, 54220, 3],
    "the transcript scanned whole, and its tail's message counted once",
  )
  assert.equal(widgets.model, "claude-opus-4-5-20251101")
  assert.deepEqual(
    widgets.tools.map((tool) => tool.name),
    ["Bash"],
  )
  const billing = usage.claudeUsage.get(BILLING)
  assert.deepEqual(
    [billing?.input, billing?.created, billing?.cached, billing?.output],
    [23, 30400, 1710000, 64950],
  )
  assert.equal(Math.round(usage.cachedShare(billing ?? widgets) * 100), 98)
})

function record(id: string, content: string, numbers: number[]) {
  return `{"parentUuid":"b","isSidechain":false,"message":{"model":"claude-sonnet-4-5","id":"${id}","type":"message","role":"assistant","content":[${content}],"stop_reason":"tool_use","stop_sequence":null,"usage":{"input_tokens":${numbers[0]},"cache_creation_input_tokens":${numbers[1]},"cache_read_input_tokens":${numbers[2]},"output_tokens":${numbers[3]},"service_tier":"standard"}},"requestId":"q","type":"assistant","uuid":"u-${id}","timestamp":"2026-06-11T13:00:00.000Z","sessionId":"s"}`
}

test("only a record's own usage counts: not quoted text, a tool's input or a repeat", () => {
  const quoted = '{"type":"text","text":"\\"usage\\":{\\"input_tokens\\":999999"}'
  const tool =
    '{"type":"tool_use","id":"toolu_1","name":"Write","input":{"usage":{"input_tokens":777777,"cache_creation_input_tokens":1,"cache_read_input_tokens":1,"output_tokens":1}}}'
  const user =
    '{"parentUuid":null,"isSidechain":false,"promptId":"p","type":"user","message":{"role":"user","content":"\\"message\\":{\\"model\\":\\"x\\",\\"id\\":\\"y\\""},"uuid":"u","timestamp":"2026-06-11T13:00:00.000Z"}'
  const lines = [
    record("msg_a", quoted, [1, 2, 3, 4]),
    record("msg_a", tool, [1, 2, 3, 4]),
    user,
    record("msg_b", tool, [10, 20, 30, 40]),
  ]
  const path = "/tmp/synthetic.jsonl"
  const counted = usage.readUsage(path, lines.join("\n"))
  assert.deepEqual(counted, { fresh: 2, known: 1 })
  const one = usage.claudeUsage.get(path)
  assert.deepEqual(
    [one?.input, one?.created, one?.cached, one?.output, one?.messages],
    [11, 22, 33, 44, 2],
  )
  assert.deepEqual(
    one?.tools.map((use) => use.name),
    ["Write"],
    "a tool asked for in two records is listed once",
  )
  usage.readScan(
    path,
    `"message":{"model":"claude-opus-4-5","id":"msg_a"\n"usage":{"input_tokens":1,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4\n"message":{"model":"claude-opus-4-5","id":"msg_c"\n"usage":{"input_tokens":5,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":5`,
  )
  assert.equal(one?.messages, 3, "a whole-file scan adds only what the tail didn't")
  assert.equal(one?.output, 49)
  usage.pruneUsage(new Set([WIDGETS, BILLING]))
  assert.equal(usage.claudeUsage.has(path), false)
})

test("the quotas query asks for no account, and its rows are read with care", () => {
  assert.doesNotMatch(quota.QUOTA_SQL, /email|account/)
  assert.match(quota.QUOTA_SQL, /^select provider, replace\(label, /)
  assert.match(quota.QUOTA_SQL, /group by provider, limit_id/)
  const list = quota.parseQuotas(
    [
      "anthropic|Claude 5 Hour|5 Hour|0.62|ok|1781190720000",
      "anthropic|Claude 7 Day (Fable)|7 Day|-1||0",
      "too|few|columns",
      "bad provider!|x|y|0.5|ok|1",
      "openai-codex|7 days‮\u0007|7 days|1.4|limited|1781204400000",
    ].join("\n"),
  )
  assert.equal(list.length, 3)
  assert.deepEqual(list[1], {
    provider: "anthropic",
    label: "Claude 7 Day (Fable)",
    window: "7 Day",
    used: -1,
    status: "",
    resets: 0,
  })
  assert.equal(list[2]?.label, "7 days")
  assert.equal(list[2]?.used, 1)
  const fable = list[1]
  assert.ok(fable)
  assert.equal(quota.quotaName(fable), "7 Day (Fable)")
})

test("cards put who's waiting on you first, the longest first, then work, then idle", async () => {
  const app = await open()
  const order = agentsView.cards.map((card) => `${card.agent} ${card.project} · ${card.doing}`)
  assert.deepEqual(order, [
    "claude code/docs-site · waiting on you 25m",
    "claude code/widgets · waiting on you 14m",
    "claude billing-api · fix-refunds · waiting on you 8m",
    "claude code/widgets · working · Bash 18s",
    "omp code/harness · working · bash 35s",
    "codex code/scratch · working",
    "claude code/billing-api · thinking 8s",
    "claude notes · idle",
  ])
  const widgets = agentsView.cards[3]
  assert.equal(widgets?.model, "opus 4.5")
  const omp = agentsView.cards[4]
  assert.equal(omp?.title, "Harness: retry flaky uploads")
  assert.equal(omp?.model, "Mock-30B-A3B-4bit")
  assert.equal(omp?.compactions, 3)
  const screen = app.screen()
  noText(screen)
  const text = screen.join("\n")
  assert.match(text, /SESSIONS {2}8 sessions · 3 waiting on you · 4 at work/)
  assert.match(text, /in 1\.0M · cached 96% · out 54\.2K/)
  assert.match(text, /Mock-30B-A3B-4bit +ctx 14\.4K · 3× compacted/)
  assert.match(text, /in 67\.8K · cached 95% · out 6\.2K/)
  const waiting = app.find("waiting on you 25m")
  assert.equal(app.cell(waiting?.x ?? 0, waiting?.y ?? 0).fg, AMBER)
  const model = app.find("opus 4.5")
  assert.equal(app.cell(model?.x ?? 0, model?.y ?? 0).fg, "#ff87d7")
})

test("the quotas strip says how much is used, amber from 80% and red from 95%", async () => {
  const app = await open(236, 60)
  assert.equal(quota.quotas.list.length, 4, "read once the page drew")
  const line = app.screen().find((one) => one.includes("anthropic ·")) ?? ""
  assert.match(line, /anthropic · 5 Hour ▰▰▰▰▱▱ 62% · resets in 1h 11m {4}7 Day ▰▰▰▰▰▱ 83%/)
  assert.match(line, /openai-codex · 7 days ▰▰▰▰▰▰ 97% · resets in 4h 59m/)
  const at = (value: string) => {
    const cell = app.find(value)
    return app.cell(cell?.x ?? 0, cell?.y ?? 0).fg
  }
  assert.equal(at("62%"), TEAL)
  assert.equal(at("83%"), AMBER)
  assert.equal(at("97%"), RED)
})

test("arrows move through the grid, Enter opens a card's details and Esc closes them", async () => {
  const app = await open(120, 36)
  assert.equal(agentsView.columns, 2)
  const first = agentsView.cards[0]?.id
  assert.equal(agentsView.selected, first)
  app.press("right")
  assert.equal(agentsView.selected, agentsView.cards[1]?.id)
  app.press("down")
  assert.equal(agentsView.selected, agentsView.cards[3]?.id)
  app.press("down")
  app.press("down")
  assert.equal(agentsView.selected, agentsView.cards[7]?.id, "past the fold, it scrolls")
  assert.ok(app.find("claude · notes"))
  assert.ok(app.find("↑ 2 above"))
  app.press("home")
  app.press("right")
  app.press("right")
  app.press("right")
  app.press("enter")
  let text = app.screen().join("\n")
  assert.match(text, /▸ claude · code\/widgets/)
  assert.match(text, /model +opus 4\.5/)
  assert.match(text, /prompt +1\.0M tokens, 96% from the cache/)
  assert.match(text, /LAST TOOLS/)
  assert.match(text, /Bash +13:59:48 {2}18s ago/)
  noText(app.screen())
  app.press("escape")
  assert.equal(agentsView.open, false)
  app.press("right")
  app.press("enter")
  text = app.screen().join("\n")
  assert.match(text, /▸ omp · code\/harness/)
  assert.match(text, /LAST REPLIES/)
  assert.match(text, /tok\/s +[▁-█]{4} 78 at most/)
  assert.match(text, /13:52:00 +1\.8K out +78 tok\/s {2}ctx 12\.0K/)
  assert.match(text, /replies +4 read · 3 compactions/)
  app.press("escape")
})

test("a click selects a card, a second opens it, and the wheel scrolls", async () => {
  const app = await open(120, 36)
  const card = app.find("Refund rounding")
  assert.ok(card)
  app.click(card.x, card.y)
  assert.equal(agentsView.selected, agentsView.cards[2]?.id)
  assert.equal(agentsView.open, false)
  app.click(card.x, card.y)
  assert.equal(agentsView.open, true)
  assert.match(app.screen().join("\n"), /▸ claude · billing-api · fix-refunds/)
  app.click(0, 0)
  assert.equal(agentsView.open, false, "a click outside the details closes them")
  app.wheel(card.x, card.y, "down")
  assert.equal(agentsView.scroll, 1)
  assert.ok(app.find("↑ 2 above"))
})

test("f shows every session, those waiting on you, or those at work", async () => {
  const app = await open(160, 45)
  app.press("f")
  assert.equal(agentsView.filter, "waiting")
  assert.deepEqual(
    agentsView.shown.map((card) => card.state),
    ["waiting", "waiting", "waiting"],
  )
  app.press("f")
  assert.deepEqual(
    agentsView.shown.map((card) => card.state),
    ["working", "working", "working", "thinking"],
  )
  assert.equal(agentsView.selected, agentsView.shown[0]?.id)
  assert.ok(app.find("show working"))
  app.press("f")
  assert.equal(agentsView.shown.length, 8)
})

test("the page reads at every size, from 236 by 60 to 80 by 24", async () => {
  await open()
  const sizes = [
    [236, 60, 4],
    [160, 45, 3],
    [120, 36, 2],
    [80, 24, 2],
  ]
  for (const [columns = 0, rows = 0, across] of sizes) {
    const app = make(columns, rows)
    const screen = app.screen()
    assert.equal(agentsView.columns, across, `${columns}x${rows}`)
    assert.ok(screen.length <= rows)
    assert.ok(screen.every((line) => line.length <= columns))
    assert.ok(app.find("Docs search index"), `${columns}x${rows} shows the first card`)
    assert.ok(app.find("anthropic · 5 Hour"), `${columns}x${rows} shows the quotas`)
    noText(screen)
  }
})

test("with no sessions, the page says so calmly", async () => {
  claudeSessions.clear()
  ompNames.clear()
  works.clear()
  agentSessions.clear()
  const app = await open(120, 36)
  assert.ok(app.find("No agent sessions right now."))
  app.press("enter")
  assert.equal(agentsView.open, false)
  app.press("f")
  assert.ok(app.find("Nobody is waiting on you."))
})
