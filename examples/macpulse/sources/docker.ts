import { now } from "../core/clock.ts"
import { run } from "../core/io.ts"
import { docker } from "./processes.ts"

/**
 * Containers in trouble: restarting now, or exited with an error in the last hour, and what the
 * Docker VM's row says about them, "" when all is well.
 */
const containers = { restarting: 0, exited: 0, note: "", at: 0, running: [] as Running[] }

/** A running container, as its row under the Docker VM shows it. */
interface Running {
  name: string
  /** "up 21h · healthy", short. */
  status: string
  healthy: boolean
}

const FORMAT = "{{.Names}}\t{{.Status}}"

const UNITS: Record<string, string> = { second: "s", minute: "m", hour: "h", day: "d", week: "w", month: "mo" }

/** "Up 21 hours (healthy)" as "up 21h · healthy"; "Up About a minute" as "up 1m". */
function shortStatus(status: string) {
  const match = status.match(/^Up (?:(\d+)|About an?|Less than a) (second|minute|hour|day|week|month)s?(?: \((\w+)\))?/)
  if (!match) {
    return status.toLowerCase()
  }
  const up = `up ${match[1] ?? (match[2] === "second" ? "<1" : "1")}${UNITS[match[2] ?? ""] ?? ""}`
  return match[3] ? `${up} · ${match[3]}` : up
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

// Asks Docker about every 15 seconds, and only while it runs: when Docker is stopped, the CLI
// would only wait on a socket nobody answers.
async function sampleDocker() {
  if (!docker.running) {
    containers.restarting = 0
    containers.exited = 0
    containers.note = ""
    containers.at = 0
    containers.running = []
    return
  }
  const at = now()
  if (containers.at && at - containers.at < 15000) {
    return
  }
  containers.at = at
  const out = await run("docker", ["ps", "-a", "--format", FORMAT])
  const counts = countTrouble(out)
  containers.running = runningOf(out)
  containers.restarting = counts.restarting
  containers.exited = counts.exited
  containers.note = [
    counts.restarting ? `${counts.restarting} restarting` : "",
    counts.exited ? `${counts.exited} exited` : "",
  ]
    .filter(Boolean)
    .join(", ")
}

export { containers, countTrouble, type Running, runningOf, sampleDocker, shortStatus }
