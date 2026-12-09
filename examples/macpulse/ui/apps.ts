import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  type StyleInput,
  text,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { bytes, compactDuration } from "../core/format.ts"
import { type AppUsage, info, state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { inside, ui } from "../core/ui.ts"
import { containers, type Running } from "../sources/docker.ts"
import { models, shortOwner } from "../sources/models/model.ts"
import { statusOf } from "../sources/models/status.ts"
import { daemonPurpose } from "../sources/daemons.ts"
import { focus } from "../sources/focus.ts"
import { quiet, quitWorthy } from "../sources/processes.ts"
import { jobOfSession } from "../sources/tracing/bgjobs.ts"
import { type BrowserGroup, browsers, sessionNames } from "../sources/tracing/browsers.ts"
import {
  type ClaudeSession,
  claudeOf,
  claudeState,
  claudeStateText,
  toolName,
} from "../sources/tracing/claude.ts"
import { jobs } from "../sources/tracing/jobs.ts"
import { ompNames } from "../sources/tracing/omp.ts"
import { agentSessions, type SessionGroup, sessionCount } from "../sources/tracing/sessions.ts"
import { panel } from "./widgets.ts"

// Half a core or more is worth seeing whatever the list is sorted by: a daemon that small in
// memory would otherwise never make the list.
const HOG = 50

// A group with more sub-rows than this shows the first few and folds the rest into one line.
const FOLD = 5
const SHOWN = 4

const SELECTED: Color = "#1f2a2a"
const CACHED: Color = "#5a5a5a"
const TRACK: Color = "#262626"
const GB = 1024 ** 3

/** One line of the Who panel. Headers and session names can't be selected; the rest can. */
interface WhoRow {
  /** "header", "app", "project", "fold", "browser", "names" or "container". */
  kind: string
  app: AppUsage
  /** A model's host app, indented under it. */
  host: boolean
  label: string
  agent: SessionGroup | null
  folded: SessionGroup[]
  group: BrowserGroup | null
  container: Running | null
  /** The group this row folds with, by app name; "" for none. */
  fold: string
}

const NOBODY: AppUsage = {
  name: "",
  count: 0,
  cpu: 0,
  memory: 0,
  gpu: 0,
  power: 0,
  model: "",
  system: false,
  pids: [],
  bundle: "",
}

// What the last frame listed, for keys and the mouse: each selectable row's group, the screen
// line each one was drawn on, and how many fit at once.
const drawn = { folds: [] as string[], lines: [] as number[], first: 0, page: 1 }

function row(kind: string, app: AppUsage, fold = ""): WhoRow {
  return {
    kind,
    app,
    host: false,
    label: "",
    agent: null,
    folded: [],
    group: null,
    container: null,
    fold,
  }
}

/** Apps using at least half a core first, busiest first; the rest keep their order. */
function pinHogs(apps: AppUsage[]) {
  const hogs = apps.filter((app) => app.cpu >= HOG).toSorted((a, b) => b.cpu - a.cpu)
  return hogs.length ? [...hogs, ...apps.filter((app) => app.cpu < HOG)] : apps
}

function sortKey(app: AppUsage) {
  return state.sortBy === "gpu" ? app.gpu : state.sortBy === "cpu" ? app.cpu : app.memory
}

function isAgent(app: AppUsage) {
  return (
    Boolean(agentSessions.get(app.name)?.groups.length) ||
    (app.name === "agent-browser" && browsers.groups.length > 0)
  )
}

/** The local model an app calls, by its short name: its own connection or a session's. */
function calledModel(name: string) {
  for (const model of models.values()) {
    for (const caller of model.clients.keys()) {
      if (caller === name || caller.startsWith(`${name} ·`) || caller.startsWith(`${name} via `)) {
        return model.name.split("/").pop() ?? model.name
      }
    }
  }
  return ""
}

/** A project's label: a background session waiting to be claimed is a pre-warmed one. */
function projectName(project: string) {
  return project === "spare" ? "idle (pre-warmed)" : project || "unknown folder"
}

/** The colour of a Claude Code session's state. */
function stateColor(phase: string) {
  return phase === "working"
    ? GREEN
    : phase === "thinking"
      ? VIOLET
      : phase === "waiting"
        ? AMBER
        : FAINT
}

/** The first title among an omp project's sessions, "" without one. */
function ompTitleOf(pids: number[]) {
  for (const pid of pids) {
    const title = ompNames.get(pid)?.title
    if (title) {
      return title
    }
  }
  return ""
}

/** What a project row says at its right: its liveliest Claude session's state, or omp's title. */
function projectNote(app: AppUsage, agent: SessionGroup) {
  const out: { note: string; color: Color } = { note: "", color: FAINT }
  if (agent.project === "spare") {
    return out
  }
  if (app.name === "omp") {
    const title = ompTitleOf(agent.pids ?? [])
    out.note = title ? `“${title}”` : ""
    out.color = MUTED
    return out
  }
  const top = claudeOf(agent.pids ?? [])[0]
  out.note = claudeStateText(top)
  out.color = stateColor(claudeState(top).state)
  // A background agent's session says which job it is.
  const job = jobOfSession(top)
  if (job?.name) {
    out.note = `${out.note} · ${job.name}`
  }
  return out
}

// A daemon's gloss, like "draws every window on screen", is said while its row is new and then
// left to the details.
const GLOSS_FOR = 60_000
const glossSeen = new Map<string, number>()

function glossFresh(name: string) {
  const at = now()
  const first = glossSeen.get(name) ?? at
  glossSeen.set(name, first)
  return at - first < GLOSS_FOR
}

/** Every line the panel lists, in sections: the agents, the containers, then the apps. */
function whoRows(
  agents: AppUsage[],
  apps: AppUsage[],
  hosts: AppUsage[],
  room: number,
  spare: AppUsage[] = [],
) {
  const rows = sectionRows(agents, apps, hosts, room)
  // Blank rows go to the quieter apps, keeping the last row for what no app accounts for.
  for (const app of spare) {
    if (rows.length >= room - 1) {
      break
    }
    if (!rows.some((line) => line.kind === "header" && line.label === "APPS")) {
      rows.push({ ...row("header", NOBODY), label: "APPS" })
    }
    rows.push(row("app", app))
  }
  return rows
}

function sectionRows(agents: AppUsage[], apps: AppUsage[], hosts: AppUsage[], room: number) {
  const rows: WhoRow[] = []
  if (agents.length) {
    rows.push({ ...row("header", NOBODY), label: "AGENTS" })
  }
  for (const app of agents) {
    rows.push(row("app", app, app.name))
    const open = ui.who.unfolded.has(app.name)
    if (app.name === "agent-browser") {
      const groups = browsers.groups
      const shown = open || groups.length <= FOLD ? groups.length : SHOWN
      for (const group of groups.slice(0, shown)) {
        rows.push({ ...row("browser", app, app.name), group })
      }
      if (groups.length > shown) {
        const rest = groups.slice(shown).map((group) => group.agent)
        rows.push({
          ...row("fold", app, app.name),
          label: `${groups.length - shown} more · ${rest.join(", ")}`,
        })
      }
    }
    const groups = agentSessions.get(app.name)?.groups ?? []
    const shown = open || groups.length <= FOLD ? groups.length : SHOWN
    for (const agent of groups.slice(0, shown)) {
      rows.push({ ...row("project", app, app.name), agent })
    }
    if (groups.length > shown) {
      const folded = groups.slice(shown)
      rows.push({
        ...row("fold", app, app.name),
        folded,
        label: `${folded.length} more · ${folded.map((one) => (one.project ? projectName(one.project) : "?")).join(", ")}`,
      })
    }
  }
  const running = [...containers.running, ...containers.looping]
  if (running.length) {
    rows.push({ ...row("header", NOBODY), label: "CONTAINERS" })
    const open = ui.who.unfolded.has("Docker VM")
    const shown = open || running.length <= FOLD ? running.length : SHOWN
    for (const container of running.slice(0, shown)) {
      rows.push({ ...row("container", NOBODY, "Docker VM"), container })
    }
    if (running.length > shown) {
      const rest = running.slice(shown).map((one) => one.name)
      rows.push({
        ...row("fold", NOBODY, "Docker VM"),
        label: `${rest.length} more · ${rest.join(", ")}`,
      })
    }
  }
  if (apps.length) {
    rows.push({ ...row("header", NOBODY), label: "APPS" })
  }
  for (const app of apps) {
    rows.push({ ...row("app", app), host: hosts.includes(app) })
  }
  // agent-browser's session names get a line of their own only when there's room.
  const named = rows.filter((line) => line.group?.sessions.length).length
  if (named && rows.length + named < room) {
    for (let at = rows.length - 1; at >= 0; at--) {
      const line = rows[at]
      if (line?.group?.sessions.length) {
        rows.splice(at + 1, 0, {
          ...row("names", line.app),
          label: sessionNames(line.group.sessions),
        })
      }
    }
  }
  return rows
}

function selectable(line: WhoRow) {
  return line.kind !== "header" && line.kind !== "names"
}

// The memory budget as one bar: models, the rest of what's used, the file cache, and what's free.
function drawBudget(frame: Frame, inner: Rect, y: number, modelMemory: number) {
  const total = info.memory
  const used = state.mem.used
  const held = Math.min(modelMemory, used + state.mem.cached)
  const apps = Math.max(0, used - held)
  // A model's mapped weights can be counted as file cache too.
  const cached = Math.max(0, state.mem.cached - Math.max(0, held - used))
  const free = Math.max(0, total - held - apps - cached)
  const parts: { name: string; value: number; color: Color; fill: string }[] = [
    { name: "models", value: held, color: PINK, fill: "█" },
    { name: "apps", value: apps, color: BLUE, fill: "█" },
    { name: "cached", value: cached, color: CACHED, fill: "▒" },
    { name: "free", value: free, color: TRACK, fill: "░" },
  ]
  let x = inner.x
  let sum = 0
  for (const part of parts) {
    sum += part.value
    const end = inner.x + Math.round((sum / Math.max(1, total)) * inner.columns)
    if (end > x) {
      text(frame, x, y, part.fill.repeat(end - x), { fg: part.color }, inner)
      x = end
    }
  }
  // Whole gigabytes that add up to the total: free takes what rounding leaves.
  const totalGb = Math.round(total / GB)
  const modelsGb = Math.round(held / GB)
  const appsGb = Math.round(apps / GB)
  const cachedGb = Math.round(cached / GB)
  const freeGb = Math.max(0, totalGb - modelsGb - appsGb - cachedGb)
  const values = [modelsGb, appsGb, cachedGb, freeGb]
  const roomy = inner.columns >= 50
  let at = inner.x
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    if (!part) {
      continue
    }
    // An item that doesn't fit whole is left out, and so is everything after it.
    const value = `${values[index] ?? 0}`
    if (at + (roomy ? 2 : 0) + part.name.length + 1 + value.length > inner.x + inner.columns) {
      break
    }
    if (roomy) {
      at = text(frame, at, y + 1, "■ ", { fg: part.color === TRACK ? MUTED : part.color }, inner)
    }
    at = text(frame, at, y + 1, `${part.name} `, { fg: MUTED }, inner)
    at = text(frame, at, y + 1, value, { fg: TEXT, bold: true }, inner) + 2
  }
  const totalText = `/ ${totalGb} GB`
  if (at - 1 + totalText.length <= inner.x + inner.columns) {
    text(frame, at - 1, y + 1, totalText, { fg: FAINT }, inner)
  }
}

// Who is using the Mac: the coding agents and what they call, the containers, then the apps
// by memory, models first. Memory decides whether a model fits, so its budget heads the panel.
function drawProcesses(frame: Frame, rect: Rect) {
  ui.rects.who = rect
  const focused = ui.focus === "who"
  const full = `Who · by ${state.sortBy}`
  const title = widthOf(full) + (focused ? 1 : 0) + 4 <= rect.columns ? full : "Who"
  const inner = panel(frame, rect, title, RED, focused)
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

  const modelApps = state.procs.filter((app) => app.model).toSorted((a, b) => b.memory - a.memory)
  let modelMemory = 0
  for (const app of modelApps) {
    modelMemory += app.memory
  }
  if (roomy) {
    drawBudget(frame, inner, y, modelMemory)
    y += 2
  }
  // A line only when there's something to do: paging now is what slows a model, and swap left
  // over from hours ago isn't. Metal's default cap only matters once the GPU nears it.
  const gpuShare = info.gpuCap ? state.gpu.allocated / info.gpuCap : 0
  const lowPower = state.battery.mode === "Low Power"
  const capNote =
    roomy && !info.gpuCapSet && gpuShare > 0.8
      ? `gpu ${bytes(state.gpu.allocated, 0)} of ${bytes(info.gpuCap, 0)} · cap is Metal's default`
      : ""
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
  const agents = state.procs
    .filter((app) => !app.model && isAgent(app))
    .toSorted((a, b) => sortKey(b) - sortKey(a) || b.memory - a.memory)
  let others = state.procs.filter((app) => !app.model && !quiet(app) && !isAgent(app))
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

  // The details of the selected row take the bottom third, the list what's left above them,
  // unless the page shows them beside the list.
  const drawerRows =
    ui.who.open && !whoLayout.beside ? Math.min(8, Math.max(5, Math.floor(inner.rows / 3))) : 0
  const drawer = drawerRows && bottom - drawerRows - y >= 4 ? drawerRows : 0
  const end = bottom - drawer
  const room = Math.max(0, end - y - 1)
  const quietApps =
    state.sortBy === "gpu"
      ? []
      : state.procs
          .filter((app) => !app.model && quiet(app) && !isAgent(app) && !hosted(app))
          .toSorted((a, b) => sortKey(b) - sortKey(a) || b.memory - a.memory)
  const rows = whoRows(agents, [...modelApps, ...hosts, ...others], hosts, room, quietApps)

  // What the apps don't account for of used memory gets the last row, when the list leaves one.
  let appsMemory = 0
  for (const app of state.procs) {
    appsMemory += app.memory
  }
  const showRest = !drawer && state.mem.used > 0 && state.procs.length > 0 && rows.length < room
  const listRows = showRest ? room - 1 : room
  const moreY = showRest ? end - 2 : end - 1

  // The selection, counted over the rows that can be selected, kept in range and in sight.
  const positions: number[] = []
  drawn.folds.length = 0
  for (let at = 0; at < rows.length; at++) {
    const line = rows[at]
    if (line && selectable(line)) {
      positions.push(at)
      drawn.folds.push(line.fold)
    }
  }
  ui.who.count = positions.length
  ui.who.index = Math.max(0, Math.min(ui.who.index, positions.length - 1))
  const picked = positions[ui.who.index] ?? -1
  let scroll = Math.max(0, Math.min(ui.who.scroll, rows.length - listRows))
  if (picked >= 0 && picked < scroll) {
    scroll = rows[picked - 1]?.kind === "header" ? picked - 1 : picked
  } else if (picked >= scroll + listRows) {
    scroll = picked - listRows + 1
  }
  ui.who.scroll = Math.max(0, scroll)
  drawn.page = Math.max(1, listRows)
  drawn.lines.length = 0
  drawn.first = 0
  for (let at = 0; at < ui.who.scroll; at++) {
    const line = rows[at]
    drawn.first += line && selectable(line) ? 1 : 0
  }

  // Columns, narrowest first to go: CPU, then GPU. Names keep at least 12 cells. Column 0 marks
  // the selection, column 1 the app.
  const memWidth = 7
  const showGpu = inner.columns >= 3 + 12 + memWidth + 5
  const showCpu = inner.columns >= 3 + 12 + memWidth + 10
  const nameWidth = inner.columns - 3 - memWidth - (showGpu ? 5 : 0) - (showCpu ? 5 : 0) - 1
  const nameX = inner.x + 3
  const memX = nameX + nameWidth + 1
  const gpuX = memX + memWidth
  const cpuX = gpuX + (showGpu ? 5 : 0)
  const nameArea = { ...inner, columns: memX - inner.x - 1 }
  let bg: Color | undefined

  function drawColumns(
    memory: number,
    share: number,
    cpu: number,
    memColor: Color,
    competing: boolean,
  ) {
    const gpu = Math.min(1, share)
    const memText = bytes(memory, memory >= GB && memory < 10 * GB ? 1 : 0)
    text(frame, memX, y, memText.padStart(memWidth), { fg: memColor, bg }, inner)
    if (showGpu) {
      const gpuText = gpu >= 0.005 ? `${(gpu * 100).toFixed(0)}%` : "·"
      text(
        frame,
        gpuX,
        y,
        gpuText.padStart(5),
        { fg: competing ? AMBER : gpu > 0.05 ? VIOLET : FAINT, bold: competing, bg },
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
        { fg: cpu > 25 ? TEXT : cpu >= 0.5 ? MUTED : FAINT, bg },
        inner,
      )
    }
  }

  let shownMemory = 0
  let shownApps = 0
  let headed = false
  const marks = new Set<string>()
  const last = Math.min(rows.length, ui.who.scroll + listRows)
  for (let at = ui.who.scroll; at < last; at++) {
    const line = rows[at]
    if (!line) {
      continue
    }
    const { app, agent, group, container } = line
    if (line.kind === "header") {
      const heading: StyleInput = { fg: FAINT, bold: true }
      text(frame, inner.x + 1, y, line.label, heading, inner)
      // The first section's header names the columns too.
      if (!headed) {
        text(frame, memX, y, "MEM".padStart(memWidth), heading, inner)
        if (showGpu) {
          text(frame, gpuX, y, "GPU".padStart(5), heading, inner)
        }
        if (showCpu) {
          text(frame, cpuX, y, "CPU".padStart(5), heading, inner)
        }
        headed = true
      }
      y++
      continue
    }
    bg = undefined
    if (line.kind !== "names") {
      drawn.lines.push(y)
      if (at === picked) {
        if (focused) {
          bg = SELECTED
          text(frame, inner.x, y, " ".repeat(inner.columns), { bg }, inner)
          text(frame, inner.x, y, "▌", { fg: TEAL, bg }, inner)
        } else {
          text(frame, inner.x, y, "▏", { fg: FAINT }, inner)
        }
      }
    }
    if (line.kind === "project" || line.kind === "fold") {
      // A project's sessions; what didn't fit folds into one line naming the rest.
      let memory = 0
      let cpu = 0
      let gpu = 0
      for (const one of line.folded.length ? line.folded : agent ? [agent] : []) {
        memory += one.memory
        cpu += one.cpu
        gpu += one.gpu
      }
      const count = agent ? sessionCount(agent) : ""
      const suffix = count ? ` · ${count}` : ""
      const label = agent ? `└ ${projectName(agent.project)}` : `▸ ${line.label}`
      const { note, color } = agent ? projectNote(app, agent) : { note: "", color: FAINT as Color }
      // The state goes at the right of the name's room, when the name keeps 12 cells beside it.
      const fits = note && nameWidth - 2 - widthOf(note) - 1 >= 12
      const noteWidth = fits ? widthOf(note) + 1 : 0
      const width = Math.max(4, nameWidth - 2 - noteWidth)
      const name = truncate(label, agent ? Math.max(4, width - widthOf(suffix)) : width)
      const after = text(frame, nameX + 2, y, name, { fg: agent ? TEXT : MUTED, bg }, nameArea)
      text(frame, after, y, suffix, { fg: agent?.background ? AMBER : FAINT, bg }, nameArea)
      if (fits) {
        text(frame, memX - noteWidth - 1, y, note, { fg: color, bg }, nameArea)
      }
      if (memory || cpu || gpu) {
        drawColumns(memory, gpu, cpu, memory / total > 0.1 ? AMBER : BLUE, false)
      }
      y++
      continue
    }
    if (line.kind === "names") {
      text(
        frame,
        nameX + 4,
        y,
        truncate(line.label, Math.max(4, nameWidth - 4)),
        { fg: FAINT },
        nameArea,
      )
      y++
      continue
    }
    if (container) {
      const stats = containers.stats.get(container.name)
      const restarts = stats && stats.restarts > 0 ? ` · ↻${stats.restarts}` : ""
      const ports = stats?.ports.length ? ` · :${stats.ports.join(" :")}` : ""
      const status = ` · ${container.status}`
      const name = truncate(container.name, Math.max(4, nameWidth - status.length))
      let after = text(frame, nameX, y, name, { fg: TEXT, bg }, nameArea)
      after = text(frame, after, y, status, { fg: container.healthy ? FAINT : AMBER, bg }, nameArea)
      after = text(frame, after, y, restarts, { fg: AMBER, bg }, nameArea)
      if (after + widthOf(ports) <= memX - 1) {
        text(frame, after, y, ports, { fg: FAINT, bg }, nameArea)
      }
      if (stats && (stats.memory || stats.cpu)) {
        drawColumns(stats.memory, 0, stats.cpu, stats.memory / total > 0.1 ? AMBER : BLUE, false)
      }
      y++
      continue
    }
    if (group) {
      // Short of room, a worktree's repo goes first, then "Code" from "Claude Code".
      const suffix = ` · ${group.daemons}`
      const width = Math.max(4, nameWidth - 2 - suffix.length)
      const project = group.project.split(" · ")[1] ?? group.project
      const labels = [
        group.project ? `${group.agent} · ${group.project}` : group.agent,
        project ? `${group.agent} · ${project}` : group.agent,
        `${group.agent.replace("Claude Code", "Claude")}${project ? ` · ${project}` : ""}`,
      ]
      const name = truncate(
        `└ ${labels.find((label) => widthOf(label) + 2 <= width) ?? labels[2]}`,
        width,
      )
      const after = text(frame, nameX + 2, y, name, { fg: TEXT, bg }, nameArea)
      text(frame, after, y, suffix, { fg: FAINT, bg }, nameArea)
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
    shownApps++
    shownMemory += app.memory
    const gpu = Math.min(1, app.gpu)
    // A non-model app using the GPU while a model generates is taking time from it.
    const competing = !app.model && !app.system && !owners.has(app.name) && busyModel && gpu > 0.05
    const quit = tight && quitWorthy(app) && candidates.slice(0, 2).includes(app)
    if (competing) {
      marks.add("! GPU")
    } else if (quit) {
      marks.add("↓ quit")
    }
    const front = app.name === focus.app
    const marker = app.model ? "◆" : competing ? "!" : quit ? "↓" : front ? "▸" : " "
    text(
      frame,
      inner.x + 1,
      y,
      marker,
      { fg: app.model ? PINK : front && !competing && !quit ? TEAL : AMBER, bold: true, bg },
      inner,
    )
    const sessions =
      app.name === "agent-browser"
        ? browsers.sessions
        : (agentSessions.get(app.name)?.sessions ?? 0)
    const calls = sessions ? calledModel(app.name) : ""
    const arrow = calls ? ` → ${calls}` : ""
    const counted = ` · ${sessions} session${sessions === 1 ? "" : "s"}`
    const suffix = app.model
      ? ` ${shortOwner(app.name.replace(/ model$/, ""))}`
      : sessions
        ? widthOf(app.name) + counted.length + widthOf(arrow) <= nameWidth
          ? counted
          : ` · ${sessions}`
        : app.count > 1
          ? ` ×${app.count}`
          : ""
    const name = truncate(
      `${line.host ? "└ " : ""}${app.model || app.name}`,
      Math.max(4, nameWidth - suffix.length - Math.min(widthOf(arrow), 10)),
    )
    const after = text(
      frame,
      nameX,
      y,
      name,
      { fg: app.model ? PINK : app.system ? MUTED : TEXT, bold: Boolean(app.model), bg },
      nameArea,
    )
    let tail = text(frame, after, y, suffix, { fg: FAINT, bg }, nameArea)
    if (arrow) {
      tail = text(
        frame,
        tail,
        y,
        truncate(arrow, Math.max(0, memX - 1 - tail)),
        { fg: PINK, bg },
        nameArea,
      )
    }
    // The app's name goes first; its containers' trouble takes what room is left.
    const left = memX - 1 - tail
    const purpose = daemonPurpose(app.name)
    if (app.name === "Docker VM" && containers.note && left >= 6) {
      text(frame, tail, y, truncate(` · ${containers.note}`, left), { fg: AMBER, bg }, nameArea)
    } else if (purpose && app.cpu >= 10 && left >= 8 && glossFresh(app.name)) {
      text(
        frame,
        tail,
        y,
        truncate(` · ${purpose}`, left),
        { fg: app.cpu >= HOG ? AMBER : FAINT, bg },
        nameArea,
      )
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
  bg = undefined
  // The key for the marks, only those on screen.
  if (marks.size) {
    const legend = ` ${[...marks].join(" ")} `
    text(frame, rect.x + rect.columns - legend.length - 2, rect.y, legend, { fg: AMBER }, rect)
  }
  if (state.sortBy === "gpu" && !others.length && y < moreY) {
    text(frame, nameX, y, "nothing else on the GPU", { fg: GREEN }, inner)
  }

  // Everything not listed, counted and added up the same way, and how many rows are below.
  const more = `+${state.procs.length - shownApps} more · ${bytes(appsMemory - shownMemory)}`
  if (state.procs.length > shownApps) {
    text(frame, inner.x, moreY, more, { fg: FAINT }, inner)
  }
  let below = 0
  for (let at = last; at < rows.length; at++) {
    const line = rows[at]
    below += line && selectable(line) ? 1 : 0
  }
  if (below) {
    const hint = `↓ ${below} below`
    text(frame, inner.x + inner.columns - hint.length, moreY, hint, { fg: FAINT }, inner)
  }
  // Footprints and resident sizes overlap, and the kernel, wired GPU memory and the compressor
  // belong to no app, so what's left is a rough share rather than an exact one.
  if (showRest) {
    const rest = state.mem.used - appsMemory
    text(
      frame,
      inner.x,
      end - 1,
      rest >= 0 ? `system & wired · ~${bytes(rest)}` : `shared, counted twice · −${bytes(-rest)}`,
      { fg: FAINT },
      inner,
    )
  }
  const chosen = rows[picked]
  whoLayout.chosen = chosen
  if (drawer && chosen) {
    drawDetails(frame, { ...inner, y: end, rows: drawer }, chosen)
  }
}

function usage(memory: number, cpu: number, gpu: number) {
  return `${bytes(memory)} · cpu ${cpu.toFixed(0)}% · gpu ${(Math.min(1, gpu) * 100).toFixed(0)}%`
}

// The selected row's details, under a rule: who it is, its processes, what it uses and which
// model it serves or calls.
function drawDetails(frame: Frame, area: Rect, line: WhoRow, rule = true) {
  if (rule) {
    text(frame, area.x, area.y, "─".repeat(area.columns), { fg: FAINT }, area)
  }
  let y = area.y + (rule ? 1 : 0)
  const field = (name: string, value: string, color: Color = TEXT) => {
    if (y >= area.y + area.rows || !value) {
      return
    }
    const after = text(frame, area.x + 1, y, name.padEnd(10), { fg: MUTED }, area)
    text(
      frame,
      after,
      y,
      truncate(value, Math.max(1, area.x + area.columns - after)),
      { fg: color },
      area,
    )
    y++
  }
  const { app, agent, group, container } = line
  if (container) {
    const stats = containers.stats.get(container.name)
    field("container", container.name)
    field("status", container.status, container.healthy ? TEXT : AMBER)
    if (stats?.failing) {
      field("health", `failing ${compactDuration(stats.failing)}`, AMBER)
    }
    if (stats && (stats.memory || stats.cpu)) {
      field("uses", `${bytes(stats.memory)} · cpu ${stats.cpu.toFixed(0)}%`)
    }
    if (stats && stats.restarts >= 0) {
      field("restarts", `${stats.restarts}`, stats.restarts ? AMBER : TEXT)
    }
    field("ports", stats?.ports.join(", ") ?? "")
    field("started by", jobs.get(container.name)?.by ?? "")
    field("runs in", "Docker VM")
    return
  }
  if (line.kind === "fold") {
    field("folded", line.label)
    field("show", "→ unfolds, ← folds", FAINT)
    return
  }
  if (agent) {
    field("project", projectName(agent.project))
    field("agent", app.name)
    field(
      "sessions",
      `${agent.sessions}${agent.background ? ` · ${agent.background} in background` : ""}`,
    )
    field("processes", `${agent.count}`)
    field("uses", usage(agent.memory, agent.cpu, agent.gpu))
    field("calls", calledModel(app.name) ? `→ ${calledModel(app.name)}` : "", PINK)
    if (app.name === "omp") {
      field("title", ompTitleOf(agent.pids ?? []))
    }
    const sessions = app.name === "claude" ? claudeOf(agent.pids ?? []) : []
    if (sessions.length === 1 && sessions[0]) {
      claudeFields(field, sessions[0])
    } else {
      for (const session of sessions) {
        if (!session.path && session.how !== "spare") {
          field("session", "no transcript found", FAINT)
          continue
        }
        const title = session.title ? ` · ${session.title}` : ""
        const last = session.last ? ` · last ${since(session.last)}` : ""
        field(
          "session",
          `${claudeStateText(session)}${last}${title}`,
          stateColor(claudeState(session).state),
        )
      }
    }
    return
  }
  if (group) {
    field("browser", group.project ? `${group.agent} · ${group.project}` : group.agent)
    field("sessions", group.sessions.join(", ") || `${group.daemons}`)
    field("processes", `${group.count}`)
    field("uses", usage(group.memory, group.cpu, group.gpu))
    return
  }
  const name = app.model || app.name
  const after = text(frame, area.x + 1, y, name, { fg: app.model ? PINK : TEXT, bold: true }, area)
  if (app.model) {
    text(frame, after, y, ` · ${app.name}`, { fg: MUTED }, area)
  }
  y++
  const pids = app.pids.slice(0, 8).join(", ")
  const extra = app.pids.length > 8 ? ` +${app.pids.length - 8}` : ""
  field("processes", `${app.count}${pids ? ` · pid ${pids}${extra}` : ""}`)
  field("uses", usage(app.memory, app.cpu, app.gpu))
  field("serves", app.model, PINK)
  const calls = calledModel(app.name)
  field("calls", calls ? `→ ${calls}` : "", PINK)
  const sessions = agentSessions.get(app.name)
  if (sessions) {
    field(
      "sessions",
      `${sessions.sessions} in ${sessions.groups.length} project${sessions.groups.length === 1 ? "" : "s"}`,
    )
  }
  field("does", daemonPurpose(app.name), MUTED)
  field("bundle", app.bundle)
}

/** How long ago `ms` was, short. */
function since(ms: number) {
  return compactDuration(Math.max(0, (now() - ms) / 1000))
}

/** One Claude Code session's fields: its state, title, tool in progress, last record and transcript. */
function claudeFields(
  field: (name: string, value: string, color?: Color) => void,
  session: ClaudeSession,
) {
  const current = claudeState(session)
  field("state", claudeStateText(session), stateColor(current.state))
  const job = jobOfSession(session)
  if (job) {
    field("job", job.name || job.id)
    field("status", job.detail, MUTED)
  }
  field("title", session.title)
  if (current.tool) {
    field("tool", `${toolName(current.tool)} · ${since(current.since)}`)
  }
  field("last", session.last ? `${since(session.last)} ago` : "")
  if (session.path) {
    const how = session.how === "socket" ? "by its session id" : "newest in its folder"
    field("log", `written ${since(session.modified)} ago · found ${how}`, FAINT)
  }
}

/** Whether the page draws the selected row's details beside the list, and which row that is. */
const whoLayout: { beside: boolean; chosen: WhoRow | undefined } = {
  beside: false,
  chosen: undefined,
}

/** The selected row's details, in a panel of their own beside the list. */
function drawWhoDetails(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Details", TEAL)
  const chosen = whoLayout.chosen
  if (!chosen) {
    text(frame, inner.x + 1, inner.y + 1, "Nothing selected.", { fg: MUTED }, inner)
    return
  }
  drawDetails(
    frame,
    { ...inner, x: inner.x + 1, y: inner.y + 1, columns: inner.columns - 2, rows: inner.rows - 1 },
    chosen,
    false,
  )
  text(
    frame,
    inner.x + 1,
    inner.y + inner.rows - 1,
    truncate("↑↓ or a click picks a row · → ← unfold and fold · s sorts", inner.columns - 2),
    { fg: FAINT },
    inner,
  )
}

function move(by: number) {
  ui.who.index = Math.max(0, Math.min(ui.who.count - 1, ui.who.index + by))
}

/** Who's keys, while it has the focus: true when the key was used. */
function whoKeys(key: Key) {
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    move(-1)
    return true
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    move(1)
    return true
  }
  if (matchesShortcut(key, "home")) {
    ui.who.index = 0
    return true
  }
  if (matchesShortcut(key, "end")) {
    move(ui.who.count)
    return true
  }
  if (matchesShortcut(key, "pageup")) {
    move(-drawn.page)
    return true
  }
  if (matchesShortcut(key, "pagedown")) {
    move(drawn.page)
    return true
  }
  if (matchesShortcut(key, "enter")) {
    ui.who.open = !ui.who.open
    return true
  }
  if (matchesShortcut(key, "escape")) {
    const was = ui.who.open
    ui.who.open = false
    return was
  }
  const fold = drawn.folds[ui.who.index] ?? ""
  if (matchesShortcut(key, "right") && fold) {
    ui.who.unfolded.add(fold)
    return true
  }
  if (matchesShortcut(key, "left") && fold) {
    ui.who.unfolded.delete(fold)
    return true
  }
  return false
}

/** Who's mouse: a press selects a row, a second opens or closes its details; the wheel moves. */
function whoPoint(x: number, y: number, action: string) {
  if (!inside(ui.rects.who, x, y)) {
    return false
  }
  if (action === "scroll-up" || action === "scroll-down") {
    move(action === "scroll-up" ? -1 : 1)
    return true
  }
  if (action !== "press") {
    return false
  }
  const at = drawn.lines.indexOf(y)
  if (at < 0) {
    return false
  }
  const index = drawn.first + at
  if (index === ui.who.index) {
    ui.who.open = !ui.who.open
  } else {
    ui.who.index = index
  }
  return true
}

export { drawProcesses, drawWhoDetails, pinHogs, whoKeys, whoLayout, whoPoint }
