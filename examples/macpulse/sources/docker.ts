import { now } from "../core/clock.ts"
import { run } from "../core/io.ts"
import { docker } from "./processes.ts"

/**
 * Containers in trouble: restarting now, or exited with an error in the last hour, and what the
 * Docker VM's row says about them, "" when all is well.
 */
const containers = {
  restarting: 0,
  exited: 0,
  note: "",
  at: 0,
  running: [] as Running[],
  /** Containers restarting now, as rows: "restarting" with Docker's last exit code. */
  looping: [] as Running[],
  /** Each listed container's usage and restarts, by name, from docker stats and inspect. */
  stats: new Map<string, ContainerStats>(),
  statsAt: 0,
}

/** What docker stats and inspect say about a container. */
interface ContainerStats {
  /** Percent of one core, as docker stats gives it. */
  cpu: number
  memory: number
  /** -1 until docker inspect has answered. */
  restarts: number
  /** Published ports: "5432", or "8080→80" when the host's differs. */
  ports: string[]
  /** Seconds its health check has been failing, 0 when it isn't. */
  failing: number
}

/** A running container, as its row under the Docker VM shows it. */
interface Running {
  name: string
  /** "up 21h · healthy", short. */
  status: string
  healthy: boolean
}

const FORMAT = "{{.Names}}\t{{.Status}}"

const UNITS: Record<string, string> = {
  second: "s",
  minute: "m",
  hour: "h",
  day: "d",
  week: "w",
  month: "mo",
}

/** "Up 21 hours (healthy)" as "up 21h · healthy"; "Up About a minute" as "up 1m". */
function shortStatus(status: string) {
  const match = status.match(
    /^Up (?:(\d+)|About an?|Less than a) (second|minute|hour|day|week|month)s?(?: \((\w+)\))?/,
  )
  if (!match) {
    return status.toLowerCase()
  }
  const up = `up ${match[1] ?? (match[2] === "second" ? "<1" : "1")}${UNITS[match[2] ?? ""] ?? ""}`
  return match[3] ? `${up} · ${match[3]}` : up
}

/** The containers restarting now in `docker ps -a` lines: "Restarting (137) 4 seconds ago". */
function loopingOf(lines: string) {
  const out: Running[] = []
  for (const line of lines.split("\n")) {
    const [name = "", status = ""] = line.split("\t")
    const code = status.match(/^Restarting \((\d+)\)/)?.[1]
    if (name && code !== undefined) {
      out.push({ name, status: `restarting · exit ${code}`, healthy: false })
    }
  }
  return out
}

/** The running containers in `docker ps -a` lines of name, a tab, and status. */
function runningOf(lines: string) {
  const out: Running[] = []
  for (const line of lines.split("\n")) {
    const [name = "", status = ""] = line.split("\t")
    if (name && status.startsWith("Up")) {
      out.push({ name, status: shortStatus(status), healthy: !status.includes("(unhealthy)") })
    }
  }
  return out
}

// Docker says how long ago a container exited in words: under an hour reads as seconds, about a
// minute, or a count of minutes.
const LAST_HOUR = /^(Less than a second|About a minute|\d+ seconds?|\d+ minutes?) ago/

/** Counts the containers in trouble in `docker ps -a` statuses, one a line. */
function countTrouble(statuses: string) {
  let restarting = 0
  let exited = 0
  for (const line of statuses.split("\n")) {
    const status = (line.includes("\t") ? (line.split("\t")[1] ?? "") : line).trim()
    if (status.startsWith("Restarting")) {
      restarting++
      continue
    }
    const match = status.match(/^Exited \((\d+)\) (.*)$/)
    if (match && match[1] !== "0" && LAST_HOUR.test(match[2] ?? "")) {
      exited++
    }
  }
  return { restarting, exited }
}

const UNIT: Record<string, number> = {
  B: 1,
  kB: 1e3,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
}

/** "54.74MiB / 7.746GiB" as the bytes used, the first of the two. */
function memoryOf(usage: string) {
  const match = usage.match(/^\s*([\d.]+)\s*([A-Za-z]+)/)
  return match ? Number(match[1]) * (UNIT[match[2] ?? ""] ?? 0) : 0
}

/** A Go duration, like "30s", "1m30s" or "500ms", in seconds; 0 when empty. */
function goSeconds(value: string) {
  let seconds = 0
  for (const part of value.matchAll(/([\d.]+)(h|ms|m|s|us|µs|ns)/g)) {
    const amount = Number(part[1])
    const unit = part[2]
    seconds +=
      unit === "h"
        ? amount * 3600
        : unit === "m"
          ? amount * 60
          : unit === "s"
            ? amount
            : unit === "ms"
              ? amount / 1000
              : 0
  }
  return seconds
}

const STATS = "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"
const INSPECT =
  "{{.Name}}\t{{.RestartCount}}\t{{if .State.Health}}{{.State.Health.FailingStreak}}{{end}}\t{{if .Config.Healthcheck}}{{.Config.Healthcheck.Interval}}{{end}}\t{{range $port, $binds := .NetworkSettings.Ports}}{{range $binds}}{{.HostPort}}>{{$port}} {{end}}{{end}}"

function statsFor(name: string) {
  const known = containers.stats.get(name)
  if (known) {
    return known
  }
  const fresh: ContainerStats = { cpu: 0, memory: 0, restarts: -1, ports: [], failing: 0 }
  containers.stats.set(name, fresh)
  return fresh
}

/** Reads `docker stats --no-stream` lines of name, CPU and memory into the stats. */
function readStats(out: string) {
  for (const line of out.split("\n")) {
    const [name = "", cpu = "", usage = ""] = line.split("\t")
    if (name) {
      const stats = statsFor(name)
      stats.cpu = Number.parseFloat(cpu) || 0
      stats.memory = memoryOf(usage)
    }
  }
}

/** Reads `docker inspect` lines of name, restarts, failing streak, check interval and ports. */
function readInspect(out: string) {
  for (const line of out.split("\n")) {
    const [raw = "", restarts = "", streak = "", interval = "", ports = ""] = line.split("\t")
    const name = raw.replace(/^\//, "")
    if (!name) {
      continue
    }
    const stats = statsFor(name)
    stats.restarts = Number(restarts) || 0
    // Docker checks every 30 seconds unless told otherwise.
    stats.failing = (Number(streak) || 0) * (goSeconds(interval) || 30)
    const seen = new Set<string>()
    for (const bind of ports.trim().split(/\s+/)) {
      const match = bind.match(/^(\d+)>(\d+)\//)
      if (match) {
        seen.add(match[1] === match[2] ? `${match[1]}` : `${match[1]}→${match[2]}`)
      }
    }
    stats.ports = [...seen]
  }
}

// Asks Docker about every 15 seconds, and only while it runs: when Docker is stopped, the CLI
// would only wait on a socket nobody answers.
async function sampleDocker() {
  if (!docker.running) {
    containers.restarting = 0
    containers.exited = 0
    containers.note = ""
    containers.at = 0
    containers.running = []
    containers.looping = []
    containers.stats.clear()
    containers.statsAt = 0
    return
  }
  const at = now()
  // Each running container's CPU and memory, every 10 seconds; docker stats takes about one.
  if (containers.running.length && at - containers.statsAt >= 10000) {
    containers.statsAt = at
    readStats(await run("docker", ["stats", "--no-stream", "--format", STATS]))
  }
  if (containers.at && at - containers.at < 15000) {
    return
  }
  containers.at = at
  const out = await run("docker", ["ps", "-a", "--format", FORMAT])
  const counts = countTrouble(out)
  containers.running = runningOf(out)
  containers.looping = loopingOf(out)
  const names = [...containers.running, ...containers.looping].map((one) => one.name)
  for (const name of containers.stats.keys()) {
    if (!names.includes(name)) {
      containers.stats.delete(name)
    }
  }
  if (names.length) {
    readInspect(await run("docker", ["inspect", "--format", INSPECT, ...names]))
    if (!containers.statsAt) {
      containers.statsAt = at
      readStats(await run("docker", ["stats", "--no-stream", "--format", STATS]))
    }
  }
  containers.restarting = counts.restarting
  containers.exited = counts.exited
  containers.note = [
    counts.restarting ? `${counts.restarting} restarting` : "",
    counts.exited ? `${counts.exited} exited` : "",
  ]
    .filter(Boolean)
    .join(", ")
}

export {
  type ContainerStats,
  containers,
  countTrouble,
  goSeconds,
  loopingOf,
  memoryOf,
  readInspect,
  readStats,
  type Running,
  runningOf,
  sampleDocker,
  shortStatus,
}
