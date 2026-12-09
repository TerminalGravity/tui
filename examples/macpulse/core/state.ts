import { now } from "./clock.ts"
import { cpuTimes, loadAverage, machine } from "./host.ts"

const HISTORY = 240

function pushHistory(list: number[], value: number) {
  list.push(value)
  if (list.length > HISTORY) {
    list.shift()
  }
}

// The last `count` values, with gaps in front, so the newest is always at the right edge.
function recent(list: number[], count: number) {
  const out: number[] = Array.from({ length: Math.max(0, count) }, () => Number.NaN)
  const shown = Math.min(count, list.length)
  for (let at = 0; at < shown; at++) {
    out[count - shown + at] = list[list.length - shown + at] ?? Number.NaN
  }
  return out
}

// What we know about the machine, read once.
const mac = machine()

const info = {
  chip: mac.chip,
  model: "Mac",
  macos: "",
  build: "",
  host: mac.hostname.replace(/\.local$/, ""),
  gpuCores: 0,
  display: "",
  pixels: 0,
  perf0: { name: "P", count: 0 },
  perf1: { name: "E", count: 0 },
  memory: mac.memory,
  boot: now() / 1000 - mac.uptime,
  /** How much memory the GPU may wire, and whether that's macOS's default or a set limit. */
  gpuCap: 0,
  gpuCapSet: false,
}

// What changes, sampled in the background.
const state = {
  cores: cpuTimes().map(() => 0),
  cpu: 0,
  cpuHistory: [] as number[],
  gpu: { device: 0, renderer: 0, tiler: 0, memory: 0, allocated: 0 },
  gpuHistory: [] as number[],
  mem: { used: 0, wired: 0, compressed: 0, cached: 0, swapUsed: 0, swapTotal: 0, swapping: 0 },
  /** The kernel's memory pressure: 1 normal, 2 warning, 4 critical. */
  pressure: 1,
  /** Thermal pressure: 0 nominal, 1 moderate, 2 heavy, 3 trapping, 4 sleeping. Above 0 the chip slows. */
  thermal: 0,
  memHistory: [] as number[],
  net: { rx: 0, tx: 0, rxTotal: 0, txTotal: 0 },
  rxHistory: [] as number[],
  txHistory: [] as number[],
  battery: {
    present: false,
    percent: 0,
    charging: false,
    external: false,
    watts: 0,
    cycles: 0,
    health: 0,
    remaining: "",
    adapter: 0,
    mode: "",
  },
  /** What the whole Mac draws, in watts, from the power telemetry; 0 when nothing says. */
  watts: 0,
  /** The system's watts, not the battery's flow. */
  wattHistory: [] as number[],
  /** Fan speeds and their maximums in rpm, read from the SMC. Empty on Macs without fans. */
  fans: [] as { rpm: number; max: number }[],
  /** Degrees Celsius: the die sensors' hottest and mean, the warmest battery cell, and the SSD. 0 until read. */
  temps: { hottest: 0, average: 0, battery: 0, ssd: 0 },
  tempHistory: [] as number[],
  sensorsRead: false,
  disk: { used: 0, total: 0, free: 0 },
  procs: [] as AppUsage[],
  processCount: 0,
  load: loadAverage(),
  paused: false,
  sortBy: "memory" as "memory" | "gpu" | "cpu",
}

// Shown values glide toward the sampled ones.
const shown = { cpu: 0, gpu: 0, renderer: 0, tiler: 0, cores: state.cores.map(() => 0) }

/** One app's processes, added up. */
interface AppUsage {
  name: string
  count: number
  cpu: number
  /** What Activity Monitor calls Memory: the footprint, not the resident size. */
  memory: number
  /** Share of the GPU's time, from each process's own Metal clients. */
  gpu: number
  /** Activity Monitor's Energy Impact. */
  power: number
  /** The models these processes serve, when they're a model's. */
  model: string
  system: boolean
  /** Its processes' ids. */
  pids: number[]
  /** The .app it runs from, to ask it to quit as the Dock does; "" when it isn't one. */
  bundle: string
}

export { type AppUsage, info, mac, pushHistory, recent, shown, state }
