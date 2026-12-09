import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { compactDuration, pad, short, tokens } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { NO_RECT, SPANS, spanMs, ui } from "../core/ui.ts"
import { type LocalModel, models, pick } from "../sources/models/model.ts"
import { omlx } from "../sources/models/omlx.ts"
import { gpuOf, statusOf } from "../sources/models/status.ts"
import { activity } from "../sources/tracing/activity.ts"
import { tagColor, tagOf } from "./tags.ts"
import {
  type After,
  afterOf,
  type AgentWork,
  beginOf,
  type Compaction,
  sinceLast,
  triggerOf,
  type Turn,
  turnRate,
  workOf,
  works,
  worksOf,
} from "../sources/tracing/turns.ts"

// The work a model is doing for an agent. The Now band, under the header, tells it as a story:
// who asks, which model answers, how full the conversation is against where it gets compacted,
// and what the server is doing. The models panel draws the session as a trace: the context over
// two rows, then a lane per session of reading the prompt, writing, the tools the agent ran, and
// the rest, waiting on the agent or on the person. The trace zooms, and a reply can be picked with
// the arrows or the mouse.

/** How long a story stays up after the last reply. */
const STORY_SECONDS = 15 * 60

const BLOCKS = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]

/** The lanes' name column, when there's more than one session. */
const LANE_NAME = 16

function isLive(model: LocalModel) {
  const [status] = statusOf(model)
  return status === "generating" || status === "reading prompt" || status === "busy"
}

/** When the reply being written now began, 0 when none is. */
function liveSince(model: LocalModel) {
  if (!isLive(model)) {
    return 0
  }
  for (const run of activity()) {
    if (run.live && run.model === model.name) {
      return run.start
    }
  }
  return now()
}

/** How long a busy model can go without a sign of progress before it's called stalled. */
const STALL_MS = 45_000
/** Under this share of the GPU, a model's processes aren't computing anything. */
const QUIET_GPU = 0.05

/** A request a model is working on now: since when, for how long, and whether it looks stuck. */
interface Live {
  since: number
  ms: number
  stalled: boolean
  reading: boolean
}

/**
 * The request a model is working on for a session now, or undefined when it's idle.
 *
 * oMLX tells a request's tokens only once it has finished, so while one runs nothing says how far
 * it has got. What can be seen is that a request is open (oMLX's active requests, the engine's own
 * status), when it began (the session's last reply, tool result or message, unless macpulse saw
 * the model go busy a minute or more after those), and the GPU share of the model's processes.
 * Open past 45 s, or twice the session's longest recent reply if that's longer, with the GPU under
 * 5%, it's silent, and called "stalled?": a question, since a stall can't be told for certain.
 */
function liveOf(model: LocalModel, work: AgentWork | undefined) {
  if (!isLive(model)) {
    return undefined
  }
  const seen = liveSince(model)
  let latest = 0
  let longest = 0
  for (const turn of work?.turns ?? []) {
    latest = Math.max(latest, turn.end)
    longest = Math.max(longest, turn.ms)
  }
  for (const run of work?.tools ?? []) {
    latest = Math.max(latest, run.end)
  }
  for (const at of work?.asks ?? []) {
    latest = Math.max(latest, at)
  }
  const since = latest > seen || (latest && seen - latest < 60_000) ? latest : seen
  const ms = Math.max(0, now() - since)
  const live: Live = {
    since,
    ms,
    stalled: gpuOf(model) < QUIET_GPU && ms >= Math.max(STALL_MS, 2 * longest),
    reading: statusOf(model)[0] === "reading prompt",
  }
  return live
}

/** A tool the session started after its last reply that hasn't come back yet. */
function runningTool(work: AgentWork) {
  const last = work.turns[work.turns.length - 1]
  for (let at = work.tools.length - 1; at >= 0; at--) {
    const run = work.tools[at]
    if (run && !run.end && (!last || run.start >= last.end - 1000)) {
      return run
    }
  }
  return undefined
}

/** "<0.1s", "0.3s", "14s", "61s", "2m 05s": a short time, as the table and the trace give it. */
function took(ms: number) {
  const seconds = Math.max(0, ms / 1000)
  if (seconds < 0.1) {
    return "<0.1s"
  }
  if (seconds < 1) {
    return `${seconds.toFixed(1)}s`
  }
  if (seconds < 120) {
    return `${Math.round(seconds)}s`
  }
  return seconds < 3600
    ? `${Math.floor(seconds / 60)}m ${pad(Math.floor(seconds % 60))}s`
    : compactDuration(seconds)
}

/** The tools after a reply by name, "bash", "read ×2", in the order they first ran. */
function toolNames(after: After) {
  const names: string[] = []
  const counts: number[] = []
  for (const run of after.tools) {
    const at = names.indexOf(run.name)
    if (at >= 0) {
      counts[at] = (counts[at] ?? 1) + 1
    } else {
      names.push(run.name)
      counts.push(1)
    }
  }
  return names.map((name, at) => ((counts[at] ?? 1) > 1 ? `${name} ×${counts[at]}` : name))
}

/** What came after a reply, in a table cell: "bash 14s", "read ×2 0.3s", "todo +3 1s", "done". */
function thenOf(turn: Turn, after: After) {
  let then: { text: string; color: Color } = { text: "stopped", color: RED }
  if (!turn.ms) {
    return then
  }
  if (after.tools.length) {
    // One tool by name, "read ×2" for one run more than once, else the first and how many more.
    const names = toolNames(after)
    const first = after.tools[0]?.name ?? ""
    then = {
      text: `${names.length > 1 ? `${first} +${after.tools.length - 1}` : (names[0] ?? "")} ${took(after.toolMs)}${after.error ? " ✗" : ""}`,
      color: after.error ? RED : TEAL,
    }
    return then
  }
  then =
    turn.stop === "toolUse"
      ? { text: "tool", color: TEAL }
      : turn.stop === "stop"
        ? { text: "done", color: MUTED }
        : turn.stop === "aborted"
          ? { text: "stopped", color: AMBER }
          : { text: turn.stop, color: MUTED }
  return then
}

/** The latest reply that got as far as reading its prompt; a stopped one counts nothing. */
function lastMeasured(work: AgentWork) {
  for (let at = work.turns.length - 1; at >= 0; at--) {
    const turn = work.turns[at]
    if (turn && turn.context > 0) {
      return turn
    }
  }
  return undefined
}

/** The context after the latest reply or compaction, whichever came last. */
function contextNow(work: AgentWork) {
  const turn = lastMeasured(work)
  const squeeze = work.compactions[work.compactions.length - 1]
  if (squeeze && (!turn || squeeze.at > turn.end)) {
    return squeeze.after
  }
  return turn?.context ?? 0
}

/** The agent session and model worth telling about: generating now, else the latest reply. */
function storyOf() {
  let best: { model: LocalModel; work: AgentWork; live: boolean; since: number } | undefined
  for (const model of models.values()) {
    const work = workOf(model)
    if (!work) {
      continue
    }
    const live = isLive(model)
    const since = sinceLast(work)
    if (!live && since > STORY_SECONDS) {
      continue
    }
    if (!best || (live && !best.live) || (live === best.live && since < best.since)) {
      best = { model, work, live, since }
    }
  }
  return best
}

/** The colour a context this full calls for: violet, amber from 75%, red from 90%. */
function gaugeColor(ratio: number) {
  return ratio >= 0.9 ? RED : ratio >= 0.75 ? AMBER : VIOLET
}

/** The context chart's fill under its edge: the gauge's colours, about 30% toward the background. */
const VIOLET_FILL = "#34284d"
const AMBER_FILL = "#4d350b"
const RED_FILL = "#4d1d1f"

/**
 * The live green at sixteen brightnesses, dim to full, so a pulse allocates nothing. A style
 * takes a colour as "#rrggbb": a number there is a palette index.
 */
const PULSE: Color[] = []
for (let step = 0; step < 16; step++) {
  const level = 0.55 + 0.45 * (step / 15)
  const channel = (value: number) =>
    Math.round(value * level)
      .toString(16)
      .padStart(2, "0")
  PULSE.push(`#${channel(0x62)}${channel(0xc0)}${channel(0x73)}`)
}

/** Something happening now, in green that breathes. */
function livePulse(frame: Frame) {
  return PULSE[Math.round((0.5 + 0.5 * Math.sin(frame.time / 180)) * 15)] ?? GREEN
}

/** Writes parts one after another, " · " between them, and stops at the edge without cutting one. */
function drawParts(
  frame: Frame,
  rect: Rect,
  x: number,
  y: number,
  parts: { text: string; color: Color }[],
) {
  const right = rect.x + rect.columns
  for (const part of parts) {
    const gap = x > rect.x + 4 ? 3 : 0
    if (x + gap + part.text.length > right) {
      break
    }
    if (gap) {
      x = text(frame, x, y, " · ", { fg: FAINT }, rect)
    }
    x = text(frame, x, y, part.text, { fg: part.color }, rect)
  }
  return x
}

/** What an agent last had a model do, for when nothing is being done now. */
function lastWork() {
  let latest: { turn: Turn; work: AgentWork } | undefined
  for (const work of works.values()) {
    const turn = lastMeasured(work)
    if (turn && (!latest || turn.end > latest.turn.end)) {
      latest = { turn, work }
    }
  }
  if (!latest) {
    return "when an agent asks a local model for something, its story is told here"
  }
  const rate = turnRate(latest.turn)
  return `last reply ${compactDuration(Math.max(1, (now() - latest.turn.end) / 1000))} ago · ${latest.work.name} · ${latest.work.model}${rate ? ` · ${rate.toFixed(0)} tok/s` : ""}`
}

/** The band under the header: the story of the work being done, or the last of it. */
function drawNow(frame: Frame, rect: Rect) {
  const story = storyOf()
  for (let row = 0; row < rect.rows; row++) {
    text(frame, rect.x, rect.y + row, "▌", { fg: story?.live ? GREEN : FAINT }, rect)
  }
  if (!story) {
    const loaded = [...models.values()].map((model) => model.name)
    const x = text(frame, rect.x + 2, rect.y, "◦ nothing generating", { fg: MUTED }, rect)
    text(
      frame,
      x,
      rect.y,
      truncate(
        loaded.length
          ? ` · ${loaded.length} model${loaded.length > 1 ? "s" : ""} loaded: ${loaded.join(", ")}`
          : " · no models loaded",
        rect.x + rect.columns - x,
      ),
      { fg: FAINT },
      rect,
    )
    if (rect.rows >= 2) {
      text(
        frame,
        rect.x + 4,
        rect.y + 1,
        truncate(lastWork(), rect.columns - 4),
        { fg: FAINT },
        rect,
      )
    }
    return
  }
  const { model, work, live } = story
  const y = rect.y
  let x = text(
    frame,
    rect.x + 2,
    y,
    live ? "▶ " : "◦ ",
    { fg: live ? livePulse(frame) : FAINT, bold: true },
    rect,
  )

  const last = work.turns[work.turns.length - 1]
  const since = story.since
  const request = live ? liveOf(model, work) : undefined
  const running = runningTool(work)
  const lastTool = work.tools[work.tools.length - 1]
  const toolDone =
    last?.stop === "toolUse" && lastTool && lastTool.end && lastTool.start >= last.end - 1000
  const phase = request?.stalled
    ? `stalled? silent ${took(request.ms)}`
    : request
      ? `generating · ${compactDuration(Math.max(1, request.ms / 1000))}`
      : running
        ? `running ${running.name} · ${compactDuration(Math.max(1, (now() - running.start) / 1000))}`
        : toolDone
          ? `${lastTool.name} done ${compactDuration(Math.max(1, (now() - lastTool.end) / 1000))} ago`
          : last?.stop === "toolUse"
            ? `running a tool · ${compactDuration(since)}`
            : last?.stop === "aborted"
              ? `stopped ${compactDuration(since)} ago`
              : `replied ${compactDuration(since)} ago`
  const phaseColor = request?.stalled
    ? AMBER
    : request
      ? GREEN
      : running || last?.stop === "toolUse"
        ? TEAL
        : last?.stop === "aborted"
          ? AMBER
          : MUTED
  const right = rect.x + rect.columns - phase.length - 1
  const room = right - 2
  const via = model.owner === model.engine ? model.engine : `${model.engine} via ${model.owner}`
  x = text(
    frame,
    x,
    y,
    truncate(work.name, Math.max(8, right - x - 40)),
    { fg: TEXT, bold: true },
    rect,
  )
  x = text(frame, x, y, "  →  ", { fg: MUTED }, rect)
  x = text(
    frame,
    x,
    y,
    truncate(model.name, Math.max(4, room - x - via.length - 4)),
    { fg: PINK },
    rect,
  )
  if (x + via.length + 3 <= room) {
    text(frame, x, y, ` · ${via}`, { fg: FAINT }, rect)
  }
  text(frame, right, y, phase, { fg: phaseColor, bold: live }, rect)
  if (rect.rows < 2) {
    return
  }

  // How full the conversation is against where the agent compacts it, what of every prompt is
  // fixed, how often it was squeezed, how fast the last reply went.
  x = rect.x + 4
  const context = contextNow(work)
  const trigger = triggerOf(work)
  const limit = trigger || model.ctx
  const parts: { text: string; color: Color }[] = []
  if (limit && context) {
    const ratio = Math.min(1, context / limit)
    const color = gaugeColor(ratio)
    x = text(frame, x, y + 1, "ctx ", { fg: MUTED }, rect)
    const filled = Math.round(ratio * 10)
    for (let cell = 0; cell < 10; cell++) {
      x = text(
        frame,
        x,
        y + 1,
        cell < filled ? "▰" : "▱",
        { fg: cell < filled ? color : FAINT },
        rect,
      )
    }
    const head = trigger
      ? ` ${short(context)} of ~${short(trigger)} before compaction`
      : ` ${short(context)} of ${tokens(model.ctx)} window`
    x = text(frame, x, y + 1, truncate(head, rect.x + rect.columns - x), { fg: color }, rect)
    const overhead = lastMeasured(work)?.overhead ?? 0
    if (overhead) {
      parts.push({ text: `${short(overhead)} fixed (system+tools)`, color: MUTED })
    }
    if (trigger && model.ctx) {
      parts.push({ text: `model allows ${tokens(model.ctx)}`, color: FAINT })
    }
  }
  const squeeze = work.compactions[work.compactions.length - 1]
  if (work.compacted) {
    const age = work.started ? ` in ${compactDuration((now() - work.started) / 1000)}` : ""
    parts.push({
      text: `✂ compacted ${work.compacted}×${age}${squeeze ? `, last ${short(squeeze.before)} → ${short(squeeze.after)}` : ""}`,
      color: work.compacted >= 3 ? VIOLET : MUTED,
    })
  }
  const measured = lastMeasured(work)
  const rate = measured ? turnRate(measured) : 0
  if (measured && rate) {
    parts.push({
      text: `last reply ${rate.toFixed(0)} tok/s, first token ${(measured.ttft / 1000).toFixed(1)}s`,
      color: TEXT,
    })
  }
  // What the server and the machine are doing: on a line of their own when there's room.
  const server: { text: string; color: Color }[] = []
  if (model.owner === "oMLX" && omlx.pid) {
    server.push({
      text: `oMLX ${omlx.active} active · ${omlx.waiting} waiting`,
      color: omlx.waiting ? AMBER : MUTED,
    })
    if (omlx.cache) {
      server.push({ text: `cache hit ${omlx.cache.toFixed(0)}%`, color: MUTED })
    }
    if (omlx.prefill || omlx.generation) {
      server.push({
        text: `reads ${short(omlx.prefill)}/s, writes ${omlx.generation.toFixed(0)}/s on average`,
        color: MUTED,
      })
    }
  }
  const gpu = gpuOf(model)
  if (gpu > 0.05) {
    server.push({ text: `GPU ${(gpu * 100).toFixed(0)}%`, color: MUTED })
  }
  const fan = state.fans.reduce((most, one) => Math.max(most, one.max ? one.rpm / one.max : 0), 0)
  if (fan > 0.4) {
    server.push({ text: `fans ${(fan * 100).toFixed(0)}%`, color: fan > 0.75 ? AMBER : MUTED })
  }
  if (rect.rows >= 3) {
    drawParts(frame, rect, x, y + 1, parts)
    drawParts(frame, rect, rect.x + 4, y + 2, server)
  } else {
    drawParts(frame, rect, x, y + 1, [...parts, ...server])
  }
}

/** "10m", "1h", "3h". */
function spanLabel(minutes: number) {
  return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`
}

/** "11:32", or with seconds "11:32:08". */
function clock(time: number, seconds = false) {
  const at = localTime(time)
  return `${pad(at.hours)}:${pad(at.minutes)}${seconds ? `:${pad(at.seconds)}` : ""}`
}

/** "1st", "2nd", "3rd", "11th". */
function ordinal(count: number) {
  const tens = count % 100
  const ones = count % 10
  const suffix =
    tens >= 11 && tens <= 13
      ? "th"
      : ones === 1
        ? "st"
        : ones === 2
          ? "nd"
          : ones === 3
            ? "rd"
            : "th"
  return `${count}${suffix}`
}

/** The column a moment falls in, on a timeline of `columns` cells from `start` over `span`. */
function columnOf(time: number, start: number, span: number, columns: number) {
  return Math.floor(((time - start) / span) * columns)
}

/** A row of the replies table: a reply or a compaction, and the session it was in. */
interface Moment {
  at: number
  work: AgentWork
  turn: Turn | undefined
  squeeze: Compaction | undefined
}

/** Every reply and compaction of the sessions working a model, newest first. */
function momentsOf(model: LocalModel) {
  const list: Moment[] = []
  for (const work of worksOf(model)) {
    for (const turn of work.turns) {
      list.push({ at: turn.end, work, turn, squeeze: undefined })
    }
    for (const one of work.compactions) {
      list.push({ at: one.at, work, turn: undefined, squeeze: one })
    }
  }
  list.sort((a, b) => b.at - a.at)
  return list
}

/** The model the models panel has chosen, whose replies the timeline shows. */
function chosenModel() {
  return models.get(pick.id) ?? [...models.values()][0]
}

/** Whether the chosen model has an agent's replies to show, so the timeline can take the focus. */
function hasReplies() {
  const model = chosenModel()
  return model ? worksOf(model).length > 0 : false
}

/**
 * The selected moment, or undefined. New replies push it down the list, so it's followed by
 * when it happened rather than where it was.
 */
function selectedOf(list: Moment[]) {
  if (ui.timeline.cursor < 0 || !list.length) {
    return undefined
  }
  if (list[ui.timeline.cursor]?.at !== ui.timeline.at) {
    const found = list.findIndex((one) => one.at === ui.timeline.at)
    if (found >= 0) {
      ui.timeline.cursor = found
    }
  }
  ui.timeline.cursor = Math.min(ui.timeline.cursor, list.length - 1)
  const one = list[ui.timeline.cursor]
  ui.timeline.at = one?.at ?? 0
  return one
}

/** The selected moment, while the timeline has the focus: elsewhere, nothing is. */
function shownOf(list: Moment[]) {
  return ui.focus === "timeline" ? selectedOf(list) : undefined
}

function select(list: Moment[], index: number) {
  const at = Math.max(0, Math.min(list.length - 1, index))
  const one = list[at]
  if (one) {
    ui.timeline.cursor = at
    ui.timeline.at = one.at
  }
}

function letGo() {
  ui.timeline.cursor = -1
  ui.timeline.at = 0
  ui.timeline.open = false
  ui.timeline.scroll = 0
}

/**
 * Where the timeline ends: now, or when the selected moment is further back than the span, a
 * little after it, so it's in view.
 */
function windowEnd(selected: Moment | undefined, span: number, time: number) {
  if (!selected) {
    return time
  }
  const begin = selected.at - (selected.turn?.ms ?? 0)
  return begin >= time - span ? time : Math.min(time, selected.at + span * 0.2)
}

/** One reply in a line: when, from whom, how long to the first token, how fast, how full. */
function readout(turn: Turn, work: AgentWork) {
  const when = clock(turn.end, true)
  if (!turn.ms) {
    return `${when}  ${work.name} · stopped before it replied`
  }
  const rate = turnRate(turn)
  return [
    `${when}  ${work.name}`,
    `took ${(turn.ms / 1000).toFixed(1)}s`,
    `first token ${(turn.ttft / 1000).toFixed(1)}s`,
    `${short(turn.output)} out${rate ? ` at ${rate.toFixed(0)} tok/s` : ""}`,
    `ctx ${short(turn.context)}`,
    turn.stop === "stop" ? "done" : `then ${thenOf(turn, afterOf(work, turn)).text}`,
  ].join(" · ")
}

/** The reply under a timeline moment, or the nearest within a cell and a half. */
function turnAt(work: AgentWork, time: number, cell: number) {
  let best: Turn | undefined
  let gap = cell * 1.5
  for (const turn of work.turns) {
    const begin = turn.end - turn.ms
    const off = time < begin ? begin - time : time > turn.end ? time - turn.end : 0
    if (off <= gap) {
      best = turn
      gap = off
    }
  }
  return best
}

/** The span's replies in a line: how many, the median first token, the speed, tool and waiting time. */
function summary(work: AgentWork, start: number, minutes: number) {
  const recent = work.turns.filter((turn) => turn.end >= start && turn.ms > 0)
  if (!recent.length) {
    return `no replies in the last ${spanLabel(minutes)} · + - zoom out`
  }
  const waits = recent.map((turn) => turn.ttft).toSorted((a, b) => a - b)
  const median = waits[Math.floor(waits.length / 2)] ?? 0
  const rates = recent.map(turnRate).filter((rate) => rate > 0)
  const average = rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : 0
  let tools = 0
  let waiting = 0
  for (const turn of recent) {
    const after = afterOf(work, turn)
    tools += after.toolMs
    waiting += after.next ? after.gap : 0
  }
  return [
    `${recent.length} repl${recent.length === 1 ? "y" : "ies"} in the last ${spanLabel(minutes)}`,
    `first token ${(median / 1000).toFixed(1)}s median`,
    `${average.toFixed(0)} tok/s on average`,
    tools ? `tools ${took(tools)}` : "",
    waiting ? `waiting ${took(waiting)}` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

/** Where the timeline and the table were drawn last frame, for the mouse. */
const geo = {
  x0: 0,
  columns: 0,
  start: 0,
  span: 1,
  chartTop: 0,
  chartRows: 0,
  laneTop: 0,
  lanes: 0,
  tableY: 0,
  tableRows: 0,
  scroll: 0,
}

/** The context chart's height: two rows of eighths, sixteen levels. */
const CHART = 2
/** The compaction trigger's line and label: a dimmer violet. */
const TRIGGER = "#7a62b3"
/** Behind a tool's label, so where the tool ran shows under it. */
const TOOL_BG = "#0f3a35"

// The context chart's columns, reused each frame: the context in each, and whether one was cut.
const values: number[] = []
const cuts: boolean[] = []

/** Fills the cells from `from` to `to`, at least one, on a lane. */
function fillLane(
  frame: Frame,
  clip: Rect,
  lane: Rect,
  from: number,
  to: number,
  glyph: string,
  color: Color,
) {
  const first = Math.max(0, Math.floor(from))
  const last = Math.min(lane.columns - 1, Math.max(first, Math.ceil(to) - 1))
  if (to < 0 || first >= lane.columns) {
    return
  }
  for (let column = first; column <= last; column++) {
    text(frame, lane.x + column, lane.y, glyph, { fg: color }, clip)
  }
}

/** A cell filled from the left by one to seven eighths. */
const EIGHTHS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"]

/**
 * Writing, from `from` to `to` in columns of a lane: whole cells, and the last to an eighth, as
 * examples/shared/span.ts places a span's end. Its start keeps to a cell, after the reading.
 */
function drawWriting(frame: Frame, clip: Rect, lane: Rect, from: number, to: number, color: Color) {
  const first = Math.max(0, Math.floor(from))
  const end = Math.min(lane.columns * 8, Math.max(first * 8 + 1, Math.round(to * 8)))
  const whole = end >> 3
  for (let column = first; column < whole; column++) {
    text(frame, lane.x + column, lane.y, "█", { fg: color }, clip)
  }
  const part = end & 7
  if (part && whole < lane.columns) {
    text(frame, lane.x + whole, lane.y, EIGHTHS[part - 1] ?? "█", { fg: color }, clip)
  }
}

/**
 * The model's work over the chosen span as a trace, in `rows` or fewer: a legend; the newest
 * session's context over two rows, its edge coloured by how near it is to compaction, with ┄
 * where the agent compacts and ✂ where it did; a lane per session, each reply ▒ reading then █
 * writing, ━ the tools run after it, labelled when there's room, ░ the rest of the time until the
 * model was asked again, ▾ the person's messages, × a reply stopped; the time; and the selected or
 * pointed-at reply in words. The span ends now, or around the selected reply when that's further
 * back. Returns the rows it took, 0 with no room or no session.
 */
function drawTurns(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  const sessions = worksOf(model).slice(0, 3)
  const primary = sessions[0]
  const used = 1 + CHART + sessions.length + 2
  if (!primary || rows < used) {
    ui.rects.timeline = NO_RECT
    geo.columns = 0
    return 0
  }
  const focused = ui.focus === "timeline"
  const named = sessions.length > 1 ? LANE_NAME : 0
  const x0 = inner.x + named
  const columns = Math.max(10, inner.columns - named)
  const span = spanMs()
  const time = now()
  const selected = shownOf(momentsOf(model))
  const end = windowEnd(selected, span, time)
  const live = end >= time
  const start = end - span
  const cell = span / columns
  const request = liveOf(model, primary)
  ui.rects.timeline = { x: inner.x, y, columns: inner.columns, rows: used }
  geo.x0 = x0
  geo.columns = columns
  geo.start = start
  geo.span = span
  geo.chartTop = y + 1
  geo.chartRows = CHART
  geo.laneTop = y + 1 + CHART
  geo.lanes = sessions.length

  const minutes = SPANS[ui.timeline.span] ?? 10
  const title = `${focused ? "▸ " : ""}replies · ${live ? `last ${spanLabel(minutes)}` : `${spanLabel(minutes)} to ${clock(end)}`}`
  text(frame, inner.x, y, title, { fg: focused ? TEAL : FAINT, bold: focused }, inner)
  // The legend, right-aligned, keeping as many of its entries as fit.
  const legend: [string, Color, string][] = [
    ["▒", BLUE, "reading"],
    ["█", GREEN, "writing"],
    ["━", TEAL, "tool"],
    ["░", MUTED, "waiting"],
    ["▾", MUTED, "you"],
    ["✂", VIOLET, "compacted"],
    ["×", RED, "stopped"],
    ["┄", TRIGGER, "compacts here"],
  ]
  let keep = legend.length
  let width = 0
  for (; keep > 0; keep--) {
    width = 0
    for (let at = 0; at < keep; at++) {
      width += (legend[at]?.[2].length ?? 0) + 4
    }
    if (width - 2 <= inner.columns - title.length - 4) {
      break
    }
  }
  let lx = inner.x + inner.columns - width + 2
  for (let at = 0; at < keep; at++) {
    const [glyph, color, name] = legend[at] ?? ["", FAINT, ""]
    lx = text(frame, lx, y, glyph, { fg: color }, inner)
    lx = text(frame, lx, y, ` ${name}  `, { fg: FAINT }, inner)
  }

  // The context, as a sawtooth over two rows of eighths: it climbs with each reply and drops at
  // each compaction. Its top edge is in the gauge's colour, a dim texture under it. Scaled so the
  // compaction trigger sits near the top when it's known, else to the model's window.
  const trigger = triggerOf(primary)
  let peak = 1
  for (const turn of primary.turns) {
    peak = Math.max(peak, turn.context)
  }
  for (const one of primary.compactions) {
    peak = Math.max(peak, one.before)
  }
  const top = trigger ? Math.max(trigger, peak) / 0.9 : model.ctx || peak
  const limit = trigger || model.ctx || peak
  const chartTop = y + 1
  const bottomRow = y + CHART
  values.length = columns
  cuts.length = columns
  let turn = 0
  let squeeze = 0
  let value = 0
  for (let column = 0; column < columns; column++) {
    const until = start + (column + 1) * cell
    let latest = 0
    while (turn < primary.turns.length && (primary.turns[turn]?.end ?? Infinity) <= until) {
      latest = Math.max(latest, primary.turns[turn]?.end ?? 0)
      value = primary.turns[turn]?.context || value
      turn++
    }
    let cut = false
    while (
      squeeze < primary.compactions.length &&
      (primary.compactions[squeeze]?.at ?? Infinity) <= until
    ) {
      const one = primary.compactions[squeeze]
      if (one && one.at >= latest) {
        value = one.after
      }
      cut ||= (one?.at ?? 0) > until - cell
      squeeze++
    }
    values[column] = value
    cuts[column] = cut
  }
  const mark =
    selected && selected.at >= start && selected.at <= end
      ? Math.min(columns - 1, columnOf(selected.at, start, span, columns))
      : -1
  const levelOf = (amount: number) =>
    amount ? Math.max(1, Math.round(Math.min(1, amount / top) * 8 * CHART)) : 0
  for (let column = 0; column < columns; column++) {
    const level = levelOf(values[column] ?? 0)
    if (!level) {
      continue
    }
    const ratio = Math.min(1, (values[column] ?? 0) / limit)
    const color = gaugeColor(ratio)
    const fill = ratio >= 0.9 ? RED_FILL : ratio >= 0.75 ? AMBER_FILL : VIOLET_FILL
    const x = x0 + column
    if (level > 8) {
      text(frame, x, bottomRow, "▒", { fg: fill }, inner)
      text(frame, x, chartTop, BLOCKS[level - 8] ?? "█", { fg: color }, inner)
    } else {
      text(frame, x, bottomRow, BLOCKS[level] ?? "█", { fg: color }, inner)
    }
  }
  // Where the agent compacts: a dashed line through the empty cells of its row, and its label.
  if (trigger) {
    const level = levelOf(trigger)
    const row = level > 8 ? chartTop : bottomRow
    const empty = (column: number) => {
      const at = levelOf(values[column] ?? 0)
      return row === chartTop ? at <= 8 : at === 0
    }
    for (let column = 0; column < columns; column++) {
      if (empty(column)) {
        text(frame, x0 + column, row, "┄", { fg: TRIGGER }, inner)
      }
    }
    const label = ` compacts at ~${short(trigger)} `
    let run = 0
    for (let column = 0; column < columns; column++) {
      run = empty(column) && !cuts[column] ? run + 1 : 0
      if (run === label.length + 2) {
        text(frame, x0 + column - label.length, row, label, { fg: TRIGGER }, inner)
        break
      }
    }
  }
  for (let column = 0; column < columns; column++) {
    if (cuts[column]) {
      text(frame, x0 + column, chartTop, "✂", { fg: VIOLET, bold: true }, inner)
    }
  }
  if (mark >= 0) {
    for (let row = chartTop; row <= bottomRow; row++) {
      const level = levelOf(values[mark] ?? 0)
      const under = row === bottomRow && level > 8
      const ratio = Math.min(1, (values[mark] ?? 0) / limit)
      const fill = ratio >= 0.9 ? RED_FILL : ratio >= 0.75 ? AMBER_FILL : VIOLET_FILL
      text(frame, x0 + mark, row, "│", { fg: TEAL, bg: under ? fill : undefined }, inner)
    }
  }
  if (named) {
    text(frame, inner.x, bottomRow, "context", { fg: FAINT }, inner)
  }

  // A lane per session: the time between replies first, then the tools, then the replies over
  // them, then the marks.
  const pointer = frame.pointer
  const at = (moment: number) => (moment - start) / cell
  let hovered: { turn: Turn; work: AgentWork } | undefined
  for (let lane = 0; lane < sessions.length; lane++) {
    const work = sessions[lane]
    if (!work) {
      continue
    }
    const ly = y + 1 + CHART + lane
    const row = { x: x0, y: ly, columns, rows: 1 }
    const working = lane === 0 ? request : undefined
    if (named) {
      text(frame, inner.x, ly, truncate(tagOf(work), named - 1), { fg: tagColor(work), bold: true }, inner)
    }
    text(frame, x0, ly, "─".repeat(columns), { fg: "#262626" }, inner)
    for (let index = 0; index < work.turns.length; index++) {
      const one = work.turns[index]
      const next = work.turns[index + 1]
      if (!one) {
        continue
      }
      const until = next ? beginOf(next) : working ? working.since : time
      if (until > start && one.end < end) {
        fillLane(frame, inner, row, at(one.end), at(until), "░", FAINT)
      }
    }
    for (const run of work.tools) {
      const stop = run.end || time
      if (stop < start || run.start > end) {
        continue
      }
      fillLane(frame, inner, row, at(run.start), at(stop), "━", run.error ? RED : TEAL)
    }
    for (const one of work.turns) {
      if (one.end < start || beginOf(one) > end) {
        continue
      }
      if (!one.ms) {
        const column = Math.min(columns - 1, columnOf(one.end, start, span, columns))
        text(frame, x0 + column, ly, "×", { fg: RED, bold: true }, inner)
        continue
      }
      const chosen = one === selected?.turn
      const read = at(beginOf(one) + one.ttft)
      fillLane(frame, inner, row, at(beginOf(one)), Math.floor(read), "▒", chosen ? TEAL : BLUE)
      drawWriting(frame, inner, row, read, at(one.end), chosen ? TEAL : GREEN)
    }
    if (working) {
      fillLane(
        frame,
        inner,
        row,
        at(working.since),
        columns,
        working.stalled ? "▒" : "█",
        working.stalled ? AMBER : livePulse(frame),
      )
    }
    // A tool's name and time over it, when they fit before the model is asked again.
    for (const run of work.tools) {
      const stop = run.end || time
      if (stop < start || run.start > end) {
        continue
      }
      let next = working && working.since >= run.start ? working.since : time
      for (const one of work.turns) {
        const begin = beginOf(one)
        if (begin >= run.start && begin < next) {
          next = begin
        }
      }
      const first = Math.max(0, Math.floor(at(run.start)))
      // Up to the next reply, or a compaction or a message's mark, whichever comes first.
      let reach = Math.min(columns, Math.floor(at(next)))
      for (const one of work.compactions) {
        const column = Math.floor(at(one.at))
        if (column >= first && column < reach) {
          reach = column
        }
      }
      for (const ask of work.asks) {
        const column = Math.floor(at(ask))
        if (column >= first && column < reach) {
          reach = column
        }
      }
      const room = reach - first
      const full = `${run.name} ${took(stop - run.start)}`
      const label = full.length <= room ? full : run.name.length <= room ? run.name : ""
      const ends = Math.ceil(at(stop))
      for (let index = 0; index < label.length; index++) {
        text(
          frame,
          x0 + first + index,
          ly,
          label[index] ?? "",
          {
            fg: run.error ? RED : TEAL,
            bg: first + index < ends ? TOOL_BG : undefined,
            bold: true,
          },
          inner,
        )
      }
    }
    for (const one of work.compactions) {
      if (one.at >= start && one.at <= end) {
        text(
          frame,
          x0 + Math.min(columns - 1, columnOf(one.at, start, span, columns)),
          ly,
          "✂",
          { fg: VIOLET, bold: true },
          inner,
        )
      }
    }
    for (const ask of work.asks) {
      if (ask >= start && ask <= end) {
        text(
          frame,
          x0 + Math.min(columns - 1, columnOf(ask, start, span, columns)),
          ly,
          "▾",
          { fg: MUTED, bold: true },
          inner,
        )
      }
    }
    if (pointer.y === ly && pointer.x >= x0 && pointer.x < x0 + columns) {
      const found = turnAt(work, start + (pointer.x - x0 + 0.5) * cell, cell)
      if (found) {
        hovered = { turn: found, work }
      }
    }
  }
  if (!hovered && pointer.y > y && pointer.y <= y + CHART && pointer.x >= x0) {
    const found = turnAt(primary, start + (pointer.x - x0 + 0.5) * cell, cell)
    if (found) {
      hovered = { turn: found, work: primary }
    }
  }

  const axis = y + 1 + CHART + sessions.length
  const pointed = hovered ? hovered.turn.end : (selected?.at ?? 0)
  if (pointed >= start && pointed <= end) {
    const column = Math.min(columns - 1, columnOf(pointed, start, span, columns))
    text(frame, x0 + Math.max(0, column), axis, "▲", { fg: TEAL, bold: true }, inner)
  }
  // The labels go over the marker, so the time always reads: how long ago while the timeline
  // ends now, the clock once it has moved back to a selected reply.
  const middle = x0 + Math.floor(columns / 2) - 1
  if (live) {
    text(frame, x0, axis, `${spanLabel(minutes)} ago`, { fg: FAINT }, inner)
    text(frame, middle, axis, spanLabel(minutes / 2), { fg: FAINT }, inner)
    text(frame, x0 + columns - 3, axis, "now", { fg: FAINT }, inner)
  } else {
    text(frame, x0, axis, clock(start), { fg: FAINT }, inner)
    text(frame, middle - 1, axis, clock(start + span / 2), { fg: FAINT }, inner)
    text(frame, x0 + columns - 5, axis, clock(end), { fg: FAINT }, inner)
  }
  const squeezed = !hovered ? selected?.squeeze : undefined
  const line = hovered
    ? readout(hovered.turn, hovered.work)
    : selected?.turn
      ? readout(selected.turn, selected.work)
      : selected && squeezed
        ? `${clock(selected.at, true)}  ${selected.work.name} · ✂ compacted ${short(squeezed.before)} → ${short(squeezed.after)}, freed ${short(squeezed.before - squeezed.after)}`
        : focused
          ? "←→ pick a reply · ⏎ details · + - zoom · esc let go"
          : summary(primary, start, minutes)
  text(
    frame,
    inner.x,
    axis + 1,
    truncate(line, inner.columns),
    { fg: hovered || selected ? TEXT : FAINT },
    inner,
  )
  return used
}

/** A name in the detail pane's left column, and its value after it. */
function field(frame: Frame, rect: Rect, y: number, name: string, value: string, color: Color) {
  const x = text(frame, rect.x, y, name.padEnd(10), { fg: FAINT }, rect)
  return text(
    frame,
    x,
    y,
    truncate(value, Math.max(0, rect.x + rect.columns - x)),
    { fg: color },
    rect,
  )
}

/** How full a context is, as ten cells and words: "▰▰▰▰▰▰▱▱▱▱ 40.5K of 64K · 63%". */
function gauge(frame: Frame, rect: Rect, x: number, y: number, used: number, window: number) {
  if (!window) {
    return text(frame, x, y, short(used), { fg: TEXT }, rect)
  }
  const ratio = Math.min(1, used / window)
  const color = gaugeColor(ratio)
  const filled = Math.round(ratio * 10)
  for (let cell = 0; cell < 10; cell++) {
    x = text(frame, x, y, cell < filled ? "▰" : "▱", { fg: cell < filled ? color : FAINT }, rect)
  }
  return text(
    frame,
    x,
    y,
    truncate(
      ` ${short(used)} of ${tokens(window)} · ${((used / window) * 100).toFixed(0)}%`,
      Math.max(0, rect.x + rect.columns - x),
    ),
    { fg: color },
    rect,
  )
}

/** The compaction before a moment in its session, if the part of it read has one. */
function compactionBefore(work: AgentWork, at: number) {
  let found: Compaction | undefined
  for (const one of work.compactions) {
    if (one.at < at && (!found || one.at > found.at)) {
      found = one
    }
  }
  return found
}

/** A reply's details: its timing, tokens, speed, context, the prompt's overhead, what came next. */
function drawReplyDetail(
  frame: Frame,
  rect: Rect,
  y: number,
  turn: Turn,
  work: AgentWork,
  model: LocalModel,
) {
  const bottom = rect.y + rect.rows
  if (!turn.ms) {
    field(frame, rect, y, "stopped", "before it replied: nothing was read or written", RED)
    return
  }
  if (y < bottom) {
    // The reply's time as a bar: reading the prompt, then writing.
    const bar = Math.max(4, Math.min(24, rect.columns - 40))
    const reading = turn.ttft > 0 ? Math.max(1, Math.round((turn.ttft / turn.ms) * bar)) : 0
    let x = text(frame, rect.x, y, "timing".padEnd(10), { fg: FAINT }, rect)
    x = text(frame, x, y, "▒".repeat(reading), { fg: BLUE }, rect)
    x = text(frame, x, y, "█".repeat(Math.max(0, bar - reading)), { fg: GREEN }, rect)
    text(
      frame,
      x,
      y++,
      truncate(
        ` ${(turn.ms / 1000).toFixed(1)}s · reading ${(turn.ttft / 1000).toFixed(1)}s, writing ${((turn.ms - turn.ttft) / 1000).toFixed(1)}s`,
        Math.max(0, rect.x + rect.columns - x),
      ),
      { fg: TEXT },
      rect,
    )
  }
  const prompt = turn.input + turn.cached
  if (y < bottom) {
    const hit = prompt ? ` (${((turn.cached / prompt) * 100).toFixed(0)}% hit)` : ""
    field(
      frame,
      rect,
      y++,
      "tokens",
      `${short(turn.input)} new · ${short(turn.cached)} cached${hit} · ${short(turn.output)} out${turn.reasoning ? ` · ${short(turn.reasoning)} reasoning` : ""}`,
      TEXT,
    )
  }
  const rate = turnRate(turn)
  if (y < bottom && rate) {
    const reads = turn.ttft > 0 && turn.input ? turn.input / (turn.ttft / 1000) : 0
    field(
      frame,
      rect,
      y++,
      "speed",
      `${rate.toFixed(0)} tok/s writing${reads ? ` · ${short(reads)} tok/s reading the new` : ""}`,
      TEXT,
    )
  }
  if (y < bottom) {
    const x = text(frame, rect.x, y, "context".padEnd(10), { fg: FAINT }, rect)
    gauge(frame, rect, x, y++, turn.context, model.ctx)
  }
  if (y < bottom && turn.overhead) {
    field(
      frame,
      rect,
      y++,
      "prompt",
      `system + tools: ${short(turn.overhead)} of every prompt${turn.schemas ? ` (${short(turn.schemas)} tool schemas)` : ""}`,
      MUTED,
    )
  }
  // Which stretch between compactions it was in, and how far into it.
  const before = compactionBefore(work, turn.end)
  const nth = before
    ? work.turns.filter((one) => one.end > before.at && one.end <= turn.end).length
    : 0
  const stretch = [
    turn.epoch === 0
      ? "never compacted yet"
      : turn.epoch > 0
        ? `after ${turn.epoch} compaction${turn.epoch > 1 ? "s" : ""}`
        : "",
    nth ? `${ordinal(nth)} reply since the last` : "",
  ]
    .filter(Boolean)
    .join(" · ")
  if (y < bottom && stretch) {
    field(frame, rect, y++, "stretch", stretch, MUTED)
  }
  const after = afterOf(work, turn, untilOf(model, work))
  if (y < bottom) {
    const names = toolNames(after)
    const failed = after.tools.filter((run) => run.error).map((run) => run.name)
    const then = names.length
      ? `ran ${names.join(", ")} for ${took(after.toolMs)} · ${failed.length ? `${failed.filter((name, at) => failed.indexOf(name) === at).join(", ")} failed` : "ok"}`
      : turn.stop === "toolUse"
        ? "ran a tool"
        : turn.stop === "stop"
          ? "done: the agent's turn ended"
          : turn.stop === "aborted"
            ? "stopped"
            : turn.stop
    field(
      frame,
      rect,
      y++,
      "then",
      then,
      failed.length
        ? RED
        : turn.stop === "toolUse"
          ? TEAL
          : turn.stop === "aborted"
            ? AMBER
            : MUTED,
    )
  }
  if (y < bottom) {
    // Time after the reply that was neither the model nor a tool: the person, when they wrote in
    // it, else the agent itself.
    const until = after.next || untilOf(model, work)
    const ask = work.asks.find((at) => at > turn.end && (!until || at <= until))
    const gap =
      after.gap < 0
        ? "the model hasn't been asked again yet"
        : ask
          ? `${took(after.gap)} waiting on you · you wrote at ${clock(ask, true)}`
          : `${took(after.gap)} the agent's own, between ${after.tools.length ? "its tools" : "the reply"} and the next call`
    field(frame, rect, y, "gap", gap, ask ? MUTED : FAINT)
  }
}

/** A compaction's details: from how much to how much, what it freed, how long the stretch before it lasted. */
function drawCompactionDetail(
  frame: Frame,
  rect: Rect,
  y: number,
  squeeze: Compaction,
  work: AgentWork,
  model: LocalModel,
) {
  const bottom = rect.y + rect.rows
  const freed = squeeze.before - squeeze.after
  if (y < bottom) {
    field(
      frame,
      rect,
      y++,
      "squeezed",
      `${short(squeeze.before)} → ${short(squeeze.after)} · freed ${short(freed)}${squeeze.before ? ` (${((freed / squeeze.before) * 100).toFixed(0)}%)` : ""}`,
      VIOLET,
    )
  }
  if (y < bottom) {
    const x = text(frame, rect.x, y, "before".padEnd(10), { fg: FAINT }, rect)
    gauge(frame, rect, x, y++, squeeze.before, model.ctx)
  }
  if (y < bottom) {
    const x = text(frame, rect.x, y, "after".padEnd(10), { fg: FAINT }, rect)
    gauge(frame, rect, x, y++, squeeze.after, model.ctx)
  }
  // The stretch it ended: since the compaction before it, or since the session began.
  const previous = compactionBefore(work, squeeze.at)
  const from = previous?.at ?? work.started
  const replies = work.turns.filter((one) => one.end > from && one.end <= squeeze.at).length
  if (y < bottom) {
    field(
      frame,
      rect,
      y,
      "stretch",
      from
        ? `lasted ${compactDuration(Math.max(1, (squeeze.at - from) / 1000))} · ${replies} repl${replies === 1 ? "y" : "ies"} ${previous ? "since the compaction before" : "since the session began"}`
        : `${replies} repl${replies === 1 ? "y" : "ies"} before it, at least`,
      MUTED,
    )
  }
}

/** When the model began on a session's current request; 0 when it isn't working for it now. */
function untilOf(model: LocalModel, work: AgentWork) {
  const primary = worksOf(model)[0]
  return primary && primary.path === work.path ? (liveOf(model, primary)?.since ?? 0) : 0
}

/**
 * The selected reply or compaction in full, in `rect`: when, whose, then its numbers. Whose goes
 * on a line of its own when it doesn't fit beside when, so neither is cut.
 */
function drawDetail(frame: Frame, rect: Rect, one: Moment, model: LocalModel) {
  const head = `${one.turn ? "reply" : "✂ compaction"} · ${clock(one.at, true)} · ${compactDuration(Math.max(1, (now() - one.at) / 1000))} ago`
  const who = `${one.work.name}  →  ${one.work.model || model.name}`
  const x = text(
    frame,
    rect.x,
    rect.y,
    truncate(head, rect.columns),
    { fg: TEAL, bold: true },
    rect,
  )
  const below = x + 2 + who.length > rect.x + rect.columns && rect.rows > 8
  text(
    frame,
    below ? rect.x : x + 2,
    below ? rect.y + 1 : rect.y,
    truncate(who, Math.max(0, rect.x + rect.columns - (below ? rect.x : x + 2))),
    { fg: MUTED },
    rect,
  )
  const y = rect.y + (below ? 2 : 1)
  if (one.turn) {
    drawReplyDetail(frame, rect, y, one.turn, one.work, model)
  } else if (one.squeeze) {
    drawCompactionDetail(frame, rect, y, one.squeeze, one.work, model)
  }
}

/** From this wide, a reply's details go beside the table rather than in its place. */
const BESIDE = 150
/** The table's "then" column. */
const THEN = 16
/** The narrowest the bar of where a reply's time went is drawn. */
const BAR = 16

/**
 * Where a reply's time went, as a bar `width` cells wide for `scale` milliseconds: ▒ reading, █
 * writing, ━ its tools and ░ the rest until the model was asked again.
 */
function drawCycle(
  frame: Frame,
  clip: Rect,
  x: number,
  y: number,
  width: number,
  scale: number,
  turn: Turn,
  after: After,
  bg: Color | undefined,
) {
  const cells = (ms: number) => Math.round((Math.max(0, ms) / scale) * width)
  const parts: [number, string, Color][] = [
    [cells(turn.ttft), "▒", BLUE],
    [cells(turn.ms - turn.ttft), "█", GREEN],
    [cells(after.toolMs), "━", after.error ? RED : TEAL],
    [cells(Math.max(0, after.gap)), "░", FAINT],
  ]
  let at = x
  for (const [count, glyph, color] of parts) {
    const room = Math.min(count, x + width - at)
    if (room > 0) {
      at = text(frame, at, y, glyph.repeat(room), { fg: color, bg }, clip)
    }
  }
}

/**
 * The replies and compactions of every session working a model, a line each, newest first,
 * under a header: when, whose, how long, the first token, tokens out and how fast, the context,
 * the tools run next and for how long, the gap before the model was asked again, and as the
 * width allows, the prompt's new and cached tokens and a bar of where the time went. A reply
 * being written now is pinned on top. The selected one is highlighted and kept in sight, with
 * how many are hidden above and below; its details open beside the table, which then keeps to
 * its first columns, or in its place when narrow. Returns the rows it took.
 */
function drawReplies(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  ui.rects.replies = NO_RECT
  geo.tableRows = 0
  const list = momentsOf(model)
  if (!list.length || rows < 3) {
    return 0
  }
  const sessions = worksOf(model)
  const primary = sessions[0]
  const request = liveOf(model, primary)
  const selected = shownOf(list)
  const open = Boolean(selected && ui.timeline.open)
  ui.rects.replies = { x: inner.x, y, columns: inner.columns, rows }
  // With one session, the name is the story's and the lane's: no column of its own.
  const nameWidth =
    sessions.length > 1 ? Math.max(12, Math.min(32, Math.floor(inner.columns * 0.16))) : 0
  const base = 10 + nameWidth + 37 + 2 + THEN + 7
  let table = inner.columns
  if (selected && open) {
    if (inner.columns < BESIDE) {
      drawDetail(frame, { x: inner.x, y, columns: inner.columns, rows }, selected, model)
      return rows
    }
    table = Math.min(base, Math.floor(inner.columns * 0.5))
    const x = inner.x + table + 2
    for (let row = 0; row < rows; row++) {
      text(frame, x - 2, y + row, "│", { fg: "#262626" }, inner)
    }
    drawDetail(frame, { x, y, columns: inner.x + inner.columns - x, rows }, selected, model)
  }
  const clip = { x: inner.x, y, columns: table, rows }
  // Past the first columns, the prompt's tokens, then a bar of where each reply's time went.
  const tokensToo = table >= base + 15 + BAR + 2
  const barX = base + (tokensToo ? 15 : 0) + 2
  const bar = table - barX >= BAR ? table - barX : 0
  const header = `${"time".padEnd(10)}${nameWidth ? "session".padEnd(nameWidth) : ""}${"took".padStart(7)}${"first".padStart(8)}${"out".padStart(7)}${"tok/s".padStart(7)}${"ctx".padStart(8)}  ${"then".padEnd(THEN)}${"gap".padStart(7)}${tokensToo ? `${"new".padStart(7)}${"cached".padStart(8)}` : ""}`
  text(frame, inner.x, y, truncate(header, table), { fg: FAINT }, clip)
  // A reply being written now, on top; then the rows; when they don't all fit, the last line says
  // how many more are older.
  const pinned = request && primary ? 1 : 0
  const visible = rows - 1 - pinned
  const room = list.length <= visible ? visible : visible - 1
  let scroll = selected ? Math.min(ui.timeline.scroll, Math.max(0, list.length - room)) : 0
  if (selected && ui.timeline.cursor < scroll) {
    scroll = ui.timeline.cursor
  } else if (selected && ui.timeline.cursor >= scroll + room) {
    scroll = ui.timeline.cursor - room + 1
  }
  ui.timeline.scroll = scroll
  geo.tableY = y + 1 + pinned
  geo.scroll = scroll
  geo.tableRows = Math.max(0, Math.min(room, list.length - scroll))
  // What the table holds, against the trace's span above it: every reply read from the session.
  const replies = list.filter((one) => one.turn).length
  const hint = scroll > 0 ? `↑ ${scroll} newer` : ""
  const all = `all ${replies} repl${replies === 1 ? "y" : "ies"} read`
  const held =
    hint && header.length + all.length + hint.length + 7 <= table ? `${hint} · ${all}` : hint || all
  const fits = header.length + held.length + 2 <= table
  if (fits || hint) {
    text(
      frame,
      inner.x + table - (fits ? held : hint).length,
      y,
      fits ? held : hint,
      { fg: FAINT },
      clip,
    )
  }
  const heading = "where the time went"
  const left = table - barX - (fits ? held.length + 2 : 0)
  if (bar && left >= 8) {
    text(frame, inner.x + barX, y, truncate(heading, left), { fg: FAINT }, clip)
  }
  const older = list.length - scroll - room
  if (older > 0) {
    text(frame, inner.x, y + rows - 1, `↓ ${older} older`, { fg: FAINT }, clip)
  }
  // The bar's scale: the longest reply with what came after it, among those shown.
  let scale = request?.ms ?? 1
  const afters: After[] = []
  for (let row = 0; row < geo.tableRows; row++) {
    const event = list[scroll + row]
    const after = event?.turn
      ? afterOf(event.work, event.turn, event.work === primary ? (request?.since ?? 0) : 0)
      : undefined
    if (after && event?.turn) {
      scale = Math.max(scale, event.turn.ms + after.toolMs + Math.max(0, after.gap))
      afters[row] = after
    }
  }
  // Tags padded to the longest, so the titles after them line up.
  let tagWidth = 0
  for (const work of sessions) {
    tagWidth = Math.max(tagWidth, Math.min(14, work.tag.length))
  }
  const nameOf = (work: AgentWork) =>
    nameWidth
      ? truncate(
          work.tag ? `${truncate(work.tag, tagWidth).padEnd(tagWidth)}  ${work.rest}` : work.name,
          nameWidth - 2,
        ).padEnd(nameWidth)
      : ""
  // The session's tag over its name, in the session's colour, as its lane and band row have it.
  const paintTag = (work: AgentWork, ly: number, bg: Color | undefined) => {
    if (nameWidth && work.tag) {
      text(frame, inner.x + 10, ly, truncate(work.tag, nameWidth - 2), { fg: tagColor(work), bold: true, bg }, clip)
    }
  }
  if (request && primary) {
    const ly = y + 1
    const status: { text: string; color: Color } = request.stalled
      ? { text: `silent ${took(request.ms)}`, color: AMBER }
      : { text: request.reading ? "reading…" : "writing…", color: livePulse(frame) }
    const x = text(frame, inner.x, ly, "▶ now".padEnd(10), { fg: status.color, bold: true }, clip)
    const after = text(
      frame,
      x,
      ly,
      `${nameOf(primary)}${`${(request.ms / 1000).toFixed(1)}s`.padStart(7)}${"…".padStart(8)}${"…".padStart(7)}${"…".padStart(7)}${"…".padStart(8)}  `,
      { fg: TEXT },
      clip,
    )
    text(frame, after, ly, status.text, { fg: status.color, bold: request.stalled }, clip)
    paintTag(primary, ly, undefined)
    if (bar) {
      const width = Math.max(1, Math.round((request.ms / scale) * bar))
      text(
        frame,
        inner.x + barX,
        ly,
        (request.stalled ? "▒" : "█").repeat(Math.min(bar, width)),
        { fg: status.color },
        clip,
      )
    }
  }
  for (let row = 0; row < geo.tableRows; row++) {
    const event = list[scroll + row]
    if (!event) {
      break
    }
    const when = clock(event.at, true).padEnd(10)
    const name = nameOf(event.work)
    const ly = geo.tableY + row
    const chosen = event === selected
    const turn = event.turn
    const bg = chosen ? "#13302c" : undefined
    if (chosen) {
      text(frame, inner.x, ly, " ".repeat(table), { bg }, clip)
    }
    if (!turn) {
      const x = text(frame, inner.x, ly, when + name, { fg: chosen ? TEAL : MUTED, bg }, clip)
      text(
        frame,
        x,
        ly,
        `✂ compacted ${short(event.squeeze?.before ?? 0)} → ${short(event.squeeze?.after ?? 0)}`,
        { fg: chosen ? TEAL : VIOLET, bold: chosen, bg },
        clip,
      )
      paintTag(event.work, ly, bg)
      continue
    }
    if (!turn.ms) {
      text(
        frame,
        inner.x,
        ly,
        truncate(`${when}${name}× stopped`, table),
        { fg: chosen ? TEAL : RED, bold: chosen, bg },
        clip,
      )
      paintTag(event.work, ly, bg)
      continue
    }
    const after = afters[row] ?? afterOf(event.work, turn)
    const rate = turnRate(turn)
    const numbers = `${when}${name}${`${(turn.ms / 1000).toFixed(1)}s`.padStart(7)}${`${(turn.ttft / 1000).toFixed(1)}s`.padStart(8)}${short(turn.output).padStart(7)}${(rate ? rate.toFixed(0) : "").padStart(7)}${short(turn.context).padStart(8)}  `
    let x = text(frame, inner.x, ly, numbers, { fg: chosen ? TEAL : TEXT, bold: chosen, bg }, clip)
    paintTag(event.work, ly, bg)
    const then = thenOf(turn, after)
    x = text(
      frame,
      x,
      ly,
      truncate(then.text, THEN - 1).padEnd(THEN),
      { fg: chosen ? TEAL : then.color, bold: chosen, bg },
      clip,
    )
    x = text(
      frame,
      x,
      ly,
      (after.gap >= 50 ? took(after.gap) : after.gap >= 0 ? "·" : "").padStart(7),
      { fg: chosen ? TEAL : MUTED, bg },
      clip,
    )
    if (tokensToo) {
      text(
        frame,
        x,
        ly,
        `${short(turn.input).padStart(7)}${short(turn.cached).padStart(8)}`,
        { fg: chosen ? TEAL : FAINT, bg },
        clip,
      )
    }
    if (bar) {
      drawCycle(frame, clip, inner.x + barX, ly, bar, scale, turn, after, bg)
    }
  }
  return rows
}

/** Selects the moment at `index`; selecting the one already selected opens or closes it. */
function choose(list: Moment[], index: number, focused: boolean) {
  const one = list[index]
  if (!one) {
    return
  }
  if (focused && selectedOf(list) === one) {
    ui.timeline.open = !ui.timeline.open
    return
  }
  select(list, index)
}

/** The mouse over the timeline: a click selects the reply under it, and again opens it. */
function timelinePoint(x: number, y: number, action: string) {
  if (action !== "press") {
    return false
  }
  const focused = ui.focus === "timeline"
  ui.focus = "timeline"
  const model = chosenModel()
  if (!model || !geo.columns || x < geo.x0 || x >= geo.x0 + geo.columns) {
    return true
  }
  const sessions = worksOf(model).slice(0, 3)
  const lane = y - geo.laneTop
  const work =
    lane >= 0 && lane < geo.lanes
      ? sessions[lane]
      : y >= geo.chartTop && y < geo.chartTop + geo.chartRows
        ? sessions[0]
        : undefined
  const cell = geo.span / geo.columns
  const found = work ? turnAt(work, geo.start + (x - geo.x0 + 0.5) * cell, cell) : undefined
  if (found) {
    const list = momentsOf(model)
    choose(
      list,
      list.findIndex((one) => one.turn === found),
      focused,
    )
  }
  return true
}

/** The mouse over the replies table: a click selects a row, and again opens it; the wheel moves. */
function repliesPoint(x: number, y: number, action: string) {
  const model = chosenModel()
  if (!model) {
    return false
  }
  const list = momentsOf(model)
  const focused = ui.focus === "timeline"
  if (action === "press") {
    ui.focus = "timeline"
    const row = y - geo.tableY
    if (row >= 0 && row < geo.tableRows) {
      choose(list, geo.scroll + row, focused)
    }
    return true
  }
  if (action === "scroll-up" || action === "scroll-down") {
    ui.focus = "timeline"
    const at = focused ? (selectedOf(list) ? ui.timeline.cursor : -1) : -1
    select(list, at < 0 ? 0 : at + (action === "scroll-up" ? -1 : 1))
    return true
  }
  return false
}

/**
 * The keys the timeline takes when it has the focus: ←→ and ↑↓ move the selection over the
 * replies and compactions, home and end jump to the newest and oldest, enter opens the selected
 * one, and esc closes it, then lets go, then goes back to the models.
 */
function timelineKeys(key: Key) {
  const model = chosenModel()
  const list = model ? momentsOf(model) : []
  const at = selectedOf(list) ? ui.timeline.cursor : -1
  const older =
    matchesShortcut(key, "left") ||
    matchesShortcut(key, "h") ||
    matchesShortcut(key, "down") ||
    matchesShortcut(key, "j")
  const newer =
    matchesShortcut(key, "right") ||
    matchesShortcut(key, "l") ||
    matchesShortcut(key, "up") ||
    matchesShortcut(key, "k")
  if (older || newer) {
    select(list, at < 0 ? 0 : at + (older ? 1 : -1))
    return list.length > 0
  }
  if (matchesShortcut(key, "pagedown") || matchesShortcut(key, "pageup")) {
    select(list, Math.max(0, at) + (matchesShortcut(key, "pagedown") ? 10 : -10))
    return list.length > 0
  }
  if (matchesShortcut(key, "home") || matchesShortcut(key, "end")) {
    select(list, matchesShortcut(key, "home") ? 0 : list.length - 1)
    return list.length > 0
  }
  if (matchesShortcut(key, "enter") && list.length) {
    if (at < 0) {
      select(list, 0)
      ui.timeline.open = true
    } else {
      ui.timeline.open = !ui.timeline.open
    }
    return true
  }
  if (matchesShortcut(key, "escape")) {
    if (ui.timeline.open && at >= 0) {
      ui.timeline.open = false
      return true
    }
    if (at >= 0) {
      letGo()
      return true
    }
    ui.focus = "models"
    return true
  }
  return false
}

/** + and - zoom the timeline in and out, wherever the focus is. */
function zoomKeys(key: Key) {
  if (key.text === "+" || key.text === "=") {
    ui.timeline.span = Math.max(0, ui.timeline.span - 1)
    return true
  }
  if (key.text === "-" || key.text === "_") {
    ui.timeline.span = Math.min(SPANS.length - 1, ui.timeline.span + 1)
    return true
  }
  return false
}

export {
  contextNow,
  drawParts,
  gaugeColor,
  isLive,
  liveOf,
  runningTool,
  took,
  drawNow,
  drawReplies,
  drawTurns,
  hasReplies,
  lastMeasured,
  livePulse,
  repliesPoint,
  storyOf,
  timelineKeys,
  timelinePoint,
  zoomKeys,
}
