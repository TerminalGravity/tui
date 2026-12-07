import { type Color } from "../../../../packages/tui/src/index.ts"
import { AMBER, FAINT, GREEN, MUTED } from "../../core/theme.ts"
import { state } from "../../core/state.ts"
import { type LocalModel } from "./model.ts"

/** The share of the GPU a model's own processes used at the last sample, 0 to 1. */
function gpuOf(model: LocalModel) {
  return state.procs.find((app) => app.model.split(" + ").includes(model.name))?.gpu ?? 0
}

/** Connections open to a model, or to the app server in front of it. */
function openOf(model: LocalModel) {
  let sum = 0
  for (const count of model.clients.values()) {
    sum += count
  }
  return sum
}

// A model whose stats are locked can still be seen working: the GPU it uses says it's busy, while
// open connections only say someone could be asking.
function statusOf(model: LocalModel): [string, Color] {
  if (!model.reachable) {
    return ["offline", FAINT]
  }
  if (model.locked) {
    return gpuOf(model) >= 0.05
      ? ["busy", GREEN]
      : openOf(model)
        ? ["connected", MUTED]
        : ["idle", MUTED]
  }
  if (model.slots.some((slot) => slot.busy && slot.decoded > 0) || model.rate > 0) {
    return ["generating", GREEN]
  }
  if (model.slots.some((slot) => slot.busy)) {
    return ["reading prompt", AMBER]
  }
  if (model.status && model.status !== "idle") {
    return [model.status, ["busy", "generating", "finished"].includes(model.status) ? GREEN : AMBER]
  }
  return ["idle", MUTED]
}

export { gpuOf, openOf, statusOf }
