import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

// mp, macpulse's commands, against fixtures: made-up Macs. The demo fixture has jobs working a
// model; the engines fixture has one model in each engine, oMLX's behind a key, and macpulse
// running inside a terminal. Every quit, signal and unload in a fixture is recorded and not run,
// and MACPULSE_ACTIONS writes the records where a test can read them.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const fixtures = join(root, "examples/macpulse/fixtures")
const demo = join(fixtures, "demo")
const engines = join(fixtures, "engines")
const scratch = mkdtempSync(join(tmpdir(), "macpulse-cli-"))

after(() => {
  rmSync(scratch, { recursive: true, force: true })
})

let runs = 0

/** Runs mp with these arguments against a fixture, and reads back what it recorded doing. */
function mp(fixture: string, args: string[], env: Record<string, string> = {}) {
  const actions = join(scratch, `actions-${runs++}.jsonl`)
  const result = spawnSync(process.execPath, [join(root, "examples/macpulse.ts"), ...args], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_FIXTURE: fixture,
      MACPULSE_ACTIONS: actions,
      ...env,
    },
    encoding: "utf8",
    timeout: 30000,
  })
  let recorded: Record<string, unknown>[] = []
  try {
    recorded = readFileSync(actions, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  } catch {
    recorded = []
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, recorded }
}

test("mp status prints the Mac, each model with who uses it and its jobs' progress", () => {
  const { code, stdout, stderr, recorded } = mp(demo, ["status"])
  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.deepEqual(recorded, [])
  const lines = stdout.split("\n")
  assert.equal(lines[0], "  macpulse    studio-mac · MacBook Pro · Apple M4 Max · macOS 26.1")
  assert.ok(lines.includes("  Memory      20.0 GB free of 64 GB · no paging"), stdout)
  assert.ok(
    lines.includes("  Models      ● demo-coder-14b Unsloth Studio · 17.5 GB · generating"),
    stdout,
  )
  assert.ok(lines.includes("                used by Tern Notes"), stdout)
  assert.ok(
    lines.includes("                ▶ eval-batch (Bench Runner) · 175/786 · 22% · ~2h 2m left"),
    stdout,
  )
  assert.ok(
    lines.includes(
      "                ▶ eval-slow (Bench Runner) · 40/120 · 33% · no progress for 19m",
    ),
    stdout,
  )
  assert.ok(lines.includes("              ● demo-chat:3b Ollama · 2.4 GB · idle"), stdout)
  assert.ok(lines.includes("              ⚠ chip throttling for heat"), stdout)
})

test("mp status --json gives the same look as numbers, with clients and jobs", () => {
  const { code, stdout, stderr } = mp(demo, ["status", "--json"])
  assert.equal(code, 0)
  assert.equal(stderr, "")
  const report = JSON.parse(stdout) as {
    host: string
    uptime: number
    memory: { total: number; free: number }
    models: {
      name: string
      owner: string
      engine: string
      status: string
      pid: number | null
      locked: boolean
      clients: { name: string; connections: number }[]
      jobs: {
        name: string
        by: string
        done: number
        total: number
        left: number | null
        stalled: number
      }[]
    }[]
    apps: { name: string }[]
    warnings: string[]
    agents: unknown[]
  }
  assert.deepEqual(Object.keys(report), [
    "host",
    "model",
    "chip",
    "macos",
    "uptime",
    "cpu",
    "gpu",
    "memory",
    "power",
    "disk",
    "models",
    "apps",
    "warnings",
    "agents",
  ])
  // The demo Mac runs no coding agent.
  assert.deepEqual(report.agents, [])
  assert.equal(report.host, "studio-mac")
  assert.equal(report.uptime, 273601)
  assert.equal(report.memory.total, 64 * 1024 ** 3)
  const coder = report.models[0]
  assert.ok(coder)
  assert.equal(coder.name, "demo-coder-14b")
  assert.equal(coder.owner, "Unsloth Studio")
  assert.equal(coder.engine, "llama.cpp")
  assert.equal(coder.status, "generating")
  assert.equal(coder.locked, false)
  assert.deepEqual(coder.clients, [
    { name: "eval-batch (Bench Runner) via Unsloth Studio", connections: 2 },
    { name: "eval-slow (Bench Runner) via Unsloth Studio", connections: 1 },
    { name: "Tern Notes", connections: 1 },
  ])
  assert.deepEqual(
    coder.jobs.map((job) => [job.name, job.by, job.done, job.total]),
    [
      ["eval-batch", "Bench Runner", 175, 786],
      ["eval-slow", "Bench Runner", 40, 120],
    ],
  )
  assert.equal(coder.jobs[0]?.stalled, 0)
  assert.ok((coder.jobs[0]?.left ?? 0) > 7000)
  assert.ok((coder.jobs[1]?.stalled ?? 0) > 1000)
  assert.equal(report.models[1]?.name, "demo-chat:3b")
  assert.deepEqual(report.models[1]?.jobs, [])
  assert.ok(report.apps.every((app) => app.name !== "Unsloth Studio model"))
  assert.deepEqual(report.warnings, ["chip throttling for heat"])
})

test("mp asks what to do, and each choice runs its command", () => {
  const status = mp(engines, [], { MP_PRESS: "down down enter" })
  assert.equal(status.code, 0)
  assert.ok(status.stdout.startsWith("  mp          Quick status\n  macpulse    lab-mini"))
  const free = mp(engines, [], { MP_PRESS: "down enter escape" })
  assert.equal(free.code, 130)
  assert.ok(free.stdout.startsWith("  mp          Free up memory\n"))
  assert.ok(free.stdout.includes("  Quit        cancelled"))
  const models = mp(engines, [], { MP_PRESS: "down down down enter escape" })
  assert.equal(models.code, 130)
  assert.ok(models.stdout.startsWith("  mp          Manage local models\n"))
  assert.ok(models.stdout.includes("  Model       cancelled"))
  const top = mp(engines, [], { MP_PRESS: "enter", COLUMNS: "120", LINES: "30" })
  assert.equal(top.code, 0)
  assert.ok(top.stdout.startsWith("  mp          Open dashboard\n"))
  assert.ok(top.stdout.includes("◉ macpulse  lab-mini"), "the dashboard draws one screen")
  const cancelled = mp(engines, [], { MP_PRESS: "escape" })
  assert.equal(cancelled.code, 130)
  assert.equal(cancelled.stdout, "  mp          cancelled\n")
  for (const run of [status, free, models, top, cancelled]) {
    assert.equal(run.stderr, "")
    assert.deepEqual(run.recorded, [])
  }
})

test("mp free offers the big apps, never the terminal macpulse runs in nor macOS's own", () => {
  const { code, stdout } = mp(engines, ["free"], { MP_PRESS: "down" })
  assert.equal(code, 130)
  assert.equal(
    stdout,
    [
      "  20.1 GB free of 36 GB · fixture: quits are recorded, not run",
      "",
      "  Quit      ○ Northwind Browser ×2  4.2 GB",
      "            ○ Sketchpad             1.1 GB",
      "            ○ render-farm           560.0 MB",
      "            ○ LM Studio             390.6 MB",
      "              space toggle   enter confirm   esc cancel",
      "",
    ].join("\n"),
  )
  assert.ok(!stdout.includes("Termy"))
})

test("mp free quits the checked apps once confirmed, recorded and not run", () => {
  const { code, stdout, stderr, recorded } = mp(engines, ["free"], {
    MP_PRESS: "space down down space enter enter",
  })
  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.ok(stdout.includes("  Quit        Northwind Browser ×2, render-farm\n"))
  assert.ok(stdout.includes("  Confirm     Quit 2 apps to free ~4.7 GB\n"))
  assert.ok(stdout.includes("  ✓ recorded, not run: quit Northwind Browser\n"))
  assert.ok(stdout.includes("  ✓ recorded, not run: quit render-farm\n"))
  // An .app is asked to quit as the Dock would; anything else gets SIGTERM, pid by pid.
  assert.deepEqual(recorded, [
    {
      what: "quit Northwind Browser",
      kind: "run",
      command: "osascript",
      args: [
        "-e",
        "on run argv",
        "-e",
        "tell application (POSIX file (item 1 of argv) as text) to quit",
        "-e",
        "end run",
        "/Applications/Northwind Browser.app",
      ],
      mode: "fixture",
    },
    {
      what: "quit render-farm (pid 700)",
      kind: "signal",
      pid: 700,
      signal: "SIGTERM",
      mode: "fixture",
    },
  ])
})

test("mp free stops at a no, and --dry-run says what it would do", () => {
  const declined = mp(engines, ["free"], { MP_PRESS: "space enter n" })
  assert.equal(declined.code, 0)
  assert.ok(declined.stdout.includes("  Confirm     No\n"))
  assert.deepEqual(declined.recorded, [])
  const dry = mp(engines, ["free", "--dry-run"], { MP_PRESS: "down space enter enter" })
  assert.equal(dry.code, 0)
  assert.ok(dry.stdout.startsWith("  20.1 GB free of 36 GB · dry run: nothing will quit\n"))
  assert.ok(dry.stdout.includes("  ✓ would quit Sketchpad\n"))
  assert.deepEqual(
    dry.recorded.map((action) => [action.what, action.mode]),
    [["quit Sketchpad", "dry-run"]],
  )
})

// The engines fixture's models, biggest first: oMLX, LM Studio, MLX, Ollama, llama.cpp.
const OMLX_KEY = { MACPULSE_OMLX_KEYCHAIN: "demo-omlx" }

function unloadNth(index: number, extra: string[] = []) {
  return mp(engines, ["models", ...extra], {
    ...OMLX_KEY,
    MP_PRESS: [...Array.from({ length: index }, () => "down"), "enter", "down", "enter", "y"].join(
      " ",
    ),
  })
}

test("mp models shows a model's details, with how it would be unloaded", () => {
  const { code, stdout, recorded } = mp(engines, ["models"], {
    ...OMLX_KEY,
    MP_PRESS: "down down down down enter enter",
  })
  assert.equal(code, 0)
  assert.deepEqual(recorded, [])
  assert.equal(
    stdout,
    [
      "  Model       demo-tiny-1b",
      "  Action      Show details",
      "  ● demo-tiny-1b  idle",
      "  engine      llama.cpp",
      "  model       Q8_0",
      "  memory      1.0 GB · 1.2 GB on disk",
      "  cache       KV f16",
      "  serving     http://127.0.0.1:8090 · pid 101 · up 2h 0m",
      "  unload      stop server: ends pid 101",
      "",
    ].join("\n"),
  )
})

test("mp models unloads through each engine's own way, recorded and not run", () => {
  const omlx = unloadNth(0)
  assert.equal(omlx.code, 0)
  assert.ok(omlx.stdout.includes("  ✓ recorded, not run: unload demo-vision-8b-4bit\n"))
  // The key travels in a header, which a record names without its value.
  assert.deepEqual(omlx.recorded, [
    {
      what: "unload demo-vision-8b-4bit",
      kind: "request",
      method: "POST",
      url: "http://127.0.0.1:8000/v1/models/demo-vision-8b-4bit/unload",
      headers: ["authorization"],
      mode: "fixture",
    },
  ])
  assert.ok(!JSON.stringify(omlx.recorded).includes("demo-omlx-key"))

  const lms = unloadNth(1)
  assert.equal(lms.code, 0)
  assert.deepEqual(lms.recorded, [
    {
      what: "unload Demo Writer 7B",
      kind: "run",
      command: "/Users/demo/.lmstudio/bin/lms",
      args: ["unload", "demo-writer-7b"],
      mode: "fixture",
    },
  ])

  const mlx = unloadNth(2)
  assert.equal(mlx.code, 0)
  assert.ok(mlx.stdout.includes("  Confirm     Stop server demo-mlx-3b-4bit\n"))
  assert.deepEqual(mlx.recorded, [
    {
      what: "stop demo-mlx-3b-4bit's server",
      kind: "signal",
      pid: 102,
      signal: "SIGTERM",
      mode: "fixture",
    },
  ])

  const ollama = unloadNth(3)
  assert.equal(ollama.code, 0)
  assert.deepEqual(ollama.recorded, [
    {
      what: "unload demo-chat:1b",
      kind: "request",
      method: "POST",
      url: "http://127.0.0.1:11434/api/generate",
      headers: ["content-type"],
      body: '{"model":"demo-chat:1b","keep_alive":0}',
      mode: "fixture",
    },
  ])

  const llama = unloadNth(4)
  assert.equal(llama.code, 0)
  assert.deepEqual(llama.recorded, [
    {
      what: "stop demo-tiny-1b's server",
      kind: "signal",
      pid: 101,
      signal: "SIGTERM",
      mode: "fixture",
    },
  ])
})

test("mp models asks first, and --dry-run says what it would do", () => {
  const declined = mp(engines, ["models"], { MP_PRESS: "down down down down enter down enter n" })
  assert.equal(declined.code, 0)
  assert.ok(declined.stdout.includes("  Confirm     No\n"))
  assert.deepEqual(declined.recorded, [])
  // A no is the default: Enter alone doesn't unload.
  const enter = mp(engines, ["models"], { MP_PRESS: "down down down down enter down enter enter" })
  assert.equal(enter.code, 0)
  assert.deepEqual(enter.recorded, [])
  const dry = unloadNth(3, ["--dry-run"])
  assert.equal(dry.code, 0)
  assert.ok(dry.stdout.includes("  ✓ would unload demo-chat:1b\n"))
  assert.deepEqual(
    dry.recorded.map((action) => [action.what, action.mode]),
    [["unload demo-chat:1b", "dry-run"]],
  )
})

test("a model whose engine can't unload it says so, and nothing is recorded", () => {
  // Without its key, oMLX says nothing about its models: macpulse can't tell which to unload.
  const { code, stdout, recorded } = mp(engines, ["models"], { MP_PRESS: "enter down enter y" })
  assert.equal(code, 1)
  assert.equal(
    stdout,
    [
      "  Model       oMLX server",
      "  Action      Unload",
      "  ✗ macpulse can't tell what serves oMLX server, so it can't unload it",
      "",
    ].join("\n"),
  )
  assert.deepEqual(recorded, [])
})

test("an unknown command exits 2 with the usage", () => {
  const { code, stdout, stderr } = mp(engines, ["bogus"])
  assert.equal(code, 2)
  assert.equal(stdout, "")
  assert.ok(stderr.startsWith('mp: no command "bogus"\n\nmp: a live look at this Mac'))
  assert.ok(stderr.includes("  mp status --json   the same, as JSON\n"))
  for (const flag of ["help", "--help", "-h"]) {
    const help = mp(engines, [flag])
    assert.equal(help.code, 0)
    assert.ok(help.stdout.startsWith("mp: a live look at this Mac"))
  }
})

test("no command with MACPULSE_SNAPSHOT still draws the dashboard, cell for cell", () => {
  const { code, stdout, stderr } = mp(demo, [], {
    MACPULSE_SNAPSHOT: "1",
    COLUMNS: "200",
    LINES: "56",
  })
  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.equal(stdout, readFileSync(join(demo, "screen.txt"), "utf8"))
})

// In-process, against the engines fixture: a real process stands in for a model's server and an
// app, so a test can see that a fixture never signals it.
process.env.MACPULSE_FIXTURE = engines
const { effects } = await import("../../../examples/macpulse/core/io.ts")
const { unload, unloadingOf } = await import("../../../examples/macpulse/sources/models/access.ts")
const { newModel } = await import("../../../examples/macpulse/sources/models/model.ts")
const { quitApp } = await import("../../../examples/macpulse/sources/quit.ts")

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("in a fixture, stopping a server or quitting an app never signals a real process", async () => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" })
  const pid = child.pid ?? 0
  try {
    assert.ok(pid > 0 && alive(pid))
    effects.recorded.length = 0
    const model = newModel("llama:test", "llama.cpp", "llama.cpp", "stand-in")
    model.pid = pid
    const stopped = await unload(model)
    assert.equal(stopped.mode, "fixture")
    assert.equal(stopped.text, `recorded, not run: stop stand-in's server (pid ${pid})`)
    const quit = await quitApp({
      name: "Stand-in",
      count: 1,
      cpu: 0,
      memory: 0,
      gpu: 0,
      power: 0,
      model: "",
      system: false,
      pids: [pid],
      bundle: "",
    })
    assert.equal(quit.text, "recorded, not run: quit Stand-in")
    assert.deepEqual(
      effects.recorded.map((action) => [action.kind, action.pid, action.mode]),
      [
        ["signal", pid, "fixture"],
        ["signal", pid, "fixture"],
      ],
    )
    assert.ok(alive(pid), "the process is still running")
  } finally {
    child.kill()
  }
})

test("an engine without an unload, or a server without a pid, says why it can't", async () => {
  effects.recorded.length = 0
  const training = newModel("unsloth:/tmp/run", "Unsloth", "Unsloth Studio", "demo-run")
  assert.equal(unloadingOf(training).reason, "Unsloth Studio has no way to unload demo-run")
  const serverless = newModel("llama:0", "llama.cpp", "llama.cpp", "no-pid")
  assert.equal(unloadingOf(serverless).reason, "no-pid has no server of its own to stop")
  const result = await unload(training)
  assert.equal(result.ok, false)
  assert.deepEqual(effects.recorded, [])
})

test("mp free closes agents' browsers session by session, saying whose they are", () => {
  const agentBrowser = join(root, "examples/macpulse/fixtures/agent-browser")
  const { code, stdout, stderr, recorded } = mp(agentBrowser, ["free"], {
    MP_PRESS: "space enter enter",
  })
  assert.equal(code, 0)
  assert.equal(stderr, "")
  assert.ok(stdout.includes("Quit        agent-browser · 5 sessions for Claude Code (bg), Claude Code,"))
  assert.ok(stdout.includes("✓ recorded, not run: close 5 agent-browser sessions"))
  // Each session is closed by agent-browser itself; no browser or daemon is signalled.
  assert.deepEqual(
    recorded.map((action) => [action.kind, (action.args as string[] | undefined)?.join(" ")]),
    ["smoke-0", "smoke-1", "smoke-2", "default", "audit"].map((session) => [
      "run",
      `--session ${session} close`,
    ]),
  )
})
