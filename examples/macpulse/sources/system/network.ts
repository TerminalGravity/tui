import { now } from "../../core/clock.ts"
import { run } from "../../core/io.ts"
import { pushHistory, state } from "../../core/state.ts"

let lastNet: { rx: number; tx: number; at: number } | null = null

async function sampleNetwork() {
  const out = await run("netstat", ["-ibn"])
  let rx = 0
  let tx = 0
  for (const line of out.split("\n")) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 10 || !cols[2]?.startsWith("<Link#") || cols[0]?.startsWith("lo")) {
      continue
    }
    // With a MAC address there are 11 columns, without one 10: bytes are counted from the end.
    rx += Number(cols[cols.length - 5]) || 0
    tx += Number(cols[cols.length - 2]) || 0
  }
  const at = now()
  if (lastNet) {
    const seconds = Math.max(0.001, (at - lastNet.at) / 1000)
    state.net.rx = Math.max(0, (rx - lastNet.rx) / seconds)
    state.net.tx = Math.max(0, (tx - lastNet.tx) / seconds)
    pushHistory(state.rxHistory, state.net.rx)
    pushHistory(state.txHistory, state.net.tx)
  }
  state.net.rxTotal = rx
  state.net.txTotal = tx
  lastNet = { rx, tx, at }
}

export { sampleNetwork }
