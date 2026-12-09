import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// Coding agents' sessions, against the coding-agents fixture: a made-up Mac with four Claude Code
// sessions in terminals, two of them in one project and one busy running a dev server, three in
// the background under Claude Code's daemon (one a spare waiting to be claimed), and one Codex
// session.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixture = join(root, "examples/macpulse/fixtures/coding-agents")
process.env.MACPULSE_FIXTURE = fixture

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { state } = await import("../../../examples/macpulse/core/state.ts")
const { quitWorthy } = await import("../../../examples/macpulse/sources/processes.ts")
const { quittable, refusal } = await import("../../../examples/macpulse/sources/quit.ts")
const { agentCli, agentSessions, isAgentHost, sessionCount } =
  await import("../../../examples/macpulse/sources/tracing/sessions.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)

/** The dashboard after `press`, then back on the work page for the next look. */
function screen(press = "") {
  const app = createTestApp({ fps: 30, view, keys, columns: 200, rows: 56 })
  for (const key of press.split(" ").filter(Boolean)) {
    app.press(key)
  }
  app.advance(100)
  const lines = app.screen()
  app.press("1")
  return lines
}

function mp(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(root, "examples/macpulse.ts"), ...args], {
    env: { PATH: process.env.PATH, MACPULSE_FIXTURE: fixture, COLUMNS: "200", LINES: "56", ...env },
    encoding: "utf8",
  })
}

test("a coding agent's CLI is told by its path and command line", () => {
  assert.equal(agentCli("claude", "claude"), "claude")
  assert.equal(agentCli("claude bg-spare", ""), "claude")
  assert.equal(
    agentCli("/Users/a/.local/bin/claude", "/Users/a/.local/bin/claude daemon run"),
    "claude",
  )
  assert.equal(agentCli("/Users/a/.local/share/claude/versions/9.1.0", ""), "claude")
  assert.equal(agentCli("codex", "codex"), "codex")
  assert.equal(
    agentCli("node", "node /usr/local/lib/node_modules/@openai/codex/bin/codex.js"),
    "codex",
  )
  assert.equal(agentCli("/Applications/Chat.app/Contents/Resources/codex", "codex app-server"), "")
  assert.equal(agentCli("node", "node server.js"), "")
  assert.equal(agentCli("claude-desktop-helper", ""), "")
})

test("Claude Code's daemon and background terminals hold sessions without being one", () => {
  assert.ok(isAgentHost("/Users/a/.local/bin/claude", "/Users/a/.local/bin/claude daemon run"))
  assert.ok(isAgentHost("claude bg-pty-host", ""))
  assert.ok(isAgentHost("/x/ClaudeCode.app/Contents/MacOS/claude", ""))
  assert.ok(
    isAgentHost("/x/ClaudeCode.app/Contents/MacOS/claude", "/x/claude --bg-pty-host /s 1 2"),
  )
  assert.ok(!isAgentHost("/x/ClaudeCode.app/Contents/MacOS/claude", "/x/claude --resume"))
  assert.ok(!isAgentHost("claude bg-spare", "claude bg-spare --bg-spare /s"))
  assert.ok(!isAgentHost("claude", "claude -p daemon"))
})

test("sessions are added up by agent and project, the busiest first", () => {
  const claude = agentSessions.get("claude")
  assert.equal(claude?.sessions, 7)
  assert.deepEqual(
    claude?.groups.map((group) => [
      group.project,
      group.sessions,
      group.background,
      group.count,
      Math.round(group.cpu * 10) / 10,
    ]),
    [
      // Two sessions, the busy one with its shell, its dev server, a framework's Python helper.
      ["code/widgets", 2, 0, 5, 105.5],
      // A shell and the cargo it runs.
      ["code/billing-api", 1, 0, 3, 33],
      // A background session in a worktree, and the caffeinate it started.
      ["billing-api · fix-refunds", 1, 1, 2, 6],
      // A spare that was claimed has moved to its project.
      ["code/docs-site", 1, 1, 1, 2],
      ["notes", 1, 0, 1, 0.2],
      ["spare", 1, 1, 1, 0.1],
    ],
  )
  const codex = agentSessions.get("codex")
  assert.deepEqual(
    codex?.groups.map((group) => [group.project, group.sessions, group.memory]),
    [["code/scratch", 1, 210_000 * 1024]],
  )
})

test("a session's processes are the agent's, but an app it opened stays its own", () => {
  const claude = state.procs.find((app) => app.name === "claude")
  // Seven sessions, their six children, the daemon and its three terminals.
  assert.equal(claude?.count, 7 + 6 + 1 + 3)
  for (const pid of [5111, 5112, 5311, 6022, 6000, 6010, 6020]) {
    assert.ok(claude?.pids.includes(pid), `pid ${pid}`)
  }
  const browser = state.procs.find((app) => app.name === "Lumen Browser")
  assert.deepEqual(browser?.pids, [5113])
  // The shells in the terminal stay the terminal's.
  assert.ok(state.procs.find((app) => app.name === "Terminal")?.pids.includes(4110))
})

test("an agent's sessions are never offered to quit", () => {
  const claude = state.procs.find((app) => app.name === "claude")
  assert.ok(claude)
  assert.ok(!quittable(claude))
  assert.ok(!quitWorthy({ ...claude, memory: 8 * 1024 ** 3 }))
  assert.equal(refusal(claude), "claude is running agent sessions")
})

test("a group's sessions read as a count, with the background ones", () => {
  const group = { agent: "claude", project: "x", count: 1, cpu: 0, memory: 0, gpu: 0 }
  assert.equal(sessionCount({ ...group, sessions: 1, background: 0 }), "")
  assert.equal(sessionCount({ ...group, sessions: 2, background: 0 }), "2")
  assert.equal(sessionCount({ ...group, sessions: 1, background: 1 }), "bg")
  assert.equal(sessionCount({ ...group, sessions: 2, background: 2 }), "2 bg")
  assert.equal(sessionCount({ ...group, sessions: 3, background: 1 }), "3, 1 bg")
})

test("the apps panel lists each agent's sessions under it, by project, the rest folded", () => {
  const lines = screen("2").map((line) =>
    line.slice(0, line.indexOf("││") + 2).replace(/([^\s│]) {2,}/g, "$1  "),
  )
  const at = lines.findIndex((line) => line.includes("claude · 7 sessions"))
  assert.ok(at > 0, "the claude row is on screen")
  assert.deepEqual(lines.slice(at, at + 6), [
    "│▌  claude · 7 sessions  3.5 GB  · 147%││",
    "│     └ code/widgets · 2  1.4 GB  · 106%││",
    "│     └ code/billing-api  590 MB  ·  33%││",
    "│     └ billing-api · fix-refunds · bg  422 MB  ·  6%││",
    "│     └ code/docs-site · bg  352 MB  ·  2%││",
    "│     ▸ 2 more · notes, idle (pre-warmed)  527 MB  ·  ·││",
  ])
  const codex = lines.findIndex((line) => line.includes("codex · 1 session"))
  assert.equal(lines[codex + 1], "│     └ code/scratch  205 MB  ·  4%││")
})

test("mp status --json lists each agent's sessions by project", () => {
  const result = mp(["status", "--json"])
  assert.equal(result.stderr, "")
  const report = JSON.parse(result.stdout) as { agents: Record<string, unknown>[] }
  assert.equal(report.agents.length, 7)
  assert.deepEqual(report.agents[0], {
    agent: "claude",
    project: "code/widgets",
    sessions: 2,
    // Resident sizes: one look is taken before top's first footprints.
    memory: (620_000 + 4000 + 410_000 + 12_000 + 380_000) * 1024,
    cpu: 1.055,
    background: 0,
  })
  assert.deepEqual(report.agents.at(-1), {
    agent: "codex",
    project: "code/scratch",
    sessions: 1,
    memory: 210_000 * 1024,
    cpu: 0.04,
    background: 0,
  })
  assert.ok(report.agents.some((agent) => agent.project === "spare" && agent.background === 1))
})

test("mp free never offers an agent's sessions", () => {
  const result = mp(["free", "--dry-run"], { MP_PRESS: "enter" })
  assert.ok(!/claude|codex/.test(result.stdout), result.stdout)
})

test("macpulse draws the coding-agents fixture's who page, cell for cell", () => {
  const result = mp([], { MACPULSE_SNAPSHOT: "1", MACPULSE_PRESS: "2" })
  assert.equal(result.stderr, "")
  assert.equal(result.stdout, readFileSync(join(fixture, "screen.txt"), "utf8"))
})
