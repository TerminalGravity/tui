import { now } from "../../core/clock.ts"
import { historyFile } from "../../core/history.ts"
import { readText, writeText } from "../../core/io.ts"
import { state } from "../../core/state.ts"

// The GPU's busy share a minute at a time, for a day, saved next to the charts' history so the
// time page's GPU lane isn't empty after a launch. Plain text: a header with the first minute,
// then the values, -1 for a minute macpulse wasn't running.

/** The GPU's busy share each minute, 0 to 100, -1 for a minute not seen. */
const minutes = {
  /** The minute, counted from the epoch, of the first value. */
  start: 0,
  gpu: [] as number[],
  /** The minute being added up now, and what it adds up to so far. */
  current: 0,
  sum: 0,
  count: 0,
  loaded: false,
}

const DAY_MINUTES = 1440
const HEADER = "macpulse-minutes 1"

function minutesFile() {
  return historyFile().replace(/history\.txt$/, "minutes.txt")
}

/** The minutes as text: the header with the first minute, then the GPU's values. */
function minutesText() {
  const values = minutes.gpu.map((value) => String(Math.round(value))).join(" ")
  return `${HEADER} ${minutes.start}\ngpu ${values}\n`
}

/** Fills the minutes from saved text, keeping the day before `at`; how many minutes it read. */
function restoreMinutes(content: string, at: number) {
  const lines = content.split("\n")
  const head = (lines[0] ?? "").split(" ")
  const start = Number(head[2])
  const values = (lines[1] ?? "").trim().split(" ")
  if (`${head[0]} ${head[1]}` !== HEADER || !Number.isFinite(start) || values[0] !== "gpu") {
    return 0
  }
  const gpu = values.slice(1).map((value) => {
    const number = Number(value)
    return value && Number.isFinite(number) ? Math.max(-1, Math.min(100, number)) : -1
  })
  const minute = Math.floor(at / 60_000)
  const drop = Math.max(0, minute - DAY_MINUTES - start)
  minutes.start = start + drop
  minutes.gpu = gpu.slice(drop, Math.max(drop, minute - start))
  return minutes.gpu.length
}

/** Closes the minute being added up: its average goes on the end, minutes missed as -1. */
function closeMinute() {
  if (!minutes.count) {
    return
  }
  if (!minutes.gpu.length) {
    minutes.start = minutes.current
  }
  while (minutes.start + minutes.gpu.length < minutes.current) {
    minutes.gpu.push(-1)
  }
  if (minutes.start + minutes.gpu.length === minutes.current) {
    minutes.gpu.push((minutes.sum / minutes.count) * 100)
  }
  const over = minutes.gpu.length - DAY_MINUTES
  if (over > 0) {
    minutes.gpu.splice(0, over)
    minutes.start += over
  }
  minutes.sum = 0
  minutes.count = 0
}

/** Adds the GPU's busy share now to this minute; at a new minute, closes the last and saves. */
function sampleMinute() {
  const at = now()
  if (!minutes.loaded) {
    minutes.loaded = true
    try {
      restoreMinutes(readText(minutesFile()), at)
    } catch {
      // No minutes saved yet.
    }
  }
  const minute = Math.floor(at / 60_000)
  if (minutes.current && minute !== minutes.current) {
    closeMinute()
    try {
      writeText(minutesFile(), minutesText())
    } catch {
      // A read-only home only costs the minutes.
    }
  }
  minutes.current = minute
  minutes.sum += state.gpu.device
  minutes.count++
}

/** The GPU's average busy share over the minutes from `from` to `to`, 0 to 100; -1 when none was seen. */
function gpuBetween(from: number, to: number) {
  const first = Math.floor(from / 60_000)
  const last = Math.max(first, Math.ceil(to / 60_000) - 1)
  let sum = 0
  let count = 0
  for (let minute = first; minute <= last; minute++) {
    const live = minute === minutes.current && minutes.count > 0
    const value = live
      ? (minutes.sum / minutes.count) * 100
      : minute >= minutes.start
        ? (minutes.gpu[minute - minutes.start] ?? -1)
        : -1
    if (value >= 0) {
      sum += value
      count++
    }
  }
  return count ? sum / count : -1
}

export { gpuBetween, minutes, minutesFile, minutesText, restoreMinutes, sampleMinute }
