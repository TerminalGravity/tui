import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// macpulse and agent-browser, against the agent-browser fixture: a made-up Mac where a background
// Claude Code session runs three browser sessions in a worktree, a Claude Code session in a
// terminal runs one, and Codex runs one. Its daemons' environments carry made-up secrets, every
// one marked FIXTURE-SECRET, that must never get past parsing.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixtures = join(root, "examples/macpulse/fixtures")
const fixture = join(fixtures, "agent-browser")
process.env.MACPULSE_FIXTURE = fixture

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { state } = await import("../../../examples/macpulse/core/state.ts")
const { agentOf, isBackground, parseEnvironment, projectOf } =
  await import("../../../examples/macpulse/sources/tracing/agents.ts")
const { browsers, isAgentBrowser, sessionNames } =
  await import("../../../examples/macpulse/sources/tracing/browsers.ts")
const { facts } = await import("../../../examples/macpulse/ui/facts.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

start()
await advance(6500)

const SECRET = "FIXTURE-SECRET"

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

function snapshot(dir: string, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_FIXTURE: dir,
      COLUMNS: "200",
      LINES: "56",
      ...env,
    },
    encoding: "utf8",
  })
}

test("agent-browser's daemons, their Chrome for Testing and its helpers are one app", () => {
  const app = state.procs.find((candidate) => candidate.name === "agent-browser")
  assert.ok(app)
  // Five daemons, each with a Chrome and four helpers and a crash handler, and one CLI call.
  assert.equal(app.count, 5 + 5 * 5 + 5 + 1)
  assert.equal(app.memory, (5 * 540_000 + 5 * 5000 + 9000) * 1024)
  assert.equal(browsers.sessions, 5)
  // Chrome for Testing that isn't agent-browser's stays as it was.
  const other = state.procs.find((candidate) => candidate.name === "Google Chrome for Testing")
  assert.equal(other?.count, 2)
  assert.ok(isAgentBrowser("/Users/a/.agent-browser/browsers/chrome-1/x.app/Contents/MacOS/x"))
  assert.ok(isAgentBrowser("/usr/local/lib/node_modules/agent-browser/bin/agent-browser-linux-x64"))
  assert.ok(isAgentBrowser("agent-browser"))
  assert.ok(!isAgentBrowser("/Users/a/.cache/puppeteer/Google Chrome for Testing.app/x"))
  assert.ok(!isAgentBrowser("/usr/local/bin/agent-browserish"))
})

test("a daemon a background Claude Code session started is credited to it and its worktree", () => {
  assert.deepEqual(agentOf(6101), {
    agent: "Claude Code",
    sessionPid: 5200,
    background: true,
    project: "widgets · fix-login",
    session: "smoke-0",
  })
})

test("a daemon a Claude Code session in a terminal started is in the foreground", () => {
  assert.deepEqual(agentOf(6201), {
    agent: "Claude Code",
    sessionPid: 5100,
    background: false,
    project: "acme/widgets",
    session: "default",
  })
})

test("a daemon Codex started is credited to Codex by its variables' names", () => {
  assert.deepEqual(agentOf(6301), {
    agent: "Codex",
    sessionPid: undefined,
    background: undefined,
    project: "labs/site-audit",
    session: "audit",
  })
})

test("sessions are added up by agent and project, the biggest first", () => {
  assert.deepEqual(
    browsers.groups.map((group) => [
      group.agent,
      group.project,
      group.sessions.join(" "),
      group.daemons,
      group.count,
      group.memory,
    ]),
    [
      [
        "Claude Code (bg)",
        "widgets · fix-login",
        "smoke-0 smoke-1 smoke-2",
        3,
        18,
        3 * 540_000 * 1024,
      ],
      ["Claude Code", "acme/widgets", "default", 1, 6, 540_000 * 1024],
      ["Codex", "labs/site-audit", "audit", 1, 6, 540_000 * 1024],
    ],
  )
})

test("a daemon's environment is read once", () => {
  // The fixture's later answer renames every session; three process samples have passed.
  assert.equal(agentOf(6102)?.session, "smoke-1")
})

test("a working folder is labelled by its worktree, or by its last two folders", () => {
  const home = "/Users/demo"
  assert.equal(
    projectOf("/Users/demo/org/tools/.claude/worktrees/patch-watch", home),
    "tools · patch-watch",
  )
  assert.equal(
    projectOf("/Users/demo/org/tools/.claude/worktrees/patch-watch/web/src", home),
    "tools · patch-watch",
  )
  assert.equal(projectOf("/Users/demo/org/tools", home), "org/tools")
  assert.equal(projectOf("/Users/demo/scratch", home), "scratch")
  assert.equal(projectOf("/Users/demo", home), "~")
  assert.equal(projectOf("/srv/projects/ibkr", home), "projects/ibkr")
  assert.equal(projectOf("/", home), "/")
  assert.equal(projectOf("", home), "")
})

test("only the allowlisted variables survive parsing, the rest by name or not at all", () => {
  const parsed = parseEnvironment(readFileSync(join(fixture, "run/ps-env.txt"), "utf8"))
  assert.deepEqual([...parsed.keys()], [6101, 6102, 6103, 6201, 6301])
  const claude = parsed.get(6101)
  assert.deepEqual(Object.fromEntries(claude?.values ?? []), {
    AGENT_BROWSER_DAEMON: "1",
    AGENT_BROWSER_SESSION: "smoke-0",
    CLAUDECODE: "1",
    CLAUDE_CODE_AGENT: "claude",
    CLAUDE_CODE_CHILD_SESSION: "1",
    CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/cc-socks/5200.sock",
  })
  assert.deepEqual(claude?.names, [])
  const codex = parsed.get(6301)
  assert.deepEqual(codex?.names, ["CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "CODEX_HOME"])
  const kept = [...parsed.values()].map((env) => [[...env.values], env.names])
  assert.ok(!JSON.stringify(kept).includes(SECRET))
  assert.ok(!JSON.stringify(kept).includes("/Users/river"), "HOME and PATH are dropped")
})

test("hostile values are cut short and lose their control characters", () => {
  const parsed = parseEnvironment(
    [
      ` 7 /x AGENT_BROWSER_SESSION=a\u001b[2Jb‮c CLAUDECODE=1 =x 9BAD=1 ${"Z".repeat(10_000)}`,
      ` 8 /x AGENT_BROWSER_SESSION=${"s".repeat(500)}`,
      "garbage line",
      "",
    ].join("\n"),
  )
  assert.equal(parsed.get(7)?.values.get("AGENT_BROWSER_SESSION"), "a[2Jbc")
  assert.equal(parsed.get(7)?.values.size, 2)
  assert.equal(parsed.get(8)?.values.get("AGENT_BROWSER_SESSION")?.length, 64)
  assert.equal(parsed.size, 2)
})

test("a background Claude Code session is told by how it was started", () => {
  assert.ok(isBackground("claude bg-spare --resume"))
  assert.ok(isBackground("/opt/claude/bin/claude bg"))
  assert.ok(isBackground("claude --bg -p hi"))
  assert.ok(!isBackground("claude"))
  assert.ok(!isBackground("claude -p bg"))
  assert.ok(!isBackground("codex bg"))
})

test("session names fold into ranges", () => {
  assert.equal(sessionNames(["smoke-2", "smoke-0", "smoke-1"]), "smoke-0…2")
  assert.equal(sessionNames(["a-1", "a-3"]), "a-1,3")
  assert.equal(sessionNames(["default", "audit", "default"]), "audit, default")
  assert.equal(sessionNames(["run-007", "run-008", "run-009"]), "run-007…9")
  assert.equal(sessionNames([]), "")
})

test("the apps panel lists agent-browser's sessions under it, by agent and project", () => {
  // Each row up to the apps panel's right border, wherever the layout puts it.
  const lines = screen("2").map((line) =>
    line.slice(0, line.indexOf("││") + 2).replace(/([^\s│]) {2,}/g, "$1  "),
  )
  const at = lines.findIndex((line) => line.includes("agent-browser · 5 sessions"))
  assert.ok(at > 0, "the agent-browser row is on screen")
  assert.deepEqual(lines.slice(at, at + 7), [
    "│▌  agent-browser · 5 sessions  2.6 GB  ·  64%││",
    "│     └ Claude Code (bg) · widgets · fix-login · 3  1.5 GB  ·  38%││",
    "│       smoke-0…2  ││",
    "│     └ Claude Code · acme/widgets · 1  527 MB  ·  13%││",
    "│       default  ││",
    "│     └ Codex · labs/site-audit · 1  527 MB  ·  13%││",
    "│       audit  ││",
  ])
})

test("a fact says how many headless Chromes are browsing, and for whom", () => {
  assert.ok(
    facts().includes(
      "5 headless Chromes are browsing for Claude Code and Codex right now (2.6 GB).",
    ),
  )
})

test("no secret from an environment reaches the state, the screen or the facts", () => {
  const seen = JSON.stringify({
    launchers: [6101, 6102, 6103, 6201, 6301].map((pid) => agentOf(pid)),
    browsers,
    procs: state.procs,
    screen: [1, 2, 3, 9].map((page) => screen(String(page))),
    facts: facts(),
  })
  assert.ok(!seen.includes(SECRET))
  assert.ok(!seen.includes("CODEX_HOME"))
})

test("macpulse draws the agent-browser fixture's who page, cell for cell", () => {
  const result = snapshot(fixture, { MACPULSE_PRESS: "2" })
  assert.equal(result.stderr, "")
  assert.equal(result.stdout, readFileSync(join(fixture, "screen.txt"), "utf8"))
  assert.ok(!result.stdout.includes(SECRET))
})

test("without an agent-browser daemon, no environment or working folder is asked for", () => {
  for (const name of ["demo", "no-docker", "tracing"]) {
    const result = snapshot(join(fixtures, name), { MACPULSE_FIXTURE_MISSES: "1" })
    assert.ok(!/ eww |lsof -a/.test(result.stderr), result.stderr)
  }
})

test("a recording never holds a daemon's environment", () => {
  const scratch = mkdtempSync(join(tmpdir(), "macpulse-agents-"))
  try {
    const bin = join(scratch, "bin")
    const record = join(scratch, "record")
    mkdirSync(bin)
    mkdirSync(record)
    for (const [command, file] of [
      ["ps", "run/ps-env.txt"],
      ["lsof", "run/lsof-cwd.txt"],
    ] as const) {
      writeFileSync(join(bin, command), `#!/bin/sh\ncat ${JSON.stringify(join(fixture, file))}\n`)
      chmodSync(join(bin, command), 0o755)
    }
    const agents = JSON.stringify(join(root, "examples/macpulse/sources/tracing/agents.ts"))
    const script = `
      const { agentOf, traceAgents } = await import(${agents})
      await traceAgents([6101, 6301], () => "")
      console.log(JSON.stringify([agentOf(6101), agentOf(6301)]))
    `
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { PATH: `${bin}:${process.env.PATH}`, MACPULSE_RECORD: record },
      encoding: "utf8",
    })
    assert.equal(result.stderr, "")
    const [claude, codex] = JSON.parse(result.stdout) as { agent: string; session: string }[]
    assert.equal(claude?.agent, "Claude Code")
    assert.equal(claude?.session, "smoke-0")
    assert.equal(codex?.agent, "Codex")
    // The working folders were recorded, so recording was on; the environment never was.
    const index = readFileSync(join(record, "index.json"), "utf8")
    assert.ok(index.includes("lsof -a -p 6101,6301 -d cwd -Fn"))
    assert.ok(!index.includes("eww"))
    for (const folder of readdirSync(record, { recursive: true, withFileTypes: true })) {
      if (folder.isFile()) {
        const content = readFileSync(join(folder.parentPath, folder.name), "utf8")
        assert.ok(!content.includes(SECRET), folder.name)
        assert.ok(!content.includes("AGENT_BROWSER"), folder.name)
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
