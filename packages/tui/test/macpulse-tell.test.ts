import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

// A notification goes out once however many macpulse channels run. A stand-in osascript, first on
// the PATH, writes down each time it's asked, so nothing reaches the screen.
const home = mkdtempSync(join(tmpdir(), "macpulse-tell-"))
const asked = join(home, "asked.txt")
writeFileSync(join(home, "osascript"), `#!/bin/sh\necho "$2" >> "${asked}"\n`)
chmodSync(join(home, "osascript"), 0o755)
process.env.PATH = `${home}:${process.env.PATH ?? ""}`
process.env.MACPULSE_HOME = home
delete process.env.MACPULSE_SNAPSHOT
delete process.env.MACPULSE_NOTIFY
delete process.env.MACPULSE_FIXTURE

const { tell } = await import("../../../examples/macpulse/sources/events.ts")

function calls() {
  try {
    return readFileSync(asked, "utf8").trim().split("\n").filter(Boolean)
  } catch {
    return []
  }
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 300))
}

test("the same news is told once in two minutes, across channels, and quotes can't break out", async () => {
  try {
    const at = Date.now()
    tell(at, "waiting\nomp · SPY", 'SPY is "waiting" on you')
    // A second channel, a second later, finds it in the shared file and stays quiet.
    tell(at + 1000, "waiting\nomp · SPY", "SPY is waiting on you")
    await settle()
    assert.equal(calls().length, 1)
    assert.match(calls()[0] ?? "", /display notification "SPY is waiting on you" with title/)
    tell(at + 2000, "waiting\nomp · CASEY", "CASEY is waiting on you")
    tell(at + 121_000, "waiting\nomp · SPY", "SPY is waiting on you")
    await settle()
    assert.equal(calls().length, 3)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
