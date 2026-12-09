import { now } from "../../core/clock.ts"
import { FIXTURE } from "../../core/fixture.ts"
import { median } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { info, mac, state } from "../../core/state.ts"
import { quitWorthy } from "../processes.ts"
import { speeds } from "../speed.ts"
import { LMS } from "./lmstudio.ts"
import { type LocalModel, models, shortOwner, traitsOf } from "./model.ts"
import { OLLAMA } from "./ollama.ts"
import { omlx, omlxApiKey, omlxEndpoint, omlxGet, omlxSettings } from "./omlx.ts"
import { statusOf } from "./status.ts"

// The model library: every model on disk, whichever app keeps it, and whether it would fit in
// memory now. Asked at most once a minute, and only while the models page is open; the
// Hugging Face cache's sizes cost a `du`, so they're read at most every ten minutes.

const GB = 1024 ** 3
const REFRESH_MS = 60000
const DU_MS = 10 * 60000

const HF_HUB = FIXTURE
  ? `${mac.home}/.cache/huggingface/hub`
  : process.env.HF_HUB_CACHE ||
    (process.env.HF_HOME ? `${process.env.HF_HOME}/hub` : `${mac.home}/.cache/huggingface/hub`)
const OLLAMA_MODELS = `${mac.home}/.ollama/models`
const LMS_MODELS = `${mac.home}/.lmstudio/models`
const OMP_DB = `${mac.home}/.omp/agent/agent.db`
const PERF_SQL =
  "select 'perf',model_key,samples,output_tokens,gen_ms,ttft_samples,ttft_ms,updated_at from model_perf"
const USAGE_SQL = "select 'usage',model_key,last_used_at from model_usage"

/** Where one copy of a model's files is, and what it takes on disk. */
interface Copy {
  engine: string
  path: string
  size: number
  /** What the engine calls it, to load or delete it: oMLX's id, an Ollama tag, LM Studio's key. */
  ref: string
}

/** A model's speed as omp measured it across its sessions. */
interface OmpSpeed {
  /** Tokens written a second, over every reply it measured. */
  rate: number
  /** Milliseconds to the first token, on average; 0 when not measured. */
  ttft: number
  samples: number
}

/** A model's speed from macpulse's own history of finished runs, in tokens a second. */
interface RunSpeed {
  best: number
  median: number
  last: number
  count: number
}

/** One installed model, seen by one engine or more. */
interface LibraryModel {
  name: string
  /** The engine that keeps it, the first that listed it: oMLX, Ollama, LM Studio, HF cache. */
  engine: string
  engines: string[]
  /** MLX, GGUF, or "" when the files don't say. */
  format: string
  quant: string
  params: string
  /** The size of the engine's own copy on disk, in bytes. */
  size: number
  copies: Copy[]
  /** The context window it loads with, when the engine says; 0 when it doesn't. */
  window: number
  maxCtx: number
  /** embeddings, vision, or "". */
  kind: string
  /** When it was last used, in milliseconds; 0 when nothing says. */
  lastUsed: number
  /** Who said when: omp, oMLX or macpulse. */
  usedBy: string
  omp: OmpSpeed | null
  runs: RunSpeed | null
  /** What tells two engines' copies apart or together: a repo, a folder name, an Ollama tag. */
  ids: string[]
  /** Names it may go by elsewhere, for speeds and loaded models. */
  aliases: string[]
}

/** What one engine said about its models: how many, or why it said nothing. */
interface SourceNote {
  engine: string
  count: number
  note: string
}

const library = {
  list: [] as LibraryModel[],
  sources: [] as SourceNote[],
  /** When the last refresh started; 0 before the first. */
  at: 0,
  /** When the last refresh finished; 0 before the first. */
  done: 0,
  busy: null as Promise<void> | null,
  hfSizes: new Map<string, number>(),
  hfAt: 0,
}

/** A name as a key: lowercase, the last part of a path, with `:` and spaces as dashes. */
function keyOf(name: string) {
  const last = name.trim().replace(/\/+$/, "").split("/").pop() ?? ""
  return last.toLowerCase().replace(/[:\s]+/g, "-")
}

function parse(value: string) {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed
  } catch {
    return undefined
  }
}

function fields(value: unknown) {
  const out = new Map<string, unknown>()
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      out.set(key, item)
    }
  }
  return out
}

function items(value: unknown) {
  const out: unknown[] = Array.isArray(value) ? value : []
  return out
}

function str(value: unknown) {
  return typeof value === "string" ? value : ""
}

function num(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function blank(name: string, engine: string): LibraryModel {
  const traits = traitsOf(name)
  return {
    name,
    engine,
    engines: [engine],
    format: "",
    quant: traits.quant,
    params: traits.params,
    size: 0,
    copies: [],
    window: 0,
    maxCtx: 0,
    kind: /embed|bge|rerank/i.test(name) ? "embeddings" : "",
    lastUsed: 0,
    usedBy: "",
    omp: null,
    runs: null,
    ids: [],
    aliases: [keyOf(name)],
  }
}

function fromOmlx(body: string) {
  const out: LibraryModel[] = []
  for (const item of items(fields(parse(body)).get("models"))) {
    const one = fields(item)
    const id = str(one.get("id"))
    if (!id || one.get("is_hidden") === true) {
      continue
    }
    const model = blank(id, "oMLX")
    const path = str(one.get("model_path"))
    model.format = str(one.get("model_format")) === "gguf" ? "GGUF" : "MLX"
    model.size = num(one.get("estimated_size")) || num(one.get("actual_size"))
    model.copies = [{ engine: "oMLX", path, size: model.size, ref: id }]
    model.window = num(one.get("max_context_window"))
    model.maxCtx = num(one.get("model_context_length"))
    const engine = str(one.get("engine_type"))
    model.kind = engine === "embedding" ? "embeddings" : engine === "vlm" ? "vision" : model.kind
    const used = num(one.get("last_access")) * 1000
    if (used) {
      model.lastUsed = used
      model.usedBy = "oMLX"
    }
    const repo = str(one.get("source_repo_id")).toLowerCase()
    model.ids = [`name:${keyOf(id)}`, ...(repo ? [`repo:${repo}`] : [])]
    out.push(model)
  }
  return out
}

function fromOllama(body: string) {
  const out: LibraryModel[] = []
  for (const item of items(fields(parse(body)).get("models"))) {
    const one = fields(item)
    const name = str(one.get("name"))
    if (!name) {
      continue
    }
    const details = fields(one.get("details"))
    const model = blank(name, "Ollama")
    const format = str(details.get("format"))
    model.format =
      str(details.get("runner")) === "mlx" ? "MLX" : format === "gguf" ? "GGUF" : format
    model.quant = str(details.get("quantization_level")) || model.quant
    model.params = str(details.get("parameter_size")) || model.params
    model.maxCtx = num(details.get("context_length"))
    model.size = num(one.get("size"))
    model.copies = [{ engine: "Ollama", path: OLLAMA_MODELS, size: model.size, ref: name }]
    if (items(one.get("capabilities")).includes("vision")) {
      model.kind = "vision"
    }
    if (items(one.get("capabilities")).includes("embedding")) {
      model.kind = "embeddings"
    }
    // An Ollama tag is its own name: `qwen3:8b` is Ollama's file, not a repo's.
    model.ids = [`ollama:${name}`]
    model.aliases = [keyOf(name), `ollama:${name}`]
    out.push(model)
  }
  return out
}

function fromLmStudio(body: string) {
  const out: LibraryModel[] = []
  for (const item of items(parse(body))) {
    const one = fields(item)
    const key = str(one.get("modelKey"))
    const path = str(one.get("path"))
    if (!key && !path) {
      continue
    }
    const model = blank(str(one.get("displayName")) || key, "LM Studio")
    // A GGUF is a file in its repo's folder: the folder is the model.
    const folder = path.endsWith(".gguf") ? path.split("/").slice(0, -1).join("/") : path
    const format = str(one.get("format"))
    model.format = format === "safetensors" ? "MLX" : format === "gguf" ? "GGUF" : format
    const traits = traitsOf(folder.split("/").pop() ?? "")
    model.quant = str(fields(one.get("quantization")).get("name")) || traits.quant
    model.params = str(one.get("paramsString")) || traits.params
    model.size = num(one.get("sizeBytes"))
    model.copies = [
      { engine: "LM Studio", path: `${LMS_MODELS}/${path}`, size: model.size, ref: key },
    ]
    model.maxCtx = num(one.get("maxContextLength"))
    model.kind =
      str(one.get("type")) === "embedding"
        ? "embeddings"
        : one.get("vision") === true
          ? "vision"
          : ""
    const repo = folder.split("/").slice(0, 2).join("/").toLowerCase()
    model.ids = [`repo:${repo}`, `name:${keyOf(folder)}`]
    model.aliases = [keyOf(model.name), keyOf(key), keyOf(folder), `lms:${key}`]
    out.push(model)
  }
  return out
}

/** The cache's model folders, and which have files: `find` lists both. */
function hfFolders(found: string) {
  const folders = new Map<string, boolean>()
  for (const line of found.split("\n")) {
    const match = line.trim().match(/^(.*\/models--[^/]+)(\/snapshots)?$/)
    if (match?.[1]) {
      folders.set(match[1], (folders.get(match[1]) ?? false) || Boolean(match[2]))
    }
  }
  return folders
}

async function readHfSizes(folders: Map<string, boolean>) {
  const full = [...folders].filter(([, files]) => files).map(([folder]) => folder)
  const due = now() - library.hfAt >= DU_MS || full.some((folder) => !library.hfSizes.has(folder))
  if (!full.length || !due) {
    return
  }
  library.hfAt = now()
  // Snapshots link into blobs: following the links counts each file once, where it's used.
  const out = await run("du", ["-skL", ...full.map((folder) => `${folder}/snapshots`)])
  for (const line of out.split("\n")) {
    const match = line.match(/^(\d+)\s+(.*)\/snapshots$/)
    if (match?.[2]) {
      library.hfSizes.set(match[2], Number(match[1]) * 1024)
    }
  }
}

function fromHf(folders: Map<string, boolean>) {
  const out: LibraryModel[] = []
  for (const folder of folders.keys()) {
    const size = library.hfSizes.get(folder) ?? 0
    // A folder with no weights in it is a download that never finished.
    if (size < 1024 ** 2) {
      continue
    }
    const repo = (folder.split("/").pop() ?? "").slice("models--".length).split("--").join("/")
    const name = repo.split("/").pop() ?? repo
    const model = blank(name, "HF cache")
    model.format = /gguf/i.test(repo) ? "GGUF" : /mlx/i.test(repo) ? "MLX" : ""
    model.size = size
    model.copies = [{ engine: "HF cache", path: folder, size, ref: repo }]
    model.ids = [`repo:${repo.toLowerCase()}`, `name:${keyOf(name)}`]
    model.aliases = [keyOf(name)]
    out.push(model)
  }
  return out
}

/** Adds each engine's models, a model two engines both list becoming one with two copies. */
function merge(groups: LibraryModel[][]) {
  const out: LibraryModel[] = []
  for (const group of groups) {
    for (const model of group) {
      const same = out.find((one) => one.ids.some((id) => model.ids.includes(id)))
      if (!same) {
        out.push(model)
        continue
      }
      for (const engine of model.engines) {
        if (!same.engines.includes(engine)) {
          same.engines.push(engine)
        }
      }
      same.copies.push(...model.copies)
      same.ids.push(...model.ids.filter((id) => !same.ids.includes(id)))
      same.aliases.push(...model.aliases.filter((alias) => !same.aliases.includes(alias)))
      same.format ||= model.format
      same.quant ||= model.quant
      same.params ||= model.params
      same.window ||= model.window
      same.maxCtx ||= model.maxCtx
      same.kind ||= model.kind
      same.size ||= model.size
    }
  }
  return out
}

const PROVIDERS: [RegExp, string][] = [
  [/omlx/i, "oMLX"],
  [/ollama/i, "Ollama"],
  [/lm-?studio|^lms$/i, "LM Studio"],
  [/unsloth/i, "Unsloth"],
  [/llama/i, "llama.cpp"],
]

/** The model an omp key like `omlx/Qwen4-35B` or `local-ollama/qwen3:8b` names, if it's here. */
function ompMatch(key: string, list: LibraryModel[]) {
  const slash = key.indexOf("/")
  const provider = slash > 0 ? key.slice(0, slash) : ""
  const name = slash > 0 ? key.slice(slash + 1) : key
  const engine = PROVIDERS.find(([pattern]) => pattern.test(provider))?.[1] ?? ""
  const wanted = keyOf(name)
  return list.find(
    (model) =>
      (!engine || model.engines.includes(engine) || model.engine === engine) &&
      (model.aliases.includes(wanted) ||
        (engine === "Ollama" && model.ids.includes(`ollama:${name}`))),
  )
}

function readOmp(out: string, list: LibraryModel[]) {
  const totals = new Map<LibraryModel, number[]>()
  for (const line of out.split("\n")) {
    const parts = line.split("|")
    const model = parts[1] ? ompMatch(parts[1], list) : undefined
    if (!model) {
      continue
    }
    if (parts[0] === "perf") {
      const sum = totals.get(model) ?? [0, 0, 0, 0, 0]
      for (let at = 0; at < 5; at++) {
        sum[at] = (sum[at] ?? 0) + (Number(parts[at + 2]) || 0)
      }
      totals.set(model, sum)
      markUsed(model, (Number(parts[7]) || 0) * 1000, "omp")
    } else if (parts[0] === "usage") {
      markUsed(model, (Number(parts[2]) || 0) * 1000, "omp")
    }
  }
  for (const [model, [samples = 0, output = 0, gen = 0, ttftSamples = 0, ttft = 0]] of totals) {
    if (output > 0 && gen > 0) {
      model.omp = {
        rate: output / (gen / 1000),
        ttft: ttftSamples > 0 ? ttft / ttftSamples : 0,
        samples,
      }
    }
  }
}

function markUsed(model: LibraryModel, at: number, by: string) {
  if (at > model.lastUsed) {
    model.lastUsed = at
    model.usedBy = by
  }
}

/** macpulse's own runs of each model, kept under its name and quant by speed.ts. */
function readRuns(list: LibraryModel[]) {
  for (const model of list) {
    const keys = new Set(
      model.aliases.flatMap((alias) =>
        model.quant ? [alias, `${alias}-${keyOf(model.quant)}`] : [alias],
      ),
    )
    const runs = Object.entries(speeds)
      .filter(([key]) => keys.has(keyOf(key)))
      .flatMap(([, entries]) => entries)
      .toSorted((a, b) => a.at - b.at)
    const last = runs[runs.length - 1]
    if (!last) {
      continue
    }
    model.runs = {
      best: Math.max(...runs.map((entry) => entry.rate)),
      median: median(runs.slice(-50).map((entry) => entry.rate)),
      last: last.rate,
      count: runs.length,
    }
    markUsed(model, last.at, "macpulse")
  }
}

function note(engine: string, count: number, silent: string, answered: boolean) {
  return { engine, count, note: answered ? "" : silent }
}

async function gather() {
  const settings = omlxSettings()
  const [omlxBody, tags, lms, found, omp] = await Promise.all([
    omlxApiKey(settings).then((key) => omlxGet(`${omlxEndpoint(settings)}/v1/models/status`, key)),
    run("curl", ["-s", "-m", "1", `${OLLAMA}/api/tags`]),
    run(LMS, ["ls", "--json"]),
    run("find", [HF_HUB, "-maxdepth", "2", "-path", "*/models--*"]),
    run("sqlite3", ["-readonly", OMP_DB, PERF_SQL, USAGE_SQL]),
  ])
  const folders = hfFolders(found)
  await readHfSizes(folders)
  const groups = [fromOmlx(omlxBody), fromOllama(tags), fromLmStudio(lms), fromHf(folders)]
  const merged = merge(groups)
  readOmp(omp, merged)
  readRuns(merged)
  library.list = merged
  library.sources = [
    note(
      "oMLX",
      groups[0]?.length ?? 0,
      omlx.pid ? "oMLX didn't answer: its API key?" : "oMLX isn't running",
      omlxBody.includes('"models"'),
    ),
    note("Ollama", groups[1]?.length ?? 0, "Ollama isn't running", tags.includes('"models"')),
    note("LM Studio", groups[2]?.length ?? 0, "LM Studio's lms isn't set up", lms.trim() !== ""),
    note("HF cache", groups[3]?.length ?? 0, "no Hugging Face cache", folders.size > 0),
  ]
  library.done = now()
}

/**
 * Reads the library again when it's a minute old, without waiting: the page draws what it has.
 * The promise is the refresh in flight, for a test to wait on.
 */
/** Reads the library again now, after loading, unloading or deleting changed it. */
function rereadLibrary() {
  library.at = 0
  return (library.busy ?? Promise.resolve()).then(() => {
    library.at = 0
    return refreshLibrary()
  })
}

function refreshLibrary() {
  if (library.busy) {
    return library.busy
  }
  if (library.at && now() - library.at < REFRESH_MS) {
    return Promise.resolve()
  }
  library.at = now()
  const busy = gather()
    .catch(() => {
      library.done = now()
    })
    .finally(() => {
      library.busy = null
    })
  library.busy = busy
  return busy
}

/** Whether a loaded model is the library's: the same engine's name for it, or the same files. */
function loadedMatch(entry: LibraryModel, model: LocalModel) {
  if (model.id.startsWith("omlx:")) {
    return entry.engines.includes("oMLX") && entry.aliases.includes(keyOf(model.id.slice(5)))
  }
  if (model.owner === "Ollama") {
    return entry.ids.includes(`ollama:${model.name}`)
  }
  if (model.id.startsWith("lms:")) {
    return (
      entry.aliases.includes(`lms:${model.id.slice(4)}`) ||
      entry.aliases.includes(keyOf(model.name))
    )
  }
  return Boolean(
    (model.path && entry.copies.some((copy) => copy.path === model.path)) ||
    entry.aliases.includes(keyOf(model.name)),
  )
}

/** Models that are loaded, ready to serve: not a locked server's stand-in, nor a fine-tune. */
function servingModels() {
  return [...models.values()].filter(
    (model) => !model.id.endsWith(":") && !model.id.startsWith("unsloth:"),
  )
}

/** What a loaded model holds in memory. */
function heldBy(model: LocalModel) {
  return model.size || model.rss
}

/**
 * Every installed model, with the loaded ones the library didn't list (a llama.cpp server's,
 * Unsloth Studio's) added from what's running, each with the loaded model it is, if any.
 */
function libraryRows() {
  const serving = servingModels()
  const rows = library.list.map((entry) => ({
    entry,
    loaded: serving.find((model) => loadedMatch(entry, model)),
  }))
  for (const model of serving) {
    if (rows.some((row) => row.loaded === model)) {
      continue
    }
    const engine =
      model.owner && model.owner !== model.engine ? shortOwner(model.owner) : model.engine
    const entry = blank(model.name, engine)
    entry.format = model.engine === "MLX" ? "MLX" : model.path.endsWith(".gguf") ? "GGUF" : ""
    entry.quant = model.quant || entry.quant
    entry.params = model.params || entry.params
    entry.size = model.size
    entry.copies = model.path ? [{ engine, path: model.path, size: model.size, ref: "" }] : []
    entry.window = model.ctx
    entry.maxCtx = model.maxCtx
    readRuns([entry])
    rows.push({ entry, loaded: model })
  }
  return rows
}

/** What a model would take in memory loaded, about: its weights and room for its KV cache. */
function estimate(entry: LibraryModel) {
  const weights = entry.size * 1.05
  // The window it would load with: the engine's own when it says, else up to 32K of its most.
  const window = entry.window || Math.min(entry.maxCtx, 32768)
  // An allowance, not a measure: a KV cache's size depends on the model's layers and heads.
  const allowance =
    entry.kind === "embeddings" ? 0 : window ? Math.max(0.5, window / 32768) * GB : GB
  const kv = Math.min(allowance, Math.max(entry.size * 0.25, 256 * 1024 ** 2))
  return { weights, kv, window, total: weights + kv }
}

/** Something that could be let go to make room: an idle model, or an app. */
interface Spare {
  name: string
  size: number
  model: boolean
  /** The loaded model it is, for an idle model, so it can be unloaded. */
  held?: LocalModel
}

/** What memory there is for another model: free now, and what could be let go, under the GPU's cap. */
function budget(except?: LocalModel) {
  const cap = info.gpuCap || info.memory * 0.75
  let free = Math.max(0, info.memory - state.mem.used)
  if (state.gpu.allocated > 0) {
    free = Math.min(free, Math.max(0, cap - state.gpu.allocated))
  }
  const idle: Spare[] = servingModels()
    .filter((model) => model !== except && heldBy(model) > 0 && statusOf(model)[0] === "idle")
    .map((model) => ({ name: model.name, size: heldBy(model), model: true, held: model }))
    .toSorted((a, b) => b.size - a.size)
  const apps: Spare[] = state.procs
    .filter(quitWorthy)
    .map((app) => ({ name: app.name, size: app.memory, model: false }))
    .toSorted((a, b) => b.size - a.size)
  const spare = [...idle, ...apps].reduce((sum, one) => sum + one.size, 0)
  return {
    cap,
    free,
    idle,
    apps,
    spare,
    held: Math.max(0, cap - free - spare),
  }
}

/** The fewest of `list`, biggest first, that free `short` bytes; empty when they can't. */
function enough(list: Spare[], short: number) {
  const chosen: Spare[] = []
  let freed = 0
  for (const one of list) {
    if (freed >= short) {
      break
    }
    chosen.push(one)
    freed += one.size
  }
  return freed >= short ? chosen : []
}

function total(list: Spare[]) {
  return list.reduce((sum, one) => sum + one.size, 0)
}

/**
 * Whether a model fits: "loaded", "fits" now, "unload" (fits once `let` is let go), or "wont",
 * with what it needs and the budget it was held against.
 */
function fitOf(entry: LibraryModel, loaded?: LocalModel) {
  const room = budget(loaded)
  const need = loaded ? heldBy(loaded) : estimate(entry).total
  const none: Spare[] = []
  if (loaded) {
    return { verdict: "loaded", need, room, let: none }
  }
  if (need <= room.free) {
    return { verdict: "fits", need, room, let: none }
  }
  if (need > room.cap || need > room.free + room.spare) {
    return { verdict: "wont", need, room, let: none }
  }
  const short = need - room.free
  // Whichever of unloading models or quitting apps gives back the least more than it takes.
  const unloads = enough(room.idle, short)
  const apps = enough(room.apps, short)
  const choices = [unloads, apps]
    .filter((one) => one.length)
    .toSorted((a, b) => total(a) - total(b))
  const chosen = choices[0] ?? enough([...room.idle, ...room.apps], short)
  return { verdict: "unload", need, room, let: chosen }
}

export {
  budget,
  type Copy,
  estimate,
  fitOf,
  heldBy,
  keyOf,
  HF_HUB,
  library,
  type LibraryModel,
  libraryRows,
  LMS_MODELS,
  type OmpSpeed,
  refreshLibrary,
  rereadLibrary,
  type RunSpeed,
  type SourceNote,
  type Spare,
}
