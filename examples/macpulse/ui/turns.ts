import {
  type Color,
  type Frame,
  type Rect,
  rgb,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { compactDuration, short, tokens } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, RED, TEAL, TEXT } from "../core/theme.ts"
import { type LocalModel, models } from "../sources/models/model.ts"
import { gpuOf, statusOf } from "../sources/models/status.ts"
import { activity } from "../sources/tracing/activity.ts"
import { type AgentWork, sinceLast, turnRate, workOf } from "../sources/tracing/turns.ts"

// The work a model is doing for an agent, told as a story: who asks, which model answers, how
// full the conversation is and how often it has been squeezed. Below it, in the models panel,
// each reply on a timeline: reading the prompt, then writing, with the gaps between replies the
// agent's own time, running tools.

/** How long a story stays up after the last reply. */
const STORY_SECONDS = 15 * 60

/** The timeline's span, ten minutes up to now. */
const WINDOW = 10 * 60 * 1000

const BLOCKS = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]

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

/** The colour a context this full calls for: teal, amber from 75%, red from 90%. */
function gaugeColor(ratio: number) {
  return ratio >= 0.9 ? RED : ratio >= 0.75 ? AMBER : TEAL
}

function drawStory(frame: Frame, rect: Rect) {
  const story = storyOf()
  if (!story) {
    return
  }
  const { model, work, live } = story
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
  const y = rect.y
  text(frame, rect.x, y, "▌", { fg: live ? GREEN : TEAL }, rect)
  text(frame, rect.x, y + 1, "▌", { fg: live ? GREEN : TEAL }, rect)
  let x = text(
    frame,
    rect.x + 2,
    y,
    live ? "▶ " : "◦ ",
    { fg: live ? rgb(pulse * 0.4, 0.55 + pulse * 0.45, 0.45) : FAINT, bold: true },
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
    truncate(model.name, Math.max(4, right - x - via.length - 4)),
    { fg: TEXT },
    rect,
  )
  text(frame, x, y, ` · ${via}`, { fg: FAINT }, rect)
  text(frame, right, y, phase, { fg: phaseColor, bold: live }, rect)

  // The second line: how full the conversation is, how often it was squeezed, how fast it goes.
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
      text: `compacted ${work.compacted}×${age}${squeeze ? `, last ${short(squeeze.before)} → ${short(squeeze.after)}` : ""}`,
      color: work.compacted >= 3 ? PINK : MUTED,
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
  const gpu = gpuOf(model)
  if (gpu > 0.05) {
    parts.push({ text: `GPU ${(gpu * 100).toFixed(0)}%`, color: MUTED })
  }
  const fan = state.fans.reduce((most, one) => Math.max(most, one.max ? one.rpm / one.max : 0), 0)
  if (fan > 0.4) {
    parts.push({ text: `fans ${(fan * 100).toFixed(0)}%`, color: fan > 0.75 ? AMBER : MUTED })
  }
  for (const part of parts) {
    x = text(frame, x, y + 1, " · ", { fg: FAINT }, rect)
    x = text(frame, x, y + 1, part.text, { fg: part.color }, rect)
  }
}

/** The column a moment falls in, on a timeline of `columns` cells ending now. */
function columnOf(time: number, start: number, columns: number) {
  return Math.floor(((time - start) / WINDOW) * columns)
}

/**
 * The last ten minutes of an agent's replies: a legend; the context it carried, `tall` rows high,
 * with ✂ where it was compacted; each reply as ▒ reading then █ writing, × where one was stopped;
 * and the time. Returns the rows it took.
 */
function drawTurns(
  frame: Frame,
  inner: Rect,
  y: number,
  tall: number,
  model: LocalModel,
  work: AgentWork,
) {
  const columns = inner.columns
  const rows = Math.max(1, tall)
  const at = now()
  const start = at - WINDOW
  const cell = WINDOW / columns
  text(frame, inner.x, y, "replies · last 10m", { fg: FAINT }, inner)
  const legend = "▒ reading  █ writing  ✂ compacted  × stopped"
  text(frame, inner.x + columns - legend.length, y, legend, { fg: FAINT }, inner)

  // The context, as a sawtooth: it climbs with each reply and drops at each compaction.
  const most = model.ctx || work.turns.reduce((top, turn) => Math.max(top, turn.context), 1)
  let turn = 0
  let squeeze = 0
  let value = 0
  for (let column = 0; column < columns; column++) {
    const until = start + (column + 1) * cell
    let latest = 0
    while (turn < work.turns.length && (work.turns[turn]?.end ?? Infinity) <= until) {
      latest = Math.max(latest, work.turns[turn]?.end ?? 0)
      value = work.turns[turn]?.context ?? value
      turn++
    }
    let cut = false
    while (
      squeeze < work.compactions.length &&
      (work.compactions[squeeze]?.at ?? Infinity) <= until
    ) {
      const one = work.compactions[squeeze]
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
    const level = Math.max(1, Math.round(ratio * 8 * rows))
    const color = gaugeColor(ratio)
    const x = inner.x + column
    for (let row = 0; row < rows; row++) {
      const part = Math.min(8, Math.max(0, level - row * 8))
      if (part) {
        text(frame, x, y + rows - row, BLOCKS[part] ?? "█", { fg: color }, inner)
      }
    }
    if (cut) {
      text(frame, x, y + 1, "✂", { fg: PINK, bold: true }, inner)
    }
  }

  // Each reply: reading the prompt until the first token, then writing. A thin track between.
  const lane = y + rows + 1
  text(frame, inner.x, lane, "─".repeat(columns), { fg: "#262626" }, inner)
  for (const one of work.turns) {
    if (one.end < start) {
      continue
    }
    if (!one.ms) {
      const column = Math.min(columns - 1, columnOf(one.end, start, columns))
      text(frame, inner.x + column, lane, "×", { fg: RED, bold: true }, inner)
      continue
    }
    const begin = one.end - one.ms
    const first = columnOf(Math.max(start, begin), start, columns)
    const read = columnOf(Math.max(start, begin + one.ttft), start, columns)
    const last = Math.min(columns - 1, columnOf(one.end, start, columns))
    for (let column = Math.max(0, first); column <= last; column++) {
      const reading = column < read && column < last
      text(
        frame,
        inner.x + column,
        lane,
        reading ? "▒" : "█",
        { fg: reading ? AMBER : one.stop === "toolUse" ? TEAL : GREEN },
        inner,
      )
    }
  }
  const since = liveSince(model)
  if (since) {
    const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
    for (let column = Math.max(0, columnOf(since, start, columns)); column < columns; column++) {
      text(
        frame,
        inner.x + column,
        lane,
        "█",
        { fg: rgb(pulse * 0.4, 0.55 + pulse * 0.45, 0.45) },
        inner,
      )
    }
  }

  text(frame, inner.x, lane + 1, "10m ago", { fg: FAINT }, inner)
  text(frame, inner.x + Math.floor(columns / 2) - 1, lane + 1, "5m", { fg: FAINT }, inner)
  text(frame, inner.x + columns - 3, lane + 1, "now", { fg: FAINT }, inner)
  return rows + 3
}

export { drawStory, drawTurns, lastMeasured, storyOf }
