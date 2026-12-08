import { run, runSecret } from "../../core/io.ts"
import { mac } from "../../core/state.ts"

// Which coding agent started a process, and in which project. A process started by an agent
// carries the agent's variables in its environment, and its working folder is the project the
// agent was working in. agent-browser's daemons ask it, and sessions.ts reads its sessions'
// working folders through it.
//
// An environment holds secrets, so it is read only for the pids a caller passes, its output is
// never recorded, and every variable not named below is dropped as the output is parsed.

/** The variables kept, by name, with their values. */
const KEPT = new Set([
  "AGENT_BROWSER_SESSION",
  "AGENT_BROWSER_DAEMON",
  "CLAUDECODE",
  "CLAUDE_CODE_AGENT",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_SOCKET",
])

/** Variables kept by name only, never their values: they say which agent, nothing more. */
const NAMED = /^(CODEX_|HERMES)/

/** What a process's environment says about who started it, and nothing else. */
interface AgentEnv {
  /** The kept variables and their values. */
  values: Map<string, string>
  /** The names of agent variables whose values were dropped. */
  names: string[]
}

/** Who started a process, and where. */
interface Launcher {
  /** The agent, like "Claude Code", "Codex" or "Hermes"; "" when no agent's variables were found. */
  agent: string
  /** The agent session's own process, when the agent names it. */
  sessionPid?: number
  /** Whether that session runs in the background; unknown until its process has been seen. */
  background?: boolean
  /** The working folder, short: "repo · worktree" for an agent's worktree, else its last two folders. */
  project: string
  /** The name the tool gave its own session, like agent-browser's `--session`. */
  session?: string
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// A value shown on screen: short, without control characters or ones that turn text around.
const TURNING = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/

function clean(value: string) {
  let out = ""
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0
    if (point > 0x1f && (point < 0x7f || point > 0x9f) && !TURNING.test(char)) {
      out += char
    }
    if (out.length >= 64) {
      break
    }
  }
  return out
}

/**
 * The kept variables of each process in `ps eww -o pid=,command=` output. ps prints a process's
 * arguments and then its environment, all joined by spaces, so a value with a space in it is cut
 * at the space.
 */
function parseEnvironment(out: string) {
  const found = new Map<number, AgentEnv>()
  for (const line of out.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.*)$/)
    if (!match) {
      continue
    }
    const env: AgentEnv = { values: new Map(), names: [] }
    for (const word of (match[2] ?? "").split(" ")) {
      const equals = word.indexOf("=")
      const name = equals > 0 ? word.slice(0, equals) : ""
      if (!NAME.test(name)) {
        continue
      }
      if (KEPT.has(name)) {
        env.values.set(name, clean(word.slice(equals + 1)))
      } else if (NAMED.test(name) && !env.names.includes(name)) {
        env.names.push(name)
      }
    }
    found.set(Number(match[1]), env)
  }
  return found
}

/** Which agent an environment belongs to. Claude Code wins when another agent's names are there too. */
function agentOfEnv(env: AgentEnv) {
  if (env.values.get("CLAUDECODE") === "1" || env.values.has("CLAUDE_CODE_AGENT")) {
    const socket = env.values.get("CLAUDE_CODE_MESSAGING_SOCKET") ?? ""
    const sessionPid = Number(socket.match(/(\d+)\.sock$/)?.[1] ?? 0)
    return { agent: "Claude Code", sessionPid: sessionPid || undefined }
  }
  if (env.names.some((name) => name.startsWith("CODEX_"))) {
    return { agent: "Codex", sessionPid: undefined }
  }
  if (env.names.some((name) => name.startsWith("HERMES"))) {
    return { agent: "Hermes", sessionPid: undefined }
  }
  return { agent: "", sessionPid: undefined }
}

/** A Claude Code session started as `claude bg…`, or with `--bg`, runs in the background. */
function isBackground(args: string) {
  const [command = "", ...rest] = args.trim().split(/\s+/)
  return (
    /(^|\/)claude$/.test(command) &&
    (/^bg(-.+)?$/.test(rest[0] ?? "") || rest.includes("--bg") || rest.includes("--background"))
  )
}

/**
 * A working folder as a short label: `~/org/repo/.claude/worktrees/fix` is "repo · fix", and
 * any other folder its last two names, from the home folder.
 */
function projectOf(cwd: string, home = mac.home) {
  if (!cwd) {
    return ""
  }
  const inside = home && (cwd === home || cwd.startsWith(`${home}/`))
  const path = inside ? cwd.slice(home.length) : cwd
  const parts = path.split("/").filter(Boolean)
  const worktrees = parts.lastIndexOf("worktrees")
  if (worktrees >= 2 && parts[worktrees - 1] === ".claude" && parts[worktrees + 1]) {
    return `${clean(parts[worktrees - 2] ?? "")} · ${clean(parts[worktrees + 1] ?? "")}`
  }
  if (!parts.length) {
    return inside ? "~" : "/"
  }
  return clean(parts.slice(-2).join("/"))
}

/** Each of `pids`' working folder, by pid, in one lsof call; a pid lsof can't read is left out. */
async function workingFolders(pids: number[]) {
  const cwds = new Map<number, string>()
  if (!pids.length) {
    return cwds
  }
  const out = await run("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fn"])
  let at = 0
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) {
      at = Number(line.slice(1))
    } else if (line.startsWith("n") && at) {
      cwds.set(at, line.slice(1))
    }
  }
  return cwds
}

// A process's environment and working folder don't change, so each pid is asked once.
const launchers = new Map<number, Launcher>()

/**
 * Finds who started each of `pids`, asking only about pids not seen before, and forgets pids no
 * longer passed. It asks nothing at all for an empty list. `argsOf` gives a process's command
 * line, to tell a background session from one in a terminal.
 */
async function traceAgents(pids: number[], argsOf: (pid: number) => string) {
  const live = new Set(pids)
  for (const pid of launchers.keys()) {
    if (!live.has(pid)) {
      launchers.delete(pid)
    }
  }
  const asking = [...live].filter((pid) => !launchers.has(pid)).toSorted((a, b) => a - b)
  if (asking.length) {
    const list = asking.join(",")
    const [environment, cwds] = await Promise.all([
      runSecret("ps", ["eww", "-o", "pid=,command=", "-p", list]),
      workingFolders(asking),
    ])
    const envs = parseEnvironment(environment)
    for (const pid of asking) {
      const env: AgentEnv = envs.get(pid) ?? { values: new Map<string, string>(), names: [] }
      const { agent, sessionPid } = agentOfEnv(env)
      const session = env.values.get("AGENT_BROWSER_SESSION")
      launchers.set(pid, {
        agent,
        sessionPid,
        background: undefined,
        project: projectOf(cwds.get(pid) ?? ""),
        session: session || undefined,
      })
    }
  }
  // A session's process may be seen only after the pid it started.
  for (const launcher of launchers.values()) {
    if (launcher.sessionPid && launcher.background === undefined) {
      const args = argsOf(launcher.sessionPid)
      if (args) {
        launcher.background = isBackground(args)
      }
    }
  }
}

/** Who started `pid`, once traceAgents has been asked about it. */
function agentOf(pid: number) {
  return launchers.get(pid)
}

/** An agent's name as a label: "Claude Code (bg)", or "unknown" when no agent was found. */
function agentLabel(launcher: Launcher) {
  return `${launcher.agent || "unknown"}${launcher.background ? " (bg)" : ""}`
}

export {
  type AgentEnv,
  agentLabel,
  agentOf,
  agentOfEnv,
  isBackground,
  type Launcher,
  parseEnvironment,
  projectOf,
  traceAgents,
  workingFolders,
}
