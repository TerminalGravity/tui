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

const { createTestApp, split } = await import("../src/index.ts")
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
  const lines = screen("2")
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
const { countTrouble, runningOf, shortStatus } =
  await import("../../../examples/macpulse/sources/docker.ts")
const { quiet } = await import("../../../examples/macpulse/sources/processes.ts")
const { showTrouble } = await import("../../../examples/macpulse/sources/trouble.ts")
const { drawAura } = await import("../../../examples/macpulse/ui/aura.ts")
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
  const lines = appsPanel(screen("2"))
  // Quiet apps fill the rows the busy ones leave; what's still unlisted is the rest of them.
  const listed = (name: string) =>
    lines.some((line) => new RegExp(`^│ . (└ )?${name}( |$)`).test(line))
  const unlisted = state.procs.filter((app) => quiet(app) && !listed(app.name))
  assert.ok(unlisted.length < state.procs.filter(quiet).length, "some quiet apps fill the room")
  const appsMemory = state.procs.reduce((sum, app) => sum + app.memory, 0)
  // With every app listed, there's no more line, only the system line.
  assert.equal(unlisted.length, 0, "every quiet app fits on the demo's who page")
  assert.ok(!lines.some((line) => line.startsWith("│+")))
  const rest = state.mem.used - appsMemory
  assert.ok(rest > 0, `rest ${rest}`)
  assert.ok(lines.some((line) => line.startsWith(`│system & wired · ~${bytes(rest)} `)))
  // 44.0 GB used: 30 GB of apps and 14 GB the apps don't account for.
  assert.equal(bytes(state.mem.used), "44.0 GB")
  assert.equal(bytes(rest), "14.0 GB")
})

test("the system line takes no row from the apps when the list fills the panel", () => {
  // On the who page, at 25 rows the twelve apps leave one row spare, at 24 they fill the panel,
  // and at 23 they don't fit.
  for (const rows of [25, 24, 23]) {
    const app = createTestApp({ fps: 30, view, keys, columns: 200, rows })
    app.press("2")
    app.advance(100)
    const lines = appsPanel(app.screen())
    app.press("1")
    const more = lines.findIndex((line) => line.includes("│+"))
    assert.ok(more > 0, "the more line is on screen")
    const kernel = lines.findIndex((line) => line.includes("│   kernel_task "))
    if (rows === 25) {
      assert.equal(kernel, more - 1, "every app is listed")
      assert.ok(lines[more + 1]?.startsWith("│system & wired · ~"))
      continue
    }
    assert.equal(kernel === more - 1, rows === 24, "the line never pushes an app out")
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
  const { lines, stderr } = snapshot("docker-restarting", { MACPULSE_PRESS: "2" })
  assert.equal(stderr, "")
  assert.ok(lines.some((line) => line.includes("│   Docker VM · 2 restarting, 1 exited ")))
  // Running containers have a section of their own, above the apps.
  const section = lines.findIndex((line) => line.includes("│ CONTAINERS "))
  assert.ok(section > 0)
  assert.ok(lines[section + 1]?.includes("notes-db · up 3h "), "running containers listed")
  assert.ok(lines[section + 2]?.includes("web · up 20m · unhealthy "))
  assert.ok(section < lines.findIndex((line) => line.includes("│   Docker VM ")))
})

test("a running container's status reads short", () => {
  assert.equal(shortStatus("Up 21 hours (healthy)"), "up 21h · healthy")
  assert.equal(shortStatus("Up About a minute"), "up 1m")
  assert.equal(shortStatus("Up Less than a second"), "up <1s")
  assert.deepEqual(
    runningOf("a\tUp 2 days\nb\tExited (0) 1 hour ago\nc\tUp 5 minutes (unhealthy)"),
    [
      { name: "a", status: "up 2d", healthy: true },
      { name: "c", status: "up 5m · unhealthy", healthy: false },
    ],
  )
})

test("without Docker running, nothing asks Docker anything", () => {
  const { lines, stderr } = snapshot("no-docker", {
    MACPULSE_FIXTURE_MISSES: "1",
    MACPULSE_PRESS: "2",
  })
  assert.ok(!/docker/i.test(stderr), stderr)
  assert.ok(!lines.some((line) => line.includes("Docker")))
  assert.ok(lines.some((line) => / {2}Tern Notes /.test(line)))
})

test("a host app isn't indented until its model's row is listed above it", () => {
  const sampled = state.procs
  // The first samples: the model is known, but its process is still counted under its app.
  state.procs = sampled.filter((app) => !app.model)
  try {
    const lines = appsPanel(screen("2"))
    assert.ok(!lines.some((line) => line.includes("└")), "no host is indented")
    assert.ok(lines.some((line) => line.includes("│   Unsloth Studio ")))
    assert.ok(lines.some((line) => line.includes("│   Ollama ×2 ")))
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

function probe(body: string, fixture = tracing) {
  const script = `
    const { createTestApp } = await import(${modulePath("packages/tui/src/index.ts")})
    const { start } = await import(${modulePath("examples/macpulse/app.ts")})
    const { advance } = await import(${modulePath("examples/macpulse/core/scheduler.ts")})
    const { listModels } = await import(${modulePath("examples/macpulse/sources/models/access.ts")})
    const { pick } = await import(${modulePath("examples/macpulse/sources/models/model.ts")})
    const { statusOf } = await import(${modulePath("examples/macpulse/sources/models/status.ts")})
    const { clientsOf } = await import(${modulePath("examples/macpulse/sources/tracing/clients.ts")})
    const { jobs, jobStalled } = await import(${modulePath("examples/macpulse/sources/tracing/jobs.ts")})
    const { showTrouble } = await import(${modulePath("examples/macpulse/sources/trouble.ts")})
    const { drawAura } = await import(${modulePath("examples/macpulse/ui/aura.ts")})
    const { keys } = await import(${modulePath("examples/macpulse/ui/keys.ts")})
    const { view } = await import(${modulePath("examples/macpulse/ui/view.ts")})
    start()
    await advance(6500)
    const model = (name) => listModels().find((candidate) => candidate.name === name)
    const screen = (press = "") => {
      const app = createTestApp({ fps: 30, view, keys, columns: 200, rows: 56 })
      for (const key of press.split(" ").filter(Boolean)) {
        app.press(key)
      }
      app.advance(100)
      return app.screen()
    }
    const result = await (async () => { ${body} })()
    console.log(JSON.stringify(result))
    process.exit(0)
  `
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH, MACPULSE_FIXTURE: fixture },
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

// The aura column: a capped plasma band, then what's generating now, then a fact. The demo is
// generating, the tracing fixture's model is busy behind its key, and the idle fixture's model
// finished a run four seconds before the snapshot. The aura page draws a tall one; these are the
// column the machine view gave it, two tenths of its bottom row, drawn on its own.
function auraColumn(lines: string[]) {
  const top = lines.findIndex((line) => line.includes("╭ GPU aur"))
  assert.ok(top >= 0, "the aura panel is on screen")
  const left = lines[top]?.indexOf("╭ GPU aur") ?? 0
  const right = lines[top]?.indexOf("╮", left) ?? 0
  const rows: string[] = []
  for (let at = top + 1; at < lines.length; at++) {
    const line = lines[at] ?? ""
    if (line[left] === "╰") {
      break
    }
    assert.equal(line[left], "│", `the left border holds on row ${at}`)
    assert.equal(line[right], "│", `the right border holds on row ${at}`)
    rows.push(line.slice(left + 1, right))
  }
  return rows
}

function bandRows(column: string[]) {
  return column.filter((row) => /^▀+$/.test(row)).length
}

/** The aura's column in the machine view as it was, under a header and a warning's `banner`. */
function auraRect(columns: number, rows: number, banner: number) {
  const body = { x: 0, y: 1 + banner, columns, rows: rows - 2 - banner }
  const [, , bottom] = split(body, "rows", [-3, 8, -6])
  const [, , aura] = bottom ? split(bottom, "columns", [-4, -4, -2]) : []
  assert.ok(aura)
  return aura
}

function sized(columns: number, rows: number) {
  const rect = auraRect(columns, rows, showTrouble() ? 2 : 0)
  const app = createTestApp({ fps: 30, columns, rows, view: (frame) => drawAura(frame, rect) })
  app.advance(100)
  return app.screen()
}

// The fixtures' cards are drawn in a process of their own, since asking the models again above
// moved their live numbers here.
function cardOf(fixture: string, columns = 200, rows = 56) {
  const rects = [auraRect(columns, rows, 0), auraRect(columns, rows, 2)]
  const found = probe(
    `const rect = ${JSON.stringify(rects)}[showTrouble() ? 1 : 0]
    const app = createTestApp({ fps: 30, columns: ${columns}, rows: ${rows}, view: (frame) => drawAura(frame, rect) })
    app.advance(100)
    return { screen: app.screen() }`,
    join(root, "examples/macpulse/fixtures", fixture),
  )
  return auraColumn(found.screen as string[]).map((row) => row.trimEnd())
}

function demoCard(columns = 200, rows = 56) {
  return cardOf("demo", columns, rows)
}

test("the now generating card names the model, who it works for, its speed and its context", () => {
  const card = demoCard()
  const header = card.findIndex((row) => row.startsWith("▶ NOW GENERATING"))
  assert.ok(header > 0, "the card is under the band")
  assert.equal(card[header + 1], "demo-coder-14b")
  assert.equal(card[header + 2], "for eval-batch (Bench Runner)")
  // 42.0 in the three-row digits, and the unit beside them.
  assert.deepEqual(card.slice(header + 3, header + 6), [
    "█ █ ▀▀█   █▀█",
    "▀▀█ █▀▀   █ █",
    "  ▀ ▀▀▀ ▀ ▀▀▀ tok/s",
  ])
  assert.ok(
    card.some((row) => /^6\.5K ━+●─+ 16K ctx$/.test(row)),
    "slot 0's 6,120 + 414 tokens of its 16K window",
  )
  assert.ok(!card[header]?.includes("more"), "only one model is generating")
  assert.ok(card.at(-4)?.startsWith("✦ "), "the fact stays at the bottom")
})

test("the aura page's tall panel keeps the card, without the facts", () => {
  const { lines, stderr } = snapshot("demo", { MACPULSE_PRESS: "9" })
  assert.equal(stderr, "")
  assert.ok(lines.some((line) => line.includes("╭ GPU aura ─")))
  assert.ok(!lines.some((line) => line.includes("GPU aura · fun facts")))
  const card = auraColumn(lines).map((row) => row.trimEnd())
  const header = card.findIndex((row) => row.startsWith("▶ NOW GENERATING"))
  assert.ok(header > 10, "the plasma takes more than the band's ten rows")
  assert.equal(card[header + 1], "demo-coder-14b")
  assert.ok(lines.some((line) => line.includes("Fun facts · f next")))
})

test("with several generating, the card shows the fastest and counts the rest", () => {
  const second = listModels().find((model) => model.name === "demo-chat:3b")
  assert.ok(second)
  const rate = second.rate
  second.rate = 12.5
  try {
    const card = auraColumn(sized(200, 56)).map((row) => row.trimEnd())
    const header = card.findIndex((row) => row.startsWith("▶ NOW GENERATING"))
    assert.ok(card[header]?.endsWith("+1 more"), card[header])
    assert.equal(card[header + 1], "demo-coder-14b")
  } finally {
    second.rate = rate
  }
})

test("a busy model whose stats are locked says so instead of a speed", () => {
  const card = cardOf("tracing")
  const header = card.findIndex((row) => row.startsWith("▶ NOW BUSY"))
  assert.ok(header > 0, "the card says busy")
  assert.deepEqual(card.slice(header + 1, header + 3), [
    "lab-coder-7b",
    "for grade-a (Grader) & 4 others",
  ])
  assert.equal(card[header + 3], "busy · 6 connections · speed hidden")
  assert.match(card[header + 4] ?? "", /^GPU ━+●─+ 60%$/)
  assert.ok(!card.some((row) => row.includes("tok/s")), "no speed is made up")
})

test("with nothing generating, the card is calm: what's loaded and the last run", () => {
  const card = cardOf("idle")
  const header = card.findIndex((row) => row.startsWith("◦ NOTHING GENERATING"))
  assert.ok(header > 0, "the card says nothing is generating")
  assert.deepEqual(card.slice(header + 1, header + 4), [
    "2 models loaded, all quiet",
    "last demo-coder-14b",
    // Forty tokens a second, last decoded at 15:00:02; the clock reads 15:00:06.5.
    "40.0 tok/s, 4s ago",
  ])
  assert.ok(!card.some((row) => row.includes("NOW ")))
})

test("the aura is a band of at most ten rows, however tall the screen", () => {
  assert.equal(bandRows(demoCard()), 10)
  assert.equal(bandRows(demoCard(200, 80)), 10)
  // Shorter screens give the card its rows first, down to a six-row band.
  assert.equal(bandRows(demoCard(140, 40)), 6)
})

test("a narrow aura column drops the card's extras, never its borders", () => {
  const medium = demoCard(140, 40)
  assert.ok(medium.includes("▶ NOW GENERATING"))
  assert.ok(medium.includes("  ▀ ▀▀▀ ▀ ▀▀▀ tok/s"), "28 columns still fit the big digits")
  assert.ok(medium.some((row) => row.startsWith("for eval-batch (Bench Run")))
  // At 22 columns the speed takes one line, and the context bar still fits.
  const narrow = demoCard(120, 36)
  assert.ok(narrow.includes("▶ NOW GENERATING"))
  assert.ok(narrow.includes("42.0 tok/s"), "the speed on one line")
  assert.ok(!narrow.some((row) => row.includes("▀▀▀ tok/s")))
  assert.ok(narrow.some((row) => /^6\.5K ━+●─+ 16K ctx$/.test(row)))
  assert.equal(bandRows(narrow), 6)
  // With two rows to spare, the model and its speed are what's left.
  const tight = demoCard(100, 30)
  const name = tight.indexOf("demo-coder-14b")
  assert.ok(name > 0)
  assert.equal(tight[name + 1], "42.0 tok/s")
  assert.equal(bandRows(tight), 6)
  // Smaller still, whatever is left of the card sits inside the panel's borders.
  for (const [columns, rows] of [
    [80, 24],
    [60, 20],
  ] as const) {
    const column = auraColumn(sized(columns, rows))
    assert.ok(column.length > 0, `${columns}×${rows} has an aura panel`)
  }
})

test("macpulse steps an idle GPU's aura four times a second and a busy one every frame", async () => {
  const { stepEvery } = await import("../../../examples/macpulse/ui/aura.ts")
  assert.equal(stepEvery(0), 250)
  assert.equal(stepEvery(0.1), 100)
  assert.equal(stepEvery(0.8), 0)
})

function usage(name: string, memory: number, cpu: number) {
  return {
    name,
    memory,
    cpu,
    count: 1,
    gpu: 0,
    power: 0,
    model: "",
    system: false,
    pids: [],
    bundle: "",
  }
}

test("macpulse pins apps using half a core or more and says what a busy macOS daemon does", async () => {
  const { pinHogs } = await import("../../../examples/macpulse/ui/apps.ts")
  const { daemonPurpose } = await import("../../../examples/macpulse/sources/daemons.ts")
  const byMemory = [
    usage("Browser", 8e9, 3),
    usage("Editor", 2e9, 60),
    usage("Chat", 1e9, 1),
    usage("duetexpertd", 4e7, 80),
  ]
  assert.deepEqual(
    pinHogs(byMemory).map((row) => row.name),
    ["duetexpertd", "Editor", "Browser", "Chat"],
  )
  assert.equal(pinHogs(byMemory.slice(0, 1))[0]?.name, "Browser")
  assert.equal(daemonPurpose("duetexpertd"), "Siri suggestions, learning app use")
  assert.equal(daemonPurpose("someone-elses-tool"), "")
})

test("another macpulse polling a model server isn't listed as using the model", async () => {
  const { isMacpulse } = await import("../../../examples/macpulse/sources/tracing/clients.ts")
  assert.ok(isMacpulse("macpulse"))
  assert.ok(isMacpulse("node · macpulse"))
  assert.ok(!isMacpulse("node · notes-app"))
})

test("macpulse lists what serves outside any app, lowest port first, one port a server", async () => {
  const { listServers, servers } =
    await import("../../../examples/macpulse/sources/tracing/clients.ts")
  const { appOfPid, isSystem } = await import("../../../examples/macpulse/sources/processes.ts")
  const saved = state.procs
  state.procs = [
    { ...usage("python · webhook", 4e7, 0) },
    { ...usage("Notes", 3e8, 1), bundle: "/Applications/Notes.app" },
    { ...usage("mDNSResponder", 1e7, 0), system: true },
    { ...usage("node · macpulse", 2e8, 5) },
    { ...usage("tunnel", 3e7, 0) },
  ]
  for (const [pid, name] of [
    [11, "python · webhook"],
    [12, "Notes"],
    [13, "mDNSResponder"],
    [14, "node · macpulse"],
    [15, "tunnel"],
  ] as const) {
    appOfPid.set(pid, name)
  }
  try {
    listServers(
      new Map([
        [11, [8797]],
        [12, [7265]],
        [13, [53]],
        [14, [4870]],
        [15, [20241, 20242, 61000]],
      ]),
    )
    assert.deepEqual(servers, [
      { port: 8797, name: "python · webhook" },
      { port: 20241, name: "tunnel" },
    ])
  } finally {
    state.procs = saved
    appOfPid.clear()
  }
  assert.ok(!isSystem("cloudflared", "cloudflared"), "a tunnel run as root is still the user's")
  assert.ok(isSystem("logd", "logd"))
})

test("the GPU panel names who is on the GPU, and who was last when nobody is", async () => {
  const { lastOnGpu, onGpu } = await import("../../../examples/macpulse/ui/gpu.ts")
  const apps = [
    { ...usage("Browser", 8e9, 3), gpu: 0.02 },
    { ...usage("local model", 3e10, 10), gpu: 0.6, model: "coder-14b" },
    { ...usage("Editor", 1e9, 1), gpu: 0.004 },
  ]
  assert.deepEqual(
    onGpu(apps, 1000).map((app) => app.model || app.name),
    ["coder-14b", "Browser"],
  )
  assert.deepEqual({ ...lastOnGpu }, { name: "coder-14b", at: 1000 })
  assert.deepEqual(onGpu(apps.slice(2), 5000), [])
  assert.equal(lastOnGpu.name, "coder-14b", "nobody on it keeps who was last")
})

test("macpulse says which app is in front, in the header and on its row", async () => {
  const { pidOf } = await import("../../../examples/macpulse/sources/focus.ts")
  assert.equal(pidOf('"Notes" ASN:0x0-0x1: (in front)\n    pid = 3300 type="Foreground"'), 3300)
  assert.equal(pidOf("[ NULL ]"), 0)
  const { lines } = snapshot("demo", { MACPULSE_PRESS: "2" })
  assert.ok(lines[1]?.includes("▸ in Tern Notes"))
  assert.ok(lines.some((line) => line.includes("│ ▸ Tern Notes ")))
  const unknown = snapshot("tracing", { MACPULSE_PRESS: "2" }).lines.join("\n")
  assert.ok(
    !unknown.includes("▸ in ") && !unknown.includes("│ ▸ kernel_task"),
    "no app in front is no mark, not pid 0's",
  )
})

// ps's %cpu decays, and reads 0 for a daemon that works in bursts between samples; the CPU time
// it gained since the last sample still counts.
test("macpulse counts a bursty process's CPU time, not only ps's %cpu", async () => {
  const { cpuSeconds, processCpu } = await import("../../../examples/macpulse/sources/processes.ts")
  assert.equal(cpuSeconds("0:01.50"), 1.5)
  assert.equal(cpuSeconds("1504:13.89"), 90253.89)
  assert.equal(cpuSeconds("2:03:04.00"), 7384)
  assert.equal(cpuSeconds("1-00:00:01.00"), 86401)
  assert.equal(Math.round(processCpu(0, 106.6, 100, 10)), 66)
  assert.equal(processCpu(12, 100, 100, 10), 12)
  assert.equal(processCpu(3, 500, undefined, 10), 3)
  assert.equal(processCpu(0, 101, 100, 0.1), 0)
})

// Unsloth Studio and omp, against the studio-omp fixture: Studio runs an MLX model in a worker of
// its own, oMLX's menu bar app watches its server, and an omp session uses oMLX's model.
const studioOmp = join(root, "examples/macpulse/fixtures/studio-omp")

test("a model Unsloth Studio runs in its own MLX worker is found, named by Studio's log", () => {
  const found = probe(
    `const studio = listModels().find((one) => one.owner === "Unsloth Studio")
    return studio && { name: studio.name, engine: studio.engine, pid: studio.pid, quant: studio.quant, params: studio.params, size: studio.size, endpoint: studio.endpoint }`,
    studioOmp,
  )
  // The log loaded Old-8B, unloaded it, then loaded Demo-30B: the last one loaded is the one held.
  assert.deepEqual(found, {
    name: "Demo-30B-A3B-oQ4e",
    engine: "MLX",
    pid: 902,
    quant: "oQ4e",
    params: "30B-A3B",
    size: 17000000 * 1024,
    endpoint: "http://127.0.0.1:8888",
  })
})

test("an omp session is named by its title, and a server's own app is listed once, last", () => {
  const found = probe(
    `return { clients: clientsOf(model("Demo-35B-A3B-oQ8e-mtp")), status: model("Demo-35B-A3B-oQ8e-mtp").status, screen: screen(), aura: screen("9") }`,
    studioOmp,
  )
  // omp holds two connections and oMLX's app three: each is one caller, and the app comes last.
  assert.equal(found.clients, "omp · Harness: make the broker reconnect, oMLX app")
  // oMLX says a request is running; omp's own record of its last reply gives the speed.
  assert.equal(found.status, "busy")
  const lines = found.screen as string[]
  assert.ok(
    lines[1]?.includes("omp · Harness: make the broker reconnect  →  Demo-35B-A3B-oQ8e-mtp"),
  )
  // On the aura page, the generating card says the same.
  const aura = found.aura as string[]
  assert.ok(
    aura.some((line) => line.includes("│for omp · Harness")),
    "the generating card",
  )
  assert.ok(aura.some((line) => line.includes("busy · last reply 83.3 tok/s")))
})

test("omp's title loses its icon glyph and stays one short line", async () => {
  const { ompTitle } = await import("../../../examples/macpulse/sources/tracing/omp.ts")
  assert.equal(
    ompTitle(JSON.stringify({ type: "title", title: "\u{f0070} IBKR:\nfix\u202e it" })),
    "IBKR: fix it",
  )
  assert.equal(ompTitle(`{"type":"title","title":"${"a".repeat(80)}"}`).length, 48)
  assert.equal(ompTitle('{"type":"session","cwd":"/tmp"}'), "")
  assert.equal(ompTitle("not json"), "")
})

test("omp's worker daemon is part of its session, not a session of its own", async () => {
  const { agentCli } = await import("../../../examples/macpulse/sources/tracing/sessions.ts")
  assert.equal(agentCli("/Users/demo/.local/bin/omp", "omp"), "omp")
  assert.equal(
    agentCli("/Users/demo/.local/bin/omp", "/Users/demo/.local/bin/omp __omp_worker_daemon"),
    "",
  )
})

// An agent's replies, read from the end of omp's session file. A reply's own numbers come after
// its conversation, where a look-alike key in the conversation is escaped or nested in a tool's
// arguments, so only the reply's are read.
test("an omp reply's numbers come from its own metadata, never from its conversation", async () => {
  const { compactionOf, startedOf, turnOf, turnRate } =
    await import("../../../examples/macpulse/sources/tracing/turns.ts")
  const content = [
    {
      type: "thinking",
      thinking: 'a "provider":"fake","model":"x","usage":{"input":9',
      duration: 1,
    },
    { type: "toolCall", arguments: { duration: 5, completedAt: 7 } },
  ]
  const reply = JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content,
      provider: "omlx",
      model: "Qwen4-35B",
      usage: { input: 400, output: 1000, cacheRead: 40000 },
      stopReason: "toolUse",
      duration: 11000,
      ttft: 1000,
      completedAt: 5000,
    },
  })
  const turn = turnOf(reply)
  assert.deepEqual(turn, {
    end: 5000,
    ms: 11000,
    ttft: 1000,
    output: 1000,
    context: 41400,
    stop: "toolUse",
    input: 400,
    cached: 40000,
    reasoning: 0,
    prompt: 0,
    overhead: 0,
    schemas: 0,
    epoch: -1,
  })
  assert.equal(turn && turnRate(turn), 100)
  // A user's message, a reply cut short and a huge line with no metadata are no replies.
  assert.equal(
    turnOf(JSON.stringify({ type: "message", message: { role: "user", content } })),
    undefined,
  )
  assert.equal(turnOf(reply.slice(0, reply.indexOf('"usage"'))), undefined)
  assert.equal(
    turnOf(
      `{"type":"message","message":{"role":"assistant","content":"${"x".repeat(1_000_000)}"}}`,
    ),
    undefined,
  )

  const squeeze = JSON.stringify({
    type: "compaction",
    timestamp: "2026-04-20T09:50:00.000Z",
    summary: '"tokensBefore":1,"tokensAfter":2',
    tokensBefore: 60000,
    tokensAfter: 25000,
  })
  assert.deepEqual(compactionOf(squeeze), {
    at: Date.parse("2026-04-20T09:50:00.000Z"),
    before: 60000,
    after: 25000,
  })
  assert.equal(compactionOf(reply), undefined)
  assert.equal(
    startedOf("/s/-code/2026-12-09T17-15-22-543Z_01a2.jsonl"),
    Date.parse("2026-12-09T17:15:22.543Z"),
  )
  assert.equal(startedOf("/s/notes.jsonl"), 0)
})

test("the story band tells who drives a model, how full its context is and how often it was squeezed", () => {
  const found = probe(`return { screen: screen() }`, studioOmp)
  const lines = found.screen as string[]
  const story = lines.findIndex((line) =>
    line.includes("omp · Harness: make the broker reconnect  →  Demo-35B-A3B-oQ8e-mtp"),
  )
  assert.equal(story, 1, "right under the header")
  assert.ok(lines[1]?.includes("generating"))
  assert.ok(lines[2]?.includes("ctx ▰▰▰▰▰▰▰▰▱▱ 55.5K of 64K"))
  assert.ok(lines[2]?.includes("compacted 2× in 20m, last 57.5K → 24.0K"))
  assert.ok(lines[2]?.includes("last reply 83 tok/s, first token 2.0s"))
  // The replies' timeline: the context climbing and cut at the compaction, and each reply.
  const timeline = lines.findIndex((line) => line.includes("replies · last 10m"))
  assert.ok(timeline > 0)
  assert.ok(lines.slice(timeline, timeline + 3).some((line) => line.includes("✂")))
  assert.ok(lines.slice(timeline, timeline + 16).some((line) => line.includes("10m ago")))
  // Under it, the replies, newest first, with the compaction where it happened.
  assert.ok(lines.some((line) => /09:59:28 +20\.0s +2\.0s +1\.5K +83 +55\.5K +done/.test(line)))
  assert.ok(lines.some((line) => line.includes("✂ compacted 57.5K → 24.0K")))
})

test("without an agent's replies there is no story band", () => {
  const found = probe(`return { screen: screen() }`)
  const lines = found.screen as string[]
  assert.ok(!lines.some((line) => line.includes("replies · last 10m")))
  assert.ok(!lines[1]?.includes("▌"))
})

function ompReply(stop: string, output: number, end: number) {
  return JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: [],
      provider: "omlx",
      model: "m",
      usage: { input: output ? 100 : 0, output, cacheRead: output ? 30000 : 0 },
      stopReason: stop,
      duration: output ? 9000 : 0,
      ttft: output ? 500 : 0,
      completedAt: end,
    },
  })
}

test("a stopped reply counts nothing: the context and speed are the last real reply's", async () => {
  const { turnOf } = await import("../../../examples/macpulse/sources/tracing/turns.ts")
  const { lastMeasured } = await import("../../../examples/macpulse/ui/turns.ts")
  const real = turnOf(ompReply("toolUse", 900, 1000))
  const stopped = turnOf(ompReply("aborted", 0, 2000))
  assert.equal(stopped?.ms, 0)
  const work = { turns: [real, stopped], compactions: [] } as never
  assert.equal(lastMeasured(work), real)
})

test("omp lines from other shapes still read: compaction counts in any order, hyphens, exponents", async () => {
  const { compactionOf, turnOf } =
    await import("../../../examples/macpulse/sources/tracing/turns.ts")
  const { ompTitle } = await import("../../../examples/macpulse/sources/tracing/omp.ts")
  const squeeze = compactionOf(
    '{"type":"compaction","timestamp":"2026-04-20T09:50:00.000Z","tokensAfter":20000,"summary":"x","tokensBefore":60000}',
  )
  assert.deepEqual(squeeze && [squeeze.before, squeeze.after], [60000, 20000])
  const reply = turnOf(
    '{"type":"message","message":{"role":"assistant","content":[],"provider":"anthropic","model":"m","usage":{"input":100,"output":200,"cacheRead":3000,"cacheWrite":700},"stopReason":"stop-sequence","duration":1.2e4,"ttft":5e2,"completedAt":9000}}',
  )
  assert.equal(reply?.stop, "stop-sequence")
  assert.equal(reply?.ms, 12000)
  assert.equal(reply?.ttft, 500)
  assert.equal(reply?.context, 100 + 3000 + 700 + 200, "what was written to the cache counts")
  // Half of a broken pair never reaches the screen.
  assert.equal(ompTitle('{"type":"title","title":"\\ud83d broken"}'), "broken")
})

test("a pulsing colour is a style's hex colour, not a packed number read as white", async () => {
  const { hexColor } = await import("../../../examples/macpulse/core/theme.ts")
  assert.equal(hexColor(1, 0.5, 0), "#ff8000")
  assert.equal(hexColor(-1, 2, 0.2), "#00ff33")
})
