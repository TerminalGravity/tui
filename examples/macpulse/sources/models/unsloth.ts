import { now } from "../../core/clock.ts"
import { json } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { type EngineAdapter, models, newModel, traitsOf } from "./model.ts"

// Unsloth Studio: its health says whether it's serving, without a login. Fine-tuning runs leave a
// Hugging Face trainer_state.json in each checkpoint, read straight off disk.
const unsloth = { port: 0, host: "127.0.0.1", seen: false, inference: false, pid: 0 }

const UNSLOTH_STUDIO = `${mac.home}/.unsloth/studio`
const UNSLOTH_OUTPUTS = `${UNSLOTH_STUDIO}/outputs`

// Studio runs an MLX model in a Python worker of its own, started with multiprocessing's spawn: its
// arguments name no model, and Studio's API says which only after a login. The backend's own log
// says, so the model is the last one that log loaded and didn't unload, held by the biggest worker.
const workers = new Map<number, { uptime: number; cpu: number; rss: number }>()
const studioLog = { pid: 0, path: "", loaded: "" }

function isStudioWorker(command: string) {
  return command.includes("/.unsloth/") && /spawn_main|--multiprocessing-fork/.test(command)
}

function biggestWorker() {
  const [pid = 0, worker] = [...workers].toSorted((a, b) => b[1].rss - a[1].rss)[0] ?? []
  return worker && worker.rss > 512 * 1024 ** 2 ? { pid, ...worker } : undefined
}

async function readLoaded() {
  if (!biggestWorker()) {
    studioLog.loaded = ""
    return
  }
  if (studioLog.pid !== unsloth.pid) {
    const found = await run("find", [
      `${UNSLOTH_STUDIO}/logs/server`,
      "-name",
      `server-*-pid${unsloth.pid}.log`,
    ])
    studioLog.pid = unsloth.pid
    studioLog.path = found.split("\n").find(Boolean) ?? ""
  }
  if (!studioLog.path) {
    studioLog.loaded = ""
    return
  }
  const events = await run("grep", ["-aoE", '"(Loaded|Unloaded) model: [^"]+', studioLog.path])
  const last = events.trim().split("\n").pop() ?? ""
  studioLog.loaded = last.startsWith('"Loaded model: ') ? last.slice('"Loaded model: '.length) : ""
}

async function placeStudioModel() {
  const worker = biggestWorker()
  if (!worker || !studioLog.loaded || !unsloth.port) {
    return
  }
  const id = `studio:${worker.pid}`
  let model = models.get(id)
  if (!model || model.path !== studioLog.loaded) {
    const name = studioLog.loaded.split("/").pop() || "MLX model"
    model = newModel(id, "MLX", "Unsloth Studio", name)
    model.path = studioLog.loaded
    const traits = traitsOf(name)
    model.quant = traits.quant
    model.params = traits.params
    model.size = (Number((await run("du", ["-sk", model.path])).split(/\s/)[0]) || 0) * 1024
    models.set(id, model)
  }
  model.seen = true
  model.pid = worker.pid
  model.uptime = worker.uptime
  model.cpu = worker.cpu
  model.rss = worker.rss
  model.endpoint = `http://${unsloth.host}:${unsloth.port}`
  model.status = model.cpu > 15 ? "busy" : "idle"
  if (model.status === "busy") {
    model.activeAt = now()
  }
}

async function sampleUnsloth() {
  const [health, states] = await Promise.all([
    run("curl", ["-s", "-m", "1", `http://${unsloth.host}:${unsloth.port}/api/health`]),
    run("find", [UNSLOTH_OUTPUTS, "-name", "trainer_state.json", "-mmin", "-30"]),
    readLoaded(),
  ])
  // Newer Studios leave inference_active out of their health: then it isn't known, not idle.
  const active = json<{ inference_active?: boolean }>(health)?.inference_active
  unsloth.inference = active === true
  for (const model of models.values()) {
    if (model.owner === "Unsloth Studio" && model.engine === "llama.cpp") {
      model.notes =
        typeof active === "boolean" ? [active ? "Studio serving" : "Studio idle"] : model.notes
    }
  }
  // The newest checkpoint of each run: its folder is the run, its log the progress.
  const latest = new Map<string, string>()
  for (const path of states.split("\n").filter(Boolean).toSorted()) {
    const folder = path
      .replace(/\/checkpoint-\d+\/trainer_state\.json$/, "")
      .replace(/\/trainer_state\.json$/, "")
    latest.set(folder, path)
  }
  await Promise.all(
    [...latest].map(async ([folder, path]) => {
      const trainer = json<{
        global_step?: number
        max_steps?: number
        epoch?: number
        num_train_epochs?: number
        log_history?: { loss?: number; learning_rate?: number; step?: number }[]
      }>(await run("cat", [path]))
      if (!trainer) {
        return
      }
      const id = `unsloth:${folder}`
      const model =
        models.get(id) ??
        newModel(id, "Unsloth", "Unsloth Studio", folder.split("/").pop() ?? "fine-tune")
      models.set(id, model)
      model.seen = true
      const step = trainer.global_step ?? 0
      const steps = trainer.max_steps ?? 0
      model.status = steps && (trainer.global_step ?? 0) >= steps ? "finished" : "training"
      const losses = (trainer.log_history ?? []).filter((entry) => entry.loss !== undefined)
      const loss = losses[losses.length - 1]?.loss
      const first = losses[0]?.loss
      model.notes = [
        steps ? `step ${step}/${steps} (${((step / steps) * 100).toFixed(0)}%)` : `step ${step}`,
        loss !== undefined
          ? `loss ${loss.toFixed(3)}${first !== undefined ? ` from ${first.toFixed(3)}` : ""}`
          : "",
        trainer.epoch !== undefined
          ? `epoch ${trainer.epoch.toFixed(2)}${trainer.num_train_epochs ? `/${trainer.num_train_epochs}` : ""}`
          : "",
      ].filter(Boolean)
      model.history = losses.map((entry) => entry.loss ?? 0)
    }),
  )
}

/**
 * An Unsloth Studio fine-tune in training, or an MLX model in Studio's own worker: watched, not
 * asked. Studio's GGUF models are llama.cpp's.
 */
const unslothAdapter: EngineAdapter = {
  name: "Unsloth Studio",
  serves: (model) => model.engine === "Unsloth" || model.id.startsWith("studio:"),
  api: () => "",
  requestName: (model) => model.name,
  headers: () => Promise.resolve({}),
}

export { isStudioWorker, placeStudioModel, sampleUnsloth, unsloth, unslothAdapter, workers }
