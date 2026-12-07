import { bytes, median, tokens } from "../core/format.ts"
import { readText, writeText } from "../core/io.ts"
import { mac, state } from "../core/state.ts"
import { type LocalModel, models } from "./models/model.ts"
import { statusOf } from "./models/status.ts"

// Speed history: each finished run's speed, saved per model, so today's speed can be held
// against what's normal for that model on this Mac.
interface Run {
  at: number
  /** Tokens written a second, by the server's own clock. */
  rate: number
  /** Prompt tokens read a second. */
  prefill: number
  tokens: number
  /** How deep the conversation was: speed falls as the context fills. */
  depth: number
  battery: boolean
  low: boolean
  heat: number
}

const SPEED_FILE = `${mac.home}/.config/macpulse/speeds.json`

const speeds = loadSpeeds()

let speedsDirty = false

function loadSpeeds(): Record<string, Run[]> {
  try {
    const parsed = JSON.parse(readText(SPEED_FILE)) as Record<string, Run[]>
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function saveSpeeds() {
  if (!speedsDirty) {
    return
  }
  speedsDirty = false
  try {
    writeText(SPEED_FILE, JSON.stringify(speeds))
  } catch {
    // A read-only home only costs the history.
  }
}

/** The same weights at the same quant are the same model, whichever app loaded them. */
function speedKey(model: LocalModel) {
  return model.quant && !model.name.toLowerCase().includes(model.quant.toLowerCase())
    ? `${model.name} ${model.quant}`
    : model.name
}

function saveRun(model: LocalModel, entry: Run) {
  if (!Number.isFinite(entry.rate) || entry.rate <= 0) {
    return
  }
  const key = speedKey(model)
  const runs = speeds[key] ?? []
  runs.push(entry)
  speeds[key] = runs.slice(-500)
  speedsDirty = true
}

function speedStats(model: LocalModel) {
  const runs = speeds[speedKey(model)] ?? []
  if (runs.length < 3) {
    return null
  }
  const latest = runs.slice(-50)
  const best = runs.reduce((top, entry) => (entry.rate > top.rate ? entry : top))
  return {
    runs,
    typical: median(latest.map((entry) => entry.rate)),
    depth: median(latest.map((entry) => entry.depth)),
    best,
    tokens: runs.reduce((sum, entry) => sum + entry.tokens, 0),
  }
}

/** What's slowing a model down right now, from what macpulse already watches. */
function slowdowns(model: LocalModel, depth: number, usual: number) {
  const reasons: string[] = []
  const rival = [...models.values()].find(
    (other) => other !== model && statusOf(other)[0] === "generating",
  )
  if (rival) {
    reasons.push(`${rival.name} generating at the same time`)
  }
  if (state.battery.mode === "Low Power") {
    reasons.push("Low Power Mode on")
  }
  if (state.battery.present && !state.battery.external) {
    reasons.push("on battery")
  }
  if (state.thermal >= 1) {
    reasons.push(state.thermal >= 2 ? "throttling hard for heat" : "chip throttling for heat")
  }
  if (state.mem.swapping > 1024 ** 2) {
    reasons.push(`swapping ${bytes(state.mem.swapping, 0)}/s`)
  }
  const others = state.procs.filter((app) => !app.model).reduce((sum, app) => sum + app.gpu, 0)
  if (others > 0.25) {
    reasons.push(`other apps using ${(others * 100).toFixed(0)}% of the GPU`)
  }
  if (depth > 4096 && depth > usual * 2) {
    reasons.push(`context ${tokens(depth)} deep (usually ${tokens(Math.max(1, usual))})`)
  }
  return reasons
}

export { saveRun, saveSpeeds, slowdowns, speedKey, speeds, speedStats }
