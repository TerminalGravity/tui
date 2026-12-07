import { json } from "../../core/format.ts"
import { act, run, told } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { type EngineAdapter, type LocalModel, models, newModel } from "./model.ts"

const LMS = `${mac.home}/.lmstudio/bin/lms`

async function sampleLmStudio() {
  const list = json<
    {
      identifier: string
      displayName?: string
      quantization?: { name?: string; bits?: number }
      sizeBytes?: number
      contextLength?: number
      maxContextLength?: number
      vision?: boolean
      trainedForToolUse?: boolean
      engine?: string
      status?: string
      queued?: number
      parallel?: number
      architecture?: string
      paramsString?: string
    }[]
  >(await run(LMS, ["ps", "--json"]))
  for (const loaded of Array.isArray(list) ? list : []) {
    const id = `lms:${loaded.identifier}`
    const engine = loaded.engine?.startsWith("mlx")
      ? "MLX"
      : loaded.engine?.includes("llama")
        ? "llama.cpp"
        : (loaded.engine ?? "")
    const model =
      models.get(id) ?? newModel(id, engine, "LM Studio", loaded.displayName ?? loaded.identifier)
    models.set(id, model)
    model.seen = true
    model.quant = loaded.quantization?.name ?? ""
    model.params = loaded.paramsString ?? ""
    model.size = loaded.sizeBytes ?? 0
    model.ctx = loaded.contextLength ?? 0
    model.maxCtx = loaded.maxContextLength ?? 0
    model.vision = Boolean(loaded.vision)
    model.status = loaded.status === "idle" ? "idle" : (loaded.status ?? "")
    model.notes = [
      loaded.architecture ? `arch ${loaded.architecture}` : "",
      loaded.parallel ? `parallel ${loaded.parallel}` : "",
      loaded.queued ? `${loaded.queued} queued` : "",
      loaded.trainedForToolUse ? "tool use" : "",
    ].filter(Boolean)
  }
}

// LM Studio's local server, where it listens unless told otherwise.
const LMS_SERVER = "http://127.0.0.1:1234"

// lms unload takes the identifier `lms ps` gave.
async function lmStudioUnload(model: LocalModel) {
  const done = await act({
    what: `unload ${model.name}`,
    kind: "run",
    command: LMS,
    args: ["unload", model.id.slice("lms:".length)],
  })
  return {
    ok: done.ok,
    mode: done.mode,
    text: told(
      done.mode,
      done.ok ? `unloaded ${model.name}` : `LM Studio didn't unload ${model.name}`,
      `unload ${model.name}`,
    ),
  }
}

/** LM Studio's models, asked for by the identifier `lms ps` gave. */
const lmStudioAdapter: EngineAdapter = {
  name: "LM Studio",
  serves: (model) => model.id.startsWith("lms:"),
  api: () => `${LMS_SERVER}/v1`,
  requestName: (model) => model.id.slice("lms:".length),
  headers: () => Promise.resolve({}),
  unload: { label: "Unload", note: () => "LM Studio frees it", run: lmStudioUnload },
}

export { LMS, lmStudioAdapter, sampleLmStudio }
