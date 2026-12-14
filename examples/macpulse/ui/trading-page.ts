import {
  type Color,
  type Frame,
  type Rect,
  split,
  text,
  wrap,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { AMBER, FAINT, GREEN, MUTED, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import {
  type Agent,
  agents,
  clockSeconds,
  easternSeconds,
  type Position,
  type Trade,
} from "../sources/trading.ts"
import { drawServers, drawTraining, money } from "./trading.ts"
import { panel } from "./widgets.ts"

// The trading page: the whole screen for the paper agents. A session strip, one column per agent
// with its open position, today's trades, its decisions and what went wrong, and the plumbing.

/** "2h05m", "6m12s" or "40s"; "" when not a positive span. */
function span(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return ""
  }
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  if (hours) {
    return `${hours}h${String(minutes).padStart(2, "0")}m`
  }
  return minutes ? `${minutes}m${String(whole % 60).padStart(2, "0")}s` : `${whole}s`
}

/** "15:00 in 2h29m", or "15:00 passed" once it has. */
function until(clock: string, at: number) {
  const target = clockSeconds(clock)
  if (!Number.isFinite(target)) {
    return ""
  }
  const left = target - at
  return left > 0 ? `${clock.slice(0, 5)} in ${span(left)}` : `${clock.slice(0, 5)} passed`
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}

function hhmmss(seconds: number) {
  const whole = Math.floor(seconds)
  return `${twoDigits(Math.floor(whole / 3600))}:${twoDigits(Math.floor((whole % 3600) / 60))}:${twoDigits(whole % 60)}`
}

function pnlColor(value: number) {
  return value > 0 ? GREEN : value < 0 ? RED : MUTED
}

function contract(strike: number, right: string) {
  return `${Number.isInteger(strike) ? strike : strike.toFixed(1)}${right.slice(0, 1)}`
}

/** The plan every agent shares, from whichever journaled one. */
function sessionPlan() {
  const planned = agents.find((agent) => agent.entryCutoff || agent.flatten)
  return {
    start: planned?.windowStart || "09:45",
    end: planned?.windowEnd || "15:15",
    cutoff: planned?.entryCutoff || "15:00",
    flatten: planned?.flatten || "15:30",
  }
}

function drawSession(frame: Frame, rect: Rect, at: number) {
  const total = agents.reduce((sum, agent) => sum + agent.pnl, 0)
  const open = agents.reduce((sum, agent) => sum + agent.open.length, 0)
  const inner = panel(frame, rect, `Trading · paper · ${money(total)}`, pnlColor(total))
  const plan = sessionPlan()
  const y = inner.y
  let x = text(frame, inner.x, y, "ET", { fg: MUTED }, inner)
  x = text(frame, x + 1, y, hhmmss(at), { fg: TEXT, bold: true }, inner)
  const inWindow = at >= clockSeconds(plan.start) && at < clockSeconds(plan.end)
  const phase: { label: string; color: Color } =
    at < clockSeconds(plan.start)
      ? { label: `window opens ${until(plan.start, at)}`, color: MUTED }
      : inWindow
        ? { label: `in window ${plan.start}–${plan.end}`, color: GREEN }
        : at < clockSeconds(plan.flatten)
          ? { label: "window closed · exits only", color: AMBER }
          : { label: "flat by now", color: MUTED }
  x = text(frame, x + 2, y, phase.label, { fg: phase.color }, inner)
  const parts = [
    `entries close ${until(plan.cutoff, at)}`,
    `flatten ${until(plan.flatten, at)}`,
    `close ${until("16:00", at)}`,
  ]
  x = text(frame, x + 2, y, parts.join(" · "), { fg: MUTED }, inner)
  const day = money(total)
  const rx = inner.x + inner.columns - `${open} open · day ${day}`.length
  if (rx > x + 2) {
    let ox = text(frame, rx, y, `${open} open`, { fg: open ? AMBER : MUTED, bold: open > 0 }, inner)
    ox = text(frame, ox, y, " · day ", { fg: MUTED }, inner)
    text(frame, ox, y, day, { fg: pnlColor(total), bold: true }, inner)
  }
}

/** A line of wrapped text, at most `most` rows; returns the next free row. */
function paragraph(
  frame: Frame,
  inner: Rect,
  y: number,
  indent: number,
  body: string,
  color: Color,
  most: number,
) {
  const bottom = inner.y + inner.rows
  const lines = wrap(body, inner.columns - indent)
  for (let at = 0; at < Math.min(most, lines.length) && y < bottom; at++) {
    let line = lines[at] ?? ""
    if (at === most - 1 && lines.length > most) {
      line = `${line.slice(0, Math.max(0, inner.columns - indent - 1))}…`
    }
    text(frame, inner.x + indent, y, line, { fg: color }, inner)
    y++
  }
  return y
}

function heading(frame: Frame, inner: Rect, y: number, title: string, color: Color, note = "") {
  let x = text(frame, inner.x, y, title, { fg: color, bold: true }, inner)
  if (note) {
    x = text(frame, x + 2, y, note, { fg: MUTED }, inner)
  }
  return x
}

/**
 * Where the mark sits between the stop and the target, as a bar: the fill is a tick, the mark a dot.
 * Returns false when the plan has no stop or target to draw between.
 */
function drawRange(frame: Frame, inner: Rect, y: number, position: Position) {
  if (!position.stopPct || !position.targetPct) {
    return false
  }
  const stop = position.fill * (1 - position.stopPct)
  const target = position.fill * (1 + position.targetPct)
  const left = `stop ${stop.toFixed(2)} `
  const rightLabel = ` ${target.toFixed(2)} target`
  let x = text(frame, inner.x + 2, y, left, { fg: RED }, inner)
  const room = inner.columns - 2 - left.length - rightLabel.length
  if (room < 8) {
    return true
  }
  const place = (price: number) =>
    Math.round(Math.min(1, Math.max(0, (price - stop) / (target - stop))) * (room - 1))
  const fillAt = place(position.fill)
  const markAt = Number.isFinite(position.mark) ? place(position.mark) : -1
  for (let at = 0; at < room; at++) {
    const mark = at === markAt
    const glyph = mark ? "●" : at === fillAt ? "┃" : "─"
    const color = mark
      ? position.mark >= position.fill
        ? GREEN
        : RED
      : at === fillAt
        ? TEXT
        : at < fillAt
          ? "#5a2a2c"
          : "#264a2e"
    text(frame, x + at, y, glyph, { fg: color, bold: mark }, inner)
  }
  x += room
  text(frame, x, y, rightLabel, { fg: GREEN }, inner)
  return true
}

function drawPosition(frame: Frame, inner: Rect, y: number, agent: Agent, at: number) {
  const bottom = inner.y + inner.rows
  const position = agent.open[agent.open.length - 1]
  if (!position) {
    const note = agent.entryCutoff ? `new entries until ${agent.entryCutoff}` : ""
    heading(frame, inner, y, "FLAT", MUTED, note)
    y++
    if (agent.working && y < bottom) {
      y = drawWorking(frame, inner, y, agent)
    }
    return y
  }
  const kind = position.right.startsWith("C") ? "long call" : "long put"
  const held = span(at - clockSeconds(position.at))
  heading(
    frame,
    inner,
    y,
    `OPEN SPY ${contract(position.strike, position.right)} 0DTE ×${position.quantity}`,
    AMBER,
    [kind, `in ${position.at.slice(0, 8)}`, held ? `held ${held}` : ""].filter(Boolean).join(" · "),
  )
  y++
  if (y >= bottom) {
    return y
  }
  const cost = position.fill * 100 * position.quantity
  let x = text(frame, inner.x + 2, y, "fill", { fg: MUTED }, inner)
  x = text(frame, x + 1, y, position.fill.toFixed(2), { fg: TEXT, bold: true }, inner)
  x = text(
    frame,
    x + 1,
    y,
    `($${cost.toFixed(0)} + $${position.fee.toFixed(2)} fee)`,
    { fg: MUTED },
    inner,
  )
  if (Number.isFinite(position.confidence)) {
    text(frame, x + 2, y, `conf ${position.confidence.toFixed(2)}`, { fg: MUTED }, inner)
  }
  y++
  if (y < bottom && drawRange(frame, inner, y, position)) {
    y++
  }
  if (y < bottom) {
    x = text(frame, inner.x + 2, y, "mark", { fg: MUTED }, inner)
    if (Number.isFinite(position.mark)) {
      const change = (position.mark - position.fill) * 100 * position.quantity
      const pct = position.fill ? (position.mark / position.fill - 1) * 100 : 0
      const quote = Number.isFinite(position.markAsk)
        ? `${position.mark.toFixed(2)}×${position.markAsk.toFixed(2)}`
        : `${position.mark.toFixed(2)} bid`
      x = text(frame, x + 1, y, quote, { fg: TEXT, bold: true }, inner)
      x = text(
        frame,
        x + 1,
        y,
        `${money(change)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`,
        { fg: pnlColor(change), bold: true },
        inner,
      )
      const age = span(at - clockSeconds(position.markAt))
      const spy = Number.isFinite(position.spy) ? `SPY ${position.spy.toFixed(2)} · ` : ""
      text(
        frame,
        x + 1,
        y,
        `${spy}${position.markFrom ? `${position.markFrom} trigger` : "as of"} ${position.markAt.slice(0, 8)}${age ? ` (${age} ago)` : ""}`,
        { fg: FAINT },
        inner,
      )
    } else {
      text(frame, x + 1, y, "no quote in the journal yet", { fg: FAINT }, inner)
    }
    y++
  }
  if (y < bottom) {
    const exits = [
      position.timeExit ? `time exit ${until(position.timeExit, at)}` : "",
      agent.flatten ? `flatten ${until(agent.flatten, at)}` : "",
    ].filter(Boolean)
    if (exits.length) {
      text(frame, inner.x + 2, y, exits.join(" · "), { fg: MUTED }, inner)
      y++
    }
  }
  if (agent.working && y < bottom) {
    y = drawWorking(frame, inner, y, agent)
  }
  if (position.reason && y < bottom) {
    text(frame, inner.x + 2, y, "thesis", { fg: VIOLET }, inner)
    y = paragraph(frame, inner, y, 9, position.reason, MUTED, 3)
  }
  return y
}

function drawWorking(frame: Frame, inner: Rect, y: number, agent: Agent) {
  const order = agent.working
  if (!order) {
    return y
  }
  const limit = Number.isFinite(order.limit) ? ` LMT ${order.limit.toFixed(2)}` : ""
  const label = `${order.tag || "order"} ${order.side}${limit} · ${order.status}`
  const x = text(frame, inner.x + 2, y, label, { fg: AMBER, bold: true }, inner)
  if (order.why) {
    text(frame, x + 1, y, order.why, { fg: MUTED }, inner)
  }
  return y + 1
}

function actionGlyph(action: string): { glyph: string; color: Color } {
  switch (action) {
    case "buy_call":
      return { glyph: "▲", color: GREEN }
    case "buy_put":
      return { glyph: "▼", color: RED }
    case "exit":
      return { glyph: "■", color: AMBER }
    case "hold":
      return { glyph: "·", color: MUTED }
    default:
      return { glyph: "?", color: FAINT }
  }
}

function drawDecisions(frame: Frame, inner: Rect, y: number, agent: Agent, at: number) {
  const bottom = inner.y + inner.rows
  const next =
    agent.cycleSeconds && agent.cycleAt
      ? clockSeconds(agent.cycleAt) + agent.cycleSeconds - at
      : Number.NaN
  const note = [
    agent.cycle ? `cycle ${agent.cycle}` : "",
    agent.latency ? `${(agent.latency / 1000).toFixed(1)}s` : "",
    Number.isFinite(next) && next > 0 ? `next in ${span(next)}` : "",
  ]
    .filter(Boolean)
    .join(" · ")
  heading(frame, inner, y, "LATEST", TEAL, note)
  y++
  if (y >= bottom) {
    return y
  }
  if (!agent.decisionAt) {
    text(frame, inner.x + 2, y, "no decision yet", { fg: FAINT }, inner)
    return y + 1
  }
  let x = text(frame, inner.x + 2, y, agent.decisionAt.slice(0, 5), { fg: FAINT }, inner)
  x = text(
    frame,
    x + 1,
    y,
    agent.action,
    { fg: agent.action === "hold" ? MUTED : TEAL, bold: true },
    inner,
  )
  if (Number.isFinite(agent.confidence)) {
    text(frame, x + 1, y, agent.confidence.toFixed(2), { fg: FAINT }, inner)
  }
  y = paragraph(frame, inner, y + 1, 2, agent.reason, MUTED, 3)
  if (y >= bottom || !agent.decisions.length) {
    return y
  }
  const room = Math.max(0, inner.columns - 2)
  const shown = agent.decisions.slice(-room)
  for (let index = 0; index < shown.length; index++) {
    const mark = actionGlyph(shown[index]?.action ?? "")
    text(frame, inner.x + 2 + index, y, mark.glyph, { fg: mark.color, bold: true }, inner)
  }
  y++
  if (y < bottom) {
    const counts = new Map<string, number>()
    for (const decision of agent.decisions) {
      counts.set(decision.action, (counts.get(decision.action) ?? 0) + 1)
    }
    const summary = [...counts]
      .toSorted((a, b) => b[1] - a[1])
      .map(([action, count]) => `${count} ${action}`)
      .join(" · ")
    text(frame, inner.x + 2, y, summary, { fg: FAINT }, inner)
    y++
  }
  return y
}

function tradeRow(frame: Frame, inner: Rect, y: number, trade: Trade) {
  const held = span(clockSeconds(trade.exitAt) - clockSeconds(trade.entryAt))
  const prices =
    Number.isFinite(trade.entry) && Number.isFinite(trade.exit)
      ? `${trade.entry.toFixed(2)}→${trade.exit.toFixed(2)}`
      : ""
  const why = trade.why.replace(/^exit_plan_/, "").replace(/^agent_/, "")
  let x = text(
    frame,
    inner.x + 2,
    y,
    `${trade.entryAt.slice(0, 5)}→${trade.exitAt.slice(0, 5)}`,
    { fg: FAINT },
    inner,
  )
  x = text(frame, x + 1, y, contract(trade.strike, trade.right).padEnd(5), { fg: TEXT }, inner)
  x = text(frame, x + 1, y, prices.padEnd(10), { fg: MUTED }, inner)
  x = text(frame, x + 1, y, held.padEnd(6), { fg: FAINT }, inner)
  x = text(frame, x + 1, y, why.padEnd(7), { fg: MUTED }, inner)
  const pnl = money(trade.pnl)
  const right = inner.x + inner.columns - pnl.length
  text(frame, Math.max(x + 1, right), y, pnl, { fg: pnlColor(trade.pnl), bold: true }, inner)
}

function drawDay(frame: Frame, inner: Rect, y: number, agent: Agent) {
  const bottom = inner.y + inner.rows
  const wins = agent.trades.filter((trade) => trade.pnl > 0).length
  const losses = agent.trades.filter((trade) => trade.pnl < 0).length
  const entries = agent.maxEntries ? `${agent.entries}/${agent.maxEntries}` : `${agent.entries}`
  const note = [
    `entries ${entries}`,
    `${agent.closed} closed`,
    agent.closed ? `${wins}W ${losses}L` : "",
    agent.fees ? `fees $${agent.fees.toFixed(2)}` : "",
    agent.lossStop ? `loss stop -$${agent.lossStop.toFixed(0)}` : "",
  ]
    .filter(Boolean)
    .join(" · ")
  const x = heading(frame, inner, y, "TODAY", TEAL, note)
  const pnl = money(agent.pnl)
  const right = inner.x + inner.columns - pnl.length
  if (right > x + 1) {
    text(frame, right, y, pnl, { fg: pnlColor(agent.pnl), bold: true }, inner)
  }
  y++
  if (agent.lossStop && agent.pnl < 0 && y < bottom) {
    const used = Math.min(1, -agent.pnl / agent.lossStop)
    text(
      frame,
      inner.x + 2,
      y,
      `${Math.round(used * 100)}% of the daily loss stop used`,
      { fg: used > 0.66 ? RED : AMBER, bold: true },
      inner,
    )
    y++
  }
  const room = Math.max(0, bottom - y)
  const shown = agent.trades.slice(-room)
  for (const trade of shown) {
    tradeRow(frame, inner, y, trade)
    y++
  }
  return y
}

function drawIssues(frame: Frame, inner: Rect, y: number, agent: Agent) {
  const bottom = inner.y + inner.rows
  const issues: { label: string; color: Color }[] = []
  if (agent.stranded) {
    issues.push({ label: "position stranded at the broker last session", color: RED })
  }
  if (agent.errors) {
    issues.push({
      label: `${agent.errors} model error${agent.errors === 1 ? "" : "s"} · ${agent.errorAt.slice(0, 5)} ${agent.lastError}`,
      color: AMBER,
    })
  }
  if (agent.rejects) {
    issues.push({
      label: `${agent.rejects} guard reject${agent.rejects === 1 ? "" : "s"} · last ${agent.lastReject}`,
      color: AMBER,
    })
  }
  if (agent.foreign || agent.strayFills) {
    issues.push({
      label: `shared account: ${agent.foreign} position${agent.foreign === 1 ? "" : "s"} not this agent's · ${agent.strayFills} fill${agent.strayFills === 1 ? "" : "s"} from other clients`,
      color: MUTED,
    })
  }
  heading(frame, inner, y, "ISSUES", issues.length ? AMBER : GREEN, issues.length ? "" : "none")
  y++
  for (const issue of issues) {
    if (y >= bottom) {
      break
    }
    y = paragraph(frame, inner, y, 2, issue.label, issue.color, 2)
  }
  return y
}

function drawAgentColumn(frame: Frame, rect: Rect, agent: Agent, at: number) {
  const state: { label: string; color: Color } = !agent.journal
    ? { label: "no journal today", color: MUTED }
    : agent.ended
      ? { label: `ended ${agent.ended}`, color: MUTED }
      : !agent.started
        ? { label: "starting", color: MUTED }
        : agent.enabled
          ? { label: "trading on", color: GREEN }
          : { label: `BLOCKED ${agent.blocked}`, color: RED }
  const inner = panel(
    frame,
    rect,
    `${agent.name} · ${state.label} · ${money(agent.pnl)}`,
    state.color === GREEN ? (pnlColor(agent.pnl) === RED ? RED : GREEN) : state.color,
  )
  let y = inner.y
  const bottom = inner.y + inner.rows
  const up = agent.pid > 0
  let x = text(frame, inner.x, y, up ? "●" : "○", { fg: up ? GREEN : RED }, inner)
  x = text(
    frame,
    x + 1,
    y,
    up ? `up pid ${agent.pid}` : agent.loaded ? "stopped" : "not loaded",
    { fg: MUTED },
    inner,
  )
  const identity = [agent.model, agent.prompt, agent.gitSha].filter(Boolean).join(" · ")
  text(frame, x + 2, y, identity, { fg: FAINT }, inner)
  y++
  if (!agent.journal) {
    return
  }
  if (y < bottom) {
    const levels = [
      Number.isFinite(agent.pdh) ? `PDH ${agent.pdh.toFixed(2)}` : "",
      Number.isFinite(agent.pdl) ? `PDL ${agent.pdl.toFixed(2)}` : "",
      Number.isFinite(agent.anchor) ? `strikes around ${agent.anchor.toFixed(0)}` : "",
    ].filter(Boolean)
    if (levels.length) {
      text(frame, inner.x, y, levels.join(" · "), { fg: FAINT }, inner)
      y++
    }
  }
  const sections = [
    () => drawPosition(frame, inner, y, agent, at),
    () => drawDecisions(frame, inner, y, agent, at),
    () => drawDay(frame, inner, y, agent),
    () => drawIssues(frame, inner, y, agent),
  ]
  for (const section of sections) {
    if (y + 1 >= bottom) {
      return
    }
    y = section() + 1
  }
}

function drawTradingPage(frame: Frame, rect: Rect) {
  const at = easternSeconds(now())
  const [session, columns, plumbing] = split(rect, "rows", [3, -1, 5])
  if (session) {
    drawSession(frame, session, at)
  }
  if (columns) {
    const parts = split(
      columns,
      "columns",
      agents.map(() => -1),
    )
    for (let index = 0; index < agents.length; index++) {
      const part = parts[index]
      const agent = agents[index]
      if (part && agent) {
        drawAgentColumn(frame, part, agent, at)
      }
    }
  }
  if (plumbing) {
    const inner = panel(frame, plumbing, "Plumbing", MUTED)
    drawServers(frame, inner, inner.y)
    if (inner.rows > 2) {
      drawTraining(frame, inner, inner.y + 2)
    }
  }
}

export { drawTradingPage, span }
