import { signed64 } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { pushHistory, state } from "../../core/state.ts"

async function samplePower() {
  const out = await run("ioreg", ["-rn", "AppleSmartBattery"])
  if (!out) {
    state.battery.present = false
    return
  }
  const top = (key: string) => out.match(new RegExp(`"${key}" = (\\S+)`))?.[1] ?? ""
  const inner = (key: string) => out.match(new RegExp(`"${key}"=(\\d+)`))?.[1] ?? ""
  const voltage = Number(top("Voltage"))
  const amperage = top("InstantAmperage") ? signed64(top("InstantAmperage")) : 0
  const design = Number(inner("DesignCapacity"))
  const full = Number(inner("AppleRawMaxCapacity") || inner("FullChargeCapacity"))
  state.battery.present = true
  state.battery.percent =
    Number(top("CurrentCapacity")) / Math.max(1, Number(top("MaxCapacity")) || 100)
  state.battery.charging = top("IsCharging") === "Yes"
  state.battery.external = top("ExternalConnected") === "Yes"
  state.battery.watts = (voltage * amperage) / 1e6
  state.battery.cycles = Number(top("CycleCount"))
  state.battery.health = design ? full / design : 0
  state.battery.adapter = Number(out.match(/"Watts"=(\d+)/)?.[1] ?? 0)
  // Low Power Mode slows the GPU by about a third: worth knowing while a model runs.
  const settings = await run("pmset", ["-g"])
  const mode = Number(
    settings.match(/^\s*powermode\s+(\d)/m)?.[1] ??
      settings.match(/^\s*lowpowermode\s+(\d)/m)?.[1] ??
      0,
  )
  state.battery.mode = mode === 1 ? "Low Power" : mode === 2 ? "High Power" : "Automatic"
  const minutes = Number(top("TimeRemaining"))
  state.battery.remaining =
    minutes > 0 && minutes < 65535
      ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`
      : ""
  pushHistory(state.wattHistory, Math.abs(state.battery.watts))
  const thermal = await run("notifyutil", ["-g", "com.apple.system.thermalpressurelevel"])
  state.thermal = Number(thermal.trim().split(/\s+/)[1] ?? 0) || 0
}

export { samplePower }
