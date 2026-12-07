import { run } from "../../core/io.ts"
import { state } from "../../core/state.ts"

async function sampleDisk() {
  const out = await run("df", ["-k", "/System/Volumes/Data"])
  const cols = out.split("\n")[1]?.trim().split(/\s+/) ?? []
  const total = Number(cols[1] ?? 0) * 1024
  const free = Number(cols[3] ?? 0) * 1024
  state.disk = { total, free, used: total - free }
}

export { sampleDisk }
