import { now } from "../../core/clock.ts"
import { json } from "../../core/format.ts"
import { readSecret, request, run } from "../../core/io.ts"
import { pushHistory, state } from "../../core/state.ts"
import { saveRun } from "../speed.ts"
import {
  type EngineAdapter,
  flagOf,
  type LocalModel,
  models,
  newModel,
  ownerOf,
  shards,
  stopServer,
} from "./model.ts"

const llamaKeys = new Map<string, string>()

async function openLlama(id: string, pid: number, args: string[]) {
  const path = flagOf(args, "--model", "-m")
  const file = path.split("/").pop() ?? path
  const base = file.replace(/-\d{5}-of-\d{5}\.gguf$/, "").replace(/\.gguf$/, "")
  const quant =
    base.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4))$/i)?.[1] ?? ""
  const alias = flagOf(args, "--alias", "-a") || base
  const specType = flagOf(args, "--spec-type")
  const model = newModel(
    id,
    "llama.cpp",
    ownerOf(args[0] ?? "") || ownerOf(path) || "llama.cpp",
    quant ? alias.replace(new RegExp(`[-_.]${quant}$`, "i"), "") : alias,
  )
  model.pid = pid
  model.path = path
  model.quant = quant
  // Some apps delete the key file once the server has read it; then its stats stay locked.
  const keyFile = flagOf(args, "--api-key-file")
  if (keyFile) {
    try {
      llamaKeys.set(id, readSecret(keyFile).trim())
    } catch {
      llamaKeys.delete(id)
    }
  }
  model.endpoint = `http://${flagOf(args, "--host") || "127.0.0.1"}:${flagOf(args, "--port") || "8080"}`
  model.ctx = Number(flagOf(args, "--ctx-size", "-c")) || 0
  model.kv = flagOf(args, "--cache-type-k", "-ctk") || "f16"
  model.flash = ["on", "1", "true"].includes(flagOf(args, "--flash-attn", "-fa"))
  model.spec = specType
    ? specType.replace(/^draft-/, "").toUpperCase()
    : flagOf(args, "--model-draft", "-md")
      ? "draft"
      : ""
  model.vision = Boolean(flagOf(args, "--mmproj"))
  model.kind =
    args.includes("--embedding") || args.includes("--embeddings")
      ? "embeddings"
      : args.includes("--reranking") || args.includes("--rerank")
        ? "reranking"
        : ""
  models.set(id, model)
  const [sizes, props] = await Promise.all([
    run("stat", ["-L", "-f", "%z", ...shards(path)]),
    run("curl", ["-s", "-m", "1", `${model.endpoint}/props`]),
  ])
  model.size = sizes.split("\n").reduce((sum, line) => sum + (Number(line) || 0), 0)
  const parsed = json<{ build_info?: string; modalities?: { vision?: boolean } }>(props)
  // Ollama's own builds call themselves b1: only a real llama.cpp build number is worth showing.
  const build = parsed?.build_info?.split("-")[0] ?? ""
  model.build = /^b\d{3,}$/.test(build) ? build : ""
  model.vision = model.vision || Boolean(parsed?.modalities?.vision)
}

// Asked with fetch, so a key never sits in a process's arguments for `ps` to show.
// The key it was started with, from its --api-key-file.
function llamaHeaders(model: LocalModel) {
  const key = llamaKeys.get(model.id)
  const headers: Record<string, string> = {}
  if (key) {
    headers.authorization = `Bearer ${key}`
  }
  return headers
}

function llamaGet(model: LocalModel, path: string) {
  return request(`${model.endpoint}${path}`, { headers: llamaHeaders(model) })
}

async function pollLlama(model: LocalModel) {
  const [metricsReply, slotsReply] = await Promise.all([
    llamaGet(model, "/metrics"),
    llamaGet(model, "/slots"),
  ])
  const metrics = metricsReply.body
  const slots = slotsReply.body
  model.locked = slotsReply.status === 401
  for (const line of metrics.split("\n")) {
    const match = line.match(/^llamacpp:([a-z_]+) ([\d.e+-]+)$/)
    if (match?.[1]) {
      model.metrics.set(match[1], Number(match[2]))
    }
  }
  const parsed = json<
    {
      id: number
      id_task?: number
      n_ctx: number
      is_processing: boolean
      n_prompt_tokens?: number
      n_prompt_tokens_processed?: number
      n_prompt_tokens_cache?: number
      next_token?: { n_decoded?: number }[]
    }[]
  >(slots)
  // A busy server can miss the timeout: the slots from last time stand until it answers.
  model.slots = Array.isArray(parsed)
    ? parsed.map((slot) => ({
        id: slot.id,
        task: slot.id_task ?? 0,
        ctx: slot.n_ctx,
        busy: slot.is_processing,
        prompt: slot.n_prompt_tokens ?? 0,
        processed: slot.n_prompt_tokens_processed ?? 0,
        cached: slot.n_prompt_tokens_cache ?? 0,
        decoded: slot.next_token?.[0]?.n_decoded ?? 0,
      }))
    : model.slots
  model.reachable =
    model.locked || model.metrics.size > 0 || Array.isArray(parsed) || model.slots.length > 0
  const at = now()
  const seconds = model.last ? Math.max(0.001, (at - model.last.at) / 1000) : 0
  const predicted = model.metrics.get("tokens_predicted_total") ?? 0
  const prompt = model.metrics.get("prompt_tokens_total") ?? 0
  // The totals only move when a request finishes, so while one runs the speed is what the slots
  // decoded since last time; prefill is only known from the totals.
  let fresh = 0
  const decoded = new Map<string, number>()
  for (const slot of model.slots) {
    const key = `${slot.id}:${slot.task}`
    decoded.set(key, slot.decoded)
    fresh += Math.max(0, slot.decoded - (model.decoded.get(key) ?? slot.decoded))
  }
  model.decoded = decoded
  if (seconds) {
    const finished = Math.max(0, predicted - (model.last?.predicted ?? predicted))
    model.rate = Math.max(fresh, model.slots.some((slot) => slot.busy) ? 0 : finished) / seconds
    model.prefill = Math.max(0, prompt - (model.last?.prompt ?? prompt)) / seconds
  }
  if (model.rate > 0) {
    model.lastRate = model.rate
    model.activeAt = at
  }
  for (const slot of model.slots) {
    if (slot.busy) {
      model.depth = Math.max(model.depth, slot.prompt + slot.decoded)
    }
  }
  // The totals only count finished requests, so whatever they gained is a finished run, timed by
  // the server's own clock.
  const done = {
    predicted,
    seconds: model.metrics.get("tokens_predicted_seconds_total") ?? 0,
    prompt,
    promptSeconds: model.metrics.get("prompt_seconds_total") ?? 0,
  }
  if (!model.mark || done.predicted < model.mark.predicted) {
    model.mark = model.metrics.size ? done : null
  } else if (done.predicted - model.mark.predicted >= 16 && done.seconds > model.mark.seconds) {
    const written = done.predicted - model.mark.predicted
    const read = done.prompt - model.mark.prompt
    const reading = done.promptSeconds - model.mark.promptSeconds
    saveRun(model, {
      at,
      rate: written / (done.seconds - model.mark.seconds),
      prefill: reading > 0 ? read / reading : 0,
      tokens: written,
      depth: model.depth,
      battery: state.battery.present && !state.battery.external,
      low: state.battery.mode === "Low Power",
      heat: state.thermal,
    })
    model.mark = done
    model.depth = 0
  }
  if (seconds) {
    pushHistory(model.history, model.rate)
  }
  model.last = { predicted, prompt, at }
}

/** A llama-server found by its arguments, whichever app started it. */
const llamaAdapter: EngineAdapter = {
  name: "llama.cpp",
  serves: (model) => model.id.startsWith("llama:"),
  api: (model) => (model.endpoint ? `${model.endpoint}/v1` : ""),
  requestName: (model) => model.name,
  headers: (model) => Promise.resolve(llamaHeaders(model)),
  unload: stopServer,
}

export { llamaAdapter, openLlama, pollLlama }
