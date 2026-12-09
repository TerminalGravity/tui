import { type Color, type Frame, type Rect, text, truncate } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { compactDuration, short, tokens } from "../core/format.ts"
import { state } from "../core/state.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { type LocalModel, models } from "../sources/models/model.ts"
import { omlx } from "../sources/models/omlx.ts"
import { gpuOf } from "../sources/models/status.ts"
import {
  type AgentWork,
  askedAt,
  type Sharing,
  sharingOf,
  triggerOf,
  turnRate,
  works,
} from "../sources/tracing/turns.ts"
import { tagColor, tagOf } from "./tags.ts"
import {
  contextNow,
  drawParts,
  gaugeColor,
  isLive,
  lastMeasured,
  liveOf,
  livePulse,
  runningTool,
  took,
} from "./turns.ts"

// The sessions band: when two or more agent sessions are open, a row for each, lined up, saying
// what it's doing now (writing, queued behind another, running a tool, waiting on you), how full
// its context is and how fast its last reply went; then a row for the model they share, with
// how much slower replies go while two run at once. What it says is worked out twice a second.

/** What a session is doing now, in a word or two, and how it's drawn. */
interface Doing {
  text: string
  color: Color
  mark: string
  live: boolean
  /** Its order in the band: what's happening first. */
  rank: number
}

interface SessionRow {
  work: AgentWork
  model: LocalModel | undefined
  doing: Doing
}

/** The span replies are compared over, sharing the model against having it alone. */
const SHARING_MS = 30 * 60_000
/** A session silent this long, and not waiting on anyone, drops out of the band. */
const QUIET_MS = 60 * 60_000

const band = {
  at: Number.NEGATIVE_INFINITY,
  rows: [] as SessionRow[],
  model: undefined as LocalModel | undefined,
  sharing: undefined as Sharing | undefined,
}

/** The model a session's replies come from, when it's loaded. */
function modelOfWork(work: AgentWork) {
  const name = work.model.toLowerCase()
  for (const model of models.values()) {
    if (model.name.toLowerCase() === name || model.clients.has(work.name)) {
      return model
    }
  }
  return undefined
}

/** The time of the session's latest reply, tool or message. */
function lastSign(work: AgentWork) {
  let latest = work.turns[work.turns.length - 1]?.end ?? 0
  for (const run of work.tools) {
    latest = Math.max(latest, run.end || run.start)
  }
  for (const at of work.asks) {
    latest = Math.max(latest, at)
  }
  return latest
}

function doingIs(words: string, color: Color, mark: string, live: boolean, rank: number) {
  const out: Doing = { text: words, color, mark, live, rank }
  return out
}

/**
 * What a session is doing. A session that handed the model a tool's result or a message, with no
 * reply since, is asking: writing when the model is at work and it's among the first to ask, else
 * queued, when oMLX says requests are waiting, the latest askers being the ones that wait.
 */
function doingOf(work: AgentWork, model: LocalModel | undefined, queued: boolean, at: number) {
  const running = runningTool(work)
  if (running) {
    return doingIs(`running ${running.name} · ${took(at - running.start)}`, TEAL, "●", true, 2)
  }
  const asked = askedAt(work)
  if (asked && queued) {
    return doingIs(`queued · ${took(at - asked)}`, AMBER, "◦", true, 1)
  }
  if (asked && model && isLive(model)) {
    const request = liveOf(model, work)
    if (request?.stalled) {
      return doingIs(`silent ${took(request.ms)}?`, AMBER, "▶", true, 0)
    }
    return doingIs(`${request?.reading ? "reading" : "writing"} · ${took(at - asked)}`, GREEN, "▶", true, 0)
  }
  if (asked) {
    return doingIs(`asking · ${took(at - asked)}`, TEAL, "◦", true, 1)
  }
  const last = work.turns[work.turns.length - 1]
  const since = compactDuration(Math.max(1, (at - lastSign(work)) / 1000))
  if (!last) {
    return doingIs("starting", FAINT, "◦", false, 4)
  }
  if (last.stop === "toolUse") {
    return doingIs(`between tools · ${since}`, TEAL, "◦", true, 2)
  }
  if (last.stop === "aborted") {
    return doingIs(`stopped ${since} ago`, MUTED, "◦", false, 4)
  }
  return doingIs(`waiting on you · ${since}`, AMBER, "◦", false, 3)
}

/** Works out the band at most twice a second. */
function refresh(at: number) {
  if (at > band.at && at - band.at < 500) {
    return
  }
  band.at = at
  const seen = new Set<string>()
  const open: AgentWork[] = []
  for (const work of works.values()) {
    if (seen.has(work.path) || !work.path) {
      continue
    }
    seen.add(work.path)
    open.push(work)
  }
  // Who is asking each model, the earliest first: oMLX serves them in that order.
  const askers = new Map<LocalModel, AgentWork[]>()
  const modelOf = new Map<AgentWork, LocalModel | undefined>()
  for (const work of open) {
    const model = modelOfWork(work)
    modelOf.set(work, model)
    if (model && askedAt(work) && !runningTool(work)) {
      askers.set(model, [...(askers.get(model) ?? []), work])
    }
  }
  const waiting = new Set<AgentWork>()
  for (const [model, asking] of askers) {
    const behind = model.owner === "oMLX" ? Math.min(omlx.waiting, asking.length - 1) : 0
    const order = asking.toSorted((a, b) => askedAt(a) - askedAt(b))
    for (let index = order.length - behind; index < order.length; index++) {
      const work = order[index]
      if (work) {
        waiting.add(work)
      }
    }
  }
  const rows: SessionRow[] = []
  for (const work of open) {
    const model = modelOf.get(work)
    const doing = doingOf(work, model, waiting.has(work), at)
    if (!doing.live && doing.rank !== 3 && at - lastSign(work) > QUIET_MS) {
      continue
    }
    rows.push({ work, model, doing })
  }
  band.rows = rows.toSorted(
    (a, b) => a.doing.rank - b.doing.rank || lastSign(b.work) - lastSign(a.work),
  )
  // The model most of them share, the one with the most sessions on it.
  const counts = new Map<LocalModel, number>()
  for (const row of rows) {
    if (row.model) {
      counts.set(row.model, (counts.get(row.model) ?? 0) + 1)
    }
  }
  band.model = undefined
  let most = 0
  for (const [model, count] of counts) {
    if (count > most) {
      most = count
      band.model = model
    }
  }
  const sharing = band.model ? rows.filter((row) => row.model === band.model) : []
  band.sharing =
    sharing.length > 1
      ? sharingOf(
          sharing.map((row) => row.work),
          SHARING_MS,
          at,
        )
      : undefined
}

/** How many agent sessions the band would show now; under two, the single story is told instead. */
function sessionCount() {
  refresh(now())
  return band.rows.length
}

/** "82K/~99K": the context against where it's compacted, else the model's window. */
function contextLabel(context: number, limit: number, trigger: boolean) {
  return `${short(context)}/${trigger ? `~${short(limit)}` : tokens(limit)}`
}

/** One session's row: mark, tag, what it's doing, its context, compactions, speed, then its title. */
function drawRow(frame: Frame, rect: Rect, y: number, row: SessionRow, tagWidth: number) {
  const { work, model, doing } = row
  const right = rect.x + rect.columns
  let x = rect.x + 2
  const markColor = doing.rank === 0 && doing.color === GREEN ? livePulse(frame) : doing.color
  x = text(frame, x, y, `${doing.mark} `, { fg: markColor, bold: true }, rect)
  const tag = tagOf(work)
  text(frame, x, y, truncate(tag, tagWidth), { fg: tagColor(work), bold: true }, rect)
  x += tagWidth + 1
  text(frame, x, y, truncate(doing.text, 22), { fg: doing.color, bold: doing.rank === 0 }, rect)
  x += 23
  if (x + 24 > right) {
    return
  }
  const context = contextNow(work)
  const trigger = triggerOf(work)
  const limit = trigger || model?.ctx || 0
  if (limit && context) {
    const ratio = Math.min(1, context / limit)
    const color = gaugeColor(ratio)
    const filled = Math.round(ratio * 8)
    for (let cell = 0; cell < 8; cell++) {
      text(frame, x + cell, y, cell < filled ? "▰" : "▱", { fg: cell < filled ? color : FAINT }, rect)
    }
    text(frame, x + 9, y, contextLabel(context, limit, trigger > 0), { fg: color }, rect)
  }
  x += 9 + 13
  if (x + 6 <= right && work.compacted) {
    text(
      frame,
      x,
      y,
      `✂${work.compacted}`,
      { fg: work.compacted >= 3 ? VIOLET : MUTED },
      rect,
    )
  }
  x += 5
  const measured = lastMeasured(work)
  const rate = measured ? turnRate(measured) : 0
  if (x + 9 <= right && rate) {
    text(frame, x, y, `${rate.toFixed(0).padStart(3)} tok/s`, { fg: TEXT }, rect)
  }
  x += 11
  if (x + 6 <= right && work.effort) {
    text(frame, x, y, truncate(work.effort, 6), { fg: MUTED }, rect)
  }
  x += 8
  if (x + 8 > right) {
    return
  }
  const rest = work.rest || work.title
  const where = work.project ? ` · ${work.project}` : ""
  const room = right - x
  if (rest.length + where.length <= room) {
    x = text(frame, x, y, rest, { fg: TEXT }, rect)
    text(frame, x, y, where, { fg: FAINT }, rect)
  } else if (rest && room > where.length + 12) {
    x = text(frame, x, y, truncate(rest, room - where.length), { fg: TEXT }, rect)
    text(frame, x, y, where, { fg: FAINT }, rect)
  } else {
    text(frame, x, y, truncate(rest || work.project, room), { fg: rest ? TEXT : FAINT }, rect)
  }
}

/** The shared model's row: what serves it, its queue, and the price of sharing it. */
function drawServer(frame: Frame, rect: Rect, y: number, hidden: number) {
  const model = band.model
  const parts: { text: string; color: Color }[] = []
  let x = rect.x + 4
  if (model) {
    const on = band.rows.filter((row) => row.model === model).length
    const via = model.owner === model.engine ? model.engine : `${model.engine} via ${model.owner}`
    x = text(frame, x, y, truncate(model.name, Math.max(8, rect.columns / 4)), { fg: PINK }, rect)
    parts.push({ text: via, color: FAINT })
    if (on > 1) {
      parts.push({ text: `shared by ${on}`, color: TEXT })
    }
    if (model.owner === "oMLX" && omlx.pid) {
      parts.push({
        text: `${omlx.active} active · ${omlx.waiting} waiting`,
        color: omlx.waiting ? AMBER : MUTED,
      })
    }
    const sharing = band.sharing
    if (sharing && sharing.sharedCount >= 2 && sharing.aloneCount >= 2 && sharing.alone > 0) {
      const slower = 1 - sharing.shared / sharing.alone
      parts.push({
        text: `${sharing.shared.toFixed(0)} tok/s while sharing vs ${sharing.alone.toFixed(0)} alone (30m)`,
        color: slower >= 0.2 ? AMBER : MUTED,
      })
    }
    if (model.owner === "oMLX" && omlx.cache) {
      parts.push({ text: `cache hit ${omlx.cache.toFixed(0)}%`, color: MUTED })
    }
    const gpu = gpuOf(model)
    if (gpu > 0.05) {
      parts.push({ text: `GPU ${(gpu * 100).toFixed(0)}%`, color: MUTED })
    }
  }
  const fan = state.fans.reduce((top, one) => Math.max(top, one.max ? one.rpm / one.max : 0), 0)
  if (fan > 0.4) {
    parts.push({ text: `fans ${(fan * 100).toFixed(0)}%`, color: fan > 0.75 ? AMBER : MUTED })
  }
  if (hidden > 0) {
    parts.unshift({ text: `+${hidden} more session${hidden > 1 ? "s" : ""}`, color: MUTED })
  }
  drawParts(frame, rect, x, y, parts)
}

/** Draws the band: a row per session, then the shared model's row when there's room for it. */
function drawSessions(frame: Frame, rect: Rect) {
  refresh(now())
  const live = band.rows.some((row) => row.doing.rank === 0)
  for (let row = 0; row < rect.rows; row++) {
    text(frame, rect.x, rect.y + row, "▌", { fg: live ? GREEN : FAINT }, rect)
  }
  const server = rect.rows >= 2 ? 1 : 0
  const shown = Math.min(band.rows.length, rect.rows - server)
  let tagWidth = 4
  for (const row of band.rows) {
    tagWidth = Math.max(tagWidth, Math.min(14, tagOf(row.work).length))
  }
  for (let index = 0; index < shown; index++) {
    const row = band.rows[index]
    if (row) {
      drawRow(frame, rect, rect.y + index, row, tagWidth)
    }
  }
  if (server) {
    drawServer(frame, rect, rect.y + shown, band.rows.length - shown)
  }
}

export { drawSessions, sessionCount }
