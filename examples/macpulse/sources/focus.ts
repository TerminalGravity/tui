import { run } from "../core/io.ts"
import { appOfPid } from "./processes.ts"

/** The app in front, as the apps panel names it: "" when unknown, "away" while the screen is locked. */
const focus = { pid: 0, app: "" }

/** The pid in `lsappinfo info -only pid` output, 0 when there's none. */
function pidOf(out: string) {
  return Number(out.match(/pid = (\d+)/)?.[1] ?? 0)
}

async function sampleFocus() {
  const asn = (await run("lsappinfo", ["front"])).trim()
  const pid = asn ? pidOf(await run("lsappinfo", ["info", "-only", "pid", asn])) : 0
  const app = pid ? (appOfPid.get(pid) ?? "") : ""
  focus.pid = pid
  focus.app = app === "loginwindow" ? "away" : app
}

export { focus, pidOf, sampleFocus }
