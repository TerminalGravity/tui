import { cpuTimes, loadAverage } from "../../core/host.ts"
import { pushHistory, state } from "../../core/state.ts"

let previousTimes = cpuTimes()

function sampleCpu() {
  const sample = cpuTimes()
  let busyAll = 0
  let totalAll = 0
  sample.forEach((times, index) => {
    const before = previousTimes[index] ?? times
    const busy =
      times.user -
      before.user +
      (times.nice - before.nice) +
      (times.sys - before.sys) +
      (times.irq - before.irq)
    const total = busy + (times.idle - before.idle)
    state.cores[index] = total > 0 ? busy / total : 0
    busyAll += busy
    totalAll += total
  })
  previousTimes = sample
  state.cpu = totalAll > 0 ? busyAll / totalAll : 0
  pushHistory(state.cpuHistory, state.cpu * 100)
  state.load = loadAverage()
}

export { sampleCpu }
