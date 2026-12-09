import assert from "node:assert/strict"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// Numbers that don't contradict each other: the GPU, the system's power, who's connected, the
// history kept across launches, and the copy that carries them. The trust fixture answers the
// GPU and battery reads in turn.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/trust")
const home = mkdtempSync(join(tmpdir(), "macpulse-trust-"))
process.env.MACPULSE_HOME = home

const { createTestApp } = await import("../src/index.ts")
const { info, state } = await import("../../../examples/macpulse/core/state.ts")
const { sampleGpu } = await import("../../../examples/macpulse/sources/system/gpu.ts")
const { samplePower, systemWatts } =
  await import("../../../examples/macpulse/sources/system/power.ts")
const { linger } = await import("../../../examples/macpulse/sources/tracing/clients.ts")
const { historyFile, historyText, loadHistory, restoreHistory, saveHistory } =
  await import("../../../examples/macpulse/core/history.ts")
const { busiestOnCpu, quantBits, weightsFact } =
  await import("../../../examples/macpulse/ui/facts.ts")
const { drawVitals, drawRail } = await import("../../../examples/macpulse/ui/rail.ts")
const { drawGpu } = await import("../../../examples/macpulse/ui/gpu.ts")
const { drawPower } = await import("../../../examples/macpulse/ui/power.ts")
const { drawHeader } = await import("../../../examples/macpulse/ui/header.ts")

const GB = 1024 ** 3

function app(name: string, cpu: number, gpu: number) {
  return {
    name,
    count: 1,
    cpu,
    memory: GB,
    gpu,
    power: 0,
    model: "",
    system: false,
    pids: [1],
    bundle: "",
  }
}

function draw(columns: number, rows: number, paint: (frame: never) => void) {
  return createTestApp({ view: (frame) => paint(frame as never), columns, rows }).screen()
}

test("a failed GPU read is no sample, and a 0 the apps contradict reads as their share", async () => {
  state.procs = []
  await sampleGpu()
  assert.equal(state.gpu.device, 0.91)
  assert.deepEqual(state.gpuHistory, [91])
  // ioreg printed nothing: the last good figure stands and the history gets no 0.
  await sampleGpu()
  assert.equal(state.gpu.device, 0.91)
  assert.deepEqual(state.gpuHistory, [91])
  // The driver's moment says 0 while the model's own GPU time says 87%.
  state.procs = [app("Qwen", 40, 0.87), app("WindowServer", 12, 0.02)]
  await sampleGpu()
  assert.ok(state.gpu.device >= 0.87, String(state.gpu.device))
  assert.equal(state.gpuHistory.length, 2)
  assert.ok((state.gpuHistory[1] ?? 0) >= 87)
  state.procs = []
})

test("power is what the whole Mac draws, not the battery's flow", async () => {
  state.wattHistory.length = 0
  await samplePower()
  // On AC under load: SystemLoad says 115 W while the battery tops up what the adapter can't.
  assert.equal(state.watts, 115.36)
  assert.ok(state.battery.watts < -26 && state.battery.watts > -27, String(state.battery.watts))
  assert.deepEqual(state.wattHistory, [115.36])
  // Unplugged, with no telemetry: the battery's output is the system's draw.
  await samplePower()
  assert.equal(state.battery.external, false)
  assert.equal(state.watts, 18)
  assert.deepEqual(state.wattHistory, [115.36, 18])
})

test("system watts fall back to the adapter's input, and say nothing they can't know", () => {
  const input = `"PowerTelemetryData" = {"SystemPowerIn"=44781,"SystemCurrentIn"=1610}`
  assert.equal(systemWatts(input, 16, true), 44.781)
  assert.equal(systemWatts(input, -10, true), 54.781)
  // On AC without telemetry the battery's flow says nothing about the system.
  assert.equal(systemWatts("", 16, true), 0)
  assert.equal(systemWatts("", -12, false), 12)
})

function calls(...pairs: [number, string][]) {
  return new Map(pairs.map(([pid, name]) => [pid, new Map([[name, 1]])]))
}

test("a caller counts for ten seconds after its last connection, once by process", () => {
  const none = new Map<number, Map<string, number>>()
  assert.deepEqual([...linger("qwen", calls([11, "omp"], [12, "omp"]), 0)], [["omp", 2]])
  // Between requests omp holds no connection, and still counts.
  assert.deepEqual([...linger("qwen", none, 3000)], [["omp", 2]])
  assert.deepEqual(
    [...linger("qwen", calls([20, "Zed"]), 9000)],
    [
      ["omp", 2],
      ["Zed", 1],
    ],
  )
  assert.deepEqual([...linger("qwen", none, 10_001)], [["Zed", 1]])
  assert.deepEqual([...linger("qwen", none, 19_001)], [])
  // Each model keeps its own.
  assert.deepEqual([...linger("other", none, 19_001)], [])
  // A process renamed since, like Docker once its containers are read, is counted as it is now.
  linger("studio", new Map([[30, new Map([["Docker via Studio", 3]])]]), 0)
  const named = new Map([
    [
      30,
      new Map([
        ["eval (Bench) via Studio", 2],
        ["slow via Studio", 1],
      ]),
    ],
  ])
  assert.deepEqual(
    [...linger("studio", named, 1000)],
    [
      ["eval (Bench) via Studio", 2],
      ["slow via Studio", 1],
    ],
  )
  // The server's own app is counted once, however many of its processes watch.
  assert.deepEqual(
    [...linger("omlx", calls([1, "oMLX app"], [2, "oMLX app"]), 0, "oMLX app")],
    [["oMLX app", 1]],
  )
})

test("the history round-trips as lines of numbers, only when it's fresh", () => {
  state.cpuHistory.splice(0, Infinity, 12.34, 50)
  state.gpuHistory.splice(0, Infinity, 90)
  state.rxHistory.splice(0, Infinity, 46000)
  const saved = historyText(1_000_000)
  assert.match(saved, /^macpulse-history 1 1000000\ncpu 12\.3 50\ngpu 90\n/)
  state.cpuHistory.splice(0, Infinity, 7)
  state.gpuHistory.length = 0
  state.rxHistory.length = 0
  // Loaded under ten minutes on, the saved values go before what's been sampled since.
  assert.equal(restoreHistory(saved, 1_000_000 + 9 * 60_000), 7)
  assert.deepEqual(state.cpuHistory, [12.3, 50, 7])
  assert.deepEqual(state.gpuHistory, [90])
  assert.deepEqual(state.rxHistory, [46000])
  state.gpuHistory.length = 0
  assert.equal(restoreHistory(saved, 1_000_000 + 11 * 60_000), 0)
  assert.deepEqual(state.gpuHistory, [])
  // Anything that isn't a finite number is skipped; a file that isn't ours is ignored.
  assert.equal(restoreHistory("macpulse-history 1 5\ngpu 1 x NaN 2 Infinity\n", 5), 1)
  assert.deepEqual(state.gpuHistory, [1, 2])
  assert.equal(restoreHistory('{"gpu":[1]}', 5), 0)
})

test("the history file lives in MACPULSE_HOME, and a fixture writes none", () => {
  assert.equal(historyFile(), join(home, "history.txt"))
  saveHistory()
  assert.equal(existsSync(historyFile()), false)
  assert.equal(loadHistory(), 0)
})

test("bits per weight follow the quant, and a MoE's total is its total", () => {
  assert.equal(quantBits("oQ8e"), 8)
  assert.equal(quantBits("4bit"), 4)
  assert.equal(quantBits("Q4_K_M"), 4)
  assert.equal(quantBits("bf16"), 16)
  assert.equal(quantBits("mystery"), 0)
  // 58 GB loaded is more than weights: no bits are worked out from it.
  const loaded = weightsFact("Qwen4-35B-A3B-oQ8e-mtp", "oQ8e", "35B-A3B", 58.2 * GB)
  assert.equal(
    loaded,
    "Qwen4-35B-A3B-oQ8e-mtp stores its 35B parameters at 8 bits each, not the original 16, and only 3B of them work on each token.",
  )
  assert.doesNotMatch(loaded, /14\.\d/)
  const weights = weightsFact("Llama-8B", "4bit", "8B", 4.5e9)
  assert.match(weights, /8B parameters at 4 bits each \(4\.5 bits with the scales/)
  assert.equal(weightsFact("x", "", "8B", 4.5e9), "")
  assert.equal(weightsFact("x", "4bit", "", 4.5e9), "")
})

test("the busiest process is the one using the most CPU", () => {
  state.procs = [app("launchd", 0.2, 0), app("omp", 85, 0), app("Ghostty", 12, 0.01)]
  assert.equal(busiestOnCpu()?.name, "omp")
  state.procs = [app("launchd", 0.2, 0)]
  assert.equal(busiestOnCpu(), null)
  state.procs = []
})

function busyMac() {
  info.memory = 128 * GB
  info.host = "Jacks-MacBook-Pro"
  info.model = "MacBook Pro"
  info.macos = "27.2.1"
  info.build = "26B8132"
  state.cpu = 0.21
  state.load = [4.3, 4.3, 4.4]
  state.cores = [0.1, 0.4, 0.9, 0.2]
  state.gpu.device = 0.9
  state.gpu.memory = 61 * GB
  state.mem.used = 98 * GB
  state.mem.swapUsed = 3.9 * GB
  state.mem.swapping = 0
  state.pressure = 1
  state.watts = 112.4
  state.battery = {
    ...state.battery,
    present: true,
    percent: 1,
    external: true,
    charging: false,
    watts: -28,
    adapter: 94,
  }
  state.net.rx = 46000
  state.net.tx = 23000
  state.net.rxTotal = 300 * GB
  state.disk = { used: 700 * GB, total: 1900 * GB, free: 1.2 * 1024 * GB }
  state.gpuHistory.splice(0, Infinity, 90, 91, 89)
  state.wattHistory.splice(0, Infinity, 110, 112)
  state.procs = [app("Qwen", 40, 0.87)]
}

test("the vitals strip shows rates a second, one unit style and the system's watts", () => {
  busyMac()
  const [first = "", second = ""] = draw(236, 2, (frame) =>
    drawVitals(frame, { x: 0, y: 0, columns: 236, rows: 2 }),
  )
  assert.match(first, /↓46K\/s ↑23K\/s/)
  assert.match(first, /mem 98\/128 GB/)
  assert.match(first, /112 W/)
  assert.match(first, /1\.2 TB free/)
  assert.doesNotMatch(first, /\d[KMGT] |\dT\b/)
  // The second row adds what the first doesn't: no per-core strip, no CPU card repeated.
  assert.doesNotMatch(second, /cores|[▁▂▃▄▅▆▇█]{3}/)
  assert.match(second, /load 4\.3 4\.3 4\.4/)
  assert.match(second, /pressure normal/)
  assert.match(second, /swap 3\.9 GB/)
  assert.match(second, /battery 100% on AC/)
})

test("the rail's power line is the system's draw", () => {
  busyMac()
  const lines = draw(46, 40, (frame) => drawRail(frame, { x: 0, y: 0, columns: 46, rows: 40 }))
  assert.ok(lines.some((line) => line.includes("PWR 112 W  100% on AC")))
  assert.ok(lines.some((line) => line.includes("NET ↓46K/s ↑23K/s")))
})

test("the Power card leads with the system and keeps the battery's flow under it", () => {
  busyMac()
  const lines = draw(60, 10, (frame) => drawPower(frame, { x: 0, y: 0, columns: 60, rows: 10 }))
  assert.ok(lines.some((line) => line.includes("system 112.4 W  adapter 94 W")))
  assert.ok(lines.some((line) => line.includes("battery out 28.0 W")))
})

test("the GPU card shows the device and its users, without renderer or tiler", () => {
  busyMac()
  const lines = draw(60, 12, (frame) => drawGpu(frame, { x: 0, y: 0, columns: 60, rows: 12 }))
  const screen = lines.join("\n")
  assert.doesNotMatch(screen, /renderer|tiler/)
  assert.match(screen, /device/)
  assert.match(screen, /on gpu  Qwen 87%/)
})

test("the header drops the OS build and shows the clock to the minute", () => {
  busyMac()
  const [line = ""] = draw(200, 1, (frame) =>
    drawHeader(frame, { x: 0, y: 0, columns: 200, rows: 1 }),
  )
  assert.match(line, /macOS 27\.2\.1(?! \()/)
  assert.doesNotMatch(line, /26B8132/)
  assert.match(line, /up \d+d \d+h  \d\d:\d\d$/)
})
