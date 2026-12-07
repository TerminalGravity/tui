import { now } from "../../core/clock.ts"
import { SELF } from "../../core/host.ts"
import { run } from "../../core/io.ts"
import { type LocalModel, models } from "../models/model.ts"
import { appOfPid } from "../processes.ts"
import { containers, sampleContainers } from "./containers.ts"
import { isJob, jobs } from "./jobs.ts"

// Who is talking to each model: the processes with a connection open to its port. When that's an
// app's own server, like Unsloth Studio's, the requests come from whoever talks to that server.
// A container's requests arrive through Docker's process, so the container is found by the port
// its settings point at.
async function sampleClients() {
  const ports = new Map<number, LocalModel[]>()
  for (const model of models.values()) {
    const port = Number(model.endpoint.match(/:(\d+)(\/|$)/)?.[1] ?? 0)
    model.clients.clear()
    if (port) {
      ports.set(port, [...(ports.get(port) ?? []), model])
    }
  }
  if (!ports.size) {
    return
  }
  const out = await run("lsof", ["-nP", "-iTCP", "-FpnT"])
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
  const callers = (port: number, except: number) =>
    links.filter((link) => link.port === port && link.pid !== except && link.pid !== SELF)
  let docker = false
  for (const [port, held] of ports) {
    const server = held[0]?.pid ?? 0
    const owner = [...listening].find(([, open]) => open.includes(port))?.[0] ?? server
    const counts = new Map<string, number>()
    const add = (who: string) => counts.set(who, (counts.get(who) ?? 0) + 1)
    for (const client of new Set(callers(port, owner).map((link) => link.pid))) {
      const app = appOfPid.get(client) ?? `pid ${client}`
      // One hop back through an app's own server, to whoever it's serving.
      const upstream = [...new Set(listening.get(client) ?? [])].flatMap((open) =>
        callers(open, client).map((caller) => ({ caller, open })),
      )
      if (!upstream.length) {
        for (const link of callers(port, owner)) {
          if (link.pid === client) {
            add(app)
          }
        }
      }
      for (const { caller, open } of upstream) {
        const from = appOfPid.get(caller.pid) ?? `pid ${caller.pid}`
        const inDocker = /docker/i.test(from)
        docker ||= inDocker
        const container = inDocker ? containers.byPort.get(open)?.join("+") : ""
        const by = container ? jobs.get(container)?.by : ""
        add(`${container ? `${container}${by ? ` (${by})` : ""}` : from} via ${app}`)
      }
    }
    for (const model of held) {
      model.clients = counts
    }
  }
  if (docker && now() - containers.at > 5000) {
    void sampleContainers()
  }
}

/** Who uses a model, jobs first, then busiest: "eval (Bench) via Studio ×2, Notes". */
function clientsOf(model: LocalModel, most = Infinity) {
  return [...model.clients]
    .toSorted((a, b) => Number(isJob(b[0])) - Number(isJob(a[0])) || b[1] - a[1])
    .slice(0, most)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(", ")
}

export { clientsOf, sampleClients }
