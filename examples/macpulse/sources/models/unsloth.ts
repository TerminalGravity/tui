import { json } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { type EngineAdapter, models, newModel } from "./model.ts"

// Unsloth Studio: its health says whether it's serving, without a login. Fine-tuning runs leave a
// Hugging Face trainer_state.json in each checkpoint, read straight off disk.
const unsloth = { port: 0, host: "127.0.0.1", seen: false, inference: false }

const UNSLOTH_OUTPUTS = `${mac.home}/.unsloth/studio/outputs`

async function sampleUnsloth() {
  const [health, states] = await Promise.all([
    run("curl", ["-s", "-m", "1", `http://${unsloth.host}:${unsloth.port}/api/health`]),
    run("find", [UNSLOTH_OUTPUTS, "-name", "trainer_state.json", "-mmin", "-30"]),
  ])
  unsloth.inference = Boolean(json<{ inference_active?: boolean }>(health)?.inference_active)
  for (const model of models.values()) {
    if (model.owner === "Unsloth Studio" && model.engine === "llama.cpp") {
      model.notes = [unsloth.inference ? "Studio serving" : "Studio idle"]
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

/** An Unsloth Studio fine-tune in training: watched, not asked. Studio's served models are llama.cpp's. */
const unslothAdapter: EngineAdapter = {
  name: "Unsloth Studio",
  serves: (model) => model.engine === "Unsloth",
  api: () => "",
  requestName: (model) => model.name,
  headers: () => Promise.resolve({}),
}

export { sampleUnsloth, unsloth, unslothAdapter }
