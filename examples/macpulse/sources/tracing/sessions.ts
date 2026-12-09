import { now } from "../../core/clock.ts"
import { isBackground, projectOf, workingFolders } from "./agents.ts"
import { sampleClaude } from "./claude.ts"

// Coding agents' CLIs, Claude Code, Codex and omp: each session is a process of its own, and what it
// starts (shells, tools, servers) is its too. Sessions are added up by the project they work in,
// the folder each one was started in.

/** Claude Code under any name it runs as: its binary, a version of it, or a background session. */
const CLAUDE = /^claude( bg-[\w-]+)?$/

/** A Claude Code process that only holds others: its daemon, or a background session's terminal. */
const CLAUDE_HOST = /(^|\s)(--bg-pty-host|bg-pty-host)(\s|$)|^\S*claude\s+daemon(\s|$)/

/** A background session waiting to be claimed sits in the daemon's spare folder. */
const SPARE = /\/cc-daemon-[^/]+\/(.+\/)?spare$/

/**
 * Which coding agent's CLI a process is, from its path and command line: "claude", "codex", "omp", or ""
 * for anything else. The Codex inside an app is that app's, not a CLI.
 */
function agentCli(path: string, args: string) {
  const base = path.split("/").pop() ?? path
  if (
    CLAUDE.test(base) ||
    path.includes("/.local/share/claude/") ||
    /\/claude\/versions\/[^/]+$/.test(path)
  ) {
    return "claude"
  }
  if (path.includes(".app/")) {
    return ""
  }
  if (base === "codex") {
    return "codex"
  }
  if (base === "omp") {
    return args.includes("__omp_worker_daemon") ? "" : "omp"
  }
  const script = args.trim().split(/\s+/)[1] ?? ""
  return /^(node|bun)$/.test(base) && /(^|\/)codex(\.m?js)?$/.test(script) ? "codex" : ""
}

/**
 * Whether a Claude Code process only holds sessions: its daemon, or the terminal a background
 * session runs in. Before its command line is known, Claude Code's app bundle is one.
 */
function isAgentHost(path: string, args: string) {
  const base = path.split("/").pop() ?? path
  if (base === "claude bg-pty-host") {
    return true
  }
  return args ? CLAUDE_HOST.test(args.trim()) : path.includes("/ClaudeCode.app/")
}

/** Whether a session started as one in the background: `claude bg…`, or `--bg`. */
function startedInBackground(path: string, args: string) {
  return (path.split("/").pop() ?? "").startsWith("claude bg-") || isBackground(args)
}

// A headless run: `claude -p` / `--print`, or one named for the ADR coordinator ("coord", "coord-run-…").
const HEADLESS = /(^|\s)(-p|--print)(\s|$)|(^|\s)(--name|-n)[\s=]coord(-run-\S*)?(\s|$)/

/** Whether a session's command line says it runs headless, so it never waits on its person. */
function isHeadless(args: string) {
  return HEADLESS.test(args)
}

/** One process counted under a coding agent's session. */
interface SessionProcess {
  /** The session's own process. */
  session: number
  cpu: number
  memory: number
  gpu: number
}

/** A session's own process. */
interface SessionRoot {
  /** The agent's app, like "claude". */
  agent: string
  background: boolean
  /** A headless run (`claude -p`, a coordinator run), which never waits on its person. */
  headless?: boolean
}

/** One agent's sessions in one project, added up. */
interface SessionGroup {
  /** The agent's app, like "claude" or "codex". */
  agent: string
  /** The working folder, short, as projectOf gives it; "spare" for one waiting to be claimed. */
  project: string
  sessions: number
  /** How many of those sessions run in the background. */
  background: number
  /** Processes: the sessions and everything they started. */
  count: number
  cpu: number
  memory: number
  gpu: number
  /** The sessions' own pids. */
  pids?: number[]
}

/** Each agent's sessions: how many, and by project, the busiest first. */
const agentSessions = new Map<string, { sessions: number; groups: SessionGroup[] }>()

// A session's working folder, asked once; one waiting to be claimed is asked again every ten
// seconds, since a claim moves it.
const folders = new Map<number, string>()
let sparesAskedAt = 0

/** The label for a session's working folder. */
function projectLabel(cwd: string) {
  return SPARE.test(cwd) ? "spare" : projectOf(cwd)
}

/**
 * Adds up each session's processes by agent and project. Only the sessions' own working folders
 * are read, in one lsof call, and only when a session is new or, now and then, still a spare.
 */
async function sampleSessions(roots: Map<number, SessionRoot>, procs: SessionProcess[]) {
  for (const pid of folders.keys()) {
    if (!roots.has(pid)) {
      folders.delete(pid)
    }
  }
  const at = now()
  const spares = at - sparesAskedAt >= 10_000
  const asking = [...roots.keys()]
    .filter((pid) => !folders.has(pid) || (spares && SPARE.test(folders.get(pid) ?? "")))
    .toSorted((a, b) => a - b)
  if (asking.length) {
    const found = await workingFolders(asking)
    for (const pid of asking) {
      folders.set(pid, found.get(pid) ?? folders.get(pid) ?? "")
    }
    if (spares) {
      sparesAskedAt = at
    }
  }

  const groups = new Map<string, SessionGroup>()
  const groupOf = (pid: number, root: SessionRoot) => {
    const project = projectLabel(folders.get(pid) ?? "")
    const key = `${root.agent}\n${project}`
    const group = groups.get(key) ?? {
      agent: root.agent,
      project,
      sessions: 0,
      background: 0,
      count: 0,
      cpu: 0,
      memory: 0,
      gpu: 0,
      pids: [],
    }
    groups.set(key, group)
    return group
  }
  for (const [pid, root] of roots) {
    const group = groupOf(pid, root)
    group.sessions++
    group.pids?.push(pid)
    if (root.background) {
      group.background++
    }
  }
  for (const proc of procs) {
    const root = roots.get(proc.session)
    if (root) {
      const group = groupOf(proc.session, root)
      group.count++
      group.cpu += proc.cpu
      group.memory += proc.memory
      group.gpu += proc.gpu
    }
  }
  const claude = new Map<number, string>()
  const headless = new Set<number>()
  for (const [pid, root] of roots) {
    const cwd = folders.get(pid) ?? ""
    if (root.agent === "claude" && cwd) {
      claude.set(pid, cwd)
      if (root.headless) {
        headless.add(pid)
      }
    }
  }
  await sampleClaude(claude, headless)

  agentSessions.clear()
  const sorted = [...groups.values()].toSorted(
    (a, b) => b.cpu - a.cpu || b.memory - a.memory || a.project.localeCompare(b.project),
  )
  for (const group of sorted) {
    const agent = agentSessions.get(group.agent) ?? { sessions: 0, groups: [] }
    agent.sessions += group.sessions
    agent.groups.push(group)
    agentSessions.set(group.agent, agent)
  }
}

/** A group's sessions in words: "2", "bg", "2 bg", "3, 1 bg", or "" for one in the foreground. */
function sessionCount(group: SessionGroup) {
  if (!group.background) {
    return group.sessions > 1 ? `${group.sessions}` : ""
  }
  if (group.background === group.sessions) {
    return group.sessions > 1 ? `${group.sessions} bg` : "bg"
  }
  return `${group.sessions}, ${group.background} bg`
}

export {
  agentCli,
  agentSessions,
  isAgentHost,
  isHeadless,
  sampleSessions,
  type SessionGroup,
  type SessionProcess,
  type SessionRoot,
  sessionCount,
  startedInBackground,
}
