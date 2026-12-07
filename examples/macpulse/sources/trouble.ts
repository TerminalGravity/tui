import { now } from "../core/clock.ts"
import { bytes, compactDuration } from "../core/format.ts"
import { run } from "../core/io.ts"
import { info, state } from "../core/state.ts"
import { models } from "./models/model.ts"
import { statusOf } from "./models/status.ts"
import { quitWorthy } from "./processes.ts"
import { clientsOf } from "./tracing/clients.ts"

// Trouble: a warning under the header before the Mac starts to choke, gone when it's over.
interface Trouble {
  kind: string
  red: boolean
  text: string
}

const trouble = {
  active: [] as Trouble[],
  /** Seconds each kind has held, or been gone, so one bad sample doesn't flash a warning. */
  held: new Map<string, { on: number; off: number; last: Trouble }>(),
  notified: new Map<string, number>(),
  dismissed: "",
}

// MACPULSE_TROUBLE=gpu,swap,heat fakes trouble, to see the warning without causing it.
const FAKE_TROUBLE = new Set((process.env.MACPULSE_TROUBLE ?? "").split(",").filter(Boolean))

function generating() {
  return [...models.values()].some((model) => statusOf(model)[0] === "generating")
}

function troubleNow() {
  const found: Trouble[] = []
  const cap = info.gpuCap
  const gpuShare = FAKE_TROUBLE.has("gpu") ? 0.95 : cap ? state.gpu.allocated / cap : 0
  if (gpuShare >= 0.9) {
    found.push({
      kind: "gpu",
      red: gpuShare >= 0.97,
      text: `GPU memory ${bytes(gpuShare * cap, 0)} / ${bytes(cap, 0)} (${(gpuShare * 100).toFixed(0)}%)`,
    })
  }
  const swapping = FAKE_TROUBLE.has("swap") ? 38 * 1024 ** 2 : state.mem.swapping
  if (swapping > 1024 ** 2) {
    found.push({ kind: "swap", red: models.size > 0, text: `swapping ${bytes(swapping, 0)}/s` })
  }
  if (state.pressure >= 2) {
    found.push({
      kind: "pressure",
      red: state.pressure >= 4,
      text: `memory pressure ${state.pressure >= 4 ? "critical" : "high"}`,
    })
  }
  const thermal = FAKE_TROUBLE.has("heat") ? 2 : state.thermal
  if (thermal >= 1) {
    found.push({
      kind: "heat",
      red: thermal >= 2,
      text: thermal >= 2 ? "throttling hard for heat" : "chip throttling for heat",
    })
  }
  const busy = generating()
  if (busy && state.battery.mode === "Low Power") {
    found.push({
      kind: "low",
      red: false,
      text: "Low Power Mode on while generating (GPU about ⅓ slower)",
    })
  }
  if (busy && state.battery.present && !state.battery.external && state.battery.percent < 0.15) {
    found.push({
      kind: "battery",
      red: state.battery.percent < 0.07,
      text: `battery ${(state.battery.percent * 100).toFixed(0)}% while generating`,
    })
  }
  return found
}

function checkTrouble() {
  const current = troubleNow()
  for (const kind of new Set([...trouble.held.keys(), ...current.map((item) => item.kind)])) {
    const found = current.find((item) => item.kind === kind)
    const held = trouble.held.get(kind) ?? { on: 0, off: 0, last: found as Trouble }
    if (found) {
      held.on++
      held.off = 0
      held.last = found
    } else {
      held.off++
    }
    if (held.off >= 3) {
      trouble.held.delete(kind)
    } else {
      trouble.held.set(kind, held)
    }
  }
  const order = ["swap", "pressure", "gpu", "heat", "low", "battery"]
  trouble.active = [...trouble.held.values()]
    .filter((held) => held.on >= 2 || FAKE_TROUBLE.size > 0)
    .map((held) => held.last)
    .toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  if (!trouble.active.length) {
    trouble.dismissed = ""
  }
  for (const item of trouble.active) {
    notify(item)
  }
}

function notify(item: Trouble) {
  const at = now()
  if (
    process.env.MACPULSE_NOTIFY === "0" ||
    process.env.MACPULSE_SNAPSHOT ||
    at - (trouble.notified.get(item.kind) ?? 0) < 15 * 60 * 1000
  ) {
    return
  }
  trouble.notified.set(item.kind, at)
  const message =
    `${item.text}${troubleAdvice([item]) ? ` · ${troubleAdvice([item])}` : ""}`.replace(
      /["\\]/g,
      "",
    )
  run("osascript", ["-e", `display notification "${message}" with title "macpulse"`]).catch(
    () => {},
  )
}

/** What would help: an idle model to unload, an app to quit, or what to change. */
function troubleAdvice(items: Trouble[]) {
  const kinds = new Set(items.map((item) => item.kind))
  if (kinds.has("gpu") || kinds.has("swap") || kinds.has("pressure")) {
    const at = now()
    const idle = [...models.values()]
      .filter(
        (model) =>
          model.activeAt &&
          at - model.activeAt > 5 * 60 * 1000 &&
          statusOf(model)[0] !== "generating",
      )
      .toSorted((a, b) => (b.rss || b.size) - (a.rss || a.size))[0]
    const app = state.procs.filter(quitWorthy).toSorted((a, b) => b.memory - a.memory)[0]
    const steps = [
      idle
        ? `unload ${idle.name} (${bytes(idle.rss || idle.size, 0)}, idle ${compactDuration((at - idle.activeAt) / 1000)})`
        : "",
      app ? `quit ${app.name} (${bytes(app.memory, 0)})` : "",
    ].filter(Boolean)
    return steps.length ? `→ ${steps.join(" or ")}` : "→ use a smaller quant or a shorter context"
  }
  if (kinds.has("heat")) {
    const hottest = state.procs.toSorted((a, b) => b.gpu - a.gpu || b.cpu - a.cpu)[0]
    const model = [...models.values()].find((candidate) => candidate.clients.size)
    const cause =
      hottest && (hottest.gpu > 0.3 || hottest.cpu > 100)
        ? `${hottest.model || hottest.name} at ${hottest.gpu > 0.3 ? `${(hottest.gpu * 100).toFixed(0)}% GPU` : `${hottest.cpu.toFixed(0)}% CPU`}${hottest.model && model ? ` for ${clientsOf(model, 1)}` : ""}`
        : ""
    const fix =
      state.battery.mode && state.battery.mode !== "High Power"
        ? "give it air, or High Power Mode to let the fans run"
        : "give it air"
    return `→ ${cause ? `${cause} · ` : ""}${fix}`
  }
  if (kinds.has("low")) {
    return "→ switch Energy Mode to Automatic in Battery settings"
  }
  if (kinds.has("battery")) {
    return "→ plug in"
  }
  return ""
}

function troubleSignature() {
  return trouble.active.map((item) => `${item.kind}${item.red ? "!" : ""}`).join(",")
}

function showTrouble() {
  return trouble.active.length > 0 && trouble.dismissed !== troubleSignature()
}

export {
  checkTrouble,
  generating,
  showTrouble,
  trouble,
  troubleAdvice,
  troubleNow,
  troubleSignature,
}
