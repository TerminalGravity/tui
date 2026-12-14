import { type Color, type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { bytes } from "../core/format.ts"
import { AMBER, FAINT, GREEN, MUTED, RED, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { type Agent, agents, GATEWAY_PORT, servers, training } from "../sources/trading.ts"
import { panel } from "./widgets.ts"

/** Rows the trading panel needs, its box included. */
const TRADING_ROWS = 3 * agents.length + 5

function money(value: number) {
  return `${value < 0 ? "-" : "+"}$${Math.abs(value).toFixed(2)}`
}

function dot(up: boolean) {
  const color: Color = up ? GREEN : RED
  return { mark: up ? "●" : "○", color }
}

function tag(label: string, color: Color) {
  return { label, color }
}

function drawAgent(frame: Frame, inner: Rect, y: number, agent: Agent) {
  const job = dot(agent.pid > 0)
  let x = text(frame, inner.x, y, agent.name.padEnd(10), { fg: TEXT, bold: true }, inner)
  x = text(frame, x, y, job.mark, { fg: job.color }, inner)
  x = text(
    frame,
    x + 1,
    y,
    agent.pid > 0 ? "up" : agent.loaded ? "stopped" : "not loaded",
    { fg: MUTED },
    inner,
  )
  if (!agent.journal) {
    text(frame, x + 2, y, "no journal today", { fg: FAINT }, inner)
    return
  }
  const state = agent.ended
    ? tag(`ended ${agent.ended}`, MUTED)
    : !agent.started
      ? tag("starting", MUTED)
      : agent.enabled
        ? tag("trading on", GREEN)
        : tag(`BLOCKED ${agent.blocked}`, RED)
  x = text(frame, x + 2, y, state.label, { fg: state.color, bold: !agent.enabled }, inner)
  const cycle = agent.latency ? `cycle ${(agent.latency / 1000).toFixed(1)}s` : ""
  const at = inner.x + inner.columns - cycle.length
  if (cycle && at > x + 1) {
    text(frame, at, y, cycle, { fg: FAINT }, inner)
  }

  if (agent.decisionAt) {
    let dx = text(frame, inner.x + 2, y + 1, agent.decisionAt.slice(0, 5), { fg: FAINT }, inner)
    dx = text(
      frame,
      dx + 1,
      y + 1,
      agent.action,
      { fg: agent.action === "hold" ? MUTED : TEAL, bold: true },
      inner,
    )
    text(frame, dx + 1, y + 1, agent.reason, { fg: MUTED }, inner)
  } else {
    text(frame, inner.x + 2, y + 1, "no decision yet", { fg: FAINT }, inner)
  }

  const position = agent.open[agent.open.length - 1]
  let px = inner.x + 2
  px = position
    ? text(
        frame,
        px,
        y + 2,
        `open ${position.strike}${position.right.slice(0, 1)} @ ${position.fill.toFixed(2)}`,
        { fg: AMBER, bold: true },
        inner,
      )
    : text(frame, px, y + 2, "flat", { fg: MUTED }, inner)
  px = text(
    frame,
    px,
    y + 2,
    ` · ${agent.entries} ${agent.entries === 1 ? "entry" : "entries"} · ${agent.closed} closed `,
    { fg: MUTED },
    inner,
  )
  px = text(
    frame,
    px,
    y + 2,
    money(agent.pnl),
    { fg: agent.pnl > 0 ? GREEN : agent.pnl < 0 ? RED : MUTED, bold: true },
    inner,
  )
  if (agent.errors) {
    text(frame, px, y + 2, ` · ${agent.errors} err`, { fg: AMBER, bold: true }, inner)
  }
}

function drawServers(frame: Frame, inner: Rect, y: number) {
  let x = text(frame, inner.x, y, "servers".padEnd(10), { fg: MUTED }, inner)
  const casey = dot(servers.casey.up)
  x = text(frame, x, y, casey.mark, { fg: casey.color }, inner)
  x = text(frame, x + 1, y, "casey lora :8091", { fg: TEXT }, inner)
  const omlx = dot(servers.omlx.up)
  x = text(frame, x + 3, y, omlx.mark, { fg: omlx.color }, inner)
  x = text(frame, x + 1, y, "oMLX", { fg: TEXT }, inner)
  if (servers.omlx.up) {
    const share = servers.omlx.ceiling ? servers.omlx.memory / servers.omlx.ceiling : 0
    x = text(
      frame,
      x + 1,
      y,
      `${bytes(servers.omlx.memory, 0)}/${bytes(servers.omlx.ceiling, 0)}`,
      { fg: share > 0.9 ? AMBER : MUTED },
      inner,
    )
    text(frame, x + 1, y, servers.omlx.models.join(", "), { fg: FAINT }, inner)
  }
  let gx = text(frame, inner.x, y + 1, "gateway".padEnd(10), { fg: MUTED }, inner)
  if (servers.gateway.checked) {
    const gateway = dot(servers.gateway.up)
    gx = text(frame, gx, y + 1, gateway.mark, { fg: gateway.color }, inner)
    text(
      frame,
      gx + 1,
      y + 1,
      `omarchy paper :${GATEWAY_PORT} ${servers.gateway.up ? "reachable" : "unreachable"}`,
      { fg: servers.gateway.up ? TEXT : RED },
      inner,
    )
  } else {
    text(frame, gx, y + 1, "not checked yet", { fg: FAINT }, inner)
  }
}

function drawTraining(frame: Frame, inner: Rect, y: number) {
  let x = text(frame, inner.x, y, "fine-tune".padEnd(10), { fg: MUTED }, inner)
  if (!training.log) {
    text(frame, x, y, "no runs", { fg: FAINT }, inner)
    return
  }
  x = text(frame, x, y, training.run, { fg: VIOLET, bold: true }, inner)
  const state = training.running
    ? tag("training", GREEN)
    : training.finished
      ? tag("done", MUTED)
      : tag("stopped", AMBER)
  x = text(frame, x + 1, y, state.label, { fg: state.color }, inner)
  const parts = [
    training.total
      ? `${training.done}/${training.total} ${Math.floor((training.done / training.total) * 100)}%`
      : "",
    Number.isFinite(training.loss) ? `loss ${training.loss.toFixed(3)}` : "",
    Number.isFinite(training.valLoss) ? `val ${training.valLoss.toFixed(3)}` : "",
    training.pace ? `${training.pace.toFixed(1)}s/it` : "",
    training.running && training.eta ? `eta ${training.eta}` : "",
  ].filter(Boolean)
  text(frame, x + 1, y, parts.join(" · "), { fg: MUTED }, inner)
}

function drawTrading(frame: Frame, rect: Rect) {
  const total = agents.reduce((sum, agent) => sum + agent.pnl, 0)
  const blocked = agents.some(
    (agent) => agent.journal && agent.started && !agent.enabled && !agent.ended,
  )
  const inner = panel(
    frame,
    rect,
    `Trading · paper · ${money(total)}`,
    blocked ? RED : total < 0 ? RED : GREEN,
  )
  let y = inner.y
  const bottom = inner.y + inner.rows
  for (const agent of agents) {
    if (y + 3 > bottom) {
      return
    }
    drawAgent(frame, inner, y, agent)
    y += 3
  }
  if (y + 2 <= bottom) {
    drawServers(frame, inner, y)
    y += 2
  }
  if (y < bottom) {
    drawTraining(frame, inner, y)
  }
}

export { drawServers, drawTraining, drawTrading, money, TRADING_ROWS }
