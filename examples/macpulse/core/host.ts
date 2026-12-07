import { cpus, homedir, hostname, loadavg, totalmem, uptime as osUptime } from "node:os"
import { FIXTURE, fixture, RECORD, saveFixture } from "./fixture.ts"

// The host: what Node's os module says, or the fixture's made-up Mac.
const fixtureHost = fixture.host ?? {}

const cpuSamples = { count: 0, last: [] as number[][] }

function machine() {
  if (FIXTURE) {
    return {
      hostname: fixtureHost.hostname ?? "mac",
      home: fixtureHost.home ?? "/Users/demo",
      chip: fixtureHost.chip ?? "Unknown chip",
      memory: fixtureHost.memory ?? 16 * 1024 ** 3,
      uptime: fixtureHost.uptime ?? 3600,
    }
  }
  return {
    hostname: hostname(),
    home: homedir(),
    chip: cpus()[0]?.model ?? "Unknown chip",
    memory: totalmem(),
    uptime: osUptime(),
  }
}

/** The 1, 5 and 15 minute load averages. */
function loadAverage() {
  return FIXTURE ? (fixtureHost.loadavg ?? [0, 0, 0]) : loadavg()
}

/** Each core's running times, in milliseconds. */
function cpuTimes() {
  if (FIXTURE) {
    cpuSamples.count++
    const step = cpuSamples.count * 1000
    return (fixtureHost.cores ?? []).map((busy) => ({
      user: busy * step,
      nice: 0,
      sys: 0,
      idle: (1 - busy) * step,
      irq: 0,
    }))
  }
  const times = cpus().map((cpu) => cpu.times)
  if (RECORD) {
    const busy = times.map((time, at) => {
      const before = cpuSamples.last[at] ?? [0, 0]
      const work = time.user + time.nice + time.sys + time.irq - (before[0] ?? 0)
      const total = work + time.idle - (before[1] ?? 0)
      return total > 0 ? Math.round((work / total) * 100) / 100 : 0
    })
    cpuSamples.last = times.map((time) => [time.user + time.nice + time.sys + time.irq, time.idle])
    if (cpuSamples.count++ > 0) {
      const mine = machine()
      fixture.host = {
        hostname: mine.hostname,
        home: mine.home,
        chip: mine.chip,
        memory: mine.memory,
        uptime: Math.round(mine.uptime),
        loadavg: loadavg(),
        cores: busy,
      }
      fixture.clock ??= new Date().toISOString()
      fixture.utcOffset = -new Date().getTimezoneOffset()
      fixture.pid = process.pid
      saveFixture()
    }
  }
  return times
}

/** This process's id: the fixture's, in a fixture. */
const SELF = FIXTURE ? (fixture.pid ?? 1) : process.pid

export { cpuTimes, loadAverage, machine, SELF }
