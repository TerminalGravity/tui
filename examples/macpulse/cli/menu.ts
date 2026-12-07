import { dashboard } from "../app.ts"
import { free } from "./free.ts"
import { manageModels } from "./models.ts"
import { ask, type Choice, scripted, selectPrompt } from "./prompts.ts"
import { status } from "./status.ts"

const ACTIONS: Choice[] = [
  { value: "top", label: "Open dashboard", note: "live, full screen" },
  { value: "free", label: "Free up memory", note: "quit the apps holding the most" },
  { value: "status", label: "Quick status", note: "one look, then exit" },
  { value: "models", label: "Manage local models", note: "details, unload" },
]

/** What `mp` does on its own: asks what you'd like to do. Resolves to an exit code, or null while the dashboard runs. */
async function menu() {
  const action = await ask<string>((done) => selectPrompt("mp", ACTIONS, done))
  if (action === "top") {
    // Keys pressed from MP_PRESS have no terminal to draw in: the dashboard prints one screen.
    dashboard(scripted !== null)
    return null
  }
  if (action === "free") {
    return free()
  }
  if (action === "status") {
    await status(false)
    return 0
  }
  if (action === "models") {
    return manageModels()
  }
  return 130
}

export { menu }
