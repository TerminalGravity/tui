import { createTestApp, runApp } from "../../packages/tui/src/index.ts"
import { FIXTURE } from "./core/fixture.ts"
import { advance, every } from "./core/scheduler.ts"
import { sampleCloud, SHOW_CLOUD } from "./sources/cloud.ts"
import { sampleDocker } from "./sources/docker.ts"
import { sampleModels } from "./sources/models/discover.ts"
import { sampleProcesses } from "./sources/processes.ts"
import { saveSpeeds } from "./sources/speed.ts"
import { sampleCpu } from "./sources/system/cpu.ts"
import { sampleDisk } from "./sources/system/disk.ts"
import { watchFootprints } from "./sources/system/footprints.ts"
import { sampleGpu } from "./sources/system/gpu.ts"
import { readInfo } from "./sources/system/info.ts"
import { sampleMemory } from "./sources/system/memory.ts"
import { sampleNetwork } from "./sources/system/network.ts"
import { samplePower } from "./sources/system/power.ts"
import { watchSensors } from "./sources/system/sensors.ts"
import { sampleClients } from "./sources/tracing/clients.ts"
import { sampleGateway, sampleTraining, sampleTrading } from "./sources/trading.ts"
import { checkTrouble } from "./sources/trouble.ts"
import { facts } from "./ui/facts.ts"
import { keys } from "./ui/keys.ts"
import { view } from "./ui/view.ts"

// macpulse: a live look at this Mac. CPU per core, GPU from the accelerator's own counters,
// memory, power, network, the busiest processes, and a few facts worked out from it all.

/** Frames a second, from MACPULSE_FPS: 30 unless set, and kept between 5 and 60. */
function fpsOf(value: string | undefined) {
  const fps = Math.round(Number(value))
  return value?.trim() && Number.isFinite(fps) ? Math.min(60, Math.max(5, fps)) : 30
}

const FPS = fpsOf(process.env.MACPULSE_FPS)

/** Starts every sampler, in the order they first run. */
function start() {
  void readInfo()
  every(1000, () => {
    sampleCpu()
    return Promise.all([sampleGpu(), sampleMemory(), sampleNetwork()])
  })
  every(2000, samplePower)
  every(2000, sampleProcesses)
  every(2000, sampleDocker)
  every(3000, sampleClients)
  watchFootprints()
  watchSensors()
  every(15000, sampleDisk)
  every(1000, sampleModels)
  every(10000, saveSpeeds)
  process.on("exit", saveSpeeds)
  if (SHOW_CLOUD) {
    every(2000, sampleCloud)
  }
  every(5000, sampleTrading)
  every(15000, sampleTraining)
  every(30000, sampleGateway)
  // Last, since every() runs its task straight away and trouble reads what the others sampled.
  every(1000, checkTrouble)
}

/** Samples, then draws to the terminal; with MACPULSE_SNAPSHOT=1, prints one screen and exits. */
function main() {
  start()
  // MACPULSE_SNAPSHOT=1 prints one screen as text after a few samples, without a terminal.
  if (process.env.MACPULSE_SNAPSHOT) {
    const app = createTestApp({
      fps: FPS,
      view,
      keys,
      columns: Number(process.env.COLUMNS ?? 140),
      rows: Number(process.env.LINES ?? 44),
    })
    const shoot = () => {
      for (const shortcut of (process.env.MACPULSE_PRESS ?? "").split(" ").filter(Boolean)) {
        app.press(shortcut)
      }
      for (let at = 0; at < 40; at++) {
        app.advance(100)
      }
      console.log(app.screen())
      if (process.env.MACPULSE_FACTS) {
        console.log(
          facts()
            .map((fact) => `✦ ${fact}`)
            .join("\n"),
        )
      }
      process.exit(0)
    }
    if (FIXTURE) {
      void advance(6500).then(shoot)
    } else {
      setTimeout(shoot, 6500)
    }
    return
  }
  if (FIXTURE) {
    let stepping = false
    setInterval(() => {
      if (!stepping) {
        stepping = true
        void advance(100).then(() => {
          stepping = false
        })
      }
    }, 100).unref()
  }
  runApp({ fps: FPS, view, keys })
}

export { fpsOf, main, start }
