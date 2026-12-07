import { run } from "../../core/io.ts"
import { info, pushHistory, state } from "../../core/state.ts"

async function sampleGpu() {
  const out = await run("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"])
  const pick = (key: string) => {
    const match = out.match(new RegExp(`"${key}"=(\\d+)`))
    return match ? Number(match[1]) : 0
  }
  state.gpu.device = pick("Device Utilization %") / 100
  state.gpu.renderer = pick("Renderer Utilization %") / 100
  state.gpu.tiler = pick("Tiler Utilization %") / 100
  state.gpu.memory = pick("In use system memory")
  state.gpu.allocated = pick("Alloc system memory")
  const cores = out.match(/"gpu-core-count" = (\d+)/)
  if (cores) {
    info.gpuCores = Number(cores[1])
  }
  pushHistory(state.gpuHistory, state.gpu.device * 100)
  pushHistory(state.rendererHistory, state.gpu.renderer * 100)
}

export { sampleGpu }
