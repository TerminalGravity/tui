import { type Color, type Frame, type Rect, text } from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { duration, pad } from "../core/format.ts"
import { info } from "../core/state.ts"
import { AMBER, BLUE, GREEN, hexColor, MUTED, TEAL, TEXT } from "../core/theme.ts"
import { focus } from "../sources/focus.ts"

/**
 * The build channel to show beside the name, from MACPULSE_CHANNEL: amber for preview, blue for
 * dev, muted for any other name, and none for production or when the variable is unset.
 */
function channelBadge(value: string | undefined) {
  const name = (value ?? "").trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{0,15}$/.test(name) || name === "production" || name === "prod") {
    return null
  }
  const color: Color =
    name === "preview" ? AMBER : name === "dev" || name === "development" ? BLUE : MUTED
  return { label: name, color }
}

const CHANNEL = channelBadge(process.env.MACPULSE_CHANNEL)

function drawHeader(frame: Frame, rect: Rect) {
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 300)
  const dot = hexColor(0.2 + pulse * 0.8, 0.3 + pulse * 0.3, 0.6 + pulse * 0.4)
  let x = text(frame, rect.x + 1, rect.y, "◉", { fg: dot }, rect)
  x = text(frame, x + 1, rect.y, "macpulse", { fg: TEXT, bold: true }, rect)
  if (CHANNEL) {
    x = text(frame, x + 1, rect.y, CHANNEL.label, { fg: CHANNEL.color }, rect)
  }
  const parts = [
    info.host,
    info.model,
    info.chip,
    info.macos ? `macOS ${info.macos} (${info.build})` : "",
  ].filter(Boolean)
  x = text(frame, x + 2, rect.y, parts.join(" · "), { fg: MUTED }, rect)
  const time = now()
  const uptime = `up ${duration(time / 1000 - info.boot)}`
  const local = localTime(time)
  const hhmmss = `${pad(local.hours)}:${pad(local.minutes)}:${pad(local.seconds)}`
  const right = `${uptime}  ${hhmmss} `
  // What has your attention: the app in front.
  const front = focus.app === "away" ? "away · screen locked" : focus.app ? `▸ in ${focus.app}` : ""
  const frontX = rect.x + rect.columns - right.length - front.length - 3
  if (front && frontX > x + 2) {
    text(frame, frontX, rect.y, front, { fg: focus.app === "away" ? MUTED : TEAL }, rect)
  }
  if (rect.columns - right.length > x + 2) {
    const y = rect.y
    text(frame, rect.x + rect.columns - right.length, y, uptime, { fg: GREEN }, rect)
    text(
      frame,
      rect.x + rect.columns - hhmmss.length - 1,
      y,
      hhmmss,
      { fg: TEXT, bold: true },
      rect,
    )
  }
}

export { channelBadge, drawHeader }
