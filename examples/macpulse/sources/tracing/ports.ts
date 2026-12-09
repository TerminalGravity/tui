import { now } from "../../core/clock.ts"
import { SELF } from "../../core/host.ts"
import { run, runSecret } from "../../core/io.ts"
import { etimeSeconds } from "../../core/format.ts"
import { mac, state } from "../../core/state.ts"
import { containers } from "../docker.ts"
import { containers as calling } from "./containers.ts"
import { models } from "../models/model.ts"
import { OLLAMA } from "../models/ollama.ts"
import { appOfPid, parents, processArgs, scriptOf } from "../processes.ts"
import { agentOfEnv, parseEnvironment, projectOf, workingFolders } from "./agents.ts"
import { callerName, isMacpulse, lsofSeen } from "./clients.ts"

// What's listening on this Mac, and who is talking to it. The TCP sockets come from the lsof
// read clients.ts already makes every three seconds; UDP, uptimes, who started a server and
// tailscale serve are asked for lazily, only while the serving page is drawn.

/** How far a bound address reaches, narrowest last. */
type Exposure = "all" | "public" | "LAN" | "tailnet" | "local"

const EXPOSURES: Exposure[] = ["all", "public", "LAN", "tailnet", "local"]

/** An address and port, as lsof names one end of a socket. */
interface End {
  address: string
  port: number
}

/** One connection to a listening port: the far end, the near end, and who holds the far end. */
interface Connection {
  remote: End
  local: End
  /** The caller's app, or the remote address's reach when it isn't on this Mac. */
  caller: string
  pid: number
}

/** A port something is listening on, and everything known about it. */
interface Listener {
  proto: "tcp" | "udp"
  port: number
  pid: number
  pids: number[]
  /** Each address it's bound to, with its reach. */
  binds: { address: string; exposure: Exposure }[]
  /** The widest reach of its binds, or of tailscale serve when that shares it further. */
  exposure: Exposure
  /** The process, named as the apps panel names it, or for its command when an agent ran it. */
  app: string
  /** What it is: a model's name, a container, who started it; "" when nothing says. */
  what: string
  kind: "model" | "container" | "agent" | "system" | ""
  system: boolean
  connections: Connection[]
  /** The callers by name, with how many connections each holds. */
  callers: Map<string, number>
  /** Seconds its process has run, 0 until known. */
  uptime: number
  /** The command line, home as ~, secrets redacted, control characters gone. */
  command: string
  /** Its parent process, as "app (pid)". */
  parent: string
  /** The container and its mapping, like "pg-dev 5432→5432". */
  docker: string
  /** What tailscale serve shares it as. */
  serve: string[]
  /** Loopback ports from the ephemeral range the same process holds, folded into this row. */
  more: number[]
}

/** "127.0.0.1:8080", "[::1]:8080" or "*:8080" as an address and a port; port 0 when it has none. */
function parseEnd(name: string): End {
  if (name.startsWith("[")) {
    const close = name.indexOf("]")
    return { address: name.slice(1, close), port: Number(name.slice(close + 2)) || 0 }
  }
  const colon = name.lastIndexOf(":")
  return { address: name.slice(0, colon), port: Number(name.slice(colon + 1)) || 0 }
}

function octets(address: string) {
  const parts = address.split(".")
  if (parts.length !== 4) {
    return null
  }
  const out: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) {
      return null
    }
    out.push(Number(part))
  }
  return out
}

/** How far an address bound to reaches: every interface, the internet, the LAN, the tailnet, or this Mac. */
function exposureOf(raw: string) {
  const address = raw
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
  if (address === "*" || address === "0.0.0.0" || address === "::" || address === "") {
    return "all" satisfies Exposure
  }
  if (address === "localhost" || address === "::1") {
    return "local" satisfies Exposure
  }
  const mapped = address.startsWith("::ffff:") ? address.slice(7) : address
  const v4 = octets(mapped)
  if (v4) {
    const [a = 0, b = 0] = v4
    if (a === 127) {
      return "local" satisfies Exposure
    }
    if (a === 0) {
      return "all" satisfies Exposure
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return "tailnet" satisfies Exposure
    }
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) {
      return "LAN" satisfies Exposure
    }
    if (a === 169 && b === 254) {
      return "LAN" satisfies Exposure
    }
    return "public" satisfies Exposure
  }
  if (address.includes(":")) {
    if (/^fd7a:115c:a1e0(:|$)/.test(address)) {
      return "tailnet" satisfies Exposure
    }
    // Link-local and unique local addresses stay on the networks the Mac is on.
    if (/^fe[89ab][0-9a-f]?:/.test(address) || /^f[cd][0-9a-f]{0,2}:/.test(address)) {
      return "LAN" satisfies Exposure
    }
    return "public" satisfies Exposure
  }
  return "public" satisfies Exposure
}

/** The wider of two reaches. */
function wider(a: Exposure, b: Exposure) {
  return EXPOSURES.indexOf(a) <= EXPOSURES.indexOf(b) ? a : b
}

/** Whether a reach is past this Mac. */
function exposed(exposure: Exposure) {
  return exposure !== "local"
}

/** A reach in words: "all interfaces" where there's room, "all" where there isn't. */
function exposureLabel(exposure: Exposure, short = false) {
  return exposure === "all" ? (short ? "all" : "all interfaces") : exposure
}

const REDACTED = "•••"

// Flags whose value is a secret, with or without dashes, in kebab or snake case.
const SECRET_FLAG =
  /^-{1,2}(api[-_]?key|apikey|token|access[-_]?token|auth[-_]?token|refresh[-_]?token|bearer|password|passwd|pass|pwd|secret|client[-_]?secret|private[-_]?key|key|hf[-_]?token|auth|credentials?|cookie)$/i

// Names in KEY=value pairs, and in query strings, that hold a secret.
const SECRET_NAME = /(key|token|secret|pass|pwd|auth|credential|cookie|session|signature|sig)/i

// Strings that look like keys whatever flag they follow.
const SECRET_SHAPE =
  /^(sk-[\w-]{8,}|sk_[\w]{8,}|gh[pousr]_[\w]{16,}|github_pat_[\w]{16,}|hf_[\w]{16,}|xox[abprs]-[\w-]{8,}|AKIA[0-9A-Z]{12,}|AIza[\w-]{20,}|glpat-[\w-]{12,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)$/

const TURNING = /[​-‏‪-‮⁦-⁩﻿]/

/** A value made safe to draw: no control characters, nothing that turns text around. */
function plain(value: string) {
  let out = ""
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0
    if (point > 0x1f && (point < 0x7f || point > 0x9f) && !TURNING.test(char)) {
      out += char
    } else if (point === 0x09 || point === 0x0a || point === 0x0d) {
      out += " "
    }
  }
  return out
}

/** A URL's password and secret query values, redacted. */
function redactUrl(word: string) {
  return word
    .replace(/^([a-z][\w+.-]*:\/\/[^/:@\s]*):[^@/\s]+@/i, `$1:${REDACTED}@`)
    .replace(/([?&;])([^=&;\s]+)=([^&;\s]*)/g, (whole, mark: string, name: string) =>
      SECRET_NAME.test(name) ? `${mark}${name}=${REDACTED}` : whole,
    )
}

/**
 * A command line safe to show: home as ~, every secret it carries as •••. That's a value after a
 * flag like --api-key or --token (or joined with =), a KEY=value pair whose name says secret, a
 * password in a URL or a query string, mysql's -pPASSWORD, a header that carries a key, and
 * anything shaped like a known key.
 */
function redactCommand(command: string, home = mac.home) {
  const words = plain(command).split(/\s+/).filter(Boolean)
  const tool = (words[0] ?? "").split("/").pop() ?? ""
  const mysql = /^(mysql|mysqldump|mariadb|mysqladmin)$/.test(tool)
  const out: string[] = []
  let hide = false
  let header = false
  for (let at = 0; at < words.length; at++) {
    const word = words[at] ?? ""
    const next = words[at + 1] ?? ""
    if (hide) {
      hide = /^(bearer|basic|token|digest)$/i.test(word)
      out.push(hide ? word : REDACTED)
      continue
    }
    if (header) {
      header = false
      const colon = word.indexOf(":")
      const name = colon > 0 ? word.slice(0, colon) : ""
      if (name && SECRET_NAME.test(name)) {
        // "Authorization: Bearer x" is three words: the value is the rest.
        out.push(colon === word.length - 1 ? word : `${name}:${REDACTED}`)
        hide = colon === word.length - 1
        continue
      }
    }
    const equals = word.indexOf("=")
    const flag = equals > 0 ? word.slice(0, equals) : word
    const flagged = /^-{1,2}[\w-]+$/.test(flag)
    if (SECRET_FLAG.test(flag) || (flagged && equals > 0 && SECRET_NAME.test(flag))) {
      out.push(equals > 0 ? `${flag}=${REDACTED}` : word)
      hide = equals < 0
      continue
    }
    if (word === "-H" || word === "--header") {
      out.push(word)
      header = true
      continue
    }
    // -p is a port almost everywhere: a password only for mysql's -pPASSWORD, or when what
    // follows is no port, mapping or path, like sshpass -p.
    if (mysql && /^-p.+/.test(word)) {
      out.push(`-p${REDACTED}`)
      continue
    }
    const password =
      (word === "-p" &&
        next !== "" &&
        !/^[\d:.]+$/.test(next) &&
        !/^[-/~.$]/.test(next) &&
        !next.includes(":")) ||
      (word === "-a" && tool === "redis-cli")
    if (password) {
      out.push(word)
      hide = Boolean(next)
      continue
    }
    if (!flagged && equals > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(flag)) {
      out.push(
        SECRET_NAME.test(flag)
          ? `${flag}=${REDACTED}`
          : `${flag}=${redactUrl(word.slice(equals + 1))}`,
      )
      continue
    }
    if (/^bearer$/i.test(word)) {
      out.push(word)
      hide = Boolean(next)
      continue
    }
    out.push(SECRET_SHAPE.test(word) ? REDACTED : redactUrl(word))
  }
  const shown = out.join(" ")
  return home ? shown.split(`${home}/`).join("~/") : shown
}

interface Socket {
  pid: number
  local: End
  remote: End | null
}

/** The listening and connected sockets in lsof's -F output; UDP has no state, so a bound one listens. */
function parseSockets(out: string, udp = false) {
  const listening: Socket[] = []
  const links: Socket[] = []
  let pid = 0
  let name = ""
  const flush = () => {
    if (udp && name && !name.includes("->")) {
      const local = parseEnd(name)
      if (local.port) {
        listening.push({ pid, local, remote: null })
      }
    }
  }
  for (const line of out.split("\n")) {
    const tag = line[0]
    if (tag === "p") {
      flush()
      name = ""
      pid = Number(line.slice(1))
    } else if (tag === "f") {
      flush()
      name = ""
    } else if (tag === "n") {
      name = line.slice(1)
    } else if (line === "TST=LISTEN" && name) {
      listening.push({ pid, local: parseEnd(name), remote: null })
    } else if (line === "TST=ESTABLISHED" && name.includes("->")) {
      const [near = "", far = ""] = name.split("->")
      links.push({ pid, local: parseEnd(near), remote: parseEnd(far) })
    }
  }
  flush()
  return { listening, links }
}

/**
 * Runs `task` at most every `ms`, never two at once, and never waits for it. Until `ready` says
 * there's something to ask about, a call doesn't count.
 */
function throttled(ms: number, task: () => Promise<void>, ready = () => true) {
  const gate = { at: -Infinity, busy: false }
  return () => {
    if (gate.busy || now() - gate.at < ms || !ready()) {
      return
    }
    gate.at = now()
    gate.busy = true
    void (async () => {
      try {
        await task()
      } finally {
        gate.busy = false
      }
    })()
  }
}

const extra = {
  udp: "",
  udpSeq: 0,
  uptimes: new Map<number, number>(),
  /** When each uptime was read, so it can be counted on from there. */
  uptimeAt: 0,
  /** Who started each server process, by pid: "claude · tui", or "" when no agent did. */
  starters: new Map<number, string>(),
  serve: new Map<number, string[]>(),
  /** Ports tailscale serve shares publicly, through Funnel. */
  funnel: new Set<number>(),
  /** Which tailscale command answers: "" until one has, "none" once neither did. */
  tailscale: "",
  seq: 0,
}

const listenerPids = { list: [] as number[] }

const askUdp = throttled(15_000, async () => {
  extra.udp = await run("lsof", ["-nP", "-iUDP", "-Fpn"])
  extra.udpSeq++
  extra.seq++
})

const askUptimes = throttled(
  10_000,
  async () => {
    await readUptimes(listenerPids.list)
  },
  () => listenerPids.list.length > 0,
)

async function readUptimes(pids: number[]) {
  const out = await run("ps", ["-o", "pid=,etime=", "-p", pids.join(",")])
  extra.uptimes.clear()
  for (const line of out.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+([\d:-]+)$/)
    if (match) {
      extra.uptimes.set(Number(match[1]), etimeSeconds(match[2] ?? ""))
    }
  }
  extra.uptimeAt = now()
  extra.seq++
}

const AGENTS: Record<string, string> = { "Claude Code": "claude", Codex: "codex", Hermes: "hermes" }

const askStarters = throttled(
  3_000,
  async () => {
    const apps = new Map(state.procs.map((app) => [app.name, app]))
    const live = new Set(listenerPids.list)
    for (const pid of extra.starters.keys()) {
      if (!live.has(pid)) {
        extra.starters.delete(pid)
      }
    }
    // An app's own ports and macOS's need no asking: only a server run from a shell or an agent.
    const asking = listenerPids.list.filter((pid) => {
      const app = apps.get(appOfPid.get(pid) ?? "")
      return !extra.starters.has(pid) && pid !== SELF && !app?.bundle && !app?.system && !app?.model
    })
    if (!asking.length) {
      return
    }
    const list = asking.toSorted((a, b) => a - b)
    // An environment holds secrets: runSecret never records it, and parsing keeps only the
    // agents' own variables.
    const [environment, cwds] = await Promise.all([
      runSecret("ps", ["eww", "-o", "pid=,command=", "-p", list.join(",")]),
      workingFolders(list),
    ])
    const envs = parseEnvironment(environment)
    for (const pid of list) {
      const env = envs.get(pid)
      const fromEnv = env ? agentOfEnv(env).agent : ""
      const tree = appOfPid.get(pid) ?? ""
      const agent = AGENTS[fromEnv] ?? (AGENT_APP.test(tree) ? tree : "")
      const project = projectOf(cwds.get(pid) ?? "")
      extra.starters.set(pid, agent ? `${agent}${project ? ` · ${project}` : ""}` : "")
    }
    extra.seq++
  },
  () => listenerPids.list.length > 0,
)

const TAILSCALE = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]

/** tailscale serve's JSON, read as text: each local port it proxies to, and what it shares it as. */
function parseServe(out: string) {
  const serve = new Map<number, string[]>()
  const funnel = new Set<number>()
  const flat = out.replace(/\s+/g, "")
  const add = (port: number, as: string) => {
    if (port) {
      serve.set(port, [...(serve.get(port) ?? []), as])
    }
  }
  const funnelled = new Set<string>()
  for (const match of flat.matchAll(/"AllowFunnel":\{([^}]*)\}/g)) {
    for (const host of (match[1] ?? "").matchAll(/"([^"]+)":true/g)) {
      funnelled.add(host[1] ?? "")
    }
  }
  // "Web": {"host:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3000"}}}}
  for (const site of flat.matchAll(
    /"([\w.-]+:\d+)":\{"Handlers":\{((?:"[^"]*":\{[^{}]*\},?)*)\}/g,
  )) {
    const host = site[1] ?? ""
    for (const handler of (site[2] ?? "").matchAll(/"([^"]*)":\{[^{}]*"Proxy":"([^"]+)"/g)) {
      const port = Number((handler[2] ?? "").match(/:(\d+)(\/|$)/)?.[1] ?? 0)
      const shared = funnelled.has(host)
      add(
        port,
        `https://${host.replace(/:443$/, "")}${handler[1] ?? "/"}${shared ? " (Funnel, public)" : " (tailnet)"}`,
      )
      if (shared && port) {
        funnel.add(port)
      }
    }
  }
  // "TCP": {"5432": {"TCPForward": "127.0.0.1:5432"}}
  for (const forward of flat.matchAll(/"(\d+)":\{"TCPForward":"([^"]+)"/g)) {
    const port = Number((forward[2] ?? "").split(":").pop() ?? 0)
    add(port, `tcp :${forward[1] ?? ""} (tailnet)`)
  }
  return { serve, funnel }
}

const askServe = throttled(60_000, async () => {
  if (extra.tailscale === "none") {
    return
  }
  const commands = extra.tailscale ? [extra.tailscale] : TAILSCALE
  const outs = await Promise.all(
    commands.map((command) => run(command, ["serve", "status", "--json"])),
  )
  const at = outs.findIndex((out) => out.trim().startsWith("{"))
  if (at >= 0) {
    extra.tailscale = commands[at] ?? ""
    const { serve, funnel } = parseServe(outs[at] ?? "")
    extra.serve = serve
    extra.funnel = funnel
    extra.seq++
    return
  }
  // A Mac where neither answered isn't asked again; one that answered before is, next minute.
  extra.tailscale = extra.tailscale || "none"
})

/** Asks for what the page shows beyond the TCP sockets, each at its own pace; never waits. */
function refreshServing() {
  askUdp()
  askUptimes()
  askStarters()
  askServe()
}

/** The process's own name, for a server an agent's session ran: `node · vite`, `python3 · http`. */
function commandName(pid: number) {
  const args = processArgs.get(pid) ?? ""
  const exe = (args.split(/\s+/)[0] ?? "").split("/").pop() ?? ""
  if (/^(node|python[\d.]*|Python|bun|deno|ruby)$/.test(exe)) {
    const script = scriptOf(args)
    return plain(script ? `${exe} · ${script}` : exe)
  }
  return plain(exe)
}

const AGENT_APP = /^(claude|codex|omp|hermes)$/

function appNameOf(pid: number) {
  const app = appOfPid.get(pid) ?? ""
  if (!app || AGENT_APP.test(app)) {
    // The agent's own CLI is named for its version, like 2.1.0: it's the agent.
    const own = commandName(pid)
    return (own && !/^[\d.]+$/.test(own) ? own : app) || `pid ${pid}`
  }
  return plain(app.replace(/ model$/, ""))
}

/** Each model by the port it answers on. */
function modelPorts() {
  const out = new Map<number, string[]>()
  const ollama = Number(OLLAMA.match(/:(\d+)$/)?.[1] ?? 0)
  for (const model of models.values()) {
    const port =
      Number(model.endpoint.match(/:(\d+)(\/|$)/)?.[1] ?? 0) ||
      (model.owner === "Ollama" || model.engine === "Ollama" ? ollama : 0)
    if (port) {
      out.set(port, [...(out.get(port) ?? []), plain(model.name)])
    }
  }
  return out
}

function modelPids() {
  const out = new Map<number, string[]>()
  for (const model of models.values()) {
    if (model.pid) {
      out.set(model.pid, [...(out.get(model.pid) ?? []), plain(model.name)])
    }
  }
  return out
}

/** Each published port's container: "5432" or "8080→80" in docker's stats, by host port. */
function containerPorts() {
  const out = new Map<number, string>()
  for (const [name, stats] of containers.stats) {
    for (const port of stats.ports) {
      const [host = "", inside = host] = port.split("→")
      out.set(Number(host), `${plain(name)} ${host}→${inside}`)
    }
  }
  return out
}

const EPHEMERAL = 49152

/** Who holds a connection's far end: an agent's server by its own name, a container by its name. */
function callerOf(pid: number, row: Listener) {
  const name = callerName(pid, appOfPid.get(row.pid) ?? "")
  if (AGENT_APP.test(name)) {
    return appNameOf(pid)
  }
  const inDocker = calling.byPort.get(row.port)
  return /docker/i.test(name) && inDocker?.length
    ? `${plain(inDocker.join("+"))} (container)`
    : plain(name)
}

const built = { key: "", at: 0, list: [] as Listener[] }

/** Every listening port, one row each, widest reach first, then busiest, then by port. */
function listeners() {
  const key = `${lsofSeen.seq}:${extra.seq}:${models.size}:${containers.stats.size}:${state.procs.length}`
  if (key === built.key && now() - built.at < 1000) {
    return built.list
  }
  built.key = key
  built.at = now()
  built.list = buildListeners()
  return built.list
}

function buildListeners() {
  const tcp = parseSockets(lsofSeen.out)
  const udp = parseSockets(extra.udp, true)
  const apps = new Map(state.procs.map((app) => [app.name, app]))
  const byModelPort = modelPorts()
  const byModelPid = modelPids()
  const byContainer = containerPorts()
  // Each connection's far end, to find who holds it.
  const holders = new Map<string, number>()
  for (const link of tcp.links) {
    holders.set(
      `${link.local.address}:${link.local.port}>${link.remote?.address}:${link.remote?.port}`,
      link.pid,
    )
  }
  const rows = new Map<string, Listener>()
  const add = (socket: Socket, proto: "tcp" | "udp") => {
    const id = `${proto}:${socket.local.port}`
    const known = rows.get(id)
    const exposure = exposureOf(socket.local.address)
    if (known) {
      if (!known.pids.includes(socket.pid)) {
        known.pids.push(socket.pid)
      }
      if (!known.binds.some((bind) => bind.address === socket.local.address)) {
        known.binds.push({ address: socket.local.address, exposure })
      }
      known.exposure = wider(known.exposure, exposure)
      return
    }
    const pid = socket.pid
    const appName = appOfPid.get(pid) ?? ""
    const app = apps.get(appName)
    rows.set(id, {
      proto,
      port: socket.local.port,
      pid,
      pids: [pid],
      binds: [{ address: socket.local.address, exposure }],
      exposure,
      app: appNameOf(pid),
      what: "",
      kind: "",
      system: Boolean(app?.system),
      connections: [],
      callers: new Map(),
      uptime: 0,
      command: "",
      parent: "",
      docker: "",
      serve: [],
      more: [],
    })
  }
  for (const socket of tcp.listening) {
    if (socket.pid !== SELF) {
      add(socket, "tcp")
    }
  }
  for (const socket of udp.listening) {
    // A UDP socket bound past the ephemeral range is a client's, waiting on replies.
    if (socket.pid !== SELF && socket.local.port < EPHEMERAL) {
      add(socket, "udp")
    }
  }
  const pids = new Set<number>()
  const elapsed = extra.uptimeAt ? (now() - extra.uptimeAt) / 1000 : 0
  for (const row of rows.values()) {
    pids.add(row.pid)
    const held =
      byModelPort.get(row.port) ?? (row.port < EPHEMERAL ? byModelPid.get(row.pid) : undefined)
    const container = byContainer.get(row.port)
    const starter = extra.starters.get(row.pid) ?? ""
    if (held) {
      row.kind = "model"
      row.what = held.join(" + ")
    } else if (container) {
      row.kind = "container"
      row.what = container.split(" ")[0] ?? ""
      row.docker = container
    } else if (starter) {
      row.kind = "agent"
      // The agent's own CLI listening is its session, not something it started.
      const agent = starter.split(" · ")[0] ?? ""
      row.what =
        row.app === agent ? `session${starter.slice(agent.length)}` : `started by ${starter}`
    } else if (row.system) {
      row.kind = "system"
      row.what = "macOS"
    }
    row.serve = extra.serve.get(row.port) ?? []
    if (row.serve.length) {
      row.exposure = wider(row.exposure, extra.funnel.has(row.port) ? "public" : "tailnet")
    }
    const uptime = extra.uptimes.get(row.pid)
    row.uptime = uptime === undefined ? 0 : uptime + elapsed
    row.command = redactCommand(processArgs.get(row.pid) ?? "")
    const parent = parents.get(row.pid) ?? 0
    row.parent = parent > 1 ? `${appNameOf(parent)} (${parent})` : parent === 1 ? "launchd" : ""
    if (row.proto !== "tcp") {
      continue
    }
    for (const link of tcp.links) {
      if (!row.pids.includes(link.pid) || link.local.port !== row.port || !link.remote) {
        continue
      }
      const remote = link.remote
      const from =
        holders.get(`${remote.address}:${remote.port}>${link.local.address}:${link.local.port}`) ??
        0
      // macpulse asks the model servers what they hold: that isn't anyone using them.
      if (from === SELF || (from && isMacpulse(appOfPid.get(from) ?? ""))) {
        continue
      }
      const caller = from
        ? callerOf(from, row)
        : exposureOf(remote.address) === "local"
          ? "this Mac"
          : `${remote.address} (${exposureLabel(exposureOf(remote.address), true)})`
      row.connections.push({ remote, local: link.local, caller, pid: from })
      row.callers.set(caller, (row.callers.get(caller) ?? 0) + 1)
    }
  }
  listenerPids.list = [...pids].toSorted((a, b) => a - b)
  // An app's idle loopback ports from the ephemeral range are one row: they're its own
  // plumbing, like each Claude Code session's.
  const folded = new Map<string, { row: Listener; whats: string[] }>()
  const list: Listener[] = []
  for (const row of [...rows.values()].toSorted((a, b) => a.port - b.port)) {
    const plumbing =
      row.port >= EPHEMERAL &&
      row.exposure === "local" &&
      !row.connections.length &&
      (row.kind === "" || row.kind === "agent")
    const into = plumbing ? folded.get(row.app) : undefined
    if (into) {
      into.row.more.push(row.port)
      if (!into.row.pids.includes(row.pid)) {
        into.row.pids.push(row.pid)
      }
      if (row.what && !into.whats.includes(row.what)) {
        into.whats.push(row.what)
      }
      continue
    }
    if (plumbing) {
      folded.set(row.app, { row, whats: row.what ? [row.what] : [] })
    }
    list.push(row)
  }
  for (const { row, whats } of folded.values()) {
    row.what = whatOf(whats)
  }
  return list.toSorted(
    (a, b) =>
      rank(a) - rank(b) ||
      b.connections.length - a.connections.length ||
      a.port - b.port ||
      a.proto.localeCompare(b.proto),
  )
}

/** What several folded rows are: "session · ADR, tui", from "session · ADR" and "session · tui". */
function whatOf(whats: string[]) {
  if (whats.length < 2) {
    return whats[0] ?? ""
  }
  const lead = whats[0]?.split(" · ")[0] ?? ""
  const same = whats.every((what) => what.startsWith(`${lead} · `))
  return same
    ? `${lead}s · ${whats.map((what) => what.slice(lead.length + 3)).join(", ")}`
    : whats.join(", ")
}

// macOS's own listeners go last, however far they reach: they're the Mac's, not the person's.
function rank(row: Listener) {
  return EXPOSURES.indexOf(row.exposure) + (row.system ? EXPOSURES.length : 0)
}

/** The numbers over the table. */
function summaryOf(list: Listener[]) {
  let all = 0
  let servers = 0
  let connections = 0
  let loud = 0
  for (const row of list) {
    all += row.exposure === "all" ? 1 : 0
    loud += row.exposure === "all" && !row.system ? 1 : 0
    servers += row.kind === "model" ? 1 : 0
    connections += row.connections.length
  }
  const ports = list.reduce((sum, row) => sum + 1 + row.more.length, 0)
  return { ports, all, loud, models: servers, connections }
}

export {
  type Connection,
  type End,
  type Exposure,
  exposed,
  exposureLabel,
  exposureOf,
  extra as servingExtra,
  type Listener,
  listeners,
  parseEnd,
  parseServe,
  parseSockets,
  redactCommand,
  refreshServing,
  summaryOf,
}
