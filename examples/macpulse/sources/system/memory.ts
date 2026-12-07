import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import { info, pushHistory, state } from "../../core/state.ts"

const lastPaging = { out: 0, at: 0 }

async function sampleMemory() {
  const [vm, swap, pressure] = await Promise.all([
    run("vm_stat", []),
    run("sysctl", ["-n", "vm.swapusage"]),
    run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]),
  ])
  state.pressure = Number(pressure.trim()) || 1
  const page = Number(vm.match(/page size of (\d+)/)?.[1] ?? 16384)
  const pages = (key: string) => Number(vm.match(new RegExp(`${key}:\\s+(\\d+)`))?.[1] ?? 0) * page
  const wired = pages("Pages wired down")
  const compressed = pages("Pages occupied by compressor")
  const anonymous = pages("Anonymous pages")
  const purgeable = pages("Pages purgeable")
  const cached = pages("File-backed pages") + purgeable
  const app = Math.max(0, anonymous - purgeable)
  state.mem.wired = wired
  state.mem.compressed = compressed
  state.mem.cached = cached
  state.mem.used = app + wired + compressed
  const mb = (key: string) =>
    Number(swap.match(new RegExp(`${key} = ([\\d.]+)M`))?.[1] ?? 0) * 1024 * 1024
  state.mem.swapUsed = mb("used")
  state.mem.swapTotal = mb("total")
  // What's being written out to swap right now, not what was swapped long ago: the moment a
  // model starts paging, generation slows down.
  const out = pages("Pageouts") + pages("Swapouts")
  const at = now()
  if (lastPaging.at) {
    state.mem.swapping =
      Math.max(0, out - lastPaging.out) / Math.max(0.001, (at - lastPaging.at) / 1000)
  }
  lastPaging.out = out
  lastPaging.at = at
  pushHistory(state.memHistory, (state.mem.used / info.memory) * 100)
}

export { sampleMemory }
