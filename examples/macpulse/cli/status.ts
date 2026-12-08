import { sampleOnce } from "../app.ts"
import { now } from "../core/clock.ts"
import { bytes, compactDuration, duration } from "../core/format.ts"
import { info, state } from "../core/state.ts"
import { heat } from "../core/theme.ts"
import { type LocalModel, models } from "../sources/models/model.ts"
import { statusOf } from "../sources/models/status.ts"
import { isJob, type Job, jobLeft, jobSilent, jobsOf, jobStalled } from "../sources/tracing/jobs.ts"
import { agentSessions } from "../sources/tracing/sessions.ts"
import { troubleNow } from "../sources/trouble.ts"
import { bad, INDENT, type Line, PLAIN, quiet, say, STRONG, VALUE, warn } from "./prompts.ts"

/** A model's memory: what its process holds, or its size when that isn't known. */
function memoryOf(model: LocalModel) {
  return model.rss || model.size
}

/** The loaded models, biggest first; a fine-tune in training isn't one. */
function loaded() {
  return [...models.values()]
    .filter((model) => model.seen && !model.id.startsWith("unsloth:"))
    .toSorted((a, b) => memoryOf(b) - memoryOf(a) || a.id.localeCompare(b.id))
}

/** The apps holding the most memory, models apart. */
function topApps(count: number) {
  return state.procs
    .filter((app) => !app.model)
    .toSorted((a, b) => b.memory - a.memory || a.name.localeCompare(b.name))
    .slice(0, count)
}

function battery() {
  const power = state.battery
  if (!power.present) {
    return "on AC"
  }
  if (power.external) {
    return `on AC · ${Math.round(power.percent * 100)}%${power.charging ? " charging" : ""}`
  }
  return `on battery · ${Math.round(power.percent * 100)}%${power.remaining ? ` · ${power.remaining} left` : ""}`
}

/** How far a job has got, in words: "175/786 · 22% · ~2h 2m left", or that it has stalled. */
function progressOf(job: Job) {
  const stalled = jobStalled(job)
  if (job.total) {
    const left = jobLeft(job)
    const pace = stalled
      ? `no progress for ${compactDuration(stalled)}`
      : left
        ? `~${compactDuration(left)} left`
        : ""
    return `${job.done}/${job.total} · ${((job.done / job.total) * 100).toFixed(0)}%${pace ? ` · ${pace}` : ""}`
  }
  if (job.results) {
    return `${job.done ? `${job.done} done · ` : ""}${stalled ? `no new result for ${compactDuration(stalled)}` : `last result ${compactDuration(jobSilent(job))} ago`}`
  }
  return "no progress seen yet"
}

/** Who has connections open to a model, busiest first. */
function clientList(model: LocalModel) {
  return [...model.clients]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, connections]) => ({ name, connections }))
}

/**
 * What `mp status --json` prints: numbers in bytes and seconds, shares from 0 to 1. Fields are
 * only ever added, never renamed or removed; README.md lists them.
 */
function report() {
  const at = now()
  return {
    host: info.host,
    model: info.model,
    chip: info.chip,
    macos: info.macos,
    uptime: Math.round(at / 1000 - info.boot),
    cpu: { usage: state.cpu, cores: state.cores.length, load: state.load },
    gpu: { usage: state.gpu.device, memory: state.gpu.memory, limit: info.gpuCap },
    memory: {
      total: info.memory,
      used: state.mem.used,
      free: Math.max(0, info.memory - state.mem.used),
      paging: state.mem.swapping,
      swap: Math.round(state.mem.swapUsed),
    },
    power: {
      battery: state.battery.present ? state.battery.percent : null,
      external: !state.battery.present || state.battery.external,
      charging: state.battery.charging,
    },
    disk: { total: state.disk.total, free: state.disk.free },
    models: loaded().map((model) => ({
      name: model.name,
      owner: model.owner,
      engine: model.engine,
      memory: memoryOf(model),
      status: statusOf(model)[0],
      pid: model.pid || null,
      locked: model.locked,
      clients: clientList(model),
      jobs: jobsOf(model).map((job) => ({
        name: job.name,
        by: job.by,
        done: job.done,
        total: job.total,
        left: job.total ? Math.round(jobLeft(job)) : null,
        stalled: Math.round(jobStalled(job)),
        results: job.results.split("/").pop() ?? "",
      })),
    })),
    apps: topApps(10).map((app) => ({
      name: app.name,
      memory: app.memory,
      cpu: app.cpu / 100,
      gpu: app.gpu,
      processes: app.count,
    })),
    warnings: troubleNow().map((item) => item.text),
    agents: [...agentSessions.values()].flatMap((agent) =>
      agent.groups.map((group) => ({
        agent: group.agent,
        project: group.project,
        sessions: group.sessions,
        memory: group.memory,
        cpu: group.cpu / 100,
        background: group.background,
      })),
    ),
  }
}

function row(label: string, pieces: Line) {
  const pad = " ".repeat(Math.max(1, VALUE - INDENT - label.length))
  const out: Line = [
    [" ".repeat(INDENT), PLAIN],
    [label, quiet],
    [pad, PLAIN],
  ]
  return [...out, ...pieces]
}

function percent(share: number) {
  return `${Math.round(share * 100)}%`
}

/** The lines `mp status` prints: the Mac, its models with who uses them, and the top apps. */
function statusLines() {
  const free = Math.max(0, info.memory - state.mem.used)
  const freeShare = free / info.memory
  const paging = state.mem.swapping
  const lines: Line[] = [
    row("macpulse", [
      [info.host, STRONG],
      [
        ` · ${[info.model, info.chip, info.macos && `macOS ${info.macos}`].filter(Boolean).join(" · ")}`,
        quiet,
      ],
    ]),
    row("up", [[duration(now() / 1000 - info.boot), PLAIN]]),
    row("CPU", [
      [percent(state.cpu), { fg: heat(state.cpu), bold: true }],
      [
        ` · load ${state.load.map((value) => value.toFixed(1)).join(" ")} · ${state.cores.length} cores`,
        quiet,
      ],
    ]),
    row("GPU", [
      [percent(state.gpu.device), { fg: heat(state.gpu.device), bold: true }],
      [
        ` · ${bytes(state.gpu.memory)} in use${info.gpuCap ? ` of ${bytes(info.gpuCap, 0)}` : ""}`,
        quiet,
      ],
    ]),
    row("Memory", [
      [`${bytes(free)} free`, { fg: heat(1 - freeShare), bold: true }],
      [` of ${bytes(info.memory, 0)} · `, quiet],
      paging > 0
        ? [`paging ${bytes(paging)}/s`, paging > 1024 ** 2 ? bad : warn]
        : ["no paging", quiet],
    ]),
    row("Power", [[battery(), PLAIN]]),
    row("Disk", [
      [`${bytes(state.disk.free)} free`, PLAIN],
      [` of ${bytes(state.disk.total)}`, quiet],
    ]),
  ]
  const list = loaded()
  if (!list.length) {
    lines.push(row("Models", [["none loaded", quiet]]))
  }
  list.forEach((model, index) => {
    const [label, color] = statusOf(model)
    lines.push(
      row(index === 0 ? "Models" : "", [
        ["● ", { fg: color }],
        [model.name, STRONG],
        [` ${model.owner} · ${bytes(memoryOf(model))} · `, quiet],
        [label, { fg: color }],
      ]),
    )
    // Who's connected, in one line: jobs show on their own lines below, so they're left out.
    const jobs = jobsOf(model)
    const others = clientList(model).filter((client) => !isJob(client.name))
    if (others.length) {
      lines.push(
        row("", [
          ["  ", PLAIN],
          [
            `used by ${others.map((client) => (client.connections > 1 ? `${client.name} ×${client.connections}` : client.name)).join(", ")}`,
            quiet,
          ],
        ]),
      )
    }
    for (const job of jobs) {
      const stalled = jobStalled(job) > 0
      lines.push(
        row("", [
          ["  ▶ ", stalled ? warn : quiet],
          [job.name, PLAIN],
          [job.by ? ` (${job.by})` : "", quiet],
          [` · ${progressOf(job)}`, stalled ? warn : quiet],
        ]),
      )
    }
  })
  const top = topApps(4)
  if (top.length) {
    lines.push(
      row("Apps", [
        [
          top
            .map((app) => `${app.name} ${bytes(app.memory, app.memory >= 10 * 1024 ** 3 ? 0 : 1)}`)
            .join(" · "),
          PLAIN,
        ],
      ]),
    )
  }
  for (const item of troubleNow()) {
    lines.push(
      row("", [
        ["⚠ ", item.red ? bad : warn],
        [item.text, item.red ? bad : warn],
      ]),
    )
  }
  return lines
}

/** One look at the Mac, printed under the cursor, or as JSON. */
async function status(json: boolean) {
  await sampleOnce()
  if (json) {
    console.log(JSON.stringify(report(), null, 2))
    return
  }
  await say(statusLines())
}

export { loaded, memoryOf, status }
