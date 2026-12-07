import { bundleOf, scriptOf } from "../processes.ts"
import { flagOf, models, newModel } from "./model.ts"

// An MLX server, mlx_lm's or one an app runs: its arguments name the model and where it listens.
function openMlx(id: string, pid: number, args: string[], command: string) {
  const path = flagOf(args, "--model")
  const model = newModel(
    id,
    "MLX",
    bundleOf(args[0] ?? "") || "MLX",
    path.split("/").pop() || scriptOf(command) || "MLX model",
  )
  model.endpoint = `http://${flagOf(args, "--host") || "127.0.0.1"}:${flagOf(args, "--port") || "8080"}`
  model.pid = pid
  models.set(id, model)
}

export { openMlx }
