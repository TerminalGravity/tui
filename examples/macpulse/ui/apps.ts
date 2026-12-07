import {
  type StyleInput,
  type Frame,
  type Rect,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { type AppUsage, info, state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, RED, TEXT, VIOLET } from "../core/theme.ts"
import { containers } from "../sources/docker.ts"
import { models, shortOwner } from "../sources/models/model.ts"
import { statusOf } from "../sources/models/status.ts"
import { quiet, quitWorthy } from "../sources/processes.ts"
import { meterRow, panel } from "./widgets.ts"

function sortKey(app: AppUsage) {
  return state.sortBy === "gpu" ? app.gpu : state.sortBy === "cpu" ? app.cpu : app.memory
}

// The apps, as a memory budget: memory decides whether a model fits, so the models come first,
// then whatever else holds memory, the GPU or the CPU. Idle daemons fold into one line.
function drawProcesses(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `Apps by ${state.sortBy}`, RED)
  if (inner.rows < 2) {
    return
  }
  const total = info.memory
  const free = Math.max(0, total - state.mem.used)
  const freeShare = free / total
  const paging = state.mem.swapping
  const bottom = inner.y + inner.rows
  const roomy = inner.rows >= 9
  let y = inner.y

  // What quitting would give back: the biggest apps that aren't models or the system.
  const candidates = state.procs.filter(quitWorthy).toSorted((a, b) => b.memory - a.memory)
  const tight = freeShare < 0.15 || paging > 0
  const freed = candidates.slice(0, 2).reduce((sum, app) => sum + app.memory, 0)
  const advice = tight && candidates.length ? `quit ↓ → +${bytes(freed, 0)}` : ""

  // What's allocated to the GPU against what Metal lets it have: the next model has to fit in
  // the gap. Idle models can sit allocated with little of it in active use, shown after.
  const gpuShare = info.gpuCap ? state.gpu.allocated / info.gpuCap : 0
  if (roomy) {
    const freeText = `${bytes(free)} of ${bytes(total, 0)}`
    const gpuText = `${bytes(state.gpu.allocated, 0)} of ${bytes(info.gpuCap, 0)}`
    const widths = { name: 10, value: Math.max(freeText.length, gpuText.length) + 1 }
    meterRow(
      frame,
      inner,
      y++,
      "free",
      freeShare,
      freeText,
      freeShare < 0.1 ? RED : freeShare < 0.2 ? AMBER : GREEN,
      widths,
    )
    meterRow(
      frame,
      inner,
      y++,
      "gpu alloc",
      gpuShare,
      gpuText,
      gpuShare > 0.92 ? RED : gpuShare > 0.8 ? AMBER : VIOLET,
      widths,
    )
  }
  // A line only when there's something to do: paging now is what slows a model, and swap left
  // over from hours ago isn't. Metal's default cap only matters once the GPU nears it.
  const lowPower = state.battery.mode === "Low Power"
  const capNote = roomy && !info.gpuCapSet && gpuShare > 0.8 ? "cap is Metal's default" : ""
  if (paging > 0 || lowPower || advice || capNote) {
    let x = inner.x
    if (paging > 0) {
      x = text(
        frame,
        x,
        y,
        `paging ${bytes(paging)}/s`,
        { fg: paging > 1024 ** 2 ? RED : AMBER, bold: true },
        inner,
      )
      x += 2
    }
    if (lowPower) {
      x = text(frame, x, y, "low power: GPU −⅓", { fg: AMBER, bold: true }, inner) + 2
    }
    if (advice) {
      x = text(frame, x, y, advice, { fg: AMBER }, inner) + 2
    }
    if (capNote) {
      text(frame, x, y, capNote, { fg: FAINT }, inner)
    }
    y++
  }

  const owners = new Set([...models.values()].map((model) => model.owner))
  const busyModel = [...models.values()].some((model) => statusOf(model)[0] === "generating")
  const modelApps = state.procs.filter((app) => app.model).toSorted((a, b) => b.memory - a.memory)
  let others = state.procs.filter((app) => !app.model && !quiet(app))
  if (state.sortBy === "gpu") {
    others = others.filter((app) => app.gpu >= 0.02)
  }
  others = others.toSorted((a, b) => sortKey(b) - sortKey(a) || b.memory - a.memory)
  // Each model's host app follows it, so what a model costs reads as one block, but only once
  // the model's own row is there: in the first samples a model can be known before its process
  // is. A host that holds its models in its own processes, like Ollama, joins any model block.
  const listedOwners = new Set(modelApps.map((app) => app.name.replace(/ model$/, "")))
  const holders = new Set(
    [...models.values()].filter((model) => !model.pid).map((model) => model.owner),
  )
  const hosted = (app: AppUsage) =>
    listedOwners.has(app.name) || (modelApps.length > 0 && holders.has(app.name))
  const hosts = others.filter(hosted)
  others = others.filter((app) => !hosted(app))
  const sorted = [...modelApps, ...hosts, ...others]

  // Columns, narrowest first to go: CPU, then GPU. Names keep at least 12 cells.
  const memWidth = 7
  const showGpu = inner.columns >= 2 + 12 + memWidth + 5
  const showCpu = inner.columns >= 2 + 12 + memWidth + 10
  const nameWidth = inner.columns - 2 - memWidth - (showGpu ? 5 : 0) - (showCpu ? 5 : 0) - 1
  const memX = inner.x + 2 + nameWidth + 1
  const gpuX = memX + memWidth
  const cpuX = gpuX + (showGpu ? 5 : 0)
  const heading: StyleInput = { fg: FAINT, bold: true }
  if (y < bottom - 1) {
    text(frame, inner.x + 2, y, "APP", heading, inner)
    text(frame, memX, y, "MEM".padStart(memWidth), heading, inner)
    if (showGpu) {
      text(frame, gpuX, y, "GPU".padStart(5), heading, inner)
    }
    if (showCpu) {
      text(frame, cpuX, y, "CPU".padStart(5), heading, inner)
    }
    y++
  }

  // What the apps don't account for of used memory gets the last row, when the list leaves one.
  let appsMemory = 0
  for (const app of state.procs) {
    appsMemory += app.memory
  }
  const listRows = Math.max(0, bottom - y - 1)
  const showRest = state.mem.used > 0 && state.procs.length > 0 && sorted.length < listRows
  const moreY = showRest ? bottom - 2 : bottom - 1
  const shownApps = sorted.slice(0, showRest ? listRows - 1 : listRows)
  let shownMemory = 0
  for (const app of shownApps) {
    shownMemory += app.memory
    const gpu = Math.min(1, app.gpu)
    // A non-model app using the GPU while a model generates is taking time from it.
    const competing = !app.model && !app.system && !owners.has(app.name) && busyModel && gpu > 0.05
    const quit = tight && quitWorthy(app) && candidates.slice(0, 2).includes(app)
    const marker = app.model ? "◆" : competing ? "!" : quit ? "↓" : " "
    text(
      frame,
      inner.x,
      y,
      marker,
      { fg: app.model ? GREEN : competing ? RED : AMBER, bold: true },
      inner,
    )
    const suffix = app.model
      ? ` ${shortOwner(app.name.replace(/ model$/, ""))}`
      : app.count > 1
        ? ` ×${app.count}`
        : ""
    const indent = hosts.includes(app) ? 2 : 0
    const title = truncate(
      `${indent ? "└ " : ""}${app.model || app.name}`,
      Math.max(4, nameWidth - suffix.length),
    )
    const after = text(
      frame,
      inner.x + 2,
      y,
      title,
      { fg: app.system ? MUTED : TEXT, bold: Boolean(app.model) },
      inner,
    )
    const nameArea = { ...inner, columns: memX - inner.x - 1 }
    const end = text(frame, after, y, suffix, { fg: FAINT }, nameArea)
    // The app's name goes first; its containers' trouble takes what room is left.
    const room = memX - 1 - end
    if (app.name === "Docker VM" && containers.note && room >= 6) {
      text(frame, end, y, truncate(` · ${containers.note}`, room), { fg: AMBER }, nameArea)
    }
    // A model is meant to be big: only other apps get warning colors for their size.
    const memShare = app.memory / total
    const memColor = app.model ? GREEN : memShare > 0.1 ? AMBER : quit ? AMBER : BLUE
    const memText = bytes(
      app.memory,
      app.memory >= 1024 ** 3 && app.memory < 10 * 1024 ** 3 ? 1 : 0,
    )
    text(frame, memX, y, memText.padStart(memWidth), { fg: memColor }, inner)
    if (showGpu) {
      const gpuText = gpu >= 0.005 ? `${(gpu * 100).toFixed(0)}%` : "·"
      text(
        frame,
        gpuX,
        y,
        gpuText.padStart(5),
        { fg: competing ? RED : gpu > 0.05 ? VIOLET : FAINT, bold: competing },
        inner,
      )
    }
    if (showCpu) {
      const cpuText = app.cpu >= 0.5 ? `${app.cpu.toFixed(0)}%` : "·"
      text(
        frame,
        cpuX,
        y,
        cpuText.padStart(5),
        { fg: app.cpu > 100 ? RED : app.cpu > 25 ? AMBER : app.cpu >= 0.5 ? MUTED : FAINT },
        inner,
      )
    }
    y++
  }
  // The key for the marks, only those on screen.
  const marks = new Set<string>()
  for (const app of shownApps) {
    const competing =
      !app.model && !app.system && !owners.has(app.name) && busyModel && Math.min(1, app.gpu) > 0.05
    if (competing) {
      marks.add("! GPU")
    } else if (tight && candidates.slice(0, 2).includes(app)) {
      marks.add("↓ quit")
    }
  }
  if (marks.size) {
    const legend = ` ${[...marks].join(" ")} `
    text(frame, rect.x + rect.columns - legend.length - 2, rect.y, legend, { fg: AMBER }, rect)
  }
  if (state.sortBy === "gpu" && !others.length && y < moreY) {
    text(frame, inner.x + 2, y, "nothing else on the GPU", { fg: GREEN }, inner)
  }

  // Everything not listed, counted and added up the same way.
  text(
    frame,
    inner.x,
    moreY,
    `+${state.procs.length - shownApps.length} more · ${bytes(appsMemory - shownMemory)}`,
    { fg: FAINT },
    inner,
  )
  // Footprints and resident sizes overlap, and the kernel, wired GPU memory and the compressor
  // belong to no app, so what's left is a rough share rather than an exact one.
  if (showRest) {
    const rest = state.mem.used - appsMemory
    text(
      frame,
      inner.x,
      bottom - 1,
      rest >= 0 ? `system & wired · ~${bytes(rest)}` : `shared, counted twice · −${bytes(-rest)}`,
      { fg: FAINT },
      inner,
    )
  }
}

export { drawProcesses }
