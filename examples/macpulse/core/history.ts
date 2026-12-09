import { now } from "./clock.ts"
import { readText, writeText } from "./io.ts"
import { mac, pushHistory, state } from "./state.ts"

// The charts' history, kept across launches so they aren't empty at the start. Plain lines of
// numbers: a header with when it was saved, then a ring's name and its values on each line.

const HEADER = "macpulse-history 1"
// Older than this, it's another session's story, not the last few minutes.
const FRESH = 10 * 60 * 1000

function historyFile() {
  const home = process.env.MACPULSE_HOME?.trim() || `${mac.home}/.local/share/macpulse`
  return `${home}/history.txt`
}

function rings() {
  const list: [string, number[]][] = [
    ["cpu", state.cpuHistory],
    ["gpu", state.gpuHistory],
    ["mem", state.memHistory],
    ["rx", state.rxHistory],
    ["tx", state.txHistory],
    ["watts", state.wattHistory],
    ["temps", state.tempHistory],
  ]
  return list
}

function digits(value: number) {
  return Math.abs(value) >= 100 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

/** The rings as text, saved at `at`. */
function historyText(at: number) {
  const lines = [`${HEADER} ${Math.round(at)}`]
  for (const [name, values] of rings()) {
    lines.push(`${name} ${values.map(digits).join(" ")}`.trimEnd())
  }
  return `${lines.join("\n")}\n`
}

/**
 * Fills the rings from saved text, when it was saved less than ten minutes before `at`. Only
 * finite numbers are taken, and the saved values go before any sampled since. Returns how many
 * rings it filled.
 */
function restoreHistory(content: string, at: number) {
  const lines = content.split("\n")
  const head = (lines[0] ?? "").split(" ")
  const saved = Number(head[2])
  if (`${head[0]} ${head[1]}` !== HEADER || !Number.isFinite(saved)) {
    return 0
  }
  if (at - saved > FRESH || saved > at + 60000) {
    return 0
  }
  const named = new Map(rings())
  let filled = 0
  for (const line of lines.slice(1)) {
    const [name = "", ...values] = line.trim().split(" ")
    const ring = named.get(name)
    if (!ring) {
      continue
    }
    named.delete(name)
    const since = ring.splice(0)
    for (const value of values) {
      const number = Number(value)
      if (value && Number.isFinite(number)) {
        pushHistory(ring, number)
      }
    }
    for (const value of since) {
      pushHistory(ring, value)
    }
    filled++
  }
  return filled
}

/** Loads the saved history, if it's recent. A missing or broken file is no history. */
function loadHistory() {
  try {
    return restoreHistory(readText(historyFile()), now())
  } catch {
    return 0
  }
}

/** Saves the rings; a fixture writes nothing. */
function saveHistory() {
  try {
    writeText(historyFile(), historyText(now()))
  } catch {
    // A read-only home only costs the history.
  }
}

export { historyFile, historyText, loadHistory, restoreHistory, saveHistory }
