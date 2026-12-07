import { SELF } from "../core/host.ts"
import { act, actMode, told } from "../core/io.ts"
import { type AppUsage } from "../core/state.ts"
import { parents } from "./processes.ts"

// Quitting apps. macpulse never offers to quit macOS's own processes, nor what it runs inside:
// its shell, its terminal, an agent's session. Every quit goes through act(), so a fixture or a
// dry run records it instead.

/** The processes macpulse runs inside, up to launchd, from the last process sample. */
function ancestors() {
  const found = new Set<number>()
  let pid = parents.get(SELF) ?? 0
  for (let depth = 0; pid > 1 && depth < 32; depth++) {
    found.add(pid)
    pid = parents.get(pid) ?? 0
  }
  return found
}

/** Whether macpulse runs inside it, so quitting it would end macpulse too. */
function hostsMacpulse(app: AppUsage) {
  const around = ancestors()
  return app.name === "macpulse" || app.pids.some((pid) => around.has(pid))
}

/** Whether macpulse may offer to quit it: never the system's, nor what it runs in. */
function quittable(app: AppUsage) {
  return !app.system && !hostsMacpulse(app)
}

/** Why an app can't be quit from here. */
function refusal(app: AppUsage) {
  return hostsMacpulse(app) ? `macpulse runs in ${app.name}` : `${app.name} belongs to macOS`
}

/**
 * Asks an app to quit as its Dock menu would, so it can save its work first; one that isn't an
 * .app gets SIGTERM. Resolves to whether it worked and what happened, in words.
 */
async function quitApp(app: AppUsage) {
  if (!quittable(app)) {
    return { ok: false, text: refusal(app) }
  }
  if (app.bundle) {
    // The path goes in as an argument, so no name can change the script.
    const done = await act({
      what: `quit ${app.name}`,
      kind: "run",
      command: "osascript",
      args: [
        "-e",
        "on run argv",
        "-e",
        "tell application (POSIX file (item 1 of argv) as text) to quit",
        "-e",
        "end run",
        app.bundle,
      ],
    })
    return {
      ok: done.ok,
      text: told(
        done.mode,
        done.ok ? `asked ${app.name} to quit` : `${app.name} didn't quit`,
        `quit ${app.name}`,
      ),
    }
  }
  const sent = await Promise.all(
    app.pids.map((pid) =>
      act({ what: `quit ${app.name} (pid ${pid})`, kind: "signal", pid, signal: "SIGTERM" }),
    ),
  )
  const refused = sent.filter((done) => !done.ok).length
  const did =
    refused === sent.length
      ? `not allowed to quit ${app.name}`
      : `quit ${app.name}${refused ? ` (${refused} refused)` : ""}`
  return {
    ok: refused < sent.length,
    text: told(actMode(), did, `quit ${app.name}`),
  }
}

export { hostsMacpulse, quitApp, quittable, refusal }
