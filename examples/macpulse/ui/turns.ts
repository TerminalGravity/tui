import {
  type Color,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  rgb,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { compactDuration, pad, short, tokens } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, BLUE, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { SPANS, spanMs, ui } from "../core/ui.ts"
import { type LocalModel, models, pick } from "../sources/models/model.ts"
import { omlx } from "../sources/models/omlx.ts"
import { gpuOf, statusOf } from "../sources/models/status.ts"
import { activity } from "../sources/tracing/activity.ts"
import {
  type AgentWork,
  sinceLast,
  type Turn,
  turnRate,
  workOf,
  worksOf,
} from "../sources/tracing/turns.ts"
import { currentFact } from "./aura.ts"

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

function livePulse(frame: Frame) {
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
  return rgb(pulse * 0.4, 0.55 + pulse * 0.45, 0.45)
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

/** The band under the header: the story of the work being done, or a fact when there is none. */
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
      const line = currentFact(frame.time, rect.columns - 4)[0] ?? ""
      text(frame, rect.x + 2, rect.y + 1, line, { fg: FAINT }, rect)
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

/** The column a moment falls in, on a timeline of `columns` cells from `start` over `span`. */
function columnOf(time: number, start: number, span: number, columns: number) {
  return Math.floor(((time - start) / span) * columns)
}

/** The reply picked with the arrows, from the newest session working the chosen model. */
function pickedTurn(work: AgentWork | undefined) {
  if (!work || ui.timeline.cursor < 0 || ui.focus !== "timeline") {
    return undefined
  }
  const at = Math.max(0, work.turns.length - 1 - ui.timeline.cursor)
  return work.turns[at]
}

/** One reply in a line: when, from whom, how long to the first token, how fast, how full. */
function readout(turn: Turn, work: AgentWork) {
  const time = localTime(turn.end)
  const when = `${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`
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

/**
 * The model's replies over the chosen span, in up to `rows` rows: a legend; the context of the
 * newest session, as tall as there's room for, with ✂ where it was compacted; a lane per
 * session, each reply ▒ reading then █ writing, × where one was stopped; the time; and the
 * picked or pointed-at reply in words. Returns the rows it took, 0 with no room or no session.
 */
function drawTurns(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  const sessions = worksOf(model).slice(0, 3)
  const primary = sessions[0]
  if (!primary || rows < sessions.length + 4) {
    ui.rects.timeline = { x: 0, y: 0, columns: 0, rows: 0 }
    return 0
  }
  const focused = ui.focus === "timeline"
  const named = sessions.length > 1 ? LANE_NAME : 0
  const x0 = inner.x + named
  const columns = Math.max(10, inner.columns - named)
  const span = spanMs()
  const start = now() - span
  const cell = span / columns
  const chartRows = Math.max(1, Math.min(10, rows - sessions.length - 3))
  const used = 1 + chartRows + sessions.length + 2
  ui.rects.timeline = { x: inner.x, y, columns: inner.columns, rows: used }

  const minutes = SPANS[ui.timeline.span] ?? 10
  text(
    frame,
    inner.x,
    y,
    `${focused ? "▸ " : ""}replies · last ${spanLabel(minutes)}`,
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

  // The context, as a sawtooth: it climbs with each reply and drops at each compaction.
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
    const color = gaugeColor(ratio)
    const x = x0 + column
    for (let row = 0; row < chartRows; row++) {
      const part = Math.min(8, Math.max(0, level - row * 8))
      if (part) {
        text(frame, x, y + chartRows - row, BLOCKS[part] ?? "█", { fg: color }, inner)
      }
    }
    if (cut) {
      text(frame, x, y + 1, "✂", { fg: VIOLET, bold: true }, inner)
    }
  }
  if (named) {
    text(frame, inner.x, y + chartRows, "context", { fg: FAINT }, inner)
  }

  // A lane per session: reading the prompt until the first token, then writing.
  const picked = pickedTurn(primary)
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
      if (one.end < start) {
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
      const chosen = one === picked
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
    if (lane === 0) {
      const since = liveSince(model)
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
  const shown = hovered ?? (picked ? { turn: picked, work: primary } : undefined)
  if (shown && shown.turn.end >= start) {
    const column = Math.min(columns - 1, columnOf(shown.turn.end, start, span, columns))
    text(frame, x0 + Math.max(0, column), axis, "▲", { fg: TEAL, bold: true }, inner)
  }
  // The labels go over the marker, so the time always reads.
  text(frame, x0, axis, `${spanLabel(minutes)} ago`, { fg: FAINT }, inner)
  text(frame, x0 + Math.floor(columns / 2) - 1, axis, spanLabel(minutes / 2), { fg: FAINT }, inner)
  text(frame, x0 + columns - 3, axis, "now", { fg: FAINT }, inner)
  const line = shown
    ? readout(shown.turn, shown.work)
    : focused
      ? "←→ pick a reply · + - zoom · esc let go"
      : summary(primary, start)
  text(frame, inner.x, axis + 1, truncate(line, inner.columns), { fg: shown ? TEXT : FAINT }, inner)
  return used
}

/**
 * The newest replies and compactions of every session working a model, a line each, newest
 * first, under a header: when, whose, how long, the first token, tokens out and how fast, the
 * context, and what came next. The picked reply is highlighted. Returns the rows it took.
 */
function drawReplies(frame: Frame, inner: Rect, y: number, rows: number, model: LocalModel) {
  const sessions = worksOf(model)
  if (!sessions.length || rows < 3) {
    return 0
  }
  const events: { at: number; work: AgentWork; turn?: Turn; before: number; after: number }[] = []
  for (const work of sessions) {
    for (const turn of work.turns) {
      events.push({ at: turn.end, work, turn, before: 0, after: 0 })
    }
    for (const one of work.compactions) {
      events.push({ at: one.at, work, before: one.before, after: one.after })
    }
  }
  events.sort((a, b) => b.at - a.at)
  const picked = pickedTurn(sessions[0])
  // With one session, the name is the story's and the lane's: no column of its own.
  const nameWidth = sessions.length > 1 ? Math.max(10, Math.min(36, inner.columns - 62)) : 0
  const header = `${"time".padEnd(10)}${nameWidth ? "session".padEnd(nameWidth) : ""}${"took".padStart(7)}${"first".padStart(8)}${"out".padStart(7)}${"tok/s".padStart(7)}${"ctx".padStart(8)}  then`
  text(frame, inner.x, y, truncate(header, inner.columns), { fg: FAINT }, inner)
  let row = 1
  for (const event of events) {
    if (row >= rows) {
      break
    }
    const time = localTime(event.at)
    const when = `${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`.padEnd(10)
    const name = nameWidth ? truncate(event.work.name, nameWidth - 2).padEnd(nameWidth) : ""
    const ly = y + row++
    const turn = event.turn
    if (!turn) {
      const x = text(frame, inner.x, ly, when + name, { fg: MUTED }, inner)
      text(
        frame,
        x,
        ly,
        `✂ compacted ${short(event.before)} → ${short(event.after)}`,
        { fg: VIOLET },
        inner,
      )
      continue
    }
    const chosen = turn === picked
    const rate = turnRate(turn)
    const line = turn.ms
      ? `${when}${name}${`${(turn.ms / 1000).toFixed(1)}s`.padStart(7)}${`${(turn.ttft / 1000).toFixed(1)}s`.padStart(8)}${short(turn.output).padStart(7)}${(rate ? rate.toFixed(0) : "").padStart(7)}${short(turn.context).padStart(8)}  ${turn.stop === "toolUse" ? "tool" : turn.stop === "stop" ? "done" : turn.stop}`
      : `${when}${name}× stopped`
    text(
      frame,
      inner.x,
      ly,
      truncate(line, inner.columns),
      {
        fg: chosen ? TEAL : turn.ms ? TEXT : RED,
        bold: chosen,
        bg: chosen ? "#13302c" : undefined,
      },
      inner,
    )
  }
  return row
}

/** The keys the timeline takes when it has the focus: pick a reply, zoom, let go. */
function timelineKeys(key: Key) {
  const model = models.get(pick.id) ?? [...models.values()][0]
  const work = model ? worksOf(model)[0] : undefined
  const count = work?.turns.length ?? 0
  if (matchesShortcut(key, "left") || matchesShortcut(key, "h")) {
    ui.timeline.cursor = Math.min(count - 1, ui.timeline.cursor + 1)
    return true
  }
  if (matchesShortcut(key, "right") || matchesShortcut(key, "l")) {
    ui.timeline.cursor = Math.max(ui.timeline.cursor > 0 ? 0 : -1, ui.timeline.cursor - 1)
    return true
  }
  if (matchesShortcut(key, "escape") && ui.timeline.cursor >= 0) {
    ui.timeline.cursor = -1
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

export { drawNow, drawReplies, drawTurns, lastMeasured, storyOf, timelineKeys, zoomKeys }
