import assert from "node:assert/strict"
import { test } from "node:test"

// The sessions band: two or more omp sessions each get a row saying what they're doing, and the
// model they share gets a row with the price of sharing it. Works are built by hand here, so no
// fixture is needed and nothing on the Mac is asked.
const { createTestApp } = await import("../src/index.ts")
const { ompTag } = await import("../../../examples/macpulse/sources/tracing/omp.ts")
const { askedAt, coldAfterCompaction, phaseOf, readRate, sharingOf, shortstat, works } =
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
    cwd: "",
    changes: { files: -1, added: 0, removed: 0, at: 0 },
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
  // The emoji or symbol omp may put first doesn't hide the code, or stay in the title.
  assert.deepEqual(ompTag("🕵️ CASEY: Execute the flag task", ""), {
    tag: "CASEY",
    rest: "Execute the flag task",
  })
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

test("a session works while it owes or awaits a reply, and waits once its reply finished", () => {
  const one = work(1, "A: a", "p", [])
  assert.equal(phaseOf(one), "", "no reply yet")
  one.turns.push(turn(10_000, 5000, 100))
  assert.equal(phaseOf(one), "working", "a tool comes next")
  one.tools.push({ id: "t", name: "bash", start: 10_500, end: 11_000, error: false })
  assert.equal(phaseOf(one), "working", "the model owes it a reply")
  one.turns.push(turn(20_000, 5000, 100, "stop"))
  assert.equal(phaseOf(one), "waiting")
  one.turns.push(turn(30_000, 0, 0, "aborted"))
  assert.equal(phaseOf(one), "stopped")
})

test("reading speed is new prompt tokens over the time to the first token", () => {
  const one = turn(10_000, 5000, 100)
  one.input = 4000
  one.ttft = 2000
  assert.equal(readRate(one), 2000)
  one.ttft = 0
  assert.equal(readRate(one), 0)
})

test("the first reply after a compaction that read cold is its price, until the next reply", () => {
  const one = work(1, "A: a", "p", [turn(10_000, 5000, 100)])
  one.compactions.push({ at: 12_000, before: 95_000, after: 47_000 })
  const cold = turn(30_000, 15_000, 500)
  cold.input = 32_600
  cold.ttft = 8700
  one.turns.push(cold)
  assert.equal(coldAfterCompaction(one), cold)
  one.turns.push(turn(40_000, 5000, 100))
  assert.equal(coldAfterCompaction(one), undefined)
})

test("git's shortstat gives lines added and removed, either one alone, or none", () => {
  assert.deepEqual(shortstat(" 4 files changed, 120 insertions(+), 30 deletions(-)\n"), {
    added: 120,
    removed: 30,
  })
  assert.deepEqual(shortstat(" 1 file changed, 2 insertions(+)"), { added: 2, removed: 0 })
  assert.deepEqual(shortstat(" 1 file changed, 5 deletions(-)"), { added: 0, removed: 5 })
  assert.deepEqual(shortstat(""), { added: 0, removed: 0 })
})

test("a band row shows what the session changed, a tool that just failed, and a cold re-read", () => {
  const at = Date.now()
  works.clear()
  const one = work(201, "SPY: Fix IB gateway message pump", "Trading", [turn(at - 60_000, 20_000, 2000)])
  one.compactions.push({ at: at - 100_000, before: 95_000, after: 47_000 })
  const first = one.turns[0]
  assert.ok(first)
  first.input = 32_600
  first.ttft = 8700
  one.changes = { files: 4, added: 120, removed: 30, at }
  one.tools.push({ id: "t", name: "bash", start: at - 50_000, end: at - 40_000, error: true })
  const two = work(202, "CASEY: Execute", "odte/casey", [turn(at - 60_000, 20_000, 2000, "stop")])
  two.changes = { files: 0, added: 0, removed: 0, at }
  works.set(201, one)
  works.set(202, two)
  const app = createTestApp({ fps: 30, view: (frame) => drawSessions(frame, frame.rect), columns: 220, rows: 3 })
  app.advance(600)
  const lines = app.screen()
  const spy = lines.find((line) => line.includes(" SPY ")) ?? ""
  assert.match(spy, /re-read 32\.6K 9s/)
  assert.match(spy, /\+120 −30 4f/)
  assert.match(spy, /✗ bash/)
  assert.match(lines.find((line) => line.includes(" CASEY ")) ?? "", /clean/)
  works.clear()
})
