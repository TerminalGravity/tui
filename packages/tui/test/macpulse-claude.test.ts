import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// What each Claude Code session is doing, read from its transcript's metadata, the containers'
// own usage, and the attention line for page 1. The transcripts are made up: synthetic lines in
// the shapes Claude Code writes, never anything recorded.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixtures = join(root, "examples/macpulse/fixtures")
process.env.MACPULSE_FIXTURE = join(fixtures, "demo")

const { createTestApp } = await import("../src/index.ts")
const { fixtureClock } = await import("../../../examples/macpulse/core/clock.ts")
const { state } = await import("../../../examples/macpulse/core/state.ts")
const { AMBER, RED } = await import("../../../examples/macpulse/core/theme.ts")
const docker = await import("../../../examples/macpulse/sources/docker.ts")
const { models, newModel } = await import("../../../examples/macpulse/sources/models/model.ts")
const claude = await import("../../../examples/macpulse/sources/tracing/claude.ts")
const { agentSessions } = await import("../../../examples/macpulse/sources/tracing/sessions.ts")
const { attention, attentionRows, drawAttention } =
  await import("../../../examples/macpulse/ui/attention.ts")

const { containers } = docker
const AT = Date.parse("2026-06-11T14:00:00Z")

function session(pid = 1) {
  const fresh: import("../../../examples/macpulse/sources/tracing/claude.ts").ClaudeSession = {
    pid,
    path: "/x.jsonl",
    how: "newest",
    title: "",
    kind: "",
    kindAt: 0,
    tool: "",
    toolAt: 0,
    last: 0,
    modified: 0,
    size: 0,
    mappedAt: 0,
    next: "",
    cwd: "",
    headless: false,
    asks: false,
    owner: "",
  }
  return fresh
}

const stamp = (seconds: number) => new Date(AT - seconds * 1000).toISOString()
const prompt = (ago: number, extra = "") =>
  `{"parentUuid":null,"isSidechain":false,"promptId":"p","type":"user","message":{"role":"user","content":"x${extra}"},"uuid":"u-${ago}","timestamp":"${stamp(ago)}","sessionId":"s"}`
const result = (ago: number, id: string) =>
  `{"parentUuid":"a","isSidechain":false,"promptId":"p","type":"user","message":{"role":"user","content":[{"tool_use_id":"${id}","type":"tool_result","content":"x"}]},"uuid":"r-${ago}","timestamp":"${stamp(ago)}","toolUseResult":{"timestamp":"2020-01-01T00:00:00Z"},"sessionId":"s"}`
const assistant = (ago: number, content: string, stop = "tool_use", side = false) =>
  `{"parentUuid":"b","isSidechain":${side},"message":{"model":"m","id":"msg","type":"message","role":"assistant","content":[${content}],"stop_reason":"${stop}"},"requestId":"q","type":"assistant","uuid":"a-${ago}","timestamp":"${stamp(ago)}","sessionId":"s"}`
const use = (id: string, name: string) =>
  `{"type":"tool_use","id":"${id}","name":"${name}","input":{"command":"x"}}`
const request = (ago: number) =>
  `{"type":"api-request","sessionId":"s","id":"r","timestamp":"${stamp(ago)}","version":"1"}`
const end = (ago: number) =>
  `{"parentUuid":"c","isSidechain":false,"type":"system","subtype":"turn_duration","durationMs":10,"messageCount":2,"timestamp":"${stamp(ago)}","uuid":"e","isMeta":false,"sessionId":"s"}`

const said = (text: string) => `{"type":"text","text":${JSON.stringify(text)}}`

function stateOf(
  lines: string[],
  more: Partial<import("../../../examples/macpulse/sources/tracing/claude.ts").ClaudeSession> = {},
) {
  const one = { ...session(), ...more }
  claude.readTranscript(one, lines.join("\n"))
  return claude.claudeStateText(one, AT)
}

test("a Claude session's state comes from its last records", () => {
  assert.equal(
    stateOf([prompt(30), request(29), assistant(12, use("t1", "Bash"))]),
    "working · Bash 12s",
  )
  assert.equal(
    stateOf([assistant(40, use("t1", "mcp__jira__jira_get")), result(39, "t2")]),
    "working · jira_get 40s",
  )
  assert.equal(
    stateOf([assistant(20, use("t1", "Read")), result(9, "t1"), request(8)]),
    "thinking 8s",
  )
  assert.equal(stateOf([prompt(3)]), "thinking 3s", "a prompt about to be sent")
  assert.equal(stateOf([prompt(95)]), "waiting on you 1m", "a prompt nothing was asked for")
  assert.equal(stateOf([assistant(4, '{"type":"text","text":"x"}', "end_turn")]), "working")
  assert.equal(
    stateOf([assistant(841, said("Ship it to preview?")), end(840)]),
    "waiting on you 14m",
  )
  assert.equal(stateOf([end(5 * 3600)]), "idle")
  assert.equal(stateOf([assistant(480, use("t9", "AskUserQuestion"))]), "waiting on you 8m")
})

test("a session at rest waits on you only when it is blocked on you", () => {
  const finished = [assistant(841, said("Done: 3 files changed, tests pass.")), end(840)]
  assert.equal(stateOf(finished), "idle", "a finished turn isn't a wait on you")
  assert.equal(
    stateOf([
      assistant(841, said("Two ways:\n\nNeeds input: which one, A or B\n\nUntil then I hold.")),
      end(840),
    ]),
    "waiting on you 14m",
    "a needs input: line asks you",
  )
  assert.equal(
    stateOf([assistant(841, said("Want me to push it? **")), end(840)]),
    "waiting on you 14m",
    "markdown after the question mark",
  )
  assert.equal(
    stateOf([
      assistant(900, said("Is it A?")),
      assistant(841, use("t1", "Bash")),
      result(842, "t1"),
      assistant(841, said("It is A.")),
      end(840),
    ]),
    "idle",
    "a question the turn went on past",
  )
  assert.equal(
    stateOf([
      assistant(841, said("Ship it?")),
      end(840),
      prompt(600),
      assistant(500, said("Done.")),
      end(499),
    ]),
    "idle",
    "your next prompt answered it",
  )
  assert.equal(
    stateOf(finished, { owner: "jack" }),
    "waiting on you 14m",
    "an ADR handoff naming Jack",
  )
  assert.equal(stateOf(finished, { owner: "other" }), "idle", "an ADR handoff naming someone else")
  const asking = [assistant(841, said("Ship it?")), end(840)]
  assert.equal(stateOf(asking, { headless: true }), "idle", "claude -p never waits on you")
  assert.equal(
    stateOf(asking, { title: "coord-run-1a2b" }),
    "idle",
    "a coordinator run never waits on you",
  )
  assert.equal(stateOf([assistant(480, use("t9", "AskUserQuestion"))], { headless: true }), "idle")
  assert.equal(stateOf([prompt(95)]), "waiting on you 1m", "an interrupt leaves it to you")
  assert.equal(claude.restingOf({ ...session(), kind: "end", kindAt: AT - 60_000 }, AT), true)
  assert.equal(
    claude.restingOf({ ...session(), kind: "end", kindAt: AT - 60_000, asks: true }, AT),
    false,
  )
  assert.equal(
    claude.restingOf({ ...session(), kind: "end", kindAt: AT - 60_000, headless: true }, AT),
    false,
  )
})

test("an ADR handoff's newest next: line says whether Jack owns the next step", () => {
  assert.equal(claude.ownerOf(""), "")
  assert.equal(claude.ownerOf("next: Jack: read the draft and file it in MAR"), "jack")
  assert.equal(claude.ownerOf("next: read the draft (owner: Jack)"), "jack")
  assert.equal(
    claude.ownerOf("next: Jack: old step\nnext: Kathryn: give the YES; then Jack publishes"),
    "other",
  )
  assert.equal(claude.ownerOf("next: Jack's agent adds the statuses"), "other")
  assert.equal(claude.ownerOf("next: recheck GSC Insights tomorrow"), "other")
  assert.equal(claude.asksYou("All set."), false)
  assert.equal(claude.asksYou("Which one?\n\n"), true)
  assert.equal(claude.asksYou("- needs input: the go-live date"), true)
  assert.equal(claude.askedYou(assistant(1, use("t", "Bash"))), false)
  assert.equal(claude.askedYou(assistant(1, '{"type":"thinking","thinking":"x"}')), undefined)
})

test("only metadata is read: escaped text and a subagent's records change nothing", () => {
  // A tool call quoted inside a message's text is escaped, so it isn't one.
  const quoted = prompt(
    500,
    '\\",{\\"type\\":\\"tool_use\\",\\"id\\":\\"t\\",\\"name\\":\\"Evil\\"',
  )
  const one = session()
  claude.readTranscript(one, [end(600), quoted].join("\n"))
  assert.equal(one.tool, "")
  assert.equal(one.kind, "prompt")
  assert.equal(
    stateOf([
      assistant(701, said("Merge it?")),
      end(700),
      assistant(2, said("Done."), "end_turn", true),
      assistant(2, use("t1", "Bash"), "tool_use", true),
    ]),
    "waiting on you 11m",
  )
})

test("a session's title is a custom one before Claude's own, one short plain line", () => {
  const lines = [
    '{"type":"ai-title","aiTitle":"Written by Claude","sessionId":"s"}',
    '{"type":"custom-title","customTitle":"Mine\\u202e\\u0007 \\n here","sessionId":"s"}',
    '{"type":"ai-title","aiTitle":"Later by Claude","sessionId":"s"}',
  ]
  assert.equal(claude.titleOf(lines.join("\n")), "Mine here")
  assert.equal(claude.titleOf(lines[2] ?? ""), "Later by Claude")
  assert.equal(claude.cleanTitle("x".repeat(60)).length, 48)
  assert.ok(
    claude
      .transcriptsOf("/Users/sky/code/a.b_c")
      .endsWith("/.claude/projects/-Users-sky-code-a-b-c"),
  )
})

function snapshot(fixture: string, press: string, columns = 236, rows = 60) {
  const out = spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_PRESS: press,
      MACPULSE_FIXTURE: join(fixtures, fixture),
      COLUMNS: `${columns}`,
      LINES: `${rows}`,
    },
    encoding: "utf8",
  })
  return { lines: out.stdout.split("\n"), stderr: out.stderr }
}

test("each Claude project row says what its liveliest session is doing", () => {
  const { lines, stderr } = snapshot("claude-sessions", "2")
  assert.equal(stderr, "")
  const row = (project: string) =>
    lines.find((line) => line.includes(`└ ${project}`))?.replace(/ {2,}/g, "  ") ?? ""
  assert.match(row("code/widgets · 2"), /code\/widgets · 2  working · Bash 18s  1\.4 GB/)
  assert.match(row("code/billing-api"), /thinking 8s/)
  assert.match(row("billing-api · fix-refunds · bg"), /waiting on you 8m/)
  assert.match(row("code/docs-site · bg"), /waiting on you 25m/)
  assert.ok(lines.some((line) => line.includes("▸ 2 more · notes, idle (pre-warmed)")))
})

test("a project's details list its sessions, and one session's say what it's doing", () => {
  const many = snapshot("claude-sessions", "2 down").lines.join("\n")
  assert.match(many, /session +working · Bash 18s · last 18s · Speed up the widget build/)
  assert.match(many, /session +waiting on you 14m · last 14m · Fix the flaky date picker/)
  const one = snapshot("claude-sessions", "2 down down down down").lines.join("\n")
  assert.match(one, /state +waiting on you 25m/)
  assert.match(one, /title +Docs search index/)
  assert.match(one, /log +written 25m ago · found by its session id/)
})

test("containers show their own memory, CPU, restarts and ports", () => {
  assert.equal(docker.memoryOf("54.74MiB / 7.746GiB"), 54.74 * 1024 ** 2)
  assert.equal(docker.memoryOf("1.5GB / 8GB"), 1.5e9)
  assert.equal(docker.goSeconds("1m30s"), 90)
  assert.equal(docker.goSeconds("500ms"), 0.5)
  const { lines, stderr } = snapshot("docker-restarting", "2")
  assert.equal(stderr, "")
  const row = (name: string) => lines.find((line) => line.includes(`  ${name} · `)) ?? ""
  assert.match(row("notes-db"), /notes-db · up 3h · :5432 +213 MB +· +·/)
  assert.match(row("web"), /web · up 20m · unhealthy · :8080→80 +148 MB +· +3%/)
  assert.match(row("worker"), /worker · restarting · exit 1 · ↻14/)
  assert.match(row("queue"), /queue · restarting · exit 137 · ↻3/)
  const details = snapshot("docker-restarting", "2 down").lines.join("\n")
  assert.match(details, /health +failing 20m/)
  assert.match(details, /ports +8080→80/)
})

function dockerTrouble() {
  const ps = readFileSync(join(fixtures, "docker-restarting/run/docker-ps-status.txt"), "utf8")
  containers.running = docker.runningOf(ps)
  containers.looping = docker.loopingOf(ps)
  Object.assign(containers, docker.countTrouble(ps))
  containers.stats.clear()
  docker.readInspect(
    readFileSync(join(fixtures, "docker-restarting/run/docker-inspect.txt"), "utf8"),
  )
}

function drawn(columns: number) {
  let used = 0
  const app = createTestApp({
    view: (frame) => {
      used = drawAttention(frame, frame.rect, AT)
    },
    columns,
    rows: 1,
  })
  return { line: app.screen()[0] ?? "", used, app }
}

test("page 1's attention line ranks what needs a look and drops what doesn't fit", () => {
  fixtureClock.at = AT
  state.pressure = 0
  containers.running = []
  containers.looping = []
  containers.exited = 0
  agentSessions.clear()
  claude.claudeSessions.clear()
  assert.equal(attentionRows(AT), 0)
  assert.equal(drawn(80).used, 0)

  dockerTrouble()
  const waiting = session(77)
  claude.readTranscript(
    waiting,
    [assistant(14 * 60 + 1, said("Ship it?")), end(14 * 60)].join("\n"),
  )
  claude.claudeSessions.set(77, waiting)
  agentSessions.set("claude", {
    sessions: 1,
    groups: [
      {
        agent: "claude",
        project: "ADR",
        sessions: 1,
        background: 0,
        count: 1,
        cpu: 0,
        memory: 0,
        gpu: 0,
        pids: [77],
      },
    ],
  })
  assert.deepEqual(
    attention(AT).map((issue) => issue.text),
    [
      "2 containers restarting (worker ×14)",
      "web unhealthy 20m",
      "1 container exited with an error",
      "claude/ADR waiting on you 14m",
    ],
  )
  assert.equal(attentionRows(AT), 1)
  const wide = drawn(200)
  assert.equal(
    wide.line.trimEnd(),
    "⚠ 2 containers restarting (worker ×14) · web unhealthy 20m · 1 container exited with an error · claude/ADR waiting on you 14m",
  )
  assert.equal(wide.app.cell(0, 0).fg, RED, "a container restarting this often is urgent")
  const narrow = drawn(70).line.trimEnd()
  assert.equal(narrow, "⚠ 2 containers restarting (worker ×14) · web unhealthy 20m +2")

  // A finished session is counted as idle beside the wait; alone, it is no warning.
  const finished = session(78)
  claude.readTranscript(finished, [assistant(30 * 60 + 1, said("Done.")), end(30 * 60)].join("\n"))
  claude.claudeSessions.set(78, finished)
  const group = agentSessions.get("claude")?.groups[0]
  group?.pids?.push(78)
  assert.equal(attention(AT).at(-1)?.text, "claude/ADR waiting on you 14m · 1 idle")
  claude.claudeSessions.delete(77)
  assert.ok(
    !attention(AT).some((issue) => /idle|waiting/.test(issue.text)),
    "idle alone says nothing",
  )
  claude.claudeSessions.set(77, waiting)
  claude.claudeSessions.delete(78)

  const model = newModel("gone", "llama.cpp", "llama.cpp", "gone-7b")
  model.reachable = false
  models.set(model.id, model)
  assert.equal(attention(AT)[0]?.text, "gone-7b loaded, server not answering")
  models.delete(model.id)
  containers.stats.clear()
  assert.equal(attention(AT)[0]?.text, "2 containers restarting (worker)")
  assert.equal(attention(AT)[0]?.red, false)
  assert.equal(drawn(200).app.cell(0, 0).fg, AMBER)
})
