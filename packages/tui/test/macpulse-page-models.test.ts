import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import type { Key } from "../src/index.ts"

// macpulse's models page, on 6, against the page-models fixture: a 128 GB Mac with a 108 GB GPU
// cap, 18 GB free, an idle 58 GB oMLX model loaded, Chrome and Slack open, and models in oMLX,
// Ollama, LM Studio and the Hugging Face cache, two of them in both oMLX and the cache. omp's
// agent.db and macpulse's own speeds file say how fast some have been.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-models")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { models } = await import("../../../examples/macpulse/sources/models/model.ts")
const { fitOf, library, libraryRows, refreshLibrary } =
  await import("../../../examples/macpulse/sources/models/library.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { modelsPage, modelsTyping } = await import("../../../examples/macpulse/ui/page-models.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

register(modelsPage)
start()
await advance(6500)
await refreshLibrary()

const GB = 1024 ** 3

// While the filter is typed, the page takes every key first, q and the digits too: keys.ts
// quits on q before a page sees it, so this routes keys as it needs to.
function routed(key: Key) {
  return (!key.mouse && modelsTyping() && modelsPage.keys(key)) || keys(key)
}

/** The models page as it opens, sorted by size, with nothing filtered. */
function open(columns = 236, rows = 60) {
  ui.view = "work"
  ui.help = false
  ui.confirm = null
  const app = createTestApp({ fps: 30, view, keys: routed, columns, rows })
  app.press("6")
  if (modelsTyping()) {
    app.press("escape")
  }
  app.press("escape")
  for (let at = 0; at < 4 && !has(app.screen(), "sort: size"); at++) {
    app.press("s")
  }
  app.press("home")
  return app
}

function has(lines: string[], value: string) {
  return lines.some((one) => one.includes(value))
}

function line(lines: string[], value: string) {
  return lines.find((one) => one.includes(value)) ?? ""
}

/** Picks the model whose name matches, by filtering down to it. */
function pick(app: ReturnType<typeof open>, name: string) {
  app.type(`/${name}`)
  app.press("enter")
}

function entry(name: string) {
  const row = libraryRows().find((one) => one.entry.name === name)
  assert.ok(row, `${name} is in the library`)
  return row
}

test("the library lists every engine's models once, a model two engines keep as one row", () => {
  const app = open()
  const screen = app.screen()
  assert.ok(has(screen, "Library · 10 models"), "the cache's unfinished download isn't listed")
  assert.ok(has(screen, "oMLX 3  ·  Ollama 2  ·  LM Studio 3  ·  HF cache 4"))
  // In oMLX and the Hugging Face cache by name, and by the repo oMLX says it came from.
  const q4 = line(screen, "Qwen4-35B-A3B-oQ4e-mtp")
  assert.match(q4, /oMLX \+1\s+MLX oQ4e\s+35B-A3B\s+34 GB/)
  assert.match(line(screen, "bge-small-en-v1.5-f16"), /oMLX \+1\s+GGUF f16/)
  assert.equal(libraryRows().filter((row) => /Qwen4-35B-A3B-oQ4e/.test(row.entry.name)).length, 1)
  assert.deepEqual(entry("Qwen4-35B-A3B-oQ4e-mtp").entry.engines, ["oMLX", "HF cache"])
  // Ollama's tags, LM Studio's list and the cache's folders, each with its format and quant.
  assert.match(line(screen, "qwen3:8b"), /Ollama\s+GGUF Q4_K_M\s+8\.2B\s+4\.9 GB/)
  assert.match(line(screen, "Inkling 2 Mini"), /LM Studio\s+MLX 6bit\s+16 GB/)
  assert.match(line(screen, "GLM-5-Air-106B-A12B-6bit"), /HF cache\s+MLX 6bit\s+106B-A12B\s+88 GB/)
  // The loaded one says so, with what it holds.
  assert.match(line(screen, "Qwen4-35B-A3B-oQ8e-mtp"), /61 GB\s+● 58 GB\s+29m ago/)
  app.press("down")
  app.press("down")
  app.press("down")
  const details = app.screen()
  assert.ok(has(details, "~/.omlx/models/Qwen4-35B-A3B-oQ4e-mtp"))
  assert.ok(has(details, "models--mlx-community--Qwen4-35B-A3B-oQ4e-mtp"))
})

test("sizes line up on the right, biggest first", () => {
  const screen = open().screen()
  const ends = ["123 GB", "88 GB", "4.9 GB", "464 MB", "64 MB"].map((size) => {
    const row = line(screen, ` ${size} `)
    return row.indexOf(` ${size} `) + size.length + 1
  })
  assert.ok(
    ends.every((end) => end === ends[0]),
    `sizes end in one column: ${ends.join(", ")}`,
  )
  const names = libraryRows()
    .toSorted((a, b) => b.entry.size - a.entry.size)
    .map((row) => row.entry.name)
  const order = names.map((name) => screen.findIndex((one) => one.includes(`  ${name}  `)))
  assert.deepEqual(
    order,
    order.toSorted((a, b) => a - b),
  )
})

test("speeds come from omp's model_perf and macpulse's own runs", () => {
  const app = open()
  const screen = app.screen()
  // 392763 tokens in 5083 s, and 373 s to first tokens over 157 replies.
  assert.match(line(screen, "Qwen4-35B-A3B-oQ8e-mtp"), /77\.3\s+2\.4 s/)
  // Two omp keys for one Ollama tag add up: 1144 tokens in 19.7 s, 4.9 s to first over 4.
  assert.match(line(screen, "qwen3:8b"), /57\.9\s+1\.2 s/)
  const q8 = entry("Qwen4-35B-A3B-oQ8e-mtp").entry
  assert.equal(q8.omp?.samples, 157)
  assert.ok(Math.abs((q8.omp?.rate ?? 0) - 392763 / 5083.26302) < 0.01)
  assert.equal(q8.runs?.count, 3)
  pick(app, "oq8e")
  const details = app.screen()
  assert.ok(has(details, "best 80.2 · median 77.0 · last 74.1 tok/s  (3 runs)"))
  assert.ok(has(details, "77.3 tok/s · first token 2.4 s  (157 replies)"))
  assert.ok(has(details, "last used  29m ago · omp"))
  // A cloud model in omp's table isn't on this Mac and isn't listed.
  assert.ok(!has(details, "claude-haiku"))
})

test("the planner's budget: free, what could be let go, and the GPU's cap", () => {
  const screen = open().screen()
  assert.ok(has(screen, "free 18 GB + reclaimable 72 GB of GPU cap 108 GB"))
  assert.ok(has(screen, "idle Qwen4-35B-A3B-oQ8e-mtp 58 GB · Google Chrome 9.7 GB · Slack 4.3 GB"))
})

test("a model that fits now, and one already loaded", () => {
  const app = open()
  pick(app, "qwen3:8b")
  assert.ok(has(app.screen(), "fits now · needs ~6.1 GB of 18 GB free"))
  assert.ok(has(app.screen(), "l loads it in Ollama"))
  assert.equal(fitOf(entry("qwen3:8b").entry).verdict, "fits")
  app.press("escape")
  pick(app, "oq8e")
  assert.ok(has(app.screen(), "loaded · holds 58 GB"))
  assert.ok(has(app.screen(), "in oMLX now · idle"))
})

test("a model that fits once something is let go says what, and how much it frees", () => {
  const app = open()
  pick(app, "oq4e")
  assert.ok(has(app.screen(), "fits if you unload Qwen4-35B-A3B-oQ8e-mtp (frees 58 GB)"))
  const fit = fitOf(entry("Qwen4-35B-A3B-oQ4e-mtp").entry)
  assert.equal(fit.verdict, "unload")
  assert.ok(fit.need > 39 * GB && fit.need < 41 * GB, "34 GB × 1.05 and 4 GB for a 128K window")
  assert.deepEqual(
    fit.let.map((one) => one.name),
    ["Qwen4-35B-A3B-oQ8e-mtp"],
  )
  // Short by a little, quitting Chrome gives back less than unloading the model would.
  app.press("escape")
  pick(app, "inkling")
  assert.ok(has(app.screen(), "fits if you quit Google Chrome (9.7 GB)"))
  assert.ok(has(app.screen(), "l loads it in LM Studio"))
})

test("a model that won't fit says why, with numbers", () => {
  const app = open()
  pick(app, "glm")
  // Wrapped in the planner: the words run on to the next line.
  const words = app
    .screen()
    .map((one) => one.slice(one.lastIndexOf("│ ", one.length - 3) + 2, -1).trim())
    .join(" ")
  assert.ok(
    words.includes(
      "won't fit: needs ~93 GB, the GPU cap is 108 GB and 18 GB is held by macOS and busy apps",
    ),
  )
  app.press("escape")
  pick(app, "235b")
  assert.ok(has(app.screen(), "won't fit: needs ~130 GB, more than the GPU cap of 108 GB"))
  const details = app.screen()
  assert.ok(has(details, "about 130 GB: 123 GB on disk × 1.05, plus ~1.0 GB for the KV cache"))
})

test("s sorts by size, speed, last used and name", () => {
  const app = open()
  const first = () => line(app.screen(), "▸")
  assert.ok(first().includes("Qwen4 235B A22B"))
  app.press("s")
  assert.ok(has(app.screen(), "sort: speed"))
  assert.ok(has(app.screen(), "↓ tok/s"))
  assert.ok(first().includes("Qwen4-35B-A3B-oQ8e-mtp"), "77.3 tok/s is the fastest")
  app.press("s")
  assert.ok(has(app.screen(), "sort: last used"))
  assert.ok(first().includes("Qwen4-35B-A3B-oQ8e-mtp"), "used 29 minutes ago")
  app.press("down")
  assert.ok(first().includes("qwen4:35b-a3b"), "then two days ago")
  app.press("s")
  assert.ok(has(app.screen(), "sort: name"))
  assert.ok(has(app.screen(), "name ↑"))
  app.press("home")
  assert.ok(first().includes("bge-small-en-v1.5-f16"))
  app.press("s")
  assert.ok(has(app.screen(), "sort: size"))
})

test("/ filters by what's typed, q included, and esc clears it", () => {
  const app = open()
  app.type("/qwen")
  let screen = app.screen()
  assert.ok(has(screen, "Library · 5 of 10 · /qwen▏"))
  assert.ok(has(screen, "⏎ done"))
  assert.ok(!has(screen, "Inkling 2 Mini"))
  assert.ok(has(screen, "qwen3:8b"))
  app.press("enter")
  screen = app.screen()
  assert.ok(has(screen, "Library · 5 of 10 · /qwen"))
  assert.ok(has(screen, "/ filter: qwen"))
  app.press("escape")
  assert.ok(has(app.screen(), "Library · 10 models"))
  app.type("/nothing like it")
  assert.ok(has(app.screen(), "Nothing matches “nothing like it”. Esc clears the filter."))
  app.press("escape")
  assert.ok(has(app.screen(), "Library · 10 models"))
})

test("enter shows and hides the details; a click picks a row and the wheel moves", () => {
  const app = open()
  assert.ok(has(app.screen(), "context    model max 256K"))
  app.press("enter")
  assert.ok(has(app.screen(), "⏎ shows the picked model's details"))
  app.press("enter")
  assert.ok(has(app.screen(), "context    model max 256K"))
  const at = app.find("Inkling 2 Mini")
  assert.ok(at)
  app.click(at.x, at.y)
  assert.ok(line(app.screen(), "▸").includes("Inkling 2 Mini"))
  assert.ok(has(app.screen(), "fits if you quit Google Chrome"))
  app.wheel(at.x, at.y, "down")
  assert.ok(line(app.screen(), "▸").includes("qwen3:8b"))
  app.wheel(at.x, at.y, "up")
  app.wheel(at.x, at.y, "up")
  assert.ok(line(app.screen(), "▸").includes("qwen4:35b-a3b"))
})

test("narrow, the planner sits on top in a few lines and the table keeps its columns", () => {
  const app = open(120, 36)
  const screen = app.screen()
  assert.ok(has(screen, "won't fit: needs ~130 GB, more than the GPU cap of 108 GB"))
  assert.ok(has(screen, "free 18 GB + reclaimable 72 GB of GPU cap 108 GB"))
  assert.match(line(screen, "Qwen4-35B-A3B-oQ8e-mtp"), /61 GB\s+● 58 GB/)
  const small = open(80, 24).screen()
  assert.ok(has(small, "Library · 10 models"), "at 80 by 24 the table shows, details on ⏎")
  assert.match(line(small, "qwen3:8b"), /4\.9 GB/)
  assert.ok(small.every((one) => one.length <= 80))
})

test("an engine that said nothing says why; with no models at all, the page says so", () => {
  const sources = library.sources
  const list = library.list
  library.sources = sources.map((one) =>
    one.engine === "Ollama" ? { ...one, count: 0, note: "Ollama isn't running" } : one,
  )
  assert.ok(has(open().screen(), "oMLX 3  ·  Ollama isn't running  ·  LM Studio 3"))
  const loaded = [...models]
  models.clear()
  library.list = []
  library.sources = sources.map((one) => ({ ...one, count: 0, note: `${one.engine} said nothing` }))
  const screen = open().screen()
  assert.ok(has(screen, "No models found on this Mac."))
  assert.ok(has(screen, "LM Studio said nothing"))
  assert.ok(has(screen, "oMLX, Ollama, LM Studio and the Hugging Face cache are read here."))
  for (const [id, model] of loaded) {
    models.set(id, model)
  }
  library.list = list
  library.sources = sources
})

// Managing models from the page: l, u and d ask first, then act through act(), which in a
// fixture records what it would have done and does nothing.
const { effects } = await import("../../../examples/macpulse/core/io.ts")
const { pending } = await import("../../../examples/macpulse/sources/models/manage.ts")

async function settle() {
  for (let at = 0; at < 50 && (pending.size || at < 3); at++) {
    // oxlint-disable-next-line no-await-in-loop -- a turn of the event loop at a time
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function actions() {
  return effects.recorded.map((one) => String(one.what))
}

test("l loads a model in its engine, unloading what the planner said first", async () => {
  const app = open()
  pick(app, "oq4e")
  assert.ok(has(app.screen(), "l load"))
  app.press("l")
  let screen = app.screen()
  assert.ok(has(screen, "Load Qwen4-35B-A3B-oQ4e-mtp in oMLX?"))
  assert.ok(has(screen, "unloads Qwen4-35B-A3B-oQ8e-mtp first (frees 58 GB)"))
  effects.recorded.length = 0
  app.press("enter")
  await settle()
  assert.deepEqual(actions(), [
    "unload Qwen4-35B-A3B-oQ8e-mtp",
    "load Qwen4-35B-A3B-oQ4e-mtp in oMLX",
  ])
  const load = effects.recorded[1]
  assert.equal(load?.url, "http://127.0.0.1:8000/v1/models/Qwen4-35B-A3B-oQ4e-mtp/load")
  assert.equal(load?.timeout, 600000, "a load waits minutes, not the usual ten seconds")
  assert.equal(load?.mode, "fixture")
  screen = app.screen()
  assert.equal(ui.notice, "recorded, not run: load Qwen4-35B-A3B-oQ4e-mtp in oMLX")
  assert.equal(pending.size, 0, "the row lets go of its loading mark once it is done")
  // Ollama keeps what it loads until it's unloaded; LM Studio loads with lms.
  app.press("escape")
  pick(app, "qwen3:8b")
  app.press("l")
  assert.ok(has(app.screen(), "Ollama keeps it loaded until you unload it"))
  effects.recorded.length = 0
  app.press("y")
  await settle()
  assert.equal(effects.recorded[0]?.url, "http://127.0.0.1:11434/api/generate")
  assert.deepEqual(JSON.parse(String(effects.recorded[0]?.body)), {
    model: "qwen3:8b",
    keep_alive: -1,
  })
  app.press("escape")
  pick(app, "inkling")
  app.press("l")
  assert.ok(has(app.screen(), "It may not fit until you quit Google Chrome"))
  effects.recorded.length = 0
  app.press("enter")
  await settle()
  assert.equal(effects.recorded[0]?.kind, "run")
  assert.deepEqual(effects.recorded[0]?.args, ["load", "inkling-2-mini-mlx", "-y"])
})

test("a model only in the Hugging Face cache, or already loaded, says why it can't load", () => {
  const app = open()
  pick(app, "glm")
  assert.ok(has(app.screen(), "only in the Hugging Face cache: add it to oMLX or LM Studio"))
  effects.recorded.length = 0
  app.press("l")
  assert.ok(has(app.screen(), "Can't load GLM-5-Air-106B-A12B-6bit"))
  app.press("enter")
  assert.ok(!has(app.screen(), "Can't load"))
  assert.deepEqual(effects.recorded, [])
  app.press("escape")
  pick(app, "oq8e")
  assert.ok(has(app.screen(), "u unload"))
  app.press("l")
  assert.ok(has(app.screen(), "Qwen4-35B-A3B-oQ8e-mtp is already loaded"))
})

test("u unloads the picked model, and d won't delete it while it's loaded", async () => {
  const app = open()
  pick(app, "oq8e")
  assert.ok(has(app.screen(), "in oMLX now · idle · u unloads it"))
  app.press("u")
  assert.ok(has(app.screen(), "Unload Qwen4-35B-A3B-oQ8e-mtp?"))
  assert.ok(has(app.screen(), "frees about 58 GB"))
  effects.recorded.length = 0
  app.press("enter")
  await settle()
  assert.deepEqual(actions(), ["unload Qwen4-35B-A3B-oQ8e-mtp"])
  app.press("d")
  assert.ok(has(app.screen(), "Qwen4-35B-A3B-oQ8e-mtp is loaded: unload it with u first"))
  app.press("escape")
  app.press("escape")
  pick(app, "qwen3:8b")
  app.press("u")
  assert.ok(has(app.screen(), "qwen3:8b isn't loaded"))
})

test("d moves every copy to the Trash once, and asks Ollama to delete its own", async () => {
  const app = open()
  pick(app, "oq4e")
  app.press("d")
  const screen = app.screen()
  assert.ok(has(screen, "Delete Qwen4-35B-A3B-oQ4e-mtp?"))
  assert.ok(has(screen, "oMLX: ~/.omlx/models/Qwen4-35B-A3B-oQ4e-mtp"))
  assert.ok(has(screen, "HF cache: …"))
  assert.ok(has(screen, "models--mlx-community--Qwen4-35B-A3B-oQ4e-mtp · 33 GB"))
  assert.ok(has(screen, "files go to the Trash: empty it to get the space back"))
  effects.recorded.length = 0
  app.press("enter")
  await settle()
  const trashed = effects.recorded.filter((one) => one.command === "/usr/bin/trash")
  assert.deepEqual(
    trashed.map((one) => one.args),
    [
      ["/Users/demo/.omlx/models/Qwen4-35B-A3B-oQ4e-mtp"],
      ["/Users/demo/.cache/huggingface/hub/models--mlx-community--Qwen4-35B-A3B-oQ4e-mtp"],
    ],
  )
  assert.ok(actions().includes("have oMLX look for its models again"))
  app.press("escape")
  pick(app, "qwen3:8b")
  app.press("d")
  assert.ok(has(app.screen(), "Ollama deletes its copy for good: ollama pull gets it back"))
  effects.recorded.length = 0
  app.press("enter")
  await settle()
  assert.equal(effects.recorded[0]?.method, "DELETE")
  assert.equal(effects.recorded[0]?.url, "http://127.0.0.1:11434/api/delete")
  assert.deepEqual(JSON.parse(String(effects.recorded[0]?.body)), { model: "qwen3:8b" })
})
