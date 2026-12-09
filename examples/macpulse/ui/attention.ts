import {
  type Color,
  type Frame,
  type Rect,
  text,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { compactDuration } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, RED } from "../core/theme.ts"
import { containers } from "../sources/docker.ts"
import { models } from "../sources/models/model.ts"
import { trouble } from "../sources/trouble.ts"
import { jobGroups, jobOfSession } from "../sources/tracing/bgjobs.ts"
import { claudeOf, claudeState, restingOf } from "../sources/tracing/claude.ts"
import { agentSessions } from "../sources/tracing/sessions.ts"

// What needs a look, wherever it is on the Mac, as one line under the Now band: containers in
// trouble, a model whose server stopped answering, a Claude Code session waiting on its person.
// The trouble banner keeps the machine's own trouble, so none of it is said twice here.

/** One thing that needs a look; red ones need it now. */
interface Issue {
  text: string
  red: boolean
}

// A session left waiting this long is worth a nudge.
const WAITING = 10 * 60_000

function since(seconds: number) {
  return compactDuration(Math.max(0, seconds))
}

/** The issues, most urgent first. */
function attention(at = now()) {
  const red: Issue[] = []
  const amber: Issue[] = []
  if (state.pressure >= 4 && !trouble.active.some((item) => item.kind === "pressure")) {
    red.push({ text: "memory pressure critical", red: true })
  }
  for (const model of models.values()) {
    if (!model.reachable && !model.locked) {
      const name = model.name.split("/").pop() ?? model.name
      red.push({ text: `${name} loaded, server not answering`, red: true })
    }
  }
  const looping = containers.looping
    .map((one) => ({ name: one.name, restarts: containers.stats.get(one.name)?.restarts ?? -1 }))
    .toSorted((a, b) => b.restarts - a.restarts)
  const worst = looping[0]
  if (worst) {
    const count = worst.restarts > 0 ? ` ×${worst.restarts}` : ""
    const issue = {
      text:
        looping.length === 1
          ? `${worst.name} restarting${count}`
          : `${looping.length} containers restarting (${worst.name}${count})`,
      red: worst.restarts >= 10,
    }
    if (issue.red) {
      red.push(issue)
    } else {
      amber.push(issue)
    }
  }
  const unhealthy = containers.running.filter((one) => !one.healthy)
  for (const one of unhealthy.slice(0, 2)) {
    const failing = containers.stats.get(one.name)?.failing ?? 0
    amber.push({ text: `${one.name} unhealthy${failing ? ` ${since(failing)}` : ""}`, red: false })
  }
  if (unhealthy.length > 2) {
    amber.push({ text: `${unhealthy.length - 2} more unhealthy`, red: false })
  }
  if (containers.exited) {
    amber.push({
      text: `${containers.exited} container${containers.exited === 1 ? "" : "s"} exited with an error`,
      red: false,
    })
  }
  // A background agent that asked for input says so itself; its session isn't counted again below.
  const blocked = jobGroups(at).needs
  const longest = blocked[0]
  if (longest) {
    const name = longest.name.length > 28 ? `${longest.name.slice(0, 27)}…` : longest.name
    const wait = since((at - (longest.endedAt || longest.updatedAt)) / 1000)
    amber.push({
      text:
        blocked.length === 1
          ? `Claude agent ${name || longest.id} needs input ${wait}`
          : `${blocked.length} Claude agents need input (${name || longest.id} ${wait})`,
      red: false,
    })
  }
  // The session left waiting most recently is the one its person most likely means to come back to.
  // Only a session blocked on you waits on you; one at rest otherwise (finished, or waiting on
  // someone else) is counted as idle beside it, and alone it is no warning.
  const waiting: { project: string; ms: number }[] = []
  let idle = 0
  for (const group of agentSessions.get("claude")?.groups ?? []) {
    for (const session of claudeOf(group.pids ?? [], at)) {
      if (jobOfSession(session)) {
        continue
      }
      const current = claudeState(session, at)
      if (current.state === "waiting" && current.since && at - current.since >= WAITING) {
        waiting.push({ project: group.project, ms: at - current.since })
      } else if (restingOf(session, at)) {
        idle++
      }
    }
  }
  const nearest = waiting.toSorted((a, b) => a.ms - b.ms)[0]
  if (nearest) {
    const where = nearest.project.split(" · ").pop() ?? nearest.project
    const rest = idle ? ` · ${idle} idle` : ""
    amber.push({
      text:
        waiting.length === 1
          ? `claude/${where} waiting on you ${since(nearest.ms / 1000)}${rest}`
          : `${waiting.length} claude sessions waiting on you (${where} ${since(nearest.ms / 1000)})${rest}`,
      red: false,
    })
  }
  return [...red, ...amber]
}

/** How many rows drawAttention wants: one when there is something to say, else none. */
function attentionRows(at = now()) {
  return attention(at).length ? 1 : 0
}

/**
 * Draws the issues on the rect's first row, "⚠ web unhealthy 20m · 2 containers restarting
 * (worker ×14)", red when any is urgent. An issue that doesn't fit whole is left out, and the
 * line says how many were.
 */
function drawAttention(frame: Frame, rect: Rect, at = now()) {
  const issues = attention(at)
  if (!issues.length || rect.rows < 1 || rect.columns < 4) {
    return 0
  }
  const end = rect.x + rect.columns
  const first: Color = issues[0]?.red ? RED : AMBER
  let x = text(frame, rect.x, rect.y, "⚠ ", { fg: first, bold: true }, rect)
  let left = 0
  let drawn = 0
  for (const [index, issue] of issues.entries()) {
    const gap = drawn ? " · " : ""
    // Room is kept for the count of what's left out, unless this is the last one.
    const rest = issues.length - index - 1
    const reserve = rest ? ` +${rest + left}`.length : 0
    if (x + gap.length + widthOf(issue.text) + reserve > end) {
      left++
      continue
    }
    x = text(frame, x, rect.y, gap, { fg: FAINT }, rect)
    x = text(frame, x, rect.y, issue.text, { fg: issue.red ? RED : AMBER, bold: issue.red }, rect)
    drawn++
  }
  if (left && x + ` +${left}`.length <= end) {
    text(frame, x, rect.y, ` +${left}`, { fg: FAINT }, rect)
  }
  return 1
}

export { attention, attentionRows, drawAttention, type Issue }
