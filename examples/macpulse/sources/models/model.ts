import { act, type ActMode, told } from "../../core/io.ts"

// Local models: whatever is loaded in llama.cpp, Ollama, LM Studio, oMLX or MLX, and what each one
// says about itself. Each engine has a file of its own here; discover.ts finds them.

/** One of a llama.cpp server's slots: a conversation, how far it has read and written. */
interface Slot {
  id: number
  task: number
  ctx: number
  busy: boolean
  prompt: number
  processed: number
  cached: number
  decoded: number
}

interface LocalModel {
  id: string
  /** The engine running it: llama.cpp, MLX. */
  engine: string
  /** The app that loaded it: Hermes, Ollama, LM Studio, or the engine itself. */
  owner: string
  name: string
  quant: string
  params: string
  size: number
  ctx: number
  maxCtx: number
  kv: string
  flash: boolean
  spec: string
  vision: boolean
  pid: number
  uptime: number
  rss: number
  cpu: number
  build: string
  endpoint: string
  path: string
  reachable: boolean
  /** Its stats need the API key it was started with: it's running, just not saying how. */
  locked: boolean
  /** What it serves when it isn't chat: embeddings, reranking. */
  kind: string
  /** What the app says it's doing; empty when the slots tell. */
  status: string
  notes: string[]
  metrics: Map<string, number>
  slots: Slot[]
  decoded: Map<string, number>
  rate: number
  lastRate: number
  prefill: number
  history: number[]
  last: { predicted: number; prompt: number; at: number } | null
  /** The server's totals when the last finished run was saved. */
  mark: { predicted: number; seconds: number; prompt: number; promptSeconds: number } | null
  /** The deepest a conversation got since then, in tokens. */
  depth: number
  /** When it last generated, 0 if not seen generating. */
  activeAt: number
  /** Who has a connection open to it: app name to connection count. */
  clients: Map<string, number>
  seen: boolean
}

const models = new Map<string, LocalModel>()

const installed = new Map<string, number>()

const pick = { id: "", manual: false }

function newModel(id: string, engine: string, owner: string, name: string): LocalModel {
  return {
    id,
    engine,
    owner,
    name,
    quant: "",
    params: "",
    size: 0,
    ctx: 0,
    maxCtx: 0,
    kv: "",
    flash: false,
    spec: "",
    vision: false,
    pid: 0,
    uptime: 0,
    rss: 0,
    cpu: 0,
    build: "",
    endpoint: "",
    path: "",
    reachable: true,
    locked: false,
    kind: "",
    status: "",
    notes: [],
    metrics: new Map(),
    slots: [],
    decoded: new Map(),
    rate: 0,
    lastRate: 0,
    prefill: 0,
    history: [],
    last: null,
    mark: null,
    depth: 0,
    activeAt: 0,
    clients: new Map(),
    seen: true,
  }
}

/** An owner's name where room is short. */
function shortOwner(owner: string) {
  return owner === "Unsloth Studio" ? "Unsloth" : owner
}

function ownerOf(path: string) {
  return path.includes("/.unsloth/")
    ? "Unsloth Studio"
    : path.includes("Ollama.app/")
      ? "Ollama"
      : path.includes("/.hermes/")
        ? "Hermes"
        : path.includes("/.ollama/")
          ? "Ollama"
          : path.includes("lmstudio")
            ? "LM Studio"
            : path.includes("/.jan/") || path.includes("/Jan/")
              ? "Jan"
              : ""
}

/** What an MLX model's folder name says: its quant, like oQ8e or 4bit, and its size, like 35B-A3B. */
function traitsOf(name: string) {
  return {
    quant: name.match(/(?:^|-)(o?Q\d\w*|\d+bit|bf16|fp16|f16)(?:-|$)/i)?.[1] ?? "",
    params: name.match(/(?:^|-)(\d+(?:\.\d+)?B(?:-A\d+(?:\.\d+)?B)?)(?:-|$)/i)?.[1] ?? "",
  }
}

function shards(path: string) {
  const match = path.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/)
  if (!match) {
    return [path]
  }
  return Array.from(
    { length: Number(match[3]) },
    (_, at) => `${match[1]}-${String(at + 1).padStart(5, "0")}-of-${match[3]}.gguf`,
  )
}

function flagOf(args: string[], ...names: string[]) {
  const at = args.findIndex((arg) => names.includes(arg))
  return at >= 0 ? (args[at + 1] ?? "") : ""
}

/**
 * How to reach one engine's models: where requests go, under what name, and with what key. Each
 * engine's file has one; access.ts picks the one a model needs.
 */
interface EngineAdapter {
  /** The engine or app it speaks for. */
  name: string
  serves: (model: LocalModel) => boolean
  /** The base of its OpenAI-style API, like `http://127.0.0.1:8080/v1`; "" when it takes none. */
  api: (model: LocalModel) => string
  /** What to call the model in a request; "" to let the server use the one it has loaded. */
  requestName: (model: LocalModel) => string
  /** The headers that carry its key, when it wants one. A key never goes in a URL or arguments. */
  headers: (model: LocalModel) => Promise<Record<string, string>>
  /** How to let a model go, when the engine has a way; without one, it can't be unloaded. */
  unload?: Unloading
}

/** What letting a model go did: whether it worked, and in words. */
interface Unloaded {
  ok: boolean
  mode: ActMode
  text: string
}

/** One engine's way to let a model go. Every one acts through act(), so a fixture records it. */
interface Unloading {
  /** What it's called: Unload, or Stop server. */
  label: string
  /** What it will do, said before asking; "" when this model can't be let go this way. */
  note: (model: LocalModel) => string
  run: (model: LocalModel) => Promise<Unloaded>
}

/** Stops a model's own server with SIGTERM: for a server that holds one model and nothing else. */
const stopServer: Unloading = {
  label: "Stop server",
  note: (model) =>
    model.pid
      ? `ends pid ${model.pid}${model.owner === model.engine ? "" : `; ${model.owner} may start it again`}`
      : "",
  run: async (model) => {
    const done = await act({
      what: `stop ${model.name}'s server`,
      kind: "signal",
      pid: model.pid,
      signal: "SIGTERM",
    })
    return {
      ok: done.ok,
      mode: done.mode,
      text: told(
        done.mode,
        done.ok ? `stopped ${model.name}'s server` : `not allowed to stop pid ${model.pid}`,
        `stop ${model.name}'s server (pid ${model.pid})`,
      ),
    }
  },
}

export {
  type EngineAdapter,
  flagOf,
  installed,
  type LocalModel,
  models,
  newModel,
  ownerOf,
  pick,
  shards,
  shortOwner,
  stopServer,
  traitsOf,
  type Unloaded,
  type Unloading,
}
