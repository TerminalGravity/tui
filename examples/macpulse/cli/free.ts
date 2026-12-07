import { sampleOnce } from "../app.ts"
import { actMode } from "../core/io.ts"
import { bytes } from "../core/format.ts"
import { type AppUsage, info, state } from "../core/state.ts"
import { quitWorthy } from "../sources/processes.ts"
import { quitApp, quittable } from "../sources/quit.ts"
import { browsers } from "../sources/tracing/browsers.ts"
import { sampleMemory } from "../sources/system/memory.ts"
import {
  ask,
  bad,
  type Choice,
  confirmPrompt,
  good,
  INDENT,
  type Line,
  multiselectPrompt,
  PLAIN,
  quiet,
  say,
  STRONG,
  warn,
} from "./prompts.ts"

// Apps smaller than this give back too little to be worth a question.
const SMALLEST = 256 * 1024 ** 2
const MOST = 8

function freeMemory() {
  return Math.max(0, info.memory - state.mem.used)
}

// Agents' browsers say whose they are, since closing them stops that agent's work.
function label(app: AppUsage) {
  if (app.name === "agent-browser" && browsers.sessions) {
    const agents = [...new Set(browsers.groups.map((group) => group.agent))].join(", ")
    return `agent-browser · ${browsers.sessions} sessions${agents ? ` for ${agents}` : ""}`
  }
  return app.count > 1 ? `${app.name} ×${app.count}` : app.name
}

/** What a run that can't act says first: a dry run, or a fixture standing in for the Mac. */
function notActing() {
  const mode = actMode()
  return mode === "dry-run"
    ? " · dry run: nothing will quit"
    : mode === "fixture"
      ? " · fixture: quits are recorded, not run"
      : ""
}

/** Asks which of the apps holding the most memory to quit, then asks each one to quit. */
async function free() {
  await sampleOnce()
  const before = freeMemory()
  const candidates = state.procs
    .filter((app) => quittable(app) && !app.model && app.memory >= SMALLEST)
    .toSorted((a, b) => b.memory - a.memory || a.name.localeCompare(b.name))
    .slice(0, MOST)
  const tight = before / info.memory < 0.15 || state.mem.swapping > 0
  const pad = " ".repeat(INDENT)
  await say([
    [
      [pad, PLAIN],
      [`${bytes(before)} free`, tight ? warn : good],
      [` of ${bytes(info.memory, 0)}`, quiet],
      [state.mem.swapping > 0 ? ` · paging ${bytes(state.mem.swapping)}/s` : "", warn],
      [notActing(), quiet],
    ],
    [],
  ])
  if (!candidates.length) {
    await say([
      [
        [pad, PLAIN],
        ["Nothing big to quit: no app holds 256 MB that macOS doesn't.", quiet],
      ],
    ])
    return 0
  }
  const items: Choice[] = candidates.map((app) => ({
    value: app.name,
    label: label(app),
    note: bytes(app.memory, app.memory >= 10 * 1024 ** 3 ? 0 : 1),
  }))
  // When memory is short, the apps the dashboard marks ↓ start checked.
  const checked = tight
    ? candidates
        .filter(quitWorthy)
        .slice(0, 2)
        .map((app) => app.name)
    : []
  const names = await ask<readonly string[]>((done) =>
    multiselectPrompt("Quit", items, checked, done),
  )
  if (names === null) {
    return 130
  }
  const chosen = candidates.filter((app) => names.includes(app.name))
  const total = chosen.reduce((sum, app) => sum + app.memory, 0)
  const count = chosen.length
  const go = await ask<boolean>((done) =>
    confirmPrompt(
      "Confirm",
      `Quit ${count} app${count === 1 ? "" : "s"} to free ~${bytes(total)}`,
      true,
      done,
    ),
  )
  if (!go) {
    return go === null ? 130 : 0
  }
  const results = await Promise.all(chosen.map((app) => quitApp(app)))
  const lines: Line[] = results.map((result) => [
    [pad, PLAIN],
    [result.ok ? "✓ " : "✗ ", result.ok ? good : bad],
    [result.text, PLAIN],
  ])
  if (actMode() === "real") {
    // Apps take a moment to save and go; memory is read again once they've had it.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2500)
    })
    await sampleMemory()
    const gained = freeMemory() - before
    lines.push(
      [],
      [
        [pad, PLAIN],
        [`${bytes(freeMemory())} free`, STRONG],
        [
          gained > 0
            ? `, ${bytes(gained)} more than before`
            : ", no more yet: an app may still be saving",
          quiet,
        ],
      ],
    )
  }
  await say(lines)
  return results.every((result) => result.ok) ? 0 : 1
}

export { free }
