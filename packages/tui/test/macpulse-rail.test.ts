import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The Machine rail and the vitals strip, drawn from state set by hand. The demo fixture stands in
// for the Mac so nothing is read from this one.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/demo")

const { createTestApp } = await import("../src/index.ts")
const { info, state } = await import("../../../examples/macpulse/core/state.ts")
const { drawRail, drawVitals } = await import("../../../examples/macpulse/ui/rail.ts")
const { RED } = await import("../../../examples/macpulse/core/theme.ts")

const GB = 1024 ** 3

function busyMac() {
  info.memory = 128 * GB
  state.cpu = 0.19
  state.load = [6.4, 5.2, 4.8]
  state.cores = [0.1, 0.4, 0.9, 0.2, 0.6, 0.05, 0.3, 0.8]
  state.gpu.device = 0.93
  state.gpu.memory = 62 * GB
  state.mem.used = 96 * GB
  state.mem.swapUsed = 4 * GB
  state.mem.swapping = 0
  state.pressure = 1
  state.watts = 76
  state.battery = {
    ...state.battery,
    present: true,
    percent: 1,
    external: true,
    watts: 76,
    adapter: 140,
  }
  state.sensorsRead = true
  state.temps.hottest = 76
  state.fans = [{ rpm: 4800, max: 6000 }]
  state.net.rx = 46000
  state.net.tx = 69000
  state.disk = { used: 1024 * GB, total: 2048 * GB, free: 1024 * GB }
  for (let at = 0; at < 60; at++) {
    state.cpuHistory.push(20 + at)
    state.gpuHistory.push(90)
    state.memHistory.push(75)
    state.wattHistory.push(70)
    state.tempHistory.push(76)
    state.rxHistory.push(40000 + at * 100)
    state.txHistory.push(60000)
  }
}

busyMac()

function rail(columns: number, rows: number) {
  return createTestApp({
    view: (frame) => drawRail(frame, { x: 0, y: 0, columns, rows }),
    columns,
    rows,
  })
}

function vitals(columns: number, rows: number) {
  return createTestApp({
    view: (frame) => drawVitals(frame, { x: 0, y: 0, columns, rows }),
    columns,
    rows,
  })
}

function has(lines: string[], value: string) {
  return lines.some((line) => line.includes(value))
}

test("a tall rail shows all six sections", () => {
  const lines = rail(46, 40).screen()
  assert.ok(has(lines, "Machine"))
  assert.ok(has(lines, "CPU 19%  load 6.4"))
  assert.ok(has(lines, "GPU 93%  wired 62 GB"))
  assert.ok(has(lines, "MEM 96/128 GB  pressure normal  swap 4.0 GB"))
  assert.ok(has(lines, "PWR 76 W  100% on AC"))
  assert.ok(has(lines, "TEMP chip 76°  fans 80%"))
  assert.ok(has(lines, "NET ↓46K/s ↑69K/s  disk 1 TB free"))
})

test("a short rail keeps CPU, GPU and memory and drops the rest", () => {
  const lines = rail(46, 14).screen()
  assert.ok(has(lines, "CPU 19%"))
  assert.ok(has(lines, "GPU 93%"))
  assert.ok(has(lines, "MEM 96/128"))
  assert.ok(!has(lines, "PWR"))
  assert.ok(!has(lines, "TEMP"))
  assert.ok(!has(lines, "NET"))
})

test("a narrow rail's lines stay inside the box", () => {
  const lines = rail(30, 20).screen()
  for (const line of lines.slice(1, -1)) {
    assert.ok(line.endsWith("│"), line)
    assert.equal([...line].length, 30, line)
  }
})

test("the vitals strip fits the width with every metric", () => {
  const lines = vitals(120, 1).screen()
  assert.equal(lines.length, 1)
  const line = lines[0] ?? ""
  for (const part of ["CPU", "GPU", "mem", "76°"]) {
    assert.ok(line.includes(part), part)
  }
  assert.ok([...line].length <= 120)
})

test("a narrow vitals strip drops whole items from the right", () => {
  const line = vitals(60, 1).screen()[0] ?? ""
  assert.ok([...line].length <= 60)
  assert.ok(line.includes("CPU 19%"))
  assert.ok(line.includes("mem 96/128"))
  assert.ok(!line.includes("free"))
  assert.ok(!line.includes("↓"))
  // The last item shown is whole: nothing ends in a cut-off word.
  assert.match(line, /(fans 80%|\d+ W)$/)
})

test("the second vitals row carries the load, not the cores", () => {
  const lines = vitals(120, 2).screen()
  assert.ok((lines[1] ?? "").includes("load 6.4 5.2 4.8"))
  assert.ok(!(lines[1] ?? "").includes("cores"))
})

test("busy is not a warning: 99% CPU and GPU are not drawn red", () => {
  state.cpu = 0.99
  state.gpu.device = 0.99
  const app = rail(46, 40)
  for (const label of ["CPU 99%", "GPU 99%"]) {
    const at = app.find(label)
    assert.ok(at, label)
    for (let dx = 0; dx < label.length; dx++) {
      assert.notEqual(app.cell(at.x + dx, at.y).fg, RED, label)
    }
  }
  state.cpu = 0.19
  state.gpu.device = 0.93
})

test("paging and heat do turn amber or red", () => {
  state.mem.swapping = 8 * 1024 ** 2
  state.temps.hottest = 97
  const app = rail(46, 40)
  const swap = app.find("swap 4.0 GB")
  assert.ok(swap)
  assert.equal(app.cell(swap.x + 5, swap.y).fg, RED)
  const temp = app.find("97°")
  assert.ok(temp)
  assert.equal(app.cell(temp.x, temp.y).fg, RED)
  state.mem.swapping = 0
  state.temps.hottest = 76
})
