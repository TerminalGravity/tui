import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// macpulse against its demo fixture: a made-up Mac, replayed with a clock that only the
// scheduler moves, so every run sees the same thing. The fixture is chosen before the modules
// load, since they read it once.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const demo = join(root, "examples/macpulse/fixtures/demo")
process.env.MACPULSE_FIXTURE = demo

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { request } = await import("../../../examples/macpulse/core/io.ts")
const { state } = await import("../../../examples/macpulse/core/state.ts")
const { accessOf, chat, discoverModels, listModels, statsOf } =
  await import("../../../examples/macpulse/sources/models/access.ts")
const { clientsOf } = await import("../../../examples/macpulse/sources/tracing/clients.ts")
const { jobLeft, jobs, jobStalled } =
  await import("../../../examples/macpulse/sources/tracing/jobs.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

// The same six and a half seconds of sampling the snapshot takes.
start()
await advance(6500)

function coder() {
  const model = listModels().find((candidate) => candidate.name === "demo-coder-14b")
  assert.ok(model, "the llama.cpp model is found")
  return model
}

function screen() {
  const app = createTestApp({ fps: 30, view, keys, columns: 200, rows: 56 })
  app.advance(100)
  return app.screen()
}

test("a model's users are traced through its app server and Docker to each container", () => {
  assert.equal(
    clientsOf(coder()),
    "eval-batch (Bench Runner) via Unsloth Studio ×2, eval-slow (Bench Runner) via Unsloth Studio, Tern Notes",
  )
})

test("a container is credited to the app that ran docker run --name", () => {
  assert.equal(jobs.get("eval-batch")?.by, "Bench Runner")
  assert.equal(jobs.get("eval-slow")?.by, "Bench Runner")
})

test("a job's progress and time left come from its log's last done/total and its pace", () => {
  const job = jobs.get("eval-batch")
  assert.ok(job)
  assert.equal(job.done, 175)
  assert.equal(job.total, 786)
  assert.ok(Math.abs(job.pace - 12) < 0.01, `pace ${job.pace}`)
  assert.ok(Math.abs(jobLeft(job) - 611 * 12) < 5, `left ${jobLeft(job)}`)
  assert.equal(jobStalled(job), 0)
})

test("a job silent for well past its usual wait is stalled", () => {
  const job = jobs.get("eval-slow")
  assert.ok(job)
  assert.equal(job.gap, 60)
  // Its last line was at 14:41:00; the clock reads 15:00:06.5.
  assert.equal(jobStalled(job), 1146.5)
  const lines = screen()
  assert.ok(lines.some((line) => line.includes("175/786 · 22% · ~2h 2m left")))
  assert.ok(lines.some((line) => line.includes("40/120 · 33% · no progress for 19m")))
  assert.ok(
    lines.some((line) => line.includes("stuck? it usually reports every 1m")),
    "the stalled job says what to check",
  )
})

test("a model's memory is the larger of its footprint and its resident size", () => {
  const app = state.procs.find((candidate) => candidate.model === "demo-coder-14b")
  assert.ok(app)
  // top's footprint leaves out the mapped weights: 1210 MB against 18,350,000 KB resident.
  assert.equal(app.memory, Math.max(1210 * 1024 ** 2, 18_350_000 * 1024))
  assert.equal(app.memory, 18_350_000 * 1024)
})

test("Docker's Virtualization.framework VM is named for Docker", () => {
  const names = new Set(state.procs.map((app) => app.name))
  assert.ok(names.has("Docker VM"))
  assert.ok(!names.has("Virtual Machine"))
})

test("the apps panel lists each model's host app right under it", () => {
  const lines = screen()
  const at = lines.findIndex((line) => line.includes("◆ demo-coder-14b Unsloth"))
  assert.ok(at > 0, "the model's row is on screen")
  assert.ok(lines[at + 1]?.includes("└ Ollama ×2"))
  assert.ok(lines[at + 2]?.includes("└ Unsloth Studio"))
})

test("a model is reached through its engine's adapter, its key in a header", async () => {
  const access = await accessOf(coder())
  assert.equal(access.adapter, "llama.cpp")
  assert.equal(access.api, "http://127.0.0.1:8081/v1")
  assert.equal(access.headers.authorization, "Bearer demo-key-not-a-secret")
  // The fixture's server refuses a request without the key, so this answer means it was sent.
  assert.equal((await request("http://127.0.0.1:8081/slots", {})).status, 401)
  const reply = await chat(coder(), [{ role: "user", content: "2 + 2?" }], { maxTokens: 8 })
  assert.equal(reply.status, 200)
  assert.equal(reply.text, "4")
  assert.equal(reply.outputTokens, 1)
  assert.equal(reply.rate, 41.8)
})

test("an Ollama model is asked through Ollama, by its name", async () => {
  const ollama = listModels().find((model) => model.name === "demo-chat:3b")
  assert.ok(ollama)
  const access = await accessOf(ollama)
  assert.equal(access.adapter, "Ollama")
  assert.equal(access.requestName, "demo-chat:3b")
  assert.deepEqual(access.headers, {})
  const reply = await chat(ollama, [{ role: "user", content: "2 + 2?" }])
  assert.equal(reply.text, "Four.")
})

test("a model's speed is held against its own history", () => {
  const stats = statsOf(coder())
  assert.equal(stats.status, "generating")
  assert.equal(stats.rate, 42)
  assert.equal(stats.historyKey, "demo-coder-14b Q4_K_M")
  assert.equal(stats.runs.length, 12)
  assert.equal(stats.best, 61.3)
})

// Last of these, since asking the models again moves their live numbers.
test("a harness can find the models without the scheduler", async () => {
  const ids = (await discoverModels()).map((model) => model.id)
  assert.deepEqual(ids, ["llama:2201", "ollama:demo-chat:3b"])
})

test("macpulse draws the demo fixture's screen, cell for cell", () => {
  const result = spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_FIXTURE: demo,
      COLUMNS: "200",
      LINES: "56",
    },
    encoding: "utf8",
  })
  assert.equal(result.stderr, "")
  assert.equal(result.stdout, readFileSync(join(demo, "screen.txt"), "utf8"))
})

// Display: the channel badge, the frame budget, the memory that adds up, Docker's containers in
// trouble and host apps that wait for their model's row. The other fixtures run in a process of
// their own, since a fixture is chosen when the modules load.
const { fpsOf } = await import("../../../examples/macpulse/app.ts")
const { bytes } = await import("../../../examples/macpulse/core/format.ts")
const { AMBER, BLUE } = await import("../../../examples/macpulse/core/theme.ts")
const { countTrouble } = await import("../../../examples/macpulse/sources/docker.ts")
const { quiet } = await import("../../../examples/macpulse/sources/processes.ts")
const { channelBadge } = await import("../../../examples/macpulse/ui/header.ts")

function snapshot(fixture: string, env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_FIXTURE: join(root, "examples/macpulse/fixtures", fixture),
      COLUMNS: "200",
      LINES: "56",
      ...env,
    },
    encoding: "utf8",
  })
  return { lines: result.stdout.split("\n"), stderr: result.stderr }
}

function appsPanel(lines: string[]) {
  return lines.map((line) => {
    const end = line.slice(1).search(/[╮│╯]/)
    return end < 0 ? line : line.slice(0, end + 2)
  })
}

test("the channel badge sits beside the name, colored for preview and dev", () => {
  assert.deepEqual(channelBadge("preview"), { label: "preview", color: AMBER })
  assert.deepEqual(channelBadge(" Dev "), { label: "dev", color: BLUE })
  assert.equal(channelBadge("production"), null)
  assert.equal(channelBadge(undefined), null)
  assert.equal(channelBadge(""), null)
  assert.equal(channelBadge("not a channel; rm -rf"), null)
  const { lines } = snapshot("demo", { MACPULSE_CHANNEL: "preview" })
  assert.ok(lines[1]?.startsWith("  ' ◉ macpulse preview  studio-mac · "), lines[1])
})

test("without a channel, or in production, the header is as it was", () => {
  const before = readFileSync(join(demo, "screen.txt"), "utf8").split("\n")[1]
  assert.ok(before?.startsWith("  ' ◉ macpulse  studio-mac · "))
  assert.equal(snapshot("demo", { MACPULSE_CHANNEL: "production" }).lines[1], before)
})

test("MACPULSE_FPS sets the frame rate, kept between 5 and 60", () => {
  assert.equal(fpsOf(undefined), 30)
  assert.equal(fpsOf(""), 30)
  assert.equal(fpsOf("fast"), 30)
  assert.equal(fpsOf("24"), 24)
  assert.equal(fpsOf("12.6"), 13)
  assert.equal(fpsOf("1"), 5)
  assert.equal(fpsOf("0"), 5)
  assert.equal(fpsOf("240"), 60)
  assert.equal(fpsOf("Infinity"), 30)
})

test("the listed apps, the rest and the system line add up to used memory", () => {
  const lines = appsPanel(screen())
  // Sorted by memory, what isn't listed is the quiet apps.
  const unlisted = state.procs.filter(quiet)
  const unlistedMemory = unlisted.reduce((sum, app) => sum + app.memory, 0)
  const listedMemory = state.procs
    .filter((app) => !quiet(app))
    .reduce((sum, app) => sum + app.memory, 0)
  const more = lines.findIndex((line) =>
    line.startsWith(`│+${unlisted.length} more · ${bytes(unlistedMemory)} `),
  )
  assert.ok(more > 0, "the more line counts what isn't listed")
  const rest = state.mem.used - listedMemory - unlistedMemory
  assert.ok(rest > 0, `rest ${rest}`)
  assert.ok(lines[more + 1]?.startsWith(`│system & wired · ~${bytes(rest)} `), lines[more + 1])
  // 44.0 GB used: 30 GB of apps and 14 GB the apps don't account for.
  assert.equal(bytes(state.mem.used), "44.0 GB")
  assert.equal(bytes(rest), "14.0 GB")
})

test("the system line takes no row from the apps when the list fills the panel", () => {
  // At 40 rows the twelve apps leave one row spare, at 38 they fill the panel, and at 37 they
  // don't fit.
  for (const rows of [40, 38, 37]) {
    const app = createTestApp({ fps: 30, view, keys, columns: 200, rows })
    app.advance(100)
    const lines = appsPanel(app.screen())
    const more = lines.findIndex((line) => line.includes("│+"))
    assert.ok(more > 0, "the more line is on screen")
    const kernel = lines.findIndex((line) => line.includes("│  kernel_task "))
    if (rows === 40) {
      assert.equal(kernel, more - 1, "every app is listed")
      assert.ok(lines[more + 1]?.startsWith("│system & wired · ~"))
      continue
    }
    assert.equal(kernel === more - 1, rows === 38, "the line never pushes an app out")
    assert.ok(lines[more + 1]?.startsWith("╰"), "the more line is the last in the panel")
    assert.ok(!lines.some((line) => line.includes("system & wired")))
  }
})

test("restarting and recently failed containers show on the Docker VM's row", () => {
  assert.deepEqual(
    countTrouble(
      readFileSync(
        join(root, "examples/macpulse/fixtures/docker-restarting/run/docker-ps-status.txt"),
        "utf8",
      ),
    ),
    { restarting: 2, exited: 1 },
  )
  const { lines, stderr } = snapshot("docker-restarting")
  assert.equal(stderr, "")
  assert.ok(lines.some((line) => line.includes("│  Docker VM · 2 restarting, 1 exited ")))
})

test("without Docker running, nothing asks Docker anything", () => {
  const { lines, stderr } = snapshot("no-docker", { MACPULSE_FIXTURE_MISSES: "1" })
  assert.ok(!/docker/i.test(stderr), stderr)
  assert.ok(!lines.some((line) => line.includes("Docker")))
  assert.ok(lines.some((line) => line.includes("│  Tern Notes ")))
})

test("a host app isn't indented until its model's row is listed above it", () => {
  const sampled = state.procs
  // The first samples: the model is known, but its process is still counted under its app.
  state.procs = sampled.filter((app) => !app.model)
  try {
    const lines = appsPanel(screen())
    assert.ok(!lines.some((line) => line.includes("└")), "no host is indented")
    assert.ok(lines.some((line) => line.includes("│  Unsloth Studio ")))
    assert.ok(lines.some((line) => line.includes("│  Ollama ×2 ")))
  } finally {
    state.procs = sampled
  }
})

// Tracing, against the tracing fixture: a made-up Mac whose Unsloth Studio models are locked, with
// two graders writing results files and Studio's own window calling its server. Modules read a
// fixture once, so each probe runs macpulse in a process of its own and prints what it found.
const tracing = join(root, "examples/macpulse/fixtures/tracing")

function modulePath(path: string) {
  return JSON.stringify(join(root, path))
}

function probe(body: string) {
  const script = `
    const { createTestApp } = await import(${modulePath("packages/tui/src/index.ts")})
    const { start } = await import(${modulePath("examples/macpulse/app.ts")})
    const { advance } = await import(${modulePath("examples/macpulse/core/scheduler.ts")})
    const { listModels } = await import(${modulePath("examples/macpulse/sources/models/access.ts")})
    const { pick } = await import(${modulePath("examples/macpulse/sources/models/model.ts")})
    const { statusOf } = await import(${modulePath("examples/macpulse/sources/models/status.ts")})
    const { clientsOf } = await import(${modulePath("examples/macpulse/sources/tracing/clients.ts")})
    const { jobs, jobStalled } = await import(${modulePath("examples/macpulse/sources/tracing/jobs.ts")})
    const { keys } = await import(${modulePath("examples/macpulse/ui/keys.ts")})
    const { view } = await import(${modulePath("examples/macpulse/ui/view.ts")})
    start()
    await advance(6500)
    const model = (name) => listModels().find((candidate) => candidate.name === name)
    const screen = () => {
      const app = createTestApp({ fps: 30, view, keys, columns: 200, rows: 56 })
      app.advance(100)
      return app.screen()
    }
    const result = await (async () => { ${body} })()
    console.log(JSON.stringify(result))
    process.exit(0)
  `
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH, MACPULSE_FIXTURE: tracing },
    encoding: "utf8",
  })
  assert.equal(run.stderr, "")
  return JSON.parse(run.stdout) as Record<string, unknown>
}

test("a locked model is busy by its GPU share, and its open connections are counted", () => {
  const found = probe(`
    const coder = model("lab-coder-7b")
    return {
      locked: coder.locked,
      status: statusOf(coder)[0],
      lines: screen().filter((line) => line.includes("activity ")),
    }
  `)
  assert.equal(found.locked, true)
  assert.equal(found.status, "busy")
  assert.deepEqual(
    (found.lines as string[]).map((line) => line.match(/activity [^│]*?(?= {2}|│)/)?.[0]),
    ["activity busy · 6 connections open · GPU 60% · no stats without its key"],
  )
})

test("a locked model with nothing connected and a quiet GPU is idle", () => {
  const found = probe(`
    const embed = model("lab-embed-small")
    pick.id = embed.id
    pick.manual = true
    return {
      locked: embed.locked,
      status: statusOf(embed)[0],
      lines: screen().filter((line) => line.includes("activity ") || line.includes("connected ")),
    }
  `)
  assert.equal(found.locked, true)
  assert.equal(found.status, "idle")
  const lines = found.lines as string[]
  assert.ok(lines.some((line) => line.includes("connected no one")))
  assert.ok(lines.some((line) => line.includes("activity idle · no connections · no stats")))
})

test("a job without done/total in its log counts the lines of its newest results file", () => {
  const found = probe(`
    const job = jobs.get("grade-a")
    return { ...job, stalled: jobStalled(job), screen: screen() }
  `)
  // The run-0519 file is older than the container, so only run-0520 counts.
  assert.equal(found.results, "/Users/sam/evals/grade-a/run-0520/results.jsonl")
  assert.deepEqual(found.mounts, ["/Users/sam/evals/grade-a"])
  assert.equal(found.done, 41)
  assert.equal(found.total, 0)
  assert.equal(found.started, Date.parse("2026-05-20T09:30:00Z"))
  assert.equal(found.at, Date.parse("2026-05-20T09:59:48Z"))
  assert.equal(found.stalled, 0)
  assert.ok(
    (found.screen as string[]).some((line) =>
      line.includes("41 done · last result 18s ago · results.jsonl"),
    ),
  )
})

test("a results file not written for well past its usual wait is stalled", () => {
  const found = probe(`
    const job = jobs.get("grade-b")
    return { ...job, stalled: jobStalled(job), screen: screen() }
  `)
  // A newer *.jsonl outside its mounts is never read.
  assert.equal(found.results, "/Users/sam/evals/grade-b/run-0520/results.jsonl")
  assert.equal(found.done, 40)
  // Forty results in the 41 minutes since 09:00, the last at 09:41; the clock reads 10:00:06.5.
  assert.equal(found.gap, 61.5)
  assert.equal(found.stalled, 1146.5)
  const lines = found.screen as string[]
  assert.ok(lines.some((line) => line.includes("40 done · no new result for 19m")))
  assert.ok(lines.some((line) => line.includes("stuck? it usually writes a result every 1m")))
})

test("a web view is named for the app responsible for it, as its window when that's the server's", () => {
  const found = probe(`return { clients: clientsOf(model("lab-coder-7b")) }`)
  // Studio's window calls Studio's server; Quill Notes' web view calls the model; one web view
  // with no app responsible for it stays WebKit.
  assert.equal(
    found.clients,
    "grade-a (Grader) via Unsloth Studio ×2, grade-b (Grader) via Unsloth Studio, Unsloth Studio window, Quill Notes, WebKit",
  )
})

test("the models panel lists jobs busiest first and says its counts are connections", () => {
  const found = probe(`return { screen: screen() }`)
  const lines = found.screen as string[]
  const a = lines.findIndex((line) => line.includes("▶ grade-a"))
  const b = lines.findIndex((line) => line.includes("▶ grade-b"))
  assert.ok(a > 0 && b > a, "grade-a, with two connections, comes before grade-b")
  assert.ok(lines.some((line) => line.includes("connected grade-a (Grader) via Unsloth Studio ×2")))
})

test("macpulse draws the tracing fixture's screen, cell for cell", () => {
  const result = spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_FIXTURE: tracing,
      COLUMNS: "200",
      LINES: "56",
    },
    encoding: "utf8",
  })
  assert.equal(result.stderr, "")
  assert.equal(result.stdout, readFileSync(join(tracing, "screen.txt"), "utf8"))
})

// Trading, against the trading fixture: two paper agents, one blocked after a reconcile mismatch
// with a position open, their model servers and a fine-tune in progress.
const trading = await import("../../../examples/macpulse/sources/trading.ts")

function journalLine(event: Record<string, unknown>) {
  return `${JSON.stringify(event)}\n`
}

test("a journal folds into state, a line still being written waits for the rest", () => {
  const agent = trading.newAgent("label", "name", "/nowhere", "agent_orders_")
  trading.applyText(
    agent,
    journalLine({
      kind: "agent_session_start",
      identity: { trading_enabled: false, blocked_reason: "reconcile_failed" },
    }) +
      journalLine({
        kind: "order_filled",
        order_kind: "entry",
        strike: 705,
        right: "PUT",
        fill_price: 1.3,
      }) +
      journalLine({ kind: "order_filled", order_kind: "exit", fill_price: 2.73 }) +
      journalLine({ kind: "trade_closed", pnl_usd: 139.62 }) +
      "not json\n" +
      journalLine({ kind: "agent_model_error", failure: "transport: http 400" }) +
      journalLine({ kind: "agent_cycle", latency_ms: 4436 }) +
      '{"kind": "agent_reconcile_retry", "ok": tr',
  )
  assert.equal(agent.enabled, false)
  assert.equal(agent.blocked, "reconcile_failed")
  assert.equal(agent.entries, 1)
  assert.equal(agent.exits, 1)
  assert.deepEqual(agent.open, [])
  assert.equal(agent.closed, 1)
  assert.equal(agent.pnl, 139.62)
  assert.equal(agent.errors, 1)
  assert.equal(agent.latency, 4436)
  trading.applyText(agent, "ue}\n")
  assert.equal(agent.enabled, true, "a clean reconcile retry turns trading back on")
  assert.equal(agent.blocked, "")
  trading.applyText(agent, journalLine({ kind: "reconcile_mismatch" }))
  assert.equal(agent.blocked, "reconcile_failed")
})

test("journals are named by New York's date, across daylight time", () => {
  assert.equal(trading.easternDay(Date.UTC(2026, 11, 15, 4, 59)), "20261214")
  assert.equal(trading.easternDay(Date.UTC(2026, 11, 15, 5, 0)), "20261215")
  assert.equal(trading.easternDay(Date.UTC(2026, 6, 1, 3, 59)), "20260630")
  assert.equal(trading.easternDay(Date.UTC(2026, 6, 1, 4, 0)), "20260701")
})

test("a fine-tune's progress comes from the last tqdm bar, its losses from the last reports", () => {
  const found = trading.parseTrainLog(
    "Training:   1%|  | 7/772 [07:37<13:35:53, 63.99s/it]\rTraining:   1%|  | 8/772 [08:39<13:24:55, 63.21s/it]\n" +
      "optimizer_step=470, train_loss=0.10073, train_nll=0.10073\nval_loss=0.084729, val_nll=0.084729\n",
  )
  assert.equal(found.done, 8)
  assert.equal(found.total, 772)
  assert.equal(found.pace, 63.21)
  assert.equal(found.eta, "13:24:55")
  assert.equal(found.loss, 0.10073)
  assert.equal(found.valLoss, 0.084729)
  assert.equal(found.finished, false)
  assert.equal(trading.parseTrainLog("-- train [full] done -> /x --").finished, true)
})

test("launchctl's listing gives each job's pid, 0 when it is loaded but not running", () => {
  const listed = trading.launchJobs("PID\tStatus\tLabel\n71467\t0\tcom.tgv.a\n-\t1\tcom.tgv.b\n")
  assert.equal(listed.get("com.tgv.a"), 71467)
  assert.equal(listed.get("com.tgv.b"), 0)
  assert.equal(listed.has("com.tgv.c"), false)
})

test("the gateway probe only ever touches the paper port", () => {
  assert.equal(trading.GATEWAY_PORT, 4002)
})

test("the trading panel shows each agent, its servers and the newest fine-tune", () => {
  const { lines, stderr } = snapshot("trading", { MACPULSE_FIXTURE_MISSES: "1" })
  assert.ok(!/launchctl|8091|v1\/models\/status|train|nc -z|jsonl/.test(stderr), stderr)
  const has = (part: string) => lines.some((line) => line.includes(part))
  assert.ok(has("╭ Trading · paper · -$53.40 "))
  assert.ok(has("v1 LoRA   ● up  trading on"))
  assert.ok(has("11:55 hold No setup at this minute;"))
  assert.ok(has("flat · 0 entries · 0 closed +$0.00"))
  assert.ok(has("v2 8-bit  ○ stopped  BLOCKED reconcile_failed"))
  assert.ok(has("open 503C @ 1.61 · 2 entries · 1 closed -$53.40 · 1 err"))
  assert.ok(has("● casey lora :8091   ● oMLX 60 GB/64 GB Demo-30B"))
  assert.ok(has("● omarchy paper :4002 reachable"))
  assert.ok(has("demo-lora-v2 training 48/400 12% · loss 0.421"))
  assert.ok(has(" t  trading page "))
})

test("t opens the trading page: the session, each agent's position, trades and issues", () => {
  const { lines, stderr } = snapshot("trading", {
    MACPULSE_FIXTURE_MISSES: "1",
    MACPULSE_PRESS: "t",
  })
  assert.ok(!/jsonl|yaml/.test(stderr), stderr)
  const has = (part: string) => lines.some((line) => line.includes(part))
  assert.ok(has("ET 12:00:06  in window 09:45–15:15  entries close 15:00 in 2h59m"))
  assert.ok(has("1 open · day -$53.40"))
  assert.ok(has("╭ v2 8-bit · BLOCKED reconcile_failed · -$53.40 "))
  assert.ok(has("Demo-30B · agent-prompt-v2 · 0123abc"))
  assert.ok(has("PDH 506.12 · PDL 499.40 · strikes around 503"))
  assert.ok(has("OPEN SPY 503C 0DTE ×1  long call · in 11:40:00 · held 20m06s"))
  assert.ok(has("fill 1.61 ($161 + $1.05 fee)  conf 0.55"))
  assert.ok(has("stop 1.05 ─"))
  assert.ok(has("● 2.42 target") || has("─ 2.42 target"))
  assert.ok(has("mark 1.94×1.98 +$33.00 (+20.5%) SPY 503.87 · as of 11:56:00 (4m06s ago)"))
  assert.ok(has("time exit 14:45 in 2h44m · flatten 15:30 in 3h29m"))
  assert.ok(has("thesis Reclaim of VWAP"))
  assert.ok(has("TODAY  entries 2/5 · 1 closed · 0W 1L · fees $3.15 · loss stop -$300"))
  assert.ok(has("18% of the daily loss stop used"))
  assert.ok(has("10:15→10:20 505P  1.30→0.80  5m00s  stop"))
  assert.ok(has("1 guard reject · last reconcile_failed"))
  assert.ok(has("shared account: 2 positions not this agent's · 1 fill from other clients"))
  assert.ok(has("╭ Plumbing "))
  assert.ok(has(" t  overview "))
  assert.ok(!has("╭ CPU"), "the page takes the whole screen")
})

test("open positions take their exit plan, marks and working exit from the journal", () => {
  const agent = trading.newAgent("label", "name", "/nowhere", "agent_orders_")
  trading.applyText(
    agent,
    journalLine({
      kind: "agent_plan",
      entry_cutoff: "15:00",
      flatten_time: "15:30",
      cycle_interval_sec: 300,
    }) +
      journalLine({
        kind: "order_filled",
        order_kind: "entry",
        order_id: 7,
        strike: 702,
        right: "PUT",
        fill_price: 2.16,
        commission: 0.83,
        time_et: "12:22:23",
        reason: "Bounce into the broken PDL.",
        confidence: 0.55,
      }) +
      journalLine({
        kind: "agent_exit_plan",
        strike: 702,
        right: "PUT",
        stop_pct: 0.35,
        target_pct: 0.5,
        time_exit: "14:45",
      }) +
      journalLine({
        kind: "agent_position_mark",
        strike: 702,
        right: "PUT",
        bid: 3.1,
        ask: 3.14,
        spy_last: 699.8,
        time_et: "12:27:26",
      }) +
      journalLine({
        kind: "agent_exit_plan_trigger",
        strike: 702,
        right: "PUT",
        bid: 3.28,
        trigger: "target",
        ts_et: "2026-12-14T12:28:26.8-05:00",
      }) +
      journalLine({
        kind: "order_submitted",
        order_id: 8,
        action: "SELL",
        tag: "exit",
        limit: 3.27,
        exit_reason: "exit_plan_target",
      }) +
      journalLine({ kind: "order_state", order_id: 8, status: "PreSubmitted" }) +
      journalLine({ kind: "agent_guard_reject", reason: "position_open" }) +
      journalLine({ kind: "reconcile", foreign: [{}, {}, {}] }),
  )
  const position = agent.open[0]
  assert.ok(position)
  assert.equal(position.stopPct, 0.35)
  assert.equal(position.targetPct, 0.5)
  assert.equal(position.timeExit, "14:45")
  assert.equal(position.mark, 3.28, "the newest bid wins")
  assert.equal(position.markFrom, "target")
  assert.equal(position.markAt, "12:28:26")
  assert.equal(position.spy, 699.8)
  assert.equal(agent.working?.status, "PreSubmitted")
  assert.equal(agent.working?.limit, 3.27)
  assert.equal(agent.rejects, 1)
  assert.equal(agent.foreign, 3)
  trading.applyText(
    agent,
    journalLine({
      kind: "order_filled",
      order_kind: "exit",
      order_id: 8,
      fill_price: 3.28,
      commission: 0.54,
    }) +
      journalLine({
        kind: "trade_closed",
        strike: 702,
        right: "PUT",
        entry_fill_price: 2.16,
        exit_fill_price: 3.28,
        entry_time: "2026-12-14T12:22:23.2-05:00",
        exit_time: "2026-12-14T12:28:38.5-05:00",
        exit_reason: "exit_plan_target",
        pnl_usd: 110.63,
      }),
  )
  assert.deepEqual(agent.open, [])
  assert.equal(agent.working, null)
  assert.equal(agent.trades[0]?.exitAt, "12:28:38")
  assert.equal(agent.trades[0]?.pnl, 110.63)
  assert.equal(Math.round(agent.fees * 100), 137)
  assert.equal(trading.clockSeconds("15:30"), 55800)
  assert.ok(Number.isNaN(trading.clockSeconds("soon")))
  assert.equal(trading.easternSeconds(Date.UTC(2026, 11, 14, 17, 30, 5)), 12 * 3600 + 30 * 60 + 5)
})

test("without trading on this Mac, the aura keeps its column", () => {
  const { lines } = snapshot("demo")
  assert.ok(!lines.some((line) => line.includes("Trading")))
})
