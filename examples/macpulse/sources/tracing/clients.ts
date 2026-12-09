import { now } from "../../core/clock.ts"
import { SELF } from "../../core/host.ts"
import { state } from "../../core/state.ts"
import { run } from "../../core/io.ts"
import { type LocalModel, models } from "../models/model.ts"
import { appOfPid, processArgs } from "../processes.ts"
import { containers, sampleContainers } from "./containers.ts"
import { noteActivity } from "./activity.ts"
import { isJob, jobs } from "./jobs.ts"
import { askOmp, ompName } from "./omp.ts"
import { sampleTurns } from "./turns.ts"

// A web view's networking and content processes are launchd's children, named only WebKit. The
// app they work for is the one macOS holds responsible for them, which only a private libsystem
// call says; without it they stay WebKit.
const RESPONSIBLE = `import Darwin
typealias Call = @convention(c) (Int32) -> Int32
if let symbol = dlsym(dlopen(nil, RTLD_NOW), "responsibility_get_pid_responsible_for_pid") {
  let call = unsafeBitCast(symbol, to: Call.self)
  for arg in CommandLine.arguments.dropFirst() { print(arg, call(Int32(arg) ?? 0)) }
}`

const responsible = new Map<number, number>()

async function askResponsible(pids: number[]) {
  const asking = pids.filter((pid) => !responsible.has(pid))
  if (asking.length) {
    const out = await run("swift", ["-e", RESPONSIBLE, ...asking.map(String)])
    for (const pid of asking) {
      responsible.set(pid, 0)
    }
    for (const line of out.split("\n")) {
      const [pid = 0, owner = 0] = line.trim().split(" ").map(Number)
      if (responsible.has(pid) && owner > 0 && owner !== pid) {
        responsible.set(pid, owner)
      }
    }
  }
  for (const pid of responsible.keys()) {
    if (!pids.includes(pid)) {
      responsible.delete(pid)
    }
  }
}

/** A caller's name; a web view is named for its app, and for its window when that's the server's. */
function callerName(pid: number, server: string) {
  const app = appOfPid.get(pid) ?? `pid ${pid}`
  if (app === "omp") {
    return ompName(pid)
  }
  if (app !== "WebKit") {
    return app
  }
  const by = responsible.get(pid) ?? 0
  const owner = by ? (appOfPid.get(by) ?? "") : ""
  return !owner || owner === "WebKit" ? app : owner === server ? `${owner} window` : owner
}

// Agents open a connection for each request and close it after: a caller seen this recently
// still counts, so a request that just ended doesn't read as no one connected. Callers are kept
// by process, so one renamed since, like Docker once its containers are read, isn't counted twice.
const LINGER = 10_000

type Callers = Map<number, Map<string, number>>

const lastSeen = new Map<string, Map<number, { names: Map<string, number>; at: number }>>()

/**
 * A model's callers by name, from what each process was seen calling: now, or in the last ten
 * seconds when it has no connection now. `once` is counted once however many hold it.
 */
function linger(id: string, current: Callers, at: number, once = "") {
  const seen = lastSeen.get(id) ?? new Map<number, { names: Map<string, number>; at: number }>()
  lastSeen.set(id, seen)
  for (const [pid, names] of current) {
    seen.set(pid, { names, at })
  }
  const counts = new Map<string, number>()
  for (const [pid, entry] of seen) {
    if (at - entry.at > LINGER) {
      seen.delete(pid)
      continue
    }
    for (const [name, count] of entry.names) {
      counts.set(name, name === once ? 1 : (counts.get(name) ?? 0) + count)
    }
  }
  return counts
}

/** The last `lsof -nP -iTCP -FpnT` read, for the serving page: what it said, when, and how many reads so far. */
const lsofSeen = { out: "", at: 0, seq: 0 }

// The containers being read, which the clients sampler leaves to finish on their own.
const reading = { containers: Promise.resolve() }

// Who is talking to each model: the processes with a connection open to its port. When that's an
// app's own server, like Unsloth Studio's, the requests come from whoever talks to that server.
// A container's requests arrive through Docker's process, so the container is found by the port
// its settings point at.
async function sampleClients() {
  const ports = new Map<number, LocalModel[]>()
  for (const id of lastSeen.keys()) {
    if (!models.has(id)) {
      lastSeen.delete(id)
    }
  }
  for (const model of models.values()) {
    const port = Number(model.endpoint.match(/:(\d+)(\/|$)/)?.[1] ?? 0)
    model.clients.clear()
    if (port) {
      ports.set(port, [...(ports.get(port) ?? []), model])
    }
  }
  const out = await run("lsof", ["-nP", "-iTCP", "-FpnT"])
  lsofSeen.out = out
  lsofSeen.at = now()
  lsofSeen.seq++
  const listening = new Map<number, number[]>()
  const links: { pid: number; port: number }[] = []
  let pid = 0
  let name = ""
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1))
    } else if (line.startsWith("n")) {
      name = line.slice(1)
    } else if (line === "TST=LISTEN") {
      listening.set(pid, [...(listening.get(pid) ?? []), Number(name.split(":").pop())])
    } else if (line === "TST=ESTABLISHED" && name.includes("->")) {
      links.push({ pid, port: Number(name.split(":").pop()) })
    }
  }
  listServers(listening)
  const callerPids = [...new Set(links.map((link) => link.pid))]
  await Promise.all([
    askResponsible(callerPids.filter((one) => appOfPid.get(one) === "WebKit")),
    // Every omp session, calling now or not: between replies it may hold no connection at all.
    askOmp(
      [...appOfPid]
        .filter(([one, app]) => app === "omp" && !processArgs.get(one)?.includes("__omp_worker"))
        .map(([one]) => one),
    ),
  ])
  await sampleTurns()
  // Any macpulse polls the model servers to see what they hold: that isn't anyone using a model.
  const callers = (port: number, except: number) =>
    links.filter(
      (link) =>
        link.port === port &&
        link.pid !== except &&
        link.pid !== SELF &&
        !isMacpulse(appOfPid.get(link.pid) ?? "") &&
        !MACPULSE_RUN.test(processArgs.get(link.pid) ?? ""),
    )
  let docker = false
  for (const [port, held] of ports) {
    const server = held[0]?.pid ?? 0
    const owner = [...listening].find(([, open]) => open.includes(port))?.[0] ?? server
    const byPid: Callers = new Map()
    const add = (who: string, from: number) => {
      const names = byPid.get(from) ?? new Map<string, number>()
      byPid.set(from, names)
      names.set(who, (names.get(who) ?? 0) + 1)
    }
    const watching = `${held[0]?.owner ?? ""} app`
    for (const client of new Set(callers(port, owner).map((link) => link.pid))) {
      const app = callerName(client, held[0]?.owner ?? "")
      // One hop back through an app's own server, to whoever it's serving.
      const upstream = [...new Set(listening.get(client) ?? [])].flatMap((open) =>
        callers(open, client).map((caller) => ({ caller, open })),
      )
      // The app that runs the server keeps connections open to watch it, like oMLX's menu bar
      // app: that's the app itself, once, however many it keeps.
      if (!upstream.length && app === held[0]?.owner) {
        byPid.set(client, new Map([[watching, 1]]))
      } else if (!upstream.length) {
        // A client keeps a few connections open between requests: it's one caller, however many.
        add(app, client)
      }
      for (const { caller, open } of upstream) {
        const from = callerName(caller.pid, app)
        const inDocker = /docker/i.test(from)
        docker ||= inDocker
        const container = inDocker ? containers.byPort.get(open)?.join("+") : ""
        const by = container ? jobs.get(container)?.by : ""
        add(
          container
            ? `${container}${by ? ` (${by})` : ""} via ${app}`
            : from === `${app} window`
              ? from
              : `${from} via ${app}`,
          caller.pid,
        )
      }
    }
    for (const model of held) {
      model.clients = linger(model.id, byPid, now(), watching)
    }
  }
  noteActivity(now())
  if (docker && now() - containers.at > 5000) {
    reading.containers = sampleContainers()
  }
}

/** Waits for the containers the last clients sample started reading, for a one-shot report. */
function containersRead() {
  return reading.containers
}

/** Who uses a model, jobs first, then busiest, the server's own app last: "eval (Bench) via Studio ×2, Notes". */
function clientsOf(model: LocalModel, most = Infinity) {
  const watching = `${model.owner} app`
  return [...model.clients]
    .toSorted(
      (a, b) =>
        Number(a[0] === watching) - Number(b[0] === watching) ||
        Number(isJob(b[0])) - Number(isJob(a[0])) ||
        b[1] - a[1],
    )
    .slice(0, most)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(", ")
}

// What's serving on this Mac outside any app and any model: dev servers, tunnels, webhooks. An app's own
// ports, a system daemon's and the ones macOS hands out for a moment are left out.
const servers: { port: number; name: string }[] = []

function listServers(listening: Map<number, number[]>) {
  servers.length = 0
  const apps = new Map(state.procs.map((app) => [app.name, app]))
  // Models and their hosts have the rest of the panel.
  const hosts = new Set([...models.values()].map((model) => model.owner.toLowerCase()))
  for (const [pid, open] of listening) {
    const name = appOfPid.get(pid) ?? ""
    const app = apps.get(name)
    if (
      !name ||
      !app ||
      app.bundle ||
      app.system ||
      app.model ||
      hosts.has(name.toLowerCase()) ||
      isMacpulse(name)
    ) {
      continue
    }
    const port = Math.min(...open.filter((one) => one > 0 && one < 49152))
    if (Number.isFinite(port) && !servers.some((server) => server.name === name)) {
      servers.push({ port, name })
    }
  }
  servers.sort((a, b) => a.port - b.port)
}

/** Whether an app, as the apps panel names it, is a macpulse: built, or run from source. */
/** A macpulse run by command line: started from an agent's shell, it's grouped under the agent. */
const MACPULSE_RUN = /(^|\/)(macpulse(\.ts)?|mpctl(\.mjs)?|mp-preview)(\s|$)|examples\/macpulse/

function isMacpulse(app: string) {
  return app === "macpulse" || app.endsWith(" · macpulse")
}

export {
  callerName,
  clientsOf,
  containersRead,
  isMacpulse,
  linger,
  listServers,
  lsofSeen,
  sampleClients,
  servers,
}
