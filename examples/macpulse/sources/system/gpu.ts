import { run } from "../../core/io.ts"
import { info, pushHistory, state } from "../../core/state.ts"

/** The share of the GPU the apps' own Metal clients used over the last sample, 0 to 1. */
function appsOnGpu() {
  let sum = 0
  for (const app of state.procs) {
    sum += app.gpu
  }
  return Math.min(1, sum)
}

/**
 * Reads the accelerator's counters. A failed read is no sample: the last good figure stands and
 * nothing goes into the history.
 */
async function sampleGpu() {
  const out = await run("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"])
  const pick = (key: string) => {
    const match = out.match(new RegExp(`"${key}"=(\\d+)`))
    return match ? Number(match[1]) : -1
  }
  const device = pick("Device Utilization %")
  if (device < 0) {
    return
  }
  // The driver's figure covers a moment, and reads 0 now and then under full load; the apps'
  // GPU time covers the whole interval, so the device is never less busy than its apps.
  state.gpu.device = Math.max(Math.min(1, device / 100), appsOnGpu())
  state.gpu.renderer = Math.max(0, pick("Renderer Utilization %")) / 100
  state.gpu.tiler = Math.max(0, pick("Tiler Utilization %")) / 100
  const memory = pick("In use system memory")
  if (memory >= 0) {
    state.gpu.memory = memory
  }
  const allocated = pick("Alloc system memory")
  if (allocated >= 0) {
    state.gpu.allocated = allocated
  }
  const cores = out.match(/"gpu-core-count" = (\d+)/)
  if (cores) {
    info.gpuCores = Number(cores[1])
  }
  pushHistory(state.gpuHistory, state.gpu.device * 100)
}

export { appsOnGpu, sampleGpu }
