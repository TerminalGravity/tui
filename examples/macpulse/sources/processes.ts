import { now } from "../core/clock.ts"
import { SELF } from "../core/host.ts"
import { run } from "../core/io.ts"
import { type AppUsage, state } from "../core/state.ts"
import { type LocalModel, models } from "./models/model.ts"
import { footprints } from "./system/footprints.ts"
import {
  type BrowserProcess,
  isAgentBrowser,
  isBrowserDaemon,
  sampleBrowsers,
} from "./tracing/browsers.ts"
import {
  agentCli,
  agentSessions,
  isAgentHost,
  isHeadless,
  sampleSessions,
  type SessionProcess,
  type SessionRoot,
  startedInBackground,
} from "./tracing/sessions.ts"

/** The coding agent a process is counted under, and its session; 0 for the agent's own hosts. */
interface AgentOwner {
  agent: string
  session: number
  host: boolean
}

// Helpers, renderers and services are folded into the app they belong to.
function appName(command: string) {
  if (command.startsWith("com.apple.WebKit")) {
    return "WebKit"
  }
  if (command.startsWith("com.apple.Virtualization")) {
    return "Virtual Machine"
  }
  if (command === "llama-server") {
    return "llama.cpp"
  }
  return command
    .replace(/^com\.apple\./, "")
    .replace(/ Helper( \(.*\))?$/, "")
    .replace(/ \((Renderer|GPU|Plugin|Aperitif.*|.* Renderer|.* Helper)\)$/, "")
}

const gpuTimes = new Map<number, number>()

const gpuShares = new Map<number, number>()

let gpuSampledAt = 0

async function sampleGpuClients() {
  const out = await run("ioreg", ["-r", "-c", "AGXDeviceUserClient", "-l"])
  const totals = new Map<number, number>()
  // Each client is a block of its own, and its GPU time can come before the line naming its
  // process: read the block whole.
  for (const block of out.split("+-o ").slice(1)) {
    const pid = Number(block.match(/"IOUserClientCreator" = "pid (\d+),/)?.[1] ?? 0)
    if (!pid) {
      continue
    }
    let sum = 0
    for (const time of block.matchAll(/"accumulatedGPUTime"=(\d+)/g)) {
      sum += Number(time[1])
    }
    totals.set(pid, (totals.get(pid) ?? 0) + sum)
  }
  const at = now()
  const elapsed = (at - gpuSampledAt) * 1e6
  gpuShares.clear()
  if (gpuSampledAt) {
    for (const [owner, total] of totals) {
      const before = gpuTimes.get(owner)
      if (before !== undefined && total > before) {
        gpuShares.set(owner, (total - before) / elapsed)
      }
    }
  }
  gpuTimes.clear()
  for (const [owner, total] of totals) {
    gpuTimes.set(owner, total)
  }
  gpuSampledAt = at
}

// The tools macpulse runs to sample: they'd only ever show up as macpulse itself.
const SAMPLERS = new Set([
  "curl",
  "ps",
  "ioreg",
  "vm_stat",
  "netstat",
  "stat",
  "sysctl",
  "df",
  "lms",
  "pmset",
  "swift",
])

const SHELLS = new Set(["zsh", "bash", "sh", "fish", "login", "tmux", "screen", "sudo", "nohup"])

const INTERPRETERS = /^(node|python[\d.]*|Python|bun|deno|ruby|java)$/

// Words a script is often called that say nothing: its folder says more.
const GENERIC = /^(index|main|server|cli|launch|run|app|bundle|start|__main__)$/

/** The app a path belongs to: the innermost .app, so a helper bundle inside another app is named for itself. */
function bundleOf(path: string) {
  const apps = [...path.matchAll(/([^/]+)\.app\//g)].map((match) => match[1] ?? "")
  const app = apps[apps.length - 1]
  if (app) {
    return app === "CodexCLI" ? "Codex" : app === "Unsloth" ? "Unsloth Studio" : app
  }
  return path.includes("/.lmstudio/")
    ? "LM Studio"
    : path.includes("/.unsloth/")
      ? "Unsloth Studio"
      : path.includes("/.hermes/")
        ? "Hermes"
        : path.includes("/.ollama/")
          ? "Ollama"
          : path.includes("/.codex/")
            ? "Codex"
            : ""
}

/**
 * Whether a path is an app of its own: one whose outermost .app isn't inside a framework, like
 * Python.app inside Python.framework, which belongs to whoever ran it.
 */
function ownsApp(path: string) {
  const outer = path.indexOf(".app/")
  return outer < 0 ? bundleOf(path) !== "" : !path.slice(0, outer).includes(".framework/")
}

// Daemons run as root that are the user's own, though their names end in d like macOS's.
const USER_DAEMONS = /^(cloudflared|caddy|httpd|mongod|mysqld)$/

function isSystem(path: string, name: string) {
  // A virtual machine runs from a system framework, but it's the user's to quit.
  if (name === "Virtual Machine") {
    return false
  }
  return (
    name === "kernel_task" ||
    /^\/(System|usr\/libexec|usr\/sbin|usr\/bin|sbin|bin|Library\/Apple)\//.test(path) ||
    // ps shows root's processes by bare name: a lowercase name ending in d is a daemon.
    (!path.includes("/") && /^[a-z][\w.-]*d$/.test(name) && !USER_DAEMONS.test(name))
  )
}

/** What an interpreter is running: `python -m personaplex_mlx.web` is personaplex_mlx. */
function scriptOf(args: string) {
  const parts = args.split(/\s+/).slice(1)
  const module = parts.indexOf("-m")
  if (module >= 0) {
    return (parts[module + 1] ?? "").split(".")[0] ?? ""
  }
  const script = parts.find((part) => part && !part.startsWith("-"))
  if (!script) {
    return ""
  }
  const pieces = script.split("/")
  const file = (pieces.pop() ?? "").replace(/\.(m?js|cjs|ts|py)$/, "").replace(/\.bundle$/, "")
  return GENERIC.test(file) ? (pieces.pop() ?? file).replace(/^\.$/, file) : file
}

// The command line of every process, from the models' sampler, which reads them anyway.
const processArgs = new Map<number, string>()

// Each process's CPU time at the last sample. ps's own %cpu decays and reads 0 for a daemon that
// works in bursts, so the CPU time a process gained since then counts too.
let cpuTimes = new Map<number, number>()
let spareTimes = new Map<number, number>()
let cpuTimesAt = 0

/** Seconds of CPU time from ps's "time" column: [days-][hours:]minutes:seconds. */
function cpuSeconds(text: string) {
  const dash = text.indexOf("-")
  let total = 0
  for (const part of text.slice(dash + 1).split(":")) {
    total = total * 60 + Number(part)
  }
  return dash > 0 ? total + Number(text.slice(0, dash)) * 86400 : total
}

/** A process's CPU %: ps's own, or what its CPU time grew by since the last sample, if more. */
function processCpu(percent: number, time: number, before: number | undefined, elapsed: number) {
  return Math.max(
    percent,
    before !== undefined && elapsed >= 0.5 ? ((time - before) / elapsed) * 100 : 0,
  )
}

async function sampleProcesses() {
  const [out] = await Promise.all([
    run("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="]),
    sampleGpuClients(),
  ])
  const rows = new Map<number, { ppid: number; cpu: number; rss: number; path: string }>()
  const sampledAt = now()
  const elapsed = (sampledAt - cpuTimesAt) / 1000
  spareTimes.clear()
  for (const line of out.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+([\d:.-]+)\s+(\d+)\s+(.*)$/)
    if (match) {
      const pid = Number(match[1])
      const time = cpuSeconds(match[4] ?? "")
      const before = cpuTimes.get(pid)
      spareTimes.set(pid, time)
      rows.set(pid, {
        ppid: Number(match[2]),
        cpu: processCpu(Number(match[3]), time, before, elapsed),
        rss: Number(match[5]) * 1024,
        path: match[6] ?? "",
      })
    }
  }
  const last = cpuTimes
  cpuTimes = spareTimes
  spareTimes = last
  cpuTimesAt = sampledAt
  state.processCount = rows.size
  parents.clear()
  for (const [pid, row] of rows) {
    parents.set(pid, row.ppid)
  }

  // Which processes hold a model. LM Studio runs its models inside its own node worker, so the
  // big one under ~/.lmstudio is them.
  const owners = new Map<number, LocalModel[]>()
  for (const model of models.values()) {
    if (model.pid) {
      owners.set(model.pid, [model])
    }
  }
  const studio = [...models.values()].filter((model) => model.owner === "LM Studio" && !model.pid)
  if (studio.length) {
    let biggest = 0
    let most = 0
    for (const [pid, row] of rows) {
      const memory = footprints.get(pid)?.memory ?? row.rss
      if (row.path.includes("/.lmstudio/") && memory > most) {
        biggest = pid
        most = memory
      }
    }
    if (biggest && most > 1024 ** 3) {
      owners.set(biggest, studio)
    }
  }

  // agent-browser's sessions are detached daemons; what one starts outside an app is its too.
  const browserDaemons = new Set<number>()
  for (const [pid, row] of rows) {
    if (isBrowserDaemon(row.path, row.ppid)) {
      browserDaemons.add(pid)
    }
  }

  // A coding agent's session is its CLI's process with no session above it; what a session starts,
  // through any shell, is its too, until an app of its own.
  const agentTree = new Map<number, AgentOwner | null>()
  const sessionRoots = new Map<number, SessionRoot>()
  function agentAt(start: number) {
    // Up to the first process already known, or an app of its own, then back down.
    const chain: number[] = []
    let owner: AgentOwner | null = null
    for (let pid = start; chain.length < 32;) {
      const row = rows.get(pid)
      const known = agentTree.get(pid)
      if (pid <= 1 || !row || known !== undefined) {
        owner = known ?? null
        break
      }
      chain.push(pid)
      if (!agentCli(row.path, processArgs.get(pid) ?? "") && ownsApp(row.path)) {
        break
      }
      pid = row.ppid
    }
    for (let at = chain.length - 1; at >= 0; at--) {
      const pid = chain[at] ?? 0
      const path = rows.get(pid)?.path ?? ""
      const args = processArgs.get(pid) ?? ""
      const agent = agentCli(path, args)
      if (!agent) {
        owner = ownsApp(path) ? null : owner
      } else if (isAgentHost(path, args)) {
        owner = { agent, session: 0, host: true }
      } else if (!owner?.session) {
        sessionRoots.set(pid, {
          agent,
          background: Boolean(owner?.host) || startedInBackground(path, args),
          headless: isHeadless(args),
        })
        owner = { agent, session: pid, host: false }
      }
      agentTree.set(pid, owner)
    }
    return owner
  }

  function groupOf(pid: number, row: { ppid: number; path: string }) {
    if (pid === SELF || row.ppid === SELF) {
      return { name: "macpulse", model: "" }
    }
    const held = owners.get(pid)
    if (held) {
      return {
        name: `${held[0]?.owner ?? "local"} model`,
        model: held.map((model) => model.name).join(" + "),
      }
    }
    if (isAgentBrowser(row.path)) {
      return { name: "agent-browser", model: "" }
    }
    const agent = agentAt(pid)
    if (agent) {
      return { name: agent.agent, model: "" }
    }
    const base = row.path.split("/").pop() ?? row.path
    // Python.app is how Apple's Python runs, not an app: it's named for its script.
    const bundle = bundleOf(row.path)
    if (bundle && bundle !== "Python") {
      return { name: appName(bundle), model: "" }
    }
    // A process started by an app belongs to it, up to the first shell: what runs in a terminal
    // is its own thing, not the terminal's.
    let parent = rows.get(row.ppid)
    for (let depth = 0, up = row.ppid; parent && depth < 6; depth++) {
      if (browserDaemons.has(up)) {
        return { name: "agent-browser", model: "" }
      }
      const parentBase = parent.path.split("/").pop() ?? ""
      if (SHELLS.has(parentBase.replace(/^-/, ""))) {
        break
      }
      const parentBundle = bundleOf(parent.path)
      if (parentBundle) {
        return { name: appName(parentBundle), model: "" }
      }
      up = parent.ppid
      parent = rows.get(up)
    }
    if (INTERPRETERS.test(base) || bundle === "Python") {
      const script = scriptOf(processArgs.get(pid) ?? "")
      const interpreter = base.replace(/[\d.]+$/, "")
      return { name: script ? `${interpreter} · ${script}` : interpreter, model: "" }
    }
    return { name: appName(base), model: "" }
  }

  const apps = new Map<string, AppUsage>()
  const browserProcs: BrowserProcess[] = []
  const sessionProcs: SessionProcess[] = []
  appOfPid.clear()
  for (const [pid, row] of rows) {
    const group = groupOf(pid, row)
    if (SAMPLERS.has(group.name)) {
      continue
    }
    const app = apps.get(group.name) ?? {
      name: group.name,
      count: 0,
      cpu: 0,
      memory: 0,
      gpu: 0,
      power: 0,
      model: group.model,
      system: !group.model && isSystem(row.path, group.name),
      pids: [],
      bundle: "",
    }
    const footprint = footprints.get(pid)
    appOfPid.set(pid, group.name)
    // The outermost .app of a process named for its own bundle is what the Dock would quit.
    const outer = row.path.indexOf(".app/")
    if (!app.bundle && outer > 0 && appName(bundleOf(row.path)) === app.name) {
      app.bundle = row.path.slice(0, outer + 4)
    }
    app.pids.push(pid)
    // A model's weights are mapped from disk and wired for Metal, which the footprint leaves out.
    const memory = group.model
      ? Math.max(footprint?.memory ?? 0, row.rss)
      : footprint
        ? footprint.memory
        : row.rss
    const gpu = gpuShares.get(pid) ?? 0
    app.count++
    app.cpu += row.cpu
    app.memory += memory
    app.power += footprint?.power ?? 0
    app.gpu += gpu
    if (group.name === "agent-browser") {
      browserProcs.push({ pid, ppid: row.ppid, path: row.path, cpu: row.cpu, memory, gpu })
    }
    const session = agentTree.get(pid)?.session ?? 0
    if (session && group.name === agentTree.get(pid)?.agent) {
      sessionProcs.push({ session, cpu: row.cpu, memory, gpu })
    }
    // A group is system only if every process in it is.
    app.system &&= isSystem(row.path, group.name)
    apps.set(group.name, app)
  }
  // Docker Desktop runs its containers in a Virtualization.framework VM, which macOS names only
  // "Virtual Machine".
  const vm = apps.get("Virtual Machine")
  const dockerVm = [...rows.values()].some((row) => row.path.includes("com.docker.virtualization"))
  docker.running = [...rows.values()].some((row) =>
    /com\.docker\.(backend|virtualization)$/.test(row.path),
  )
  if (vm && vm.count === 1 && dockerVm) {
    apps.delete(vm.name)
    vm.name = "Docker VM"
    apps.set(vm.name, vm)
  }
  await Promise.all([
    sampleBrowsers(browserProcs, (pid) => processArgs.get(pid) ?? ""),
    sampleSessions(sessionRoots, sessionProcs),
  ])
  state.procs = [...apps.values()]
}

// Each process's parent, from the last process sample.
const parents = new Map<number, number>()

// The app each process was counted under, as the apps panel names it.
const appOfPid = new Map<number, string>()

// Whether Docker Desktop is running, from the last process sample.
const docker = { running: false }

// Noise: a daemon or small app doing nothing. Shown again the moment it does something.
function quiet(app: AppUsage) {
  return (
    !app.model &&
    app.cpu < (app.system ? 5 : 1) &&
    app.gpu < 0.02 &&
    app.memory < (app.system ? 1024 ** 3 : 256 * 1024 ** 2)
  )
}

function quitWorthy(app: AppUsage) {
  return !app.model && !app.system && !agentSessions.has(app.name) && app.memory >= 2 * 1024 ** 3
}

export {
  appOfPid,
  bundleOf,
  cpuSeconds,
  docker,
  isSystem,
  parents,
  processArgs,
  processCpu,
  quiet,
  quitWorthy,
  sampleProcesses,
  scriptOf,
}
