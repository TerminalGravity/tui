import { agentLabel, agentOf, traceAgents } from "./agents.ts"

// agent-browser: a CLI AI agents use to drive headless Chrome. Each session is a daemon, detached
// to launchd, that starts its own Chrome for Testing from ~/.agent-browser/browsers/. Its Chrome's
// helpers follow that Chrome; its crash handlers are launchd's too, so they count toward
// agent-browser but toward no one session.

const DAEMON = /(^|\/)\(?agent-browser(-[\w-]+)?\)?$/

/** Whether a process is agent-browser's own: its binary, or anything under ~/.agent-browser. */
function isAgentBrowser(path: string) {
  return path.includes("/.agent-browser/") || DAEMON.test(path)
}

/** A session's daemon: agent-browser's binary, detached to launchd. */
function isBrowserDaemon(path: string, ppid: number) {
  return ppid === 1 && DAEMON.test(path)
}

/** One process counted under agent-browser. */
interface BrowserProcess {
  pid: number
  ppid: number
  path: string
  cpu: number
  memory: number
  gpu: number
}

/** The sessions one agent started in one project, added up. */
interface BrowserGroup {
  /** The agent, like "Claude Code (bg)". */
  agent: string
  project: string
  /** The sessions' own names, as agent-browser was given them. */
  sessions: string[]
  daemons: number
  count: number
  cpu: number
  memory: number
  gpu: number
}

const browsers = {
  /** Running sessions: one daemon each. */
  sessions: 0,
  memory: 0,
  /** Each agent and project's sessions, the biggest first. */
  groups: [] as BrowserGroup[],
  /** A running daemon's binary, to close sessions the way agent-browser does. */
  binary: "",
}

/**
 * Counts agent-browser's processes into each daemon's session and the daemons into who started
 * them. Only the daemons' environments are read, and only once each.
 */
async function sampleBrowsers(procs: BrowserProcess[], argsOf: (pid: number) => string) {
  const byPid = new Map(procs.map((proc) => [proc.pid, proc]))
  const daemons = procs.filter((proc) => isBrowserDaemon(proc.path, proc.ppid))
  const daemonPids = new Set(daemons.map((proc) => proc.pid))
  await traceAgents([...daemonPids], argsOf)

  const sessionOf = (proc: BrowserProcess) => {
    let at: BrowserProcess | undefined = proc
    for (let depth = 0; at && depth < 8; depth++) {
      if (daemonPids.has(at.pid)) {
        return at.pid
      }
      at = byPid.get(at.ppid)
    }
    return 0
  }
  const groups = new Map<string, BrowserGroup>()
  const groupOf = (daemon: number) => {
    const launcher = agentOf(daemon)
    const agent = launcher ? agentLabel(launcher) : "unknown"
    const project = launcher?.project ?? ""
    const key = `${agent}\n${project}`
    const group = groups.get(key) ?? {
      agent,
      project,
      sessions: [],
      daemons: 0,
      count: 0,
      cpu: 0,
      memory: 0,
      gpu: 0,
    }
    groups.set(key, group)
    return group
  }
  for (const daemon of daemons) {
    const group = groupOf(daemon.pid)
    group.daemons++
    const session = agentOf(daemon.pid)?.session
    if (session) {
      group.sessions.push(session)
    }
  }
  let memory = 0
  for (const proc of procs) {
    memory += proc.memory
    const daemon = sessionOf(proc)
    if (daemon) {
      const group = groupOf(daemon)
      group.count++
      group.cpu += proc.cpu
      group.memory += proc.memory
      group.gpu += proc.gpu
    }
  }
  browsers.sessions = daemons.length
  browsers.binary = daemons[0]?.path ?? ""
  browsers.memory = memory
  browsers.groups = [...groups.values()].toSorted(
    (a, b) => b.memory - a.memory || a.agent.localeCompare(b.agent),
  )
}

/**
 * Session names, short: "smoke-0", "smoke-1" and "smoke-2" are "smoke-0…2". Names that share a
 * stem and differ by a number fold together; consecutive numbers become a range.
 */
function sessionNames(names: string[]) {
  const stems = new Map<string, number[]>()
  const plain: string[] = []
  for (const name of names) {
    const match = name.match(/^(.*?)(0|[1-9]\d{0,5})$/)
    if (match) {
      const stem = match[1] ?? ""
      stems.set(stem, [...(stems.get(stem) ?? []), Number(match[2])])
    } else if (!plain.includes(name)) {
      plain.push(name)
    }
  }
  const out: string[] = []
  for (const [stem, numbers] of stems) {
    const sorted = [...new Set(numbers)].toSorted((a, b) => a - b)
    const first = sorted[0] ?? 0
    const last = sorted[sorted.length - 1] ?? 0
    out.push(
      sorted.length > 2 && last - first === sorted.length - 1
        ? `${stem}${first}…${last}`
        : `${stem}${sorted.join(",")}`,
    )
  }
  return [...plain, ...out].toSorted().join(", ")
}

export {
  type BrowserGroup,
  type BrowserProcess,
  browsers,
  isAgentBrowser,
  isBrowserDaemon,
  sampleBrowsers,
  sessionNames,
}
