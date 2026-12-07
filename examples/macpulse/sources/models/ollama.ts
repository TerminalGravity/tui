import { now } from "../../core/clock.ts"
import { FIXTURE } from "../../core/fixture.ts"
import { bytes, compactDuration, json } from "../../core/format.ts"
import { act, run, told } from "../../core/io.ts"
import { type EngineAdapter, type LocalModel, models, newModel } from "./model.ts"

const OLLAMA = `http://${((FIXTURE ? "" : process.env.OLLAMA_HOST) || "127.0.0.1:11434").replace(/^https?:\/\//, "")}`

const ollamaBlobs = new Map<string, { blob: string; maxCtx: number }>()

async function sampleOllama() {
  const ps = json<{
    models?: {
      name: string
      size: number
      size_vram?: number
      expires_at?: string
      context_length?: number
      runner?: string
      details?: { quantization_level?: string; parameter_size?: string; family?: string }
    }[]
  }>(await run("curl", ["-s", "-m", "1", `${OLLAMA}/api/ps`]))
  const loadedModels = ps?.models ?? []
  // Which blob each one runs from, asked once a model.
  await Promise.all(
    loadedModels
      .filter((loaded) => !ollamaBlobs.has(loaded.name))
      .map(async (loaded) => {
        const show = json<{ modelfile?: string; model_info?: Record<string, unknown> }>(
          await run("curl", [
            "-s",
            "-m",
            "2",
            `${OLLAMA}/api/show`,
            "-d",
            JSON.stringify({ model: loaded.name }),
          ]),
        )
        const contextKey = Object.keys(show?.model_info ?? {}).find((key) =>
          key.endsWith(".context_length"),
        )
        ollamaBlobs.set(loaded.name, {
          blob: show?.modelfile?.match(/^FROM (.+)$/m)?.[1]?.trim() ?? "",
          maxCtx: Number(contextKey ? show?.model_info?.[contextKey] : 0) || 0,
        })
      }),
  )
  for (const loaded of loadedModels) {
    const known = ollamaBlobs.get(loaded.name) ?? { blob: "", maxCtx: 0 }
    // Newer Ollama runs the model in a llama-server of its own: that's the same model, named.
    const runner = [...models.values()].find((model) => known?.blob && model.path === known.blob)
    const id = `ollama:${loaded.name}`
    const model =
      runner ??
      models.get(id) ??
      newModel(id, loaded.runner === "mlx" ? "MLX" : "llama.cpp", "Ollama", loaded.name)
    models.set(model.id, model)
    model.seen = true
    model.owner = "Ollama"
    model.name = loaded.name
    model.quant = loaded.details?.quantization_level ?? model.quant
    model.params = loaded.details?.parameter_size ?? ""
    model.size = runner ? model.size : loaded.size
    model.ctx = loaded.context_length ?? model.ctx
    model.maxCtx = known.maxCtx
    const gpu = loaded.size ? (loaded.size_vram ?? 0) / loaded.size : 0
    const notes = [
      `${bytes(loaded.size)} in memory`,
      gpu >= 0.995 ? "100% GPU" : `${(gpu * 100).toFixed(0)}% GPU`,
    ]
    const left = loaded.expires_at ? (Date.parse(loaded.expires_at) - now()) / 1000 : 0
    notes.push(
      left > 365 * 86400
        ? "stays loaded"
        : left > 0
          ? `unloads in ${compactDuration(left)}`
          : "unloading",
    )
    model.notes = notes
  }
}

// keep_alive 0 tells Ollama to let the model go now. Whether it worked is in its reply: an error
// is said in the body.
async function ollamaUnload(model: LocalModel) {
  const body = JSON.stringify({ model: model.name, keep_alive: 0 })
  const post = (endpoint: string) =>
    act({
      what: `unload ${model.name}`,
      kind: "request",
      method: "POST",
      url: `${OLLAMA}/api/${endpoint}`,
      headers: { "content-type": "application/json" },
      body,
    })
  let done = await post("generate")
  // An embedding model can't generate: it's let go through the endpoint it serves.
  if (done.mode === "real" && (!done.ok || done.out.includes('"error"'))) {
    done = await post("embed")
  }
  const ok = done.ok && !done.out.includes('"error"')
  return {
    ok,
    mode: done.mode,
    text: told(
      done.mode,
      ok ? `unloaded ${model.name}` : `Ollama didn't unload ${model.name}`,
      `unload ${model.name}`,
    ),
  }
}

/** Ollama's own models, even one that runs in a llama-server of its own: Ollama is asked. */
const ollamaAdapter: EngineAdapter = {
  name: "Ollama",
  serves: (model) => model.owner === "Ollama",
  api: () => `${OLLAMA}/v1`,
  requestName: (model) => model.name,
  headers: () => Promise.resolve({}),
  unload: {
    label: "Unload",
    note: () => "Ollama frees it; it loads again on the next request",
    run: ollamaUnload,
  },
}

export { OLLAMA, ollamaAdapter, sampleOllama }
