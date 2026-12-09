import {
  drawSparkline,
  type Frame,
  type Rect,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { ago, compactDuration, short, shortModel } from "../core/format.ts"
import { AMBER, BLUE, FAINT, GREEN, hexColor, MUTED, RED, TEXT } from "../core/theme.ts"
import { cloudFlow, codexLimit, localSavings, sessions } from "../sources/cloud.ts"
import { meterRow, panel } from "./widgets.ts"

function drawCloud(frame: Frame, rect: Rect) {
  const all = [...sessions.values()]
  const time = now()
  const working = all.filter((session) => time - session.updated < 30_000)
  const spend = all.reduce((sum, session) => sum + session.cost, 0)
  const title = `Cloud models · ${working.length} working${spend >= 0.01 ? ` · ~$${spend.toFixed(2)} today` : ""}`
  const inner = panel(frame, rect, title, BLUE)
  if (inner.rows < 1) {
    return
  }
  if (!all.length) {
    text(frame, inner.x, inner.y, "No cloud sessions today.", { fg: MUTED }, inner)
    text(
      frame,
      inner.x,
      inner.y + 1,
      "Claude Code and Codex sessions show up here.",
      { fg: FAINT },
      inner,
    )
    return
  }
  const bottom = inner.y + inner.rows
  const footer = Math.min(4, Math.max(0, inner.rows - 2))
  const active = all
    .filter((session) => time - session.updated < 15 * 60_000)
    .toSorted((a, b) => b.updated - a.updated)
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 200)
  let y = inner.y
  for (const session of active) {
    if (y >= bottom - footer) {
      break
    }
    const live = time - session.updated < 30_000
    const dot = live ? hexColor(0.3 * pulse, 0.5 + 0.2 * pulse, 0.7 + 0.3 * pulse) : FAINT
    text(frame, inner.x, y, live ? "●" : "○", { fg: dot }, inner)
    const doing = live ? session.activity || "thinking" : `idle ${ago(time - session.updated)}`
    const right = ` ${shortModel(session.model).padEnd(9)} ${truncate(doing, 13).padEnd(13)}`
    const nameWidth = Math.max(6, inner.columns - 2 - right.length)
    const name = `${session.agent ? "↳ " : ""}${session.title || session.project || session.app}`
    text(
      frame,
      inner.x + 2,
      y,
      truncate(name, nameWidth),
      { fg: live ? TEXT : MUTED, bold: live && !session.agent },
      inner,
    )
    const rightX = inner.x + inner.columns - right.length
    text(frame, rightX, y, ` ${shortModel(session.model).padEnd(9)}`, { fg: FAINT }, inner)
    text(frame, rightX + 11, y, truncate(doing, 13), { fg: live ? BLUE : FAINT }, inner)
    y++
  }
  if (!active.length && y < bottom - footer) {
    text(
      frame,
      inner.x,
      y++,
      `${all.length} sessions today, none in the last 15m`,
      { fg: FAINT },
      inner,
    )
  }

  // The footer, from the bottom up, as room allows: savings, the Codex limit, today, and flow.
  let row = bottom - 1
  const saved = localSavings()
  if (footer >= 1 && saved.out) {
    text(
      frame,
      inner.x,
      row--,
      `local ${short(saved.out)} tok out ≈ $${saved.cost.toFixed(2)} on Sonnet`,
      { fg: GREEN },
      inner,
    )
  }
  if (footer >= 2 && codexLimit.seen) {
    const resets =
      codexLimit.resets > time
        ? ` · resets ${compactDuration((codexLimit.resets - time) / 1000)}`
        : ""
    const span =
      codexLimit.window >= 10080
        ? "wk"
        : codexLimit.window >= 300
          ? `${Math.round(codexLimit.window / 60)}h`
          : "limit"
    const share = codexLimit.used / 100
    meterRow(
      frame,
      inner,
      row--,
      `codex ${span}`,
      share,
      `${codexLimit.used.toFixed(0)}%${resets}`,
      share > 0.8 ? RED : share > 0.5 ? AMBER : BLUE,
    )
  }
  const fresh = all.reduce((sum, session) => sum + session.input + session.written, 0)
  const cached = all.reduce((sum, session) => sum + session.cached, 0)
  const out = all.reduce((sum, session) => sum + session.output, 0)
  if (footer >= 3) {
    const hit = fresh + cached ? (cached / (fresh + cached)) * 100 : 0
    text(
      frame,
      inner.x,
      row--,
      `today ${short(fresh + cached)} in (${hit.toFixed(0)}% cached) · ${short(out)} out`,
      { fg: MUTED },
      inner,
    )
  }
  if (footer >= 4) {
    const rate = cloudFlow[cloudFlow.length - 1] ?? 0
    const flow = `${short(rate)} tok/min out`
    text(frame, inner.x + inner.columns - flow.length, row, flow, { fg: BLUE }, inner)
    drawSparkline(
      frame,
      { x: inner.x, y: row, columns: Math.max(0, inner.columns - flow.length - 1), rows: 1 },
      cloudFlow,
      {
        min: 0,
        style: { fg: BLUE },
      },
    )
  }
}

export { drawCloud }
