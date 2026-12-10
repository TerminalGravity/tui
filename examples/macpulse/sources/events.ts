import { now } from "../core/clock.ts"
import { bytes, compactDuration, tokens } from "../core/format.ts"
import { actMode, readSecret, run as command, writeText } from "../core/io.ts"
import { mac, state } from "../core/state.ts"
import { containers } from "./docker.ts"
import { models } from "./models/model.ts"
import { trouble } from "./trouble.ts"
import { activity, finished } from "./tracing/activity.ts"
import { claudeSessions, claudeState } from "./tracing/claude.ts"
import { jobs, jobStalled } from "./tracing/jobs.ts"
import { ompNames } from "./tracing/omp.ts"
import { agentSessions } from "./tracing/sessions.ts"
import { phaseOf, turnRate, works } from "./tracing/turns.ts"

// What just happened: each second the sampled state is boiled down to small facts, one string per
// subject, and held against the last sample. A fact that changes and holds for two samples is an
// event; the same event about the same subject waits 30 s before it fires again. Things that are
// already records of their own, a finished run, a compaction, a failed tool, fire as they're
// first seen. Only names, counts and states are kept, never what anyone said.

/** What an event is about. */
type EventKind = "models" | "agents" | "containers" | "system"

/** How much it matters: "bad" is something going wrong, "warn" something to look at. */
type Severity = "info" | "warn" | "bad"

/** One thing that changed. */
interface MacEvent {
  at: number
  kind: EventKind
  severity: Severity
  /** What happened, like "container.unhealthy" or "model.loaded". */
  type: string
  /** Who or what it happened to. */
  subject: string
  /** It, in one plain line. */
  line: string
  /** Its raw fields, "key value" pairs joined by " · ". */
  details: string
}

const KINDS: EventKind[] = ["models", "agents", "containers", "system"]

/** The feed, oldest first. */
const events: MacEvent[] = []
/** Bumped whenever the feed changes, so a view can tell without comparing. */
const feed = { version: 0, started: 0 }

const KEEP = 500
const SAVE_KEEP = 200
const SAVE_EVERY = 30_000
const STALE = 3_600_000
// Until this long after the first sample, what's found is the baseline: the sources are still
// answering for the first time, and what they find was there before macpulse looked.
const BASELINE = 6000
const HOLD = 2
const REFIRE = 30_000
const GB = 1024 ** 3
const HEADER = "macpulse-events 1"

// Facts: the last committed value of each, a change waiting to hold, and this sample's.
const stable = new Map<string, string>()
const labels = new Map<string, string>()
const extras = new Map<string, string>()
const pending = new Map<string, { value: string; count: number }>()
const current = new Map<string, string>()
const fired = new Map<string, number>()
// Records already seen: the newest finished run, and per omp session its newest compaction and tool.
const marks = { run: 0 }
const sessionMarks = new Map<number, { compaction: number; tool: number }>()
// When each app was first and last seen in the process list, to tell a launch from one that grew.
const appFirst = new Map<string, number>()
const appLast = new Map<string, number>()
const persist = { loaded: false, savedAt: 0, dirty: false }

function eventsFile() {
  const home = process.env.MACPULSE_HOME?.trim() || `${mac.home}/.local/share/macpulse`
  return `${home}/events.txt`
}

function clean(value: string) {
  return value.replace(/[\t\n\r]/g, " ")
}

/** The feed as text, saved at `at`: a header, then an event a line, its fields split by tabs. */
function eventsText(at: number) {
  const lines = [`${HEADER} ${Math.round(at)}`]
  for (const event of events.slice(-SAVE_KEEP)) {
    lines.push(
      [event.at, event.kind, event.severity, event.type, event.subject, event.line, event.details]
        .map((field) => clean(String(field)))
        .join("\t"),
    )
  }
  return `${lines.join("\n")}\n`
}

function kindOf(value: string) {
  return KINDS.find((kind) => kind === value)
}

function severityOf(value: string): Severity | undefined {
  return value === "info" || value === "warn" || value === "bad" ? value : undefined
}

/** The events in saved text, oldest first; none when it isn't a save or is over an hour old. */
function parseEvents(content: string, at: number) {
  const found: MacEvent[] = []
  const lines = content.split("\n")
  const head = (lines[0] ?? "").split(" ")
  const saved = Number(head[2])
  if (`${head[0]} ${head[1]}` !== HEADER || !Number.isFinite(saved)) {
    return found
  }
  if (at - saved > STALE || saved > at + 60000) {
    return found
  }
  for (const line of lines.slice(1)) {
    const [
      when = "",
      kindText = "",
      severityText = "",
      type = "",
      subject = "",
      text = "",
      details = "",
    ] = line.split("\t")
    const time = Number(when)
    const kind = kindOf(kindText)
    const severity = severityOf(severityText)
    if (!kind || !severity || !text || !Number.isFinite(time) || time > at + 60000) {
      continue
    }
    found.push({ at: time, kind, severity, type, subject, line: text, details })
  }
  return found
}

function identity(event: MacEvent) {
  return `${event.at}\t${event.type}\t${event.subject}`
}

/**
 * One feed from two, oldest first: an event in both is kept once, as `ours` has it, and of the
 * "macpulse started" events only the newest stays, since every launch writes one.
 */
function mergeEvents(theirs: MacEvent[], ours: MacEvent[], keep: number) {
  const byId = new Map<string, MacEvent>()
  for (const event of [...theirs, ...ours]) {
    byId.set(identity(event), event)
  }
  const merged = [...byId.values()].toSorted((a, b) => a.at - b.at)
  const started = merged.findLast((event) => event.type === "macpulse.started")
  return merged
    .filter((event) => event.type !== "macpulse.started" || event === started)
    .slice(-keep)
}

/** Puts saved events before any noted since, when saved within the hour; how many it took. */
function restoreEvents(content: string, at: number) {
  const found = parseEvents(content, at)
  if (!found.length) {
    return 0
  }
  const merged = mergeEvents(found.slice(-SAVE_KEEP), events, KEEP)
  events.length = 0
  events.push(...merged)
  feed.version++
  return found.length
}

function loadEvents() {
  try {
    // Read as a secret so a recording never holds it: the lines name sessions and projects.
    return restoreEvents(readSecret(eventsFile()), now())
  } catch {
    return 0
  }
}

/** The text to save at `at`: what's in the file now, from any macpulse, merged with this one's feed. */
function savedText(file: string, at: number) {
  const merged = mergeEvents(parseEvents(file, at), events, SAVE_KEEP)
  const lines = [`${HEADER} ${Math.round(at)}`]
  for (const event of merged) {
    lines.push(
      [event.at, event.kind, event.severity, event.type, event.subject, event.line, event.details]
        .map((field) => clean(String(field)))
        .join("\t"),
    )
  }
  return `${lines.join("\n")}\n`
}

/**
 * Saves the last 200 events, merged with what other macpulse processes saved meanwhile; a fixture
 * writes nothing, and a snapshot, which lives a few seconds, doesn't save at all. True when it wrote.
 */
function saveEvents() {
  if (process.env.MACPULSE_SNAPSHOT || !persist.dirty) {
    return false
  }
  persist.dirty = false
  persist.savedAt = now()
  let file = ""
  try {
    file = readSecret(eventsFile())
  } catch {
    file = ""
  }
  try {
    writeText(eventsFile(), savedText(file, now()))
    return true
  } catch {
    // A read-only home only costs the feed across launches.
    return false
  }
}

function push(event: MacEvent) {
  events.push(event)
  if (events.length > KEEP) {
    events.splice(0, events.length - KEEP)
  }
  feed.version++
  persist.dirty = true
}

// A notification goes out once, however many macpulse channels run: each writes what it told and
// when to a shared file, and one that finds the same told in the last two minutes stays quiet.
const TOLD_MS = 120_000

function toldFile() {
  const home = process.env.MACPULSE_HOME?.trim() || `${mac.home}/.local/share/macpulse`
  return `${home}/told.txt`
}

/** Tells the person in a macOS notification, once across channels; never in a fixture or snapshot. */
function tell(at: number, key: string, message: string) {
  if (process.env.MACPULSE_NOTIFY === "0" || process.env.MACPULSE_SNAPSHOT || actMode() !== "real") {
    return
  }
  const flat = key.replaceAll("\n", " ").replaceAll("\t", " ")
  let lines: string[] = []
  try {
    lines = readSecret(toldFile()).split("\n")
  } catch {
    lines = []
  }
  for (const line of lines) {
    const space = line.indexOf(" ")
    if (line.slice(space + 1) === flat && at - Number(line.slice(0, space)) < TOLD_MS) {
      return
    }
  }
  const kept = lines.filter((line) => line && at - Number(line.split(" ")[0]) < TOLD_MS)
  try {
    writeText(toldFile(), [...kept, `${at} ${flat}`].join("\n"))
  } catch {
    return
  }
  const said = message.replace(/["\\]/g, "")
  command("osascript", [
    "-e",
    `display notification "${said}" with title "macpulse" sound name "Glass"`,
  ]).catch(() => {})
}

/** Adds an event, unless the same one about the same subject fired in the last 30 s. */
function fire(
  at: number,
  kind: EventKind,
  severity: Severity,
  type: string,
  subject: string,
  line: string,
  details: string,
) {
  const key = `${type}\n${subject}`
  const last = fired.get(key)
  if (last !== undefined && at - last < REFIRE) {
    return
  }
  fired.set(key, at)
  push({ at, kind, severity, type, subject, line, details })
}

function fact(key: string, value: string, label: string, extra = "") {
  current.set(key, value)
  labels.set(key, label)
  extras.set(key, extra)
}

function agentName(agent: string) {
  return agent === "claude" ? "Claude Code" : agent === "codex" ? "Codex" : agent
}

/** This sample's facts, into `current`. */
function collect(at: number) {
  current.clear()
  for (const model of models.values()) {
    const size = model.size || model.rss
    fact(
      `model\t${model.id}`,
      "loaded",
      model.name,
      `engine ${model.engine} · owner ${model.owner}${size ? ` · size ${bytes(size)}` : ""}`,
    )
  }
  for (const run of activity()) {
    if (run.live) {
      fact(`gen\t${run.model}`, "busy", run.model, run.who)
    }
  }
  for (const job of jobs.values()) {
    const silent = jobStalled(job)
    if (silent) {
      fact(`stall\t${job.name}`, "stalled", job.name, `silent ${compactDuration(silent)}`)
    }
  }
  for (const [agent, list] of agentSessions) {
    for (const group of list.groups) {
      for (const pid of group.pids ?? []) {
        const background = group.background === group.sessions && group.background > 0
        const where = group.project || "?"
        fact(
          `agent\t${pid}`,
          agent,
          `${agentName(agent)} · ${where}`,
          `agent ${agent} · pid ${pid} · project ${where}${background ? " · background" : ""}`,
        )
        const session = claudeSessions.get(pid)
        if (agent === "claude" && session) {
          const phase = claudeState(session, at).state
          const value =
            phase === "waiting"
              ? "waiting"
              : phase === "working" || phase === "thinking"
                ? "working"
                : ""
          if (value) {
            fact(
              `wait\t${pid}`,
              value,
              `${agentName(agent)} · ${session.title || where}`,
              `pid ${pid} · state ${phase}`,
            )
          }
        }
      }
    }
  }
  for (const [pid, omp] of ompNames) {
    fact(
      `agent\t${pid}`,
      "omp",
      omp.name,
      `agent omp · pid ${pid}${omp.title ? ` · title ${omp.title}` : ""}`,
    )
    const work = works.get(pid)
    const phase = work ? phaseOf(work) : ""
    if (work && (phase === "working" || phase === "waiting")) {
      fact(
        `wait\t${pid}`,
        phase,
        `omp · ${work.tag || omp.project || "session"}`,
        `pid ${pid} · state ${phase}${work.project ? ` · project ${work.project}` : ""}`,
      )
    }
  }
  for (const one of containers.running) {
    fact(`ctr\t${one.name}`, one.healthy ? "up" : "unhealthy", one.name, `status ${one.status}`)
  }
  for (const one of containers.looping) {
    fact(`ctr\t${one.name}`, "restarting", one.name, `status ${one.status}`)
  }
  const pressure = state.pressure >= 4 ? "critical" : state.pressure >= 2 ? "high" : "normal"
  fact("sys\tpressure", pressure, "memory pressure", `level ${state.pressure}`)
  if (state.mem.swapping > 1024 ** 2) {
    fact("sys\tswap", "paging", "swap", `paging ${bytes(state.mem.swapping, 0)}/s`)
  }
  if (state.thermal >= 1) {
    fact("sys\tthermal", state.thermal >= 2 ? "hard" : "light", "thermal", `level ${state.thermal}`)
  }
  let fan = 0
  let rpm = 0
  for (const one of state.fans) {
    if (one.max && one.rpm / one.max > fan) {
      fan = one.rpm / one.max
      rpm = one.rpm
    }
  }
  if (fan >= 0.8) {
    fact("sys\tfans", "high", "fans", `fans ${(fan * 100).toFixed(0)}% · ${rpm.toFixed(0)} rpm`)
  }
  if (state.battery.present) {
    fact(
      "sys\tpower",
      state.battery.external ? "ac" : "battery",
      "power",
      `battery ${(state.battery.percent * 100).toFixed(0)}%${state.battery.charging ? " · charging" : ""}`,
    )
  }
  for (const app of state.procs) {
    if (app.system || app.model) {
      continue
    }
    if (!appFirst.has(app.name)) {
      appFirst.set(app.name, at)
    }
    appLast.set(app.name, at)
    const key = `app\t${app.name}`
    if (app.memory >= GB || stable.get(key) === "on") {
      fact(key, "on", app.name, `memory ${bytes(app.memory)} · processes ${app.count}`)
    }
  }
  for (const item of trouble.active) {
    // Swap, pressure and heat have events of their own.
    if (item.kind !== "swap" && item.kind !== "pressure" && item.kind !== "heat") {
      fact(`trouble\t${item.kind}`, item.red ? "red" : "amber", item.text)
    }
  }
}

/** The event for a fact that changed from `was` to `value`, fired at `at`. */
function describe(at: number, key: string, was: string, value: string) {
  const tab = key.indexOf("\t")
  const group = key.slice(0, tab)
  const subject = key.slice(tab + 1)
  const label = labels.get(key) ?? subject
  const extra = extras.get(key) ?? ""
  if (group === "model") {
    if (value) {
      const size = extra.match(/size ([^·]+)/)?.[1]?.trim()
      const engine = extra.match(/engine ([^·]+)/)?.[1]?.trim()
      const parts = [size, engine].filter(Boolean).join(" · ")
      fire(
        at,
        "models",
        "info",
        "model.loaded",
        label,
        `${label} loaded${parts ? ` · ${parts}` : ""}`,
        extra,
      )
    } else {
      fire(at, "models", "info", "model.unloaded", label, `${label} unloaded`, extra)
    }
  } else if (group === "gen" && value) {
    fire(
      at,
      "models",
      "info",
      "model.generating",
      label,
      `${label} started generating${extra ? ` for ${extra}` : ""}`,
      extra ? `model ${label} · for ${extra}` : `model ${label}`,
    )
  } else if (group === "stall" && value) {
    fire(at, "models", "warn", "job.stalled", label, `${label} stalled · ${extra}`, extra)
  } else if (group === "agent") {
    const agent = value || was
    if (value) {
      fire(at, "agents", "info", "session.started", label, `${label} started`, extra)
    } else if (agent) {
      fire(at, "agents", "info", "session.ended", label, `${label} ended`, extra)
    }
  } else if (group === "wait") {
    if (value === "waiting" && was === "working") {
      fire(at, "agents", "warn", "session.waiting", label, `${label} is waiting on you`, extra)
      if (label.startsWith("omp · ")) {
        tell(at, `waiting\n${label}`, `${label.slice(6)} is waiting on you`)
      }
    } else if (value === "working" && was === "waiting") {
      fire(at, "agents", "info", "session.resumed", label, `${label} resumed working`, extra)
    }
  } else if (group === "ctr") {
    if (!value) {
      fire(
        at,
        "containers",
        was === "restarting" ? "warn" : "info",
        "container.stopped",
        label,
        `${label} stopped`,
        `was ${was}`,
      )
    } else if (value === "restarting") {
      fire(
        at,
        "containers",
        "bad",
        "container.restarting",
        label,
        `${label} keeps restarting · ${extra.replace(/^status restarting · /, "")}`,
        extra,
      )
    } else if (value === "unhealthy") {
      fire(
        at,
        "containers",
        "bad",
        "container.unhealthy",
        label,
        `${label} became unhealthy`,
        extra,
      )
    } else if (was === "unhealthy" || was === "restarting") {
      fire(
        at,
        "containers",
        "info",
        "container.recovered",
        label,
        `${label} recovered · ${extra.replace(/^status /, "")}`,
        extra,
      )
    } else {
      fire(at, "containers", "info", "container.started", label, `${label} started`, extra)
    }
  } else if (group === "app") {
    if (value) {
      const launched = at - (appFirst.get(subject) ?? 0) < 15_000
      const memory = extra.match(/memory ([^·]+)/)?.[1]?.trim() ?? ""
      fire(
        at,
        "system",
        "info",
        launched ? "app.launched" : "app.grew",
        label,
        launched ? `${label} launched · ${memory}` : `${label} passed 1 GB · ${memory}`,
        extra,
      )
    } else {
      fire(at, "system", "info", "app.quit", label, `${label} quit`, extra)
    }
  } else if (group === "trouble" && value) {
    fire(
      at,
      "system",
      value === "red" ? "bad" : "warn",
      "warning",
      subject,
      `Warning: ${label}`,
      `kind ${subject}`,
    )
  } else if (group === "sys") {
    describeSystem(at, subject, was, value, extra)
  }
}

function describeSystem(at: number, subject: string, was: string, value: string, extra: string) {
  if (subject === "pressure") {
    if (value === "normal") {
      fire(
        at,
        "system",
        "info",
        "pressure.normal",
        subject,
        "Memory pressure back to normal",
        extra,
      )
    } else {
      fire(
        at,
        "system",
        value === "critical" ? "bad" : "warn",
        `pressure.${value}`,
        subject,
        `Memory pressure ${value}`,
        extra,
      )
    }
  } else if (subject === "swap") {
    const rate = extra.replace(/^paging /, "")
    fire(
      at,
      "system",
      value ? (models.size ? "bad" : "warn") : "info",
      value ? "swap.started" : "swap.stopped",
      subject,
      value ? `Swapping to disk · ${rate}` : "Stopped swapping",
      extra,
    )
  } else if (subject === "thermal") {
    if (!value) {
      fire(at, "system", "info", "thermal.ended", subject, "Chip stopped throttling", extra)
    } else if (value !== was) {
      fire(
        at,
        "system",
        value === "hard" ? "bad" : "warn",
        `thermal.${value}`,
        subject,
        value === "hard" ? "Chip throttling hard for heat" : "Chip throttling for heat",
        extra,
      )
    }
  } else if (subject === "fans") {
    fire(
      at,
      "system",
      value ? "warn" : "info",
      value ? "fans.high" : "fans.normal",
      subject,
      value ? `Fans above 80% · ${extra.replace(/^fans \d+% · /, "")}` : "Fans back under 80%",
      extra,
    )
  } else if (subject === "power" && value && was) {
    fire(
      at,
      "system",
      "info",
      `power.${value}`,
      subject,
      value === "ac" ? "On AC power" : `On battery · ${extra.replace(/^battery /, "")}`,
      extra,
    )
  }
}

/** The finished runs, compactions and failed tools seen since the last sample. */
function records(at: number, baseline: boolean) {
  let newest = marks.run
  for (const run of finished) {
    if (run.end <= marks.run) {
      break
    }
    newest = Math.max(newest, run.end)
    if (!baseline) {
      fire(
        at,
        "models",
        "info",
        `model.finished`,
        `${run.model} ${run.end}`,
        runLine(run.model, run.who, run.start, run.end),
        `model ${run.model}${run.who ? ` · for ${run.who}` : ""} · from ${run.start} · to ${run.end}`,
      )
    }
  }
  marks.run = newest
  for (const pid of sessionMarks.keys()) {
    if (!works.has(pid)) {
      sessionMarks.delete(pid)
    }
  }
  for (const [pid, work] of works) {
    const known = sessionMarks.get(pid)
    const mark = known ?? { compaction: 0, tool: 0 }
    let compaction = mark.compaction
    let tool = mark.tool
    const failed: string[] = []
    for (const one of work.compactions) {
      if (one.at > mark.compaction) {
        compaction = Math.max(compaction, one.at)
        if (known && !baseline) {
          fire(
            at,
            "models",
            "info",
            "compaction",
            `${work.name} ${one.at}`,
            `${work.name} compacted ${tokens(one.before)} → ${tokens(one.after)}`,
            `session ${work.name} · before ${one.before} · after ${one.after}${work.model ? ` · model ${work.model}` : ""}`,
          )
        }
      }
    }
    for (const one of work.tools) {
      if (one.end > mark.tool) {
        tool = Math.max(tool, one.end)
        if (one.error && known && !baseline) {
          failed.push(one.name)
        }
      }
    }
    if (failed.length) {
      noteFailures(at, work.name, failed)
    }
    if (known) {
      known.compaction = compaction
      known.tool = tool
    } else {
      sessionMarks.set(pid, { compaction, tool })
    }
  }
}

/** Failed tools, folded into the session's last failure event when that was under 30 s ago. */
function noteFailures(at: number, name: string, failed: string[]) {
  const last = events.findLast((event) => event.type === "tool.failed" && event.subject === name)
  if (last && at - last.at < REFIRE) {
    const count = Number(last.details.match(/count (\d+)/)?.[1] ?? 1) + failed.length
    const tools = [
      ...new Set([
        ...(last.details
          .match(/tools ([^·]+)/)?.[1]
          ?.trim()
          .split(", ") ?? []),
        ...failed,
      ]),
    ]
    last.details = `session ${name} · count ${count} · tools ${tools.join(", ")}`
    last.line = `${name}: ${count} tools failed · ${tools.join(", ")}`
    feed.version++
    persist.dirty = true
    return
  }
  const tools = [...new Set(failed)]
  push({
    at,
    kind: "agents",
    severity: "warn",
    type: "tool.failed",
    subject: name,
    line:
      failed.length > 1
        ? `${name}: ${failed.length} tools failed · ${tools.join(", ")}`
        : `${name}: ${failed[0] ?? "a tool"} failed`,
    details: `session ${name} · count ${failed.length} · tools ${tools.join(", ")}`,
  })
}

/** A finished run in words, with its tokens and speed when omp's replies tell them. */
function runLine(model: string, who: string, start: number, end: number) {
  let written = 0
  let rate = 0
  for (const work of works.values()) {
    if (
      work.model &&
      work.model !== model &&
      !model.includes(work.model) &&
      !work.model.includes(model)
    ) {
      continue
    }
    for (const turn of work.turns) {
      if (turn.end >= start - 3000 && turn.end <= end + 3000) {
        written += turn.output
        rate = turnRate(turn) || rate
      }
    }
  }
  const took = compactDuration(Math.max(1, (end - start) / 1000))
  const parts = [
    written ? `${tokens(written)} tokens` : "",
    rate ? `${rate.toFixed(0)} tok/s` : "",
    took,
  ].filter(Boolean)
  return `${model} finished a run${who ? ` for ${who}` : ""} · ${parts.join(" · ")}`
}

/** Notes what changed since the last sample. Runs every second, after the samplers it reads. */
function noteEvents() {
  const at = now()
  if (!persist.loaded) {
    persist.loaded = true
    persist.savedAt = at
    feed.started = at
    loadEvents()
    process.on("exit", saveEvents)
  }
  const baseline = at - feed.started < BASELINE
  collect(at)
  records(at, baseline)
  if (baseline) {
    stable.clear()
    for (const [key, value] of current) {
      stable.set(key, value)
    }
    return
  }
  // A macpulse started under a minute ago, say a moment before a restart, has said so already.
  const said = events.findLast((event) => event.type === "macpulse.started")
  if (feed.started > 0 && said && at - said.at < 60_000) {
    feed.started = -1
  }
  if (feed.started > 0) {
    const agents = [...stable.keys()].filter((key) => key.startsWith("agent\t")).length
    feed.started = -1
    // Only the newest launch is told.
    const older = events.findIndex((event) => event.type === "macpulse.started")
    if (older >= 0) {
      events.splice(older, 1)
    }
    push({
      at,
      kind: "system",
      severity: "info",
      type: "macpulse.started",
      subject: "macpulse",
      line: `macpulse started · watching ${agents} ${agents === 1 ? "agent" : "agents"}, ${models.size} ${models.size === 1 ? "model" : "models"}`,
      details: `agents ${agents} · models ${models.size}`,
    })
  }
  for (const [key, value] of current) {
    step(at, key, value)
  }
  for (const key of stable.keys()) {
    if (!current.has(key)) {
      step(at, key, "")
    }
  }
  for (const key of labels.keys()) {
    if (!current.has(key) && !stable.has(key)) {
      pending.delete(key)
      labels.delete(key)
      extras.delete(key)
    }
  }
  for (const [name, seen] of appLast) {
    if (seen < at - 5000) {
      appFirst.delete(name)
      appLast.delete(name)
    }
  }
  if (fired.size > 256) {
    for (const [key, when] of fired) {
      if (at - when >= REFIRE) {
        fired.delete(key)
      }
    }
  }
  if (at - persist.savedAt >= SAVE_EVERY) {
    saveEvents()
  }
}

/** Holds one fact against its committed value, and commits it once a change has held. */
function step(at: number, key: string, value: string) {
  const was = stable.get(key) ?? ""
  if (value === was) {
    pending.delete(key)
    return
  }
  const waiting = pending.get(key)
  if (waiting && waiting.value === value) {
    waiting.count++
  } else {
    pending.set(key, { value, count: 1 })
  }
  if ((pending.get(key)?.count ?? 0) < HOLD) {
    return
  }
  pending.delete(key)
  if (value) {
    stable.set(key, value)
  } else {
    stable.delete(key)
  }
  describe(at, key, was, value)
  if (!value) {
    labels.delete(key)
    extras.delete(key)
  }
}

/** Forgets every event and fact, for a test that starts over. */
function resetEvents() {
  events.length = 0
  stable.clear()
  labels.clear()
  extras.clear()
  pending.clear()
  current.clear()
  fired.clear()
  sessionMarks.clear()
  appFirst.clear()
  appLast.clear()
  marks.run = 0
  feed.version++
  feed.started = 0
  persist.loaded = false
}

export {
  type EventKind,
  events,
  eventsFile,
  eventsText,
  feed,
  KINDS,
  type MacEvent,
  mergeEvents,
  noteEvents,
  resetEvents,
  restoreEvents,
  savedText,
  saveEvents,
  type Severity,
  tell,
}
