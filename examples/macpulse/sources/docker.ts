import { now } from "../core/clock.ts"
import { run } from "../core/io.ts"
import { docker } from "./processes.ts"

/**
 * Containers in trouble: restarting now, or exited with an error in the last hour, and what the
 * Docker VM's row says about them, "" when all is well.
 */
const containers = { restarting: 0, exited: 0, note: "", at: 0 }

// Docker says how long ago a container exited in words: under an hour reads as seconds, about a
// minute, or a count of minutes.
const LAST_HOUR = /^(Less than a second|About a minute|\d+ seconds?|\d+ minutes?) ago/

/** Counts the containers in trouble in `docker ps -a` statuses, one a line. */
function countTrouble(statuses: string) {
  let restarting = 0
  let exited = 0
  for (const line of statuses.split("\n")) {
    const status = line.trim()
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
    return
  }
  const at = now()
  if (containers.at && at - containers.at < 15000) {
    return
  }
  containers.at = at
  const counts = countTrouble(await run("docker", ["ps", "-a", "--format", "{{.Status}}"]))
  containers.restarting = counts.restarting
  containers.exited = counts.exited
  containers.note = [
    counts.restarting ? `${counts.restarting} restarting` : "",
    counts.exited ? `${counts.exited} exited` : "",
  ]
    .filter(Boolean)
    .join(", ")
}

export { containers, countTrouble, sampleDocker }
