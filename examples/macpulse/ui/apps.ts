import {
  type Color,
  type StyleInput,
  type Frame,
  type Rect,
  text,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { type AppUsage, info, state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { containers, type Running } from "../sources/docker.ts"
import { models, shortOwner } from "../sources/models/model.ts"
import { statusOf } from "../sources/models/status.ts"
import { daemonPurpose } from "../sources/daemons.ts"
import { focus } from "../sources/focus.ts"
import { quiet, quitWorthy } from "../sources/processes.ts"
import { type BrowserGroup, browsers, sessionNames } from "../sources/tracing/browsers.ts"
import { agentSessions, type SessionGroup, sessionCount } from "../sources/tracing/sessions.ts"
import { meterRow, panel } from "./widgets.ts"

// Half a core or more is worth seeing whatever the list is sorted by: a daemon that small in
// memory would otherwise never make the list.
const HOG = 50

/** Apps using at least half a core first, busiest first; the rest keep their order. */
function pinHogs(apps: AppUsage[]) {
  const hogs = apps.filter((app) => app.cpu >= HOG).toSorted((a, b) => b.cpu - a.cpu)
  return hogs.length ? [...hogs, ...apps.filter((app) => app.cpu < HOG)] : apps
}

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
  others = pinHogs(others.toSorted((a, b) => sortKey(b) - sortKey(a) || b.memory - a.memory))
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
  // agent-browser's sessions sit under its row, one line per agent and project, the way a model's
  // host app sits under the model; their names get a line of their own only when there's room.
  // A coding agent's sessions sit under its row the same way, by project, the busiest first.
  const lines: {
    app: AppUsage
    group?: BrowserGroup
    agent?: SessionGroup
    folded?: SessionGroup[]
    container?: Running
    detail?: string
  }[] = []
  for (const app of sorted) {
    lines.push({ app })
    if (app.name === "agent-browser") {
      for (const group of browsers.groups.slice(0, 4)) {
        lines.push({ app, group })
      }
    }
    const groups = agentSessions.get(app.name)?.groups ?? []
    const shown = groups.length > 5 ? 4 : groups.length
    for (const agent of groups.slice(0, shown)) {
      lines.push({ app, agent })
    }
    if (groups.length > shown) {
      lines.push({ app, folded: groups.slice(shown) })
    }
    if (app.name === "Docker VM") {
      for (const container of containers.running.slice(0, 4)) {
        lines.push({ app, container })
      }
    }
  }
  const named = lines.filter((line) => line.group?.sessions.length).length
  if (named && lines.length + named < listRows - 1) {
    for (let at = lines.length - 1; at >= 0; at--) {
      const line = lines[at]
      if (line?.group?.sessions.length) {
        lines.splice(at + 1, 0, { app: line.app, detail: sessionNames(line.group.sessions) })
      }
    }
  }
  const showRest = state.mem.used > 0 && state.procs.length > 0 && lines.length < listRows
  const moreY = showRest ? bottom - 2 : bottom - 1
  const shownLines = lines.slice(0, showRest ? listRows - 1 : listRows)
  const shownApps = shownLines
    .filter(
      (line) =>
        !line.group && !line.agent && !line.folded && !line.container && line.detail === undefined,
    )
    .map((line) => line.app)

  function drawColumns(
    memory: number,
    share: number,
    cpu: number,
    memColor: Color,
    competing: boolean,
  ) {
    const gpu = Math.min(1, share)
    const memText = bytes(memory, memory >= 1024 ** 3 && memory < 10 * 1024 ** 3 ? 1 : 0)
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
      const cpuText = cpu >= 0.5 ? `${cpu.toFixed(0)}%` : "·"
      text(
        frame,
        cpuX,
        y,
        cpuText.padStart(5),
        { fg: cpu > 100 ? RED : cpu > 25 ? AMBER : cpu >= 0.5 ? MUTED : FAINT },
        inner,
      )
    }
  }

  let shownMemory = 0
  for (const { app, group, agent, folded, container, detail } of shownLines) {
    const nameArea = { ...inner, columns: memX - inner.x - 1 }
    if (agent || folded) {
      // A project's sessions; what didn't fit folds into one line naming the rest.
      let memory = 0
      let cpu = 0
      let gpu = 0
      for (const one of folded ?? (agent ? [agent] : [])) {
        memory += one.memory
        cpu += one.cpu
        gpu += one.gpu
      }
      const count = agent ? sessionCount(agent) : ""
      const suffix = count ? ` · ${count}` : folded ? ` · ${folded.map((one) => one.project || "?").join(", ")}` : ""
      const label = agent ? agent.project || "unknown folder" : `+${folded?.length ?? 0} more`
      const room = Math.max(4, nameWidth - 2)
      const title = truncate(`└ ${label}`, agent ? Math.max(4, room - widthOf(suffix)) : room)
      const after = text(frame, inner.x + 4, y, title, { fg: agent ? TEXT : MUTED }, nameArea)
      text(frame, after, y, truncate(suffix, Math.max(0, inner.x + 4 + room - after)), { fg: FAINT }, nameArea)
      drawColumns(memory, gpu, cpu, memory / total > 0.1 ? AMBER : BLUE, false)
      y++
      continue
    }
    if (detail !== undefined) {
      text(
        frame,
        inner.x + 6,
        y,
        truncate(detail, Math.max(4, nameWidth - 4)),
        { fg: FAINT },
        nameArea,
      )
      y++
      continue
    }
    if (container) {
      const status = ` · ${container.status}`
      const name = truncate(`└ ${container.name}`, Math.max(4, nameWidth - 2 - status.length))
      const after = text(frame, inner.x + 4, y, name, { fg: TEXT }, nameArea)
      text(frame, after, y, status, { fg: container.healthy ? FAINT : AMBER }, nameArea)
      y++
      continue
    }
    if (group) {
      // Short of room, a worktree's repo goes first, then "Code" from "Claude Code".
      const suffix = ` · ${group.daemons}`
      const room = Math.max(4, nameWidth - 2 - suffix.length)
      const project = group.project.split(" · ")[1] ?? group.project
      const labels = [
        group.project ? `${group.agent} · ${group.project}` : group.agent,
        project ? `${group.agent} · ${project}` : group.agent,
        `${group.agent.replace("Claude Code", "Claude")}${project ? ` · ${project}` : ""}`,
      ]
      const title = truncate(
        `└ ${labels.find((label) => widthOf(label) + 2 <= room) ?? labels[2]}`,
        room,
      )
      const after = text(frame, inner.x + 4, y, title, { fg: TEXT }, nameArea)
      text(frame, after, y, suffix, { fg: FAINT }, nameArea)
      drawColumns(
        group.memory,
        group.gpu,
        group.cpu,
        group.memory / total > 0.1 ? AMBER : BLUE,
        false,
      )
      y++
      continue
    }
    shownMemory += app.memory
    const gpu = Math.min(1, app.gpu)
    // A non-model app using the GPU while a model generates is taking time from it.
    const competing = !app.model && !app.system && !owners.has(app.name) && busyModel && gpu > 0.05
    const quit = tight && quitWorthy(app) && candidates.slice(0, 2).includes(app)
    const focused = app.name === focus.app
    const marker = app.model ? "◆" : competing ? "!" : quit ? "↓" : focused ? "▸" : " "
    text(
      frame,
      inner.x,
      y,
      marker,
      { fg: app.model ? GREEN : competing ? RED : focused ? TEAL : AMBER, bold: true },
      inner,
    )
    const sessions =
      app.name === "agent-browser" ? browsers.sessions : (agentSessions.get(app.name)?.sessions ?? 0)
    const counted = ` · ${sessions} session${sessions === 1 ? "" : "s"}`
    const suffix = app.model
      ? ` ${shortOwner(app.name.replace(/ model$/, ""))}`
      : sessions
        ? app.name.length + counted.length <= nameWidth
          ? counted
          : ` · ${sessions}`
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
    const end = text(frame, after, y, suffix, { fg: FAINT }, nameArea)
    // The app's name goes first; its containers' trouble takes what room is left.
    const room = memX - 1 - end
    const purpose = daemonPurpose(app.name)
    if (app.name === "Docker VM" && containers.note && room >= 6) {
      text(frame, end, y, truncate(` · ${containers.note}`, room), { fg: AMBER }, nameArea)
    } else if (purpose && app.cpu >= 10 && room >= 8) {
      text(frame, end, y, truncate(` · ${purpose}`, room), { fg: app.cpu >= HOG ? AMBER : FAINT }, nameArea)
    }
    // A model is meant to be big: only other apps get warning colors for their size.
    const memShare = app.memory / total
    drawColumns(
      app.memory,
      app.gpu,
      app.cpu,
      app.model ? GREEN : memShare > 0.1 ? AMBER : quit ? AMBER : BLUE,
      competing,
    )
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

export { drawProcesses, pinHogs }
