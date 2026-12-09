import assert from "node:assert/strict"
import { test } from "node:test"

// The sessions band: two or more omp sessions each get a row saying what they're doing, and the
// model they share gets a row with the price of sharing it. Works are built by hand here, so no
// fixture is needed and nothing on the Mac is asked.
const { createTestApp } = await import("../src/index.ts")
const { ompTag } = await import("../../../examples/macpulse/sources/tracing/omp.ts")
const { askedAt, sharingOf, works } =
  await import("../../../examples/macpulse/sources/tracing/turns.ts")
const { drawSessions, sessionCount } = await import("../../../examples/macpulse/ui/sessions.ts")

type Work = Parameters<typeof askedAt>[0]
type Turn = Work["turns"][number]

function turn(end: number, ms: number, output: number, stop = "toolUse") {
  const one: Turn = {
    end,
    ms,
    ttft: 1000,
    output,
    context: 50_000,
    stop,
    input: 1000,
    cached: 49_000,
    reasoning: 0,
    prompt: 0,
    overhead: 0,
    schemas: 0,
    epoch: -1,
  }
  return one
}

function work(pid: number, title: string, project: string, turns: Turn[]) {
  const named = ompTag(title, project)
  const one: Work = {
    pid,
    name: `omp · ${title}`,
    title,
    tag: named.tag,
    rest: named.rest,
    project,
    path: `/sessions/${pid}.jsonl`,
    model: "test-model",
    started: 0,
    turns,
    compactions: [],
    tools: [],
    asks: [],
    compacted: 0,
    size: 0,
    side: [],
    effort: "high",
    models: [],
    retitles: 0,
    version: "",
  }
  return one
}

test("a title's leading code is the session's tag; else its first words, else its project", () => {
  assert.deepEqual(ompTag("CASEY: Execute TASK_CASEY.md", "a/b"), {
    tag: "CASEY",
    rest: "Execute TASK_CASEY.md",
  })
  assert.equal(ompTag("Fix the gateway message pump", "").tag, "Fix the")
  assert.equal(ompTag("", "odte-research/casey-levels-ema").tag, "casey-levels-…")
  assert.equal(ompTag("", "").tag, "omp")
  // A word longer than the tag's room is cut, not left to run on.
  assert.equal(ompTag("x".repeat(500), "").tag.length, 14)
})

test("a session is asking from its tool's result or message after its last reply", () => {
  const one = work(1, "A: a", "p", [turn(10_000, 5000, 100)])
  assert.equal(askedAt(one), 0)
  one.tools.push({ id: "t", name: "bash", start: 10_500, end: 0, error: false })
  assert.equal(askedAt(one), 0, "a tool still running isn't asking")
  one.tools[0] = { id: "t", name: "bash", start: 10_500, end: 12_000, error: false }
  assert.equal(askedAt(one), 12_000)
  one.asks.push(13_000)
  assert.equal(askedAt(one), 13_000)
  one.turns.push(turn(20_000, 5000, 100))
  assert.equal(askedAt(one), 0, "answered since")
})

test("replies that overlap another session's count as shared, the rest as alone", () => {
  // A's first two replies run alone at 100 tok/s; its third overlaps B's, both at 50 tok/s.
  const a = work(1, "A: a", "p", [
    turn(11_000, 11_000, 1000),
    turn(30_000, 11_000, 1000),
    turn(60_000, 21_000, 1000),
  ])
  const b = work(2, "B: b", "p", [turn(65_000, 21_000, 1000), turn(70_000, 4_000, 0)])
  const sharing = sharingOf([a, b], 120_000, 70_000)
  assert.equal(sharing.aloneCount, 2)
  assert.equal(sharing.sharedCount, 2)
  assert.equal(Math.round(sharing.alone), 100)
  assert.equal(Math.round(sharing.shared), 50)
})

test("the band gives each session a row, lined up, and says who waits on you", () => {
  const at = Date.now()
  works.clear()
  const casey = work(101, "CASEY: Execute TASK_CASEY.md scoped task", "odte/casey", [
    turn(at - 30_000, 20_000, 2000),
  ])
  casey.asks.push(at - 10_000)
  const spy = work(102, "SPY: Fix IB gateway message pump", "Trading", [
    turn(at - 300_000, 20_000, 2000, "stop"),
  ])
  // A hostile title: control characters are gone before it gets here, but it can be long.
  const long = work(103, `${"W".repeat(300)} done`, "x/y", [turn(at - 60_000, 20_000, 0, "aborted")])
  works.set(101, casey)
  works.set(102, spy)
  works.set(103, long)
  assert.equal(sessionCount(), 3)
  for (const columns of [200, 60, 12]) {
    const app = createTestApp({
      fps: 30,
      view: (frame) => drawSessions(frame, frame.rect),
      columns,
      rows: 4,
    })
    app.advance(600)
    const lines = app.screen()
    assert.equal(lines.length, 4)
    if (columns === 200) {
      const row = (tag: string) => lines.find((line) => line.includes(` ${tag} `)) ?? ""
      assert.match(row("CASEY"), /asking · 10s/)
      assert.match(row("SPY"), /waiting on you · 5m/)
      assert.match(row("SPY"), /Fix IB gateway message pump · Trading/)
      // What each is doing starts in the same column, whatever its tag.
      assert.equal(row("CASEY").indexOf("asking"), row("SPY").indexOf("waiting"))
      assert.ok(lines.every((line) => line.length <= 200))
    }
  }
  works.clear()
})
