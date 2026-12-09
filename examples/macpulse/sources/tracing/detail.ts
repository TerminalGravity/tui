import { now } from "../../core/clock.ts"
import { median, short } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import type { Stretch } from "./transcript.ts"
import { type AgentWork, triggerOf, turnRate } from "./turns.ts"

// What else an omp session's records say about it over a window, for the time page's sidebar:
// its speed and how context slows it, its context and tokens, how quickly the person answered,
// its tools' failures and longest runs, how its replies ended, its side calls and its settings.
// Numbers, names and times only. Each section is given only when there's something to say.

/** One row of a section: a label on the left, a value on the right, in a tone of meaning. */
interface DetailRow {
  left: string
  right: string
  /** "text", "muted", "green", "blue", "teal", "violet", "red" or "amber". */
  tone: string
  /** For a sparkline row, its values; a gauge row has one share, 0 to 1. */
  values: number[]
  /** "row", "spark" or "gauge". */
  shape: string
}

/** A section of the sidebar: its heading and rows. */
interface DetailSection {
  title: string
  rows: DetailRow[]
}

function row(left: string, right: string, tone = "text") {
  const one: DetailRow = { left, right, tone, values: [], shape: "row" }
  return one
}

/** Took, short: "1.2s", "48s", "6m", "1h 4m". */
function brief(ms: number) {
  const seconds = ms / 1000
  if (seconds < 10) {
    return `${seconds.toFixed(1)}s`
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)}m`
  }
  return `${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`
}

/** omp's own measure of each model's speed across its sessions, from its database. */
const baseline = {
  at: 0,
  busy: false,
  /** By the model's name, lowercase, without its provider: tokens a second and ms to first token. */
  rates: new Map<string, { rate: number; ttft: number }>(),
}

const BASELINE_MS = 5 * 60_000
const PERF_SQL = "select model_key,output_tokens,gen_ms,ttft_samples,ttft_ms from model_perf"

/** Reads omp's per-model speeds from `sqlite3` output: key|output|gen ms|ttft samples|ttft ms. */
function readBaseline(out: string) {
  const sums = new Map<string, number[]>()
  for (const line of out.split("\n")) {
    const parts = line.split("|")
    const key = (parts[0] ?? "").split("/").pop()?.toLowerCase() ?? ""
    if (!key || parts.length < 5) {
      continue
    }
    const sum = sums.get(key) ?? [0, 0, 0, 0]
    for (let at = 0; at < 4; at++) {
      sum[at] = (sum[at] ?? 0) + (Number(parts[at + 1]) || 0)
    }
    sums.set(key, sum)
  }
  baseline.rates.clear()
  for (const [key, [output = 0, gen = 0, samples = 0, ttft = 0]] of sums) {
    if (output > 0 && gen > 0) {
      baseline.rates.set(key, {
        rate: output / (gen / 1000),
        ttft: samples > 0 ? ttft / samples : 0,
      })
    }
  }
}

/** Asks omp's database again, lazily, at most every five minutes. */
function refreshBaseline() {
  const at = now()
  if (baseline.busy || (baseline.at && at - baseline.at < BASELINE_MS)) {
    return
  }
  baseline.busy = true
  baseline.at = at
  const db = `${mac.home}/.omp/agent/agent.db`
  void run("sqlite3", ["-readonly", db, PERF_SQL]).then((out) => {
    readBaseline(out)
    baseline.busy = false
  })
}

function within<T extends { end: number }>(list: T[], from: number, to: number) {
  return list.filter((one) => one.end >= from && one.end <= to)
}

/** SPEED: each reply's writing speed as a sparkline, its median, the first token, and omp's usual. */
function speedOf(work: AgentWork, from: number, to: number) {
  const turns = within(work.turns, from, to)
  const rates = turns.map(turnRate).filter((rate) => rate > 0)
  const firsts = turns.map((turn) => turn.ttft).filter((ttft) => ttft > 0)
  const rows: DetailRow[] = []
  if (rates.length) {
    rows.push({ ...row("", ""), shape: "spark", values: rates, tone: "green" })
    rows.push(row("median", `${Math.round(median(rates))} tok/s`, "green"))
  }
  if (firsts.length) {
    rows.push(
      row(
        "first token",
        `${brief(median(firsts))} median, ${brief(Math.max(...firsts))} worst`,
        "blue",
      ),
    )
  }
  const usual = baseline.rates.get(work.model.split("/").pop()?.toLowerCase() ?? "")
  if (usual && rows.length) {
    const name = work.model.split(/[-/]/)[0] || work.model
    rows.push(row(`usual for ${name}`, `${Math.round(usual.rate)} tok/s`, "muted"))
  }
  return rows
}

/** SPEED VS CONTEXT: the median speed under 40K, at 40–70K and over 70K, first to last. */
function contextSpeedOf(work: AgentWork, from: number, to: number) {
  const buckets: number[][] = [[], [], []]
  const names = ["under 40K", "at 40–70K", "over 70K"]
  let count = 0
  for (const turn of within(work.turns, from, to)) {
    const rate = turnRate(turn)
    if (rate <= 0 || turn.context <= 0) {
      continue
    }
    const at = turn.context < 40_000 ? 0 : turn.context <= 70_000 ? 1 : 2
    buckets[at]?.push(rate)
    count++
  }
  const filled = buckets
    .map((rates, index) => ({ rates, index }))
    .filter((one) => one.rates.length > 0)
  const first = filled[0]
  const last = filled[filled.length - 1]
  if (count < 6 || filled.length < 2 || !first || !last) {
    return []
  }
  const text = `${Math.round(median(first.rates))} tok/s ${names[first.index]} → ${Math.round(median(last.rates))} ${names[last.index]}`
  return [row(text, "", median(last.rates) < median(first.rates) * 0.85 ? "amber" : "text")]
}

/** CONTEXT: now against where it compacts, what every prompt carries, and how often it compacts. */
function contextOf(work: AgentWork) {
  const rows: DetailRow[] = []
  const last = work.turns[work.turns.length - 1]
  const trigger = triggerOf(work)
  if (last && last.context > 0) {
    const right = trigger ? `${short(last.context)} of ~${short(trigger)}` : short(last.context)
    rows.push({
      ...row("now", right, "violet"),
      shape: trigger ? "gauge" : "row",
      values: trigger ? [Math.min(1, last.context / trigger)] : [],
    })
  }
  const fixed = [...work.turns].toReversed().find((turn) => turn.overhead > 0)
  if (fixed) {
    const schemas = fixed.schemas > 0 ? ` (${short(fixed.schemas)} tool schemas)` : ""
    rows.push(row("fixed every prompt", `${short(fixed.overhead)}${schemas}`, "muted"))
  }
  if (work.compactions.length >= 2) {
    const gaps: number[] = []
    for (let at = 1; at < work.compactions.length; at++) {
      gaps.push((work.compactions[at]?.at ?? 0) - (work.compactions[at - 1]?.at ?? 0))
    }
    rows.push(row("compacts every", `~${brief(median(gaps))}`, "violet"))
  }
  return rows
}

/** TOKENS: the prompts read and how much came from the cache, written, and the thinking share. */
function tokensOf(work: AgentWork, from: number, to: number) {
  let input = 0
  let cached = 0
  let output = 0
  let reasoning = 0
  for (const turn of within(work.turns, from, to)) {
    input += turn.input + turn.cached
    cached += turn.cached
    output += turn.output
    reasoning += turn.reasoning
  }
  if (!input && !output) {
    return []
  }
  const rows = [
    row("in", `${short(input)} · ${Math.round((cached / Math.max(1, input)) * 100)}% cached`),
  ]
  const thinking = reasoning
    ? ` · ${Math.round((reasoning / Math.max(1, output)) * 100)}% thinking`
    : ""
  rows.push(row("out", `${short(output)}${thinking}`, "green"))
  return rows
}

/** YOU: how often the person answered a reply that waited on them, how quickly, and the longest. */
function youOf(waits: Stretch[], asks: number[]) {
  // A wait of a moment is the person stopping a reply and typing on, not answering one.
  const answered = waits
    .filter(
      (wait) => wait.to - wait.from >= 3000 && asks.some((ask) => Math.abs(ask - wait.to) <= 1000),
    )
    .map((wait) => wait.to - wait.from)
  if (!answered.length) {
    return []
  }
  return [
    row(`you answered ${answered.length} time${answered.length === 1 ? "" : "s"}`, ""),
    row("usually within", brief(median(answered)), "muted"),
    row("longest", brief(Math.max(...answered)), "muted"),
  ]
}

/** TOOLS: each tool's failures, the three longest runs, and how many ran beside another. */
function toolsOf(work: AgentWork, from: number, to: number, clock: (ms: number) => string) {
  const runs = work.tools.filter((tool) => tool.start >= from && tool.start <= to)
  if (!runs.length) {
    return []
  }
  const rows: DetailRow[] = []
  const byName = new Map<string, { runs: number; failed: number }>()
  for (const tool of runs) {
    const entry = byName.get(tool.name) ?? { runs: 0, failed: 0 }
    entry.runs++
    entry.failed += tool.error ? 1 : 0
    byName.set(tool.name, entry)
  }
  for (const [name, entry] of [...byName].toSorted((a, b) => b[1].failed - a[1].failed)) {
    if (entry.failed) {
      rows.push(row(`${name} ${entry.failed} of ${entry.runs} failed`, "", "red"))
    }
  }
  const done = runs.filter((tool) => tool.end > 0)
  for (const tool of done.toSorted((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 3)) {
    rows.push(row(`${tool.name} at ${clock(tool.start)}`, brief(tool.end - tool.start), "teal"))
  }
  let reach = 0
  let parallel = 0
  for (const tool of runs.toSorted((a, b) => a.start - b.start)) {
    if (tool.start < reach) {
      parallel++
    }
    reach = Math.max(reach, tool.end)
  }
  if (parallel) {
    rows.push(row(`${parallel} ran in parallel`, "", "muted"))
  }
  return rows
}

/** ENDINGS: how the replies ended: on to a tool, finished, stopped by the person, or failed. */
function endingsOf(work: AgentWork, from: number, to: number) {
  const counts = new Map<string, number>()
  for (const turn of within(work.turns, from, to)) {
    counts.set(turn.stop, (counts.get(turn.stop) ?? 0) + 1)
  }
  const words: [string, string, string][] = [
    ["toolUse", "went on to a tool", "teal"],
    ["stop", "finished", "text"],
    ["aborted", "you stopped", "amber"],
    ["error", "failed", "red"],
    ["length", "ran out of room", "amber"],
  ]
  const rows: DetailRow[] = []
  for (const [stop, words2, tone] of words) {
    const count = counts.get(stop) ?? 0
    if (count) {
      rows.push(row(words2, String(count), tone))
    }
  }
  return rows
}

/** SIDE CALLS: the model's calls beside the conversation, like naming it. */
function sideOf(work: AgentWork, from: number, to: number) {
  const calls = work.side.filter((call) => call.at >= from && call.at <= to)
  if (!calls.length) {
    return []
  }
  const purposes = [...new Set(calls.map((call) => call.purpose))].slice(0, 3).join(", ")
  const tokens = calls.reduce((sum, call) => sum + call.input + call.output, 0)
  const ms = calls.reduce((sum, call) => sum + call.ms, 0)
  return [
    row(
      `${calls.length} background call${calls.length === 1 ? "" : "s"}`,
      `(${purposes})`,
      "muted",
    ),
    row(`${short(tokens)} tokens`, brief(ms), "muted"),
  ]
}

/** SESSION: its effort, model switches, new titles, omp's version, and when it began. */
function sessionOf(work: AgentWork, clock: (ms: number) => string) {
  const rows: DetailRow[] = []
  if (work.effort) {
    rows.push(row("effort", work.effort))
  }
  if (work.models.length > 1) {
    rows.push(row("model switches", String(work.models.length - 1), "amber"))
  }
  if (work.retitles) {
    rows.push(row("retitled", `${work.retitles}×`, "muted"))
  }
  if (work.version) {
    rows.push(row("omp", work.version, "muted"))
  }
  if (work.started) {
    rows.push(row("started", clock(work.started), "muted"))
  }
  return rows
}

/** Every section with something to say about `work` over the window, in the sidebar's order. */
function detailsOf(
  work: AgentWork,
  from: number,
  to: number,
  waits: Stretch[],
  clock: (ms: number) => string,
) {
  refreshBaseline()
  const sections: DetailSection[] = [
    { title: "SPEED", rows: speedOf(work, from, to) },
    { title: "SPEED VS CONTEXT", rows: contextSpeedOf(work, from, to) },
    { title: "CONTEXT", rows: contextOf(work) },
    { title: "TOKENS", rows: tokensOf(work, from, to) },
    { title: "YOU", rows: youOf(waits, work.asks) },
    { title: "TOOLS", rows: toolsOf(work, from, to, clock) },
    { title: "ENDINGS", rows: endingsOf(work, from, to) },
    { title: "SIDE CALLS", rows: sideOf(work, from, to) },
    { title: "SESSION", rows: sessionOf(work, clock) },
  ]
  return sections.filter((section) => section.rows.length > 0)
}

export {
  baseline,
  contextOf,
  contextSpeedOf,
  type DetailRow,
  type DetailSection,
  detailsOf,
  endingsOf,
  readBaseline,
  refreshBaseline,
  sessionOf,
  sideOf,
  speedOf,
  tokensOf,
  toolsOf,
  youOf,
}
