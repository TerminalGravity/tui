import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import { appOfPid, processArgs } from "../processes.ts"
import { jobs, readJob } from "./jobs.ts"

const containers = { at: 0, byPort: new Map<number, string[]>() }

// Each container's progress is the last "done/total" its log printed, like a batch's "175/786",
// or else the results it has written; jobs.ts reads both.
async function sampleContainers() {
  containers.at = now()
  containers.byPort.clear()
  const ids = (await run("docker", ["ps", "-q"])).split("\n").filter(Boolean)
  if (!ids.length) {
    jobs.clear()
    return
  }
  const out = await run("docker", [
    "inspect",
    "--format",
    "{{.Name}} {{.Created}} {{range .Config.Env}}{{.}} {{end}}",
    ...ids,
  ])
  // Whoever ran `docker run --name` owns the container, while that client stays attached.
  const launchers = new Map<string, string>()
  for (const [pid, command] of processArgs) {
    const name = command.match(/^\S*docker run .*--name[ =](\S+)/)?.[1]
    if (name) {
      launchers.set(name, appOfPid.get(pid) ?? "")
    }
  }
  const running = new Set<string>()
  const reading: Promise<void>[] = []
  for (const line of out.split("\n")) {
    const [name = "", created = ""] = line.replace(/^\//, "").split(" ")
    const ports = [...line.matchAll(/host\.docker\.internal:(\d+)/g)].map((match) =>
      Number(match[1]),
    )
    if (!name || !ports.length) {
      continue
    }
    running.add(name)
    for (const port of ports) {
      const names = containers.byPort.get(port) ?? []
      if (!names.includes(name)) {
        containers.byPort.set(port, [...names, name])
      }
    }
    const job = jobs.get(name) ?? {
      name,
      by: "",
      started: Date.parse(created) || 0,
      done: 0,
      total: 0,
      at: 0,
      pace: 0,
      gap: 0,
      results: "",
      mounts: null,
      size: 0,
      searched: 0,
    }
    job.by = launchers.get(name) || job.by
    jobs.set(name, job)
    reading.push(readJob(job))
  }
  await Promise.all(reading)
  for (const name of jobs.keys()) {
    if (!running.has(name)) {
      jobs.delete(name)
    }
  }
}

export { containers, sampleContainers }
