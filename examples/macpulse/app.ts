import { createTestApp, runApp } from "../../packages/tui/src/index.ts"
import { FIXTURE } from "./core/fixture.ts"
import { loadHistory, saveHistory } from "./core/history.ts"
import { run } from "./core/io.ts"
import { advance, every } from "./core/scheduler.ts"
import { sampleCloud, SHOW_CLOUD } from "./sources/cloud.ts"
import { sampleDocker } from "./sources/docker.ts"
import { noteEvents } from "./sources/events.ts"
import { sampleModels } from "./sources/models/discover.ts"
import { sampleProcesses } from "./sources/processes.ts"
import { saveSpeeds } from "./sources/speed.ts"
import { sampleCpu } from "./sources/system/cpu.ts"
import { sampleDisk } from "./sources/system/disk.ts"
import { readFootprints, watchFootprints } from "./sources/system/footprints.ts"
import { sampleGpu } from "./sources/system/gpu.ts"
import { readInfo } from "./sources/system/info.ts"
import { sampleMemory } from "./sources/system/memory.ts"
import { sampleNetwork } from "./sources/system/network.ts"
import { samplePower } from "./sources/system/power.ts"
import { watchSensors } from "./sources/system/sensors.ts"
import { sampleJobs } from "./sources/tracing/bgjobs.ts"
import { containersRead, sampleClients } from "./sources/tracing/clients.ts"
import { sampleHour } from "./sources/tracing/hour.ts"
import { sampleFocus } from "./sources/focus.ts"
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
  loadHistory()
  // every() runs at once, and what was just loaded needs no saving.
  let first = true
  every(30000, () => {
    if (!first) {
      saveHistory()
    }
    first = false
  })
  process.on("exit", saveHistory)
  every(1000, () => {
    sampleCpu()
    return Promise.all([sampleGpu(), sampleMemory(), sampleNetwork()])
  })
  every(2000, samplePower)
  every(2000, sampleProcesses)
  every(2000, sampleDocker)
  every(2000, sampleFocus)
  every(3000, sampleClients)
  watchFootprints()
  watchSensors()
  every(15000, sampleDisk)
  every(3000, () => sampleJobs())
  every(1000, sampleModels)
  every(10000, saveSpeeds)
  every(5000, sampleHour)
  process.on("exit", saveSpeeds)
  if (SHOW_CLOUD) {
    every(2000, sampleCloud)
  }
  every(1000, noteEvents)
  // Last, since every() runs its task straight away and trouble reads what the others sampled.
  every(1000, checkTrouble)
}

/** Waits `ms`, on the fixture's clock in a fixture. */
function pause(ms: number) {
  if (FIXTURE) {
    return advance(ms)
  }
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * One reading of everything, for a command that prints and exits. What's measured over time, like
 * the CPU, each app's share of the GPU and paging, is measured over most of a second. Who uses
 * each model, and the progress of the jobs that do, are traced last. Nothing is scheduled, and
 * nothing notifies.
 */
async function sampleOnce() {
  await Promise.all([
    readInfo(),
    // One sample from top gives each process's footprint, the memory Activity Monitor shows.
    run("top", ["-l", "1", "-stats", "pid,mem,power"]).then(readFootprints),
    sampleModels(),
    sampleProcesses(),
    sampleMemory(),
    samplePower(),
    sampleDisk(),
  ])
  await pause(800)
  sampleCpu()
  // The second pass has each app's GPU time over the wait, the models' details, and the
  // processes counted under the models they hold.
  await Promise.all([sampleGpu(), sampleModels(), sampleMemory()])
  await sampleProcesses()
  await sampleFocus()
  // Containers are named once they've been read, so the clients are traced again after.
  await sampleClients()
  await containersRead()
  await sampleClients()
}

/**
 * Samples, then draws to the terminal. With `snapshot`, which MACPULSE_SNAPSHOT=1 sets, it prints
 * one screen and exits.
 */
function dashboard(snapshot = Boolean(process.env.MACPULSE_SNAPSHOT)) {
  start()
  if (snapshot) {
    const app = createTestApp({
      fps: FPS,
      view,
      keys,
      columns: Number(process.env.COLUMNS ?? 140),
      rows: Number(process.env.LINES ?? 44),
    })
    const shoot = () => {
      for (const shortcut of (process.env.MACPULSE_PRESS ?? "").split(" ").filter(Boolean)) {
        if (/^[^a-z0-9]$/i.test(shortcut)) {
          app.type(shortcut)
        } else {
          app.press(shortcut)
        }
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
  runApp({ fps: FPS, view, keys, mouse: true })
}

export { dashboard, fpsOf, sampleOnce, start }
