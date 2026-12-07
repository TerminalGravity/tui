import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// macpulse against its demo fixture: a made-up Mac, replayed with a clock that only the
// scheduler moves, so the screen is the same on any machine.
const root = fileURLToPath(new URL("../../../", import.meta.url))
const demo = join(root, "examples/macpulse/fixtures/demo")

test("macpulse draws the demo fixture's screen, cell for cell", () => {
  const result = spawnSync(process.execPath, [join(root, "examples/macpulse.ts")], {
    env: {
      PATH: process.env.PATH,
      MACPULSE_SNAPSHOT: "1",
      MACPULSE_FIXTURE: demo,
      COLUMNS: "200",
      LINES: "56",
    },
    encoding: "utf8",
  })
  assert.equal(result.stderr, "")
  assert.equal(result.stdout, readFileSync(join(demo, "screen.txt"), "utf8"))
})
