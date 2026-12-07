import { now } from "../../core/clock.ts"
import { json } from "../../core/format.ts"
import { actMode, request } from "../../core/io.ts"
import { speedKey, speeds, speedStats } from "../speed.ts"
import { sampleModels } from "./discover.ts"
import { llamaAdapter } from "./llama.ts"
import { lmStudioAdapter } from "./lmstudio.ts"
import { mlxAdapter } from "./mlx.ts"
import { type EngineAdapter, type LocalModel, models, type Unloaded } from "./model.ts"
import { ollamaAdapter } from "./ollama.ts"
import { omlxAdapter } from "./omlx.ts"
import { statusOf } from "./status.ts"
import { unslothAdapter } from "./unsloth.ts"

// The models as something to use, not only to watch: find them, reach them, ask them, and read
// what macpulse knows about their speed. Nothing here draws, so a harness that runs eval suites
// or benchmarks can import this file alone and leave the UI out.

// The first that serves a model wins: Ollama's own llama-server is still Ollama's.
const ADAPTERS = [
  ollamaAdapter,
  lmStudioAdapter,
  omlxAdapter,
  unslothAdapter,
  llamaAdapter,
  mlxAdapter,
]

/** The adapter that reaches a model, or undefined for one macpulse can't tell how to ask. */
function adapterOf(model: LocalModel) {
  return ADAPTERS.find((adapter) => adapter.serves(model))
}

/** The loaded models, as discovery last found them, in the order the screen lists them. */
function listModels() {
  return [...models.values()].toSorted((a, b) => a.id.localeCompare(b.id))
}

/**
 * Looks for models now, without the scheduler: what a harness calls before a run. In a fixture
 * it finds the fixture's models.
 */
async function discoverModels() {
  await sampleModels()
  return listModels()
}

/** How to reach a model: its API, the name to ask for, its headers, and who serves it. */
async function accessOf(model: LocalModel) {
  const adapter: EngineAdapter | undefined = adapterOf(model)
  return {
    id: model.id,
    adapter: adapter?.name ?? "",
    api: adapter?.api(model) ?? "",
    requestName: adapter?.requestName(model) ?? "",
    headers: adapter ? await adapter.headers(model) : {},
  }
}

interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
}

interface ChatOptions {
  maxTokens?: number
  temperature?: number
  /** Milliseconds to wait for the whole reply; 120000 if not given. */
  timeout?: number
}

/**
 * Sends one chat request and waits for the whole reply. `status` is 0 when the server never
 * answered and `error` says why there is no reply. Keys go in headers, never in arguments.
 */
async function chat(model: LocalModel, messages: ChatMessage[], options: ChatOptions = {}) {
  const access = await accessOf(model)
  const reply = {
    status: 0,
    error: "",
    text: "",
    promptTokens: 0,
    outputTokens: 0,
    /** Wall time from asking to the whole reply, in milliseconds. */
    ms: 0,
    /** Output tokens a second, from the server's own timings when it gives them. */
    rate: 0,
  }
  if (!access.api) {
    reply.error = `${model.name} takes no requests`
    return reply
  }
  // Fields left undefined stay out of the JSON.
  const body = {
    model: access.requestName || undefined,
    messages,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    stream: false,
  }
  const started = now()
  const answer = await request(`${access.api}/chat/completions`, {
    method: "POST",
    headers: { ...access.headers, "content-type": "application/json" },
    body: JSON.stringify(body),
    timeout: options.timeout ?? 120000,
  })
  reply.ms = now() - started
  reply.status = answer.status
  const parsed = json<{
    choices?: { message?: { content?: string } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number }
    timings?: { predicted_per_second?: number }
  }>(answer.body)
  if (!parsed?.choices) {
    reply.error =
      answer.status === 0
        ? "no answer"
        : answer.status === 401 || answer.status === 403
          ? "the key was refused"
          : `status ${answer.status}`
    return reply
  }
  reply.text = parsed.choices[0]?.message?.content ?? ""
  reply.promptTokens = parsed.usage?.prompt_tokens ?? 0
  reply.outputTokens = parsed.usage?.completion_tokens ?? 0
  reply.rate =
    parsed.timings?.predicted_per_second ??
    (reply.ms > 0 ? reply.outputTokens / (reply.ms / 1000) : 0)
  return reply
}

/**
 * What macpulse knows about a model's speed: now, and against its own history on this Mac. The
 * history is keyed by weights and quant, so the same model loaded by two apps shares one.
 */
function statsOf(model: LocalModel) {
  const history = speedStats(model)
  return {
    status: statusOf(model)[0],
    /** Tokens written a second right now, and when it last wrote. */
    rate: model.rate,
    lastRate: model.lastRate,
    /** Prompt tokens read a second. */
    prefill: model.prefill,
    /** The server's own counters, like llama.cpp's `tokens_predicted_total`. */
    metrics: model.metrics,
    historyKey: speedKey(model),
    runs: speeds[speedKey(model)] ?? [],
    typical: history?.typical ?? 0,
    best: history?.best.rate ?? 0,
  }
}

/**
 * How a model can be let go: its adapter's way, with what it will do in words, or a `reason` it
 * can't be, like an engine with no way to unload or a server macpulse can't tell how to stop.
 */
function unloadingOf(model: LocalModel) {
  const adapter = adapterOf(model)
  const way = adapter?.unload
  const note = way?.note(model) ?? ""
  const reason = !adapter
    ? `macpulse can't tell what serves ${model.name}, so it can't unload it`
    : !way
      ? `${adapter.name} has no way to unload ${model.name}`
      : !note
        ? `${model.name} has no server of its own to stop`
        : ""
  return { label: way?.label ?? "Unload", note, reason }
}

/**
 * Lets a model go through its engine: Ollama's keep_alive 0, LM Studio's `lms unload`, oMLX's
 * unload request, or SIGTERM to a llama.cpp or MLX model's own server. In a fixture or a dry run
 * nothing happens and the action is recorded. A model that can't be unloaded says why.
 */
async function unload(model: LocalModel) {
  const way = adapterOf(model)?.unload
  const reason = unloadingOf(model).reason
  if (!way || reason) {
    const refused: Unloaded = { ok: false, mode: actMode(), text: reason }
    return refused
  }
  return way.run(model)
}

export {
  accessOf,
  adapterOf,
  chat,
  type ChatMessage,
  type ChatOptions,
  discoverModels,
  listModels,
  statsOf,
  unload,
  unloadingOf,
}
