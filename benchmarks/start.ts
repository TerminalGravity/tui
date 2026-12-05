import { spawnSync } from "node:child_process"

const runs = Number(process.argv[2]) || 30
const env = { ...process.env, TUI_SDK_FIRST_FRAME: "1", COLUMNS: "200", LINES: "60" }

function measure(label: string, command: string, args: string[]) {
  const times: number[] = []
  for (let run = 0; run < runs; run++) {
    const started = process.hrtime.bigint()
    const result = spawnSync(command, args, { env, stdio: ["ignore", "pipe", "inherit"] })
    times.push(Number(process.hrtime.bigint() - started) / 1e6)
    if (result.status !== 0) {
      throw new Error(`${label} exited ${result.status}`)
    }
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)]
  console.log(`${label.padEnd(10)} median ${median.toFixed(1)} ms   best ${times[0].toFixed(1)} ms`)
}

measure("scriptc", "build/hello", [])
measure("node", process.execPath, ["examples/hello.ts"])
