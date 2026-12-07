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
