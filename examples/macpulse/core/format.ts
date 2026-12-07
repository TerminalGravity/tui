import { localTime } from "./clock.ts"

function bytes(value: number, digits = 1) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"]
  let at = 0
  let n = value
  while (Math.abs(n) >= 1024 && at < units.length - 1) {
    n /= 1024
    at++
  }
  return `${n.toFixed(at === 0 ? 0 : digits)} ${units[at]}`
}

function duration(seconds: number) {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  return `${d ? `${d}d ` : ""}${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`
}

function big(value: number) {
  const names: [number, string][] = [
    [1e18, "quintillion"],
    [1e15, "quadrillion"],
    [1e12, "trillion"],
    [1e9, "billion"],
    [1e6, "million"],
    [1e3, "thousand"],
  ]
  for (const [size, name] of names) {
    if (value >= size) {
      return `${(value / size).toFixed(1)} ${name}`
    }
  }
  return value.toFixed(0)
}

function signed64(raw: string) {
  const value = BigInt(raw)
  return Number(value >= 1n << 63n ? value - (1n << 64n) : value)
}

function etimeSeconds(value: string) {
  const [days, clock] = value.includes("-") ? value.split("-") : ["0", value]
  const parts = (clock ?? "").split(":").map(Number).toReversed()
  return Number(days) * 86400 + (parts[0] ?? 0) + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600
}

function short(value: number) {
  return value >= 1e6
    ? `${(value / 1e6).toFixed(1)}M`
    : value >= 1e3
      ? `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}K`
      : String(Math.round(value))
}

// Context sizes are powers of two: 32768 is 32K.
function tokens(value: number) {
  return value >= 1048576 && value % 1048576 === 0
    ? `${value / 1048576}M`
    : value >= 1024 && value % 1024 === 0
      ? `${value / 1024}K`
      : short(value)
}

function compactDuration(seconds: number) {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${Math.floor(seconds)}s`
}

function json<T>(value: string) {
  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function monthDay(ms: number) {
  const date = localTime(ms)
  return `${MONTHS[date.month]} ${date.day}`
}

/** `claude-opus-5-5` reads as `opus 5.5`. */
function shortModel(model: string) {
  const claude = model.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/)
  return claude ? `${claude[1]} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}` : model || "?"
}

function ago(ms: number) {
  const seconds = Math.max(0, ms / 1000)
  return seconds < 5
    ? "now"
    : seconds < 60
      ? `${Math.floor(seconds)}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : `${Math.floor(seconds / 3600)}h`
}

function wrapText(value: string, width: number) {
  const words = value.split(" ")
  const out: string[] = []
  let line = ""
  for (const word of words) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) {
    out.push(line)
  }
  return out
}

function pad(value: number) {
  return String(value).padStart(2, "0")
}

export {
  ago,
  big,
  bytes,
  compactDuration,
  duration,
  etimeSeconds,
  json,
  median,
  monthDay,
  pad,
  short,
  shortModel,
  signed64,
  tokens,
  wrapText,
}
