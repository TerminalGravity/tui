import { type Color } from "../../../../packages/tui/src/index.ts"
import { AMBER, FAINT, GREEN, MUTED } from "../../core/theme.ts"
import { type LocalModel } from "./model.ts"

function statusOf(model: LocalModel): [string, Color] {
  if (!model.reachable) {
    return ["offline", FAINT]
  }
  if (model.locked) {
    return ["running", MUTED]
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

export { statusOf }
