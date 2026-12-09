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
import {
  type AgentWork,
  type Compaction,
  sinceLast,
  type Turn,
  turnRate,
  workOf,
  works,
  worksOf,
} from "../sources/tracing/turns.ts"

// The work a model is doing for an agent. The Now band, under the header, tells it as a story:
// who asks, which model answers, how full the conversation is and how often it was squeezed,
// and what the server is doing. The models panel draws each reply on a timeline, a lane per
// session: reading the prompt, then writing, with the gaps between replies the agent's own time,
// running tools. The timeline zooms, and a reply can be picked with the arrows or the mouse.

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
  const phase = live
    ? `generating · ${compactDuration(Math.max(1, (now() - liveSince(model)) / 1000))}`
    : last?.stop === "toolUse"
      ? `running a tool · ${compactDuration(since)}`
      : last?.stop === "aborted"
        ? `stopped ${compactDuration(since)} ago`
        : `replied ${compactDuration(since)} ago`
  const phaseColor = live
    ? GREEN
    : last?.stop === "toolUse"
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

  // How full the conversation is, how often it was squeezed, how fast the last reply went.
  x = rect.x + 4
  const context = contextNow(work)
  if (model.ctx && context) {
    const ratio = Math.min(1, context / model.ctx)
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
    x = text(frame, x, y + 1, ` ${short(context)} of ${tokens(model.ctx)}`, { fg: color }, rect)
  }
  const squeeze = work.compactions[work.compactions.length - 1]
  const parts: { text: string; color: Color }[] = []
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
    turn.stop === "toolUse" ? "then a tool" : turn.stop === "stop" ? "done" : turn.stop,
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

/** The span's replies in a line: how many, the median first token, the average speed. */
function summary(work: AgentWork, start: number) {
  const recent = work.turns.filter((turn) => turn.end >= start && turn.ms > 0)
  if (!recent.length) {
    return "no replies in this span · + - zoom out"
  }
  const waits = recent.map((turn) => turn.ttft).toSorted((a, b) => a - b)
  const median = waits[Math.floor(waits.length / 2)] ?? 0
  const rates = recent.map(turnRate).filter((rate) => rate > 0)
  const average = rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : 0
  return `${recent.length} repl${recent.length === 1 ? "y" : "ies"} · first token ${(median / 1000).toFixed(1)}s median · ${average.toFixed(0)} tok/s on average`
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

/**
 * The model's replies over the chosen span, in up to `rows` rows: a legend; the context of the
 * newest session, as tall as there's room for, with ✂ where it was compacted; a lane per
 * session, each reply ▒ reading then █ writing, × where one was stopped; the time; and the
 * selected or pointed-at reply in words. The span ends now, or around the selected reply when
 * that's further back. Returns the rows it took, 0 with no room or no session.
 */
function drawTurns(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  const sessions = worksOf(model).slice(0, 3)
  const primary = sessions[0]
  if (!primary || rows < sessions.length + 4) {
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
  const chartRows = Math.max(1, Math.min(10, rows - sessions.length - 3))
  const used = 1 + chartRows + sessions.length + 2
  ui.rects.timeline = { x: inner.x, y, columns: inner.columns, rows: used }
  geo.x0 = x0
  geo.columns = columns
  geo.start = start
  geo.span = span
  geo.chartTop = y + 1
  geo.chartRows = chartRows
  geo.laneTop = y + 1 + chartRows
  geo.lanes = sessions.length

  const minutes = SPANS[ui.timeline.span] ?? 10
  text(
    frame,
    inner.x,
    y,
    `${focused ? "▸ " : ""}replies · ${live ? `last ${spanLabel(minutes)}` : `${spanLabel(minutes)} to ${clock(end)}`}`,
    { fg: focused ? TEAL : FAINT, bold: focused },
    inner,
  )
  const legend: [string, Color][] = [
    ["▒", BLUE],
    [" reading  ", FAINT],
    ["█", GREEN],
    [" writing  ", FAINT],
    ["✂", VIOLET],
    [" compacted  ", FAINT],
    ["×", RED],
    [" stopped", FAINT],
  ]
  let width = 0
  for (const [part] of legend) {
    width += part.length
  }
  if (inner.columns > width + 26) {
    let lx = inner.x + inner.columns - width
    for (const [part, color] of legend) {
      lx = text(frame, lx, y, part, { fg: color }, inner)
    }
  }

  // The context, as a sawtooth: it climbs with each reply and drops at each compaction. A light
  // area, its top edge in the gauge's colour and a dim fill under it.
  const mark =
    selected && selected.at >= start && selected.at <= end
      ? Math.min(columns - 1, columnOf(selected.at, start, span, columns))
      : -1
  let markTop = -1
  let markFill: Color = FAINT
  const most = model.ctx || primary.turns.reduce((top, turn) => Math.max(top, turn.context), 1)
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
    if (!value && !cut) {
      continue
    }
    const ratio = Math.min(1, value / most)
    const level = Math.max(1, Math.round(ratio * 8 * chartRows))
    const top = Math.ceil(level / 8) - 1
    const color = gaugeColor(ratio)
    const fill = ratio >= 0.9 ? RED_FILL : ratio >= 0.75 ? AMBER_FILL : VIOLET_FILL
    const x = x0 + column
    for (let row = 0; row < top; row++) {
      text(frame, x, y + chartRows - row, "█", { fg: fill }, inner)
    }
    text(frame, x, y + chartRows - top, BLOCKS[level - top * 8] ?? "█", { fg: color }, inner)
    if (column === mark) {
      markTop = top
      markFill = fill
    }
    if (cut) {
      text(frame, x, y + 1, "✂", { fg: VIOLET, bold: true }, inner)
    }
  }
  if (mark >= 0) {
    for (let row = 0; row < chartRows; row++) {
      text(
        frame,
        x0 + mark,
        y + chartRows - row,
        "│",
        { fg: TEAL, bg: row < markTop ? markFill : undefined },
        inner,
      )
    }
  }
  if (named) {
    text(frame, inner.x, y + chartRows, "context", { fg: FAINT }, inner)
  }

  // A lane per session: reading the prompt until the first token, then writing.
  const pointer = frame.pointer
  let hovered: { turn: Turn; work: AgentWork } | undefined
  for (let lane = 0; lane < sessions.length; lane++) {
    const work = sessions[lane]
    if (!work) {
      continue
    }
    const ly = y + 1 + chartRows + lane
    if (named) {
      text(frame, inner.x, ly, truncate(work.name, named - 1), { fg: MUTED }, inner)
    }
    text(frame, x0, ly, "─".repeat(columns), { fg: "#262626" }, inner)
    for (const one of work.turns) {
      if (one.end < start || one.end - one.ms > end) {
        continue
      }
      if (!one.ms) {
        const column = Math.min(columns - 1, columnOf(one.end, start, span, columns))
        text(frame, x0 + column, ly, "×", { fg: RED, bold: true }, inner)
        continue
      }
      const begin = one.end - one.ms
      const first = columnOf(Math.max(start, begin), start, span, columns)
      const read = columnOf(Math.max(start, begin + one.ttft), start, span, columns)
      const last = Math.min(columns - 1, columnOf(one.end, start, span, columns))
      const chosen = one === selected?.turn
      for (let column = Math.max(0, first); column <= last; column++) {
        const reading = column < read && column < last
        text(
          frame,
          x0 + column,
          ly,
          reading ? "▒" : "█",
          { fg: chosen ? TEAL : reading ? BLUE : GREEN, bold: chosen },
          inner,
        )
      }
    }
    const since = lane === 0 && live ? liveSince(model) : 0
    if (since) {
      const color = livePulse(frame)
      for (
        let column = Math.max(0, columnOf(since, start, span, columns));
        column < columns;
        column++
      ) {
        text(frame, x0 + column, ly, "█", { fg: color }, inner)
      }
    }
    if (pointer.y === ly && pointer.x >= x0 && pointer.x < x0 + columns) {
      const found = turnAt(work, start + (pointer.x - x0 + 0.5) * cell, cell)
      if (found) {
        hovered = { turn: found, work }
      }
    }
  }
  if (!hovered && pointer.y > y && pointer.y <= y + chartRows && pointer.x >= x0) {
    const found = turnAt(primary, start + (pointer.x - x0 + 0.5) * cell, cell)
    if (found) {
      hovered = { turn: found, work: primary }
    }
  }

  const axis = y + 1 + chartRows + sessions.length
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
          : summary(primary, start)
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
  if (y < bottom) {
    const then =
      turn.stop === "toolUse"
        ? "ran a tool"
        : turn.stop === "stop"
          ? "done: the agent's turn ended"
          : turn.stop === "aborted"
            ? "stopped"
            : turn.stop
    field(
      frame,
      rect,
      y,
      "then",
      then,
      turn.stop === "toolUse" ? TEAL : turn.stop === "aborted" ? AMBER : MUTED,
    )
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

/** The selected reply or compaction in full, in `rect`: when, whose, then its numbers. */
function drawDetail(frame: Frame, rect: Rect, one: Moment, model: LocalModel) {
  const head = `${one.turn ? "reply" : "✂ compaction"} · ${clock(one.at, true)} · ${compactDuration(Math.max(1, (now() - one.at) / 1000))} ago`
  const x = text(
    frame,
    rect.x,
    rect.y,
    truncate(head, rect.columns),
    { fg: TEAL, bold: true },
    rect,
  )
  text(
    frame,
    x,
    rect.y,
    truncate(
      `  ${one.work.name}  →  ${one.work.model || model.name}`,
      Math.max(0, rect.x + rect.columns - x),
    ),
    { fg: MUTED },
    rect,
  )
  const y = rect.y + 1
  if (one.turn) {
    drawReplyDetail(frame, rect, y, one.turn, one.work, model)
  } else if (one.squeeze) {
    drawCompactionDetail(frame, rect, y, one.squeeze, one.work, model)
  }
}

/** From this wide, a reply's details go beside the table rather than in its place. */
const BESIDE = 150

/**
 * The replies and compactions of every session working a model, a line each, newest first,
 * under a header: when, whose, how long, the first token, tokens out and how fast, the context,
 * and what came next. The selected one is highlighted and kept in sight, with how many are
 * hidden above and below; its details open beside the table, or in its place when narrow.
 * Returns the rows it took.
 */
function drawReplies(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  ui.rects.replies = NO_RECT
  geo.tableRows = 0
  const list = momentsOf(model)
  if (!list.length || rows < 3) {
    return 0
  }
  const sessions = worksOf(model)
  const selected = shownOf(list)
  const open = Boolean(selected && ui.timeline.open)
  ui.rects.replies = { x: inner.x, y, columns: inner.columns, rows }
  let table = inner.columns
  if (selected && open) {
    if (inner.columns < BESIDE) {
      drawDetail(frame, { x: inner.x, y, columns: inner.columns, rows }, selected, model)
      return rows
    }
    table = Math.floor(inner.columns * 0.6)
    const x = inner.x + table + 2
    for (let row = 0; row < rows; row++) {
      text(frame, x - 2, y + row, "│", { fg: "#262626" }, inner)
    }
    drawDetail(frame, { x, y, columns: inner.x + inner.columns - x, rows }, selected, model)
  }
  const clip = { x: inner.x, y, columns: table, rows }
  // With one session, the name is the story's and the lane's: no column of its own.
  const nameWidth = sessions.length > 1 ? Math.max(10, Math.min(36, table - 62)) : 0
  const header = `${"time".padEnd(10)}${nameWidth ? "session".padEnd(nameWidth) : ""}${"took".padStart(7)}${"first".padStart(8)}${"out".padStart(7)}${"tok/s".padStart(7)}${"ctx".padStart(8)}  then`
  text(frame, inner.x, y, truncate(header, table), { fg: FAINT }, clip)

  // The rows under the header; when they don't all fit, the last says how many more are older.
  const visible = rows - 1
  const room = list.length <= visible ? visible : visible - 1
  let scroll = selected ? Math.min(ui.timeline.scroll, Math.max(0, list.length - room)) : 0
  if (selected && ui.timeline.cursor < scroll) {
    scroll = ui.timeline.cursor
  } else if (selected && ui.timeline.cursor >= scroll + room) {
    scroll = ui.timeline.cursor - room + 1
  }
  ui.timeline.scroll = scroll
  geo.tableY = y + 1
  geo.scroll = scroll
  geo.tableRows = Math.min(room, list.length - scroll)
  if (scroll > 0) {
    const hint = `↑ ${scroll} newer`
    text(frame, inner.x + table - hint.length, y, hint, { fg: FAINT }, clip)
  }
  const older = list.length - scroll - room
  if (older > 0) {
    text(frame, inner.x, y + rows - 1, `↓ ${older} older`, { fg: FAINT }, clip)
  }
  for (let row = 0; row < geo.tableRows; row++) {
    const event = list[scroll + row]
    if (!event) {
      break
    }
    const when = clock(event.at, true).padEnd(10)
    const name = nameWidth ? truncate(event.work.name, nameWidth - 2).padEnd(nameWidth) : ""
    const ly = y + 1 + row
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
      continue
    }
    const rate = turnRate(turn)
    const line = turn.ms
      ? `${when}${name}${`${(turn.ms / 1000).toFixed(1)}s`.padStart(7)}${`${(turn.ttft / 1000).toFixed(1)}s`.padStart(8)}${short(turn.output).padStart(7)}${(rate ? rate.toFixed(0) : "").padStart(7)}${short(turn.context).padStart(8)}  ${turn.stop === "toolUse" ? "tool" : turn.stop === "stop" ? "done" : turn.stop}`
      : `${when}${name}× stopped`
    text(
      frame,
      inner.x,
      ly,
      truncate(line, table),
      { fg: chosen ? TEAL : turn.ms ? TEXT : RED, bold: chosen, bg },
      clip,
    )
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
