import { execFile, spawn } from "node:child_process"
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { cpus, homedir, hostname, loadavg, totalmem, uptime as osUptime } from "node:os"
import {
  type Color,
  type StyleInput,
  createChart,
  createTestApp,
  drawBox,
  drawMeter,
  drawShader,
  drawSparkline,
  type Frame,
  type Key,
  matchesShortcut,
  type Rect,
  rgb,
  runApp,
  split,
  text,
  truncate,
} from "../packages/tui/src/index.ts"

// macpulse: a live look at this Mac. CPU per core, GPU from the accelerator's own counters,
// memory, power, network, the busiest processes, and a few facts worked out from it all.

const HISTORY = 240
const BLUE = "#52a8ff"
const TEAL = "#0ac7b4"
const GREEN = "#62c073"
const AMBER = "#ffb224"
const RED = "#ff6166"
const PINK = "#ff87d7"
const VIOLET = "#af87ff"
const MUTED = "#8a8a8a"
const FAINT = "#4a4a4a"
const TEXT = "#ededed"

// --- The outside world, in one place: commands, HTTP, streams, files, the clock and the host.
// MACPULSE_FIXTURE=<dir> replays all of it from a fixture, with the clock stepped by the scheduler
// instead of the wall; MACPULSE_RECORD=<dir> also writes what was really seen there, to make a
// fixture from.
const FIXTURE = process.env.MACPULSE_FIXTURE ?? ""
const RECORD = FIXTURE ? "" : (process.env.MACPULSE_RECORD ?? "")

interface FixtureReply {
  status?: number
  body?: string | string[]
  /** The authorization header the server wants; anything else gets a 401. */
  auth?: string
}

interface FixtureHost {
  hostname?: string
  home?: string
  chip?: string
  memory?: number
  uptime?: number
  loadavg?: number[]
  /** Each core's busy share, 0 to 1: its times grow by that much every sample. */
  cores?: number[]
}

/** A fixture's index.json: what each command, URL, stream and file answers, by key. */
interface FixtureFile {
  clock?: string
  /** Minutes east of UTC, for the local times on screen. */
  utcOffset?: number
  pid?: number
  host?: FixtureHost
  run?: Record<string, string | string[]>
  http?: Record<string, FixtureReply>
  stream?: Record<string, string>
  files?: Record<string, string>
}

function readFixture(dir: string) {
  let parsed: FixtureFile = {}
  try {
    parsed = dir ? (JSON.parse(readFileSync(`${dir}/index.json`, "utf8")) as FixtureFile) : {}
  } catch {
    parsed = {}
  }
  return {
    clock: parsed.clock,
    utcOffset: parsed.utcOffset,
    pid: parsed.pid,
    host: parsed.host,
    run: parsed.run ?? {},
    http: parsed.http ?? {},
    stream: parsed.stream ?? {},
    files: parsed.files ?? {},
  }
}

const fixture = readFixture(FIXTURE || RECORD)
const replayed = new Map<string, number>()
// A recording carries on from the files it already has.
const recorded = {
  count: RECORD
    ? ["out", "http", "stream", "files"].reduce((sum, folder) => {
        try {
          return sum + readdirSync(`${RECORD}/${folder}`).length
        } catch {
          return sum
        }
      }, 0)
    : 0,
}

/**
 * A command and its arguments as one readable key. An argument that is a script, with lines of
 * its own or very long, is cut short and told apart by a hash of the whole.
 */
function commandKey(command: string, args: string[]) {
  return [command, ...args]
    .map((arg) => {
      if (!arg.includes("\n") && arg.length <= 120) {
        return arg
      }
      let hash = 0x811c9dc5
      for (let at = 0; at < arg.length; at++) {
        hash = Math.imul(hash ^ arg.charCodeAt(at), 0x01000193)
      }
      const head = arg.replace(/\s+/g, " ").trim().slice(0, 32)
      return `${head}…${(hash >>> 0).toString(16).padStart(8, "0")}`
    })
    .join(" ")
}

// MACPULSE_FIXTURE_MISSES=1 names, once each, what a fixture was asked for and has no answer to.
const missed = new Set<string>()
function miss(key: string) {
  if (process.env.MACPULSE_FIXTURE_MISSES && !missed.has(key)) {
    missed.add(key)
    console.error(`fixture has no answer for: ${key}`)
  }
}

function fixtureText(file: string) {
  try {
    return readFileSync(`${FIXTURE}/${file}`, "utf8")
  } catch {
    return ""
  }
}

// A list of files answers in turn, the last one from then on.
function nextFile(key: string, files: string | string[] | undefined) {
  if (files === undefined) {
    return ""
  }
  if (typeof files === "string") {
    return files
  }
  const at = replayed.get(key) ?? 0
  replayed.set(key, at + 1)
  return files[Math.min(at, files.length - 1)] ?? ""
}

function saveFixture() {
  try {
    writeFileSync(`${RECORD}/index.json`, `${JSON.stringify(fixture, null, 2)}\n`)
  } catch {
    // Recording is best effort: the app runs on regardless.
  }
}

function recordFile(folder: string, content: string) {
  recorded.count++
  const file = `${folder}/${recorded.count}.txt`
  try {
    mkdirSync(`${RECORD}/${folder}`, { recursive: true })
    writeFileSync(`${RECORD}/${file}`, content)
  } catch {
    return ""
  }
  return file
}

// Up to eight answers a key, enough for a fixture to show change over a few samples.
function recordAnswer(list: Record<string, string | string[]>, key: string, content: string) {
  const before = list[key]
  const files = before === undefined ? [] : typeof before === "string" ? [before] : before
  if (files.length >= 8) {
    return
  }
  const file = recordFile("out", content)
  if (file) {
    list[key] = [...files, file]
    saveFixture()
  }
}

/** What a command printed, or "" when it failed. */
function run(command: string, args: string[]) {
  const key = commandKey(command, args)
  if (FIXTURE) {
    const file = nextFile(key, fixture.run[key])
    if (!file) {
      miss(key)
    }
    return Promise.resolve(file ? fixtureText(file) : "")
  }
  return new Promise<string>((resolve) => {
    execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      const out = error ? "" : String(stdout)
      if (RECORD) {
        recordAnswer(fixture.run, key, out)
      }
      resolve(out)
    })
  })
}

/** Like run, for a command that prints a secret: it is never recorded. */
function runSecret(command: string, args: string[]) {
  if (FIXTURE || !RECORD) {
    return run(command, args)
  }
  return new Promise<string>((resolve) => {
    execFile(command, args, (error, stdout) => {
      resolve(error ? "" : String(stdout))
    })
  })
}

/**
 * An HTTP request with a timeout: the status, 0 when it never answered, and the body when it
 * succeeded. Keys go in `headers`, never in a URL or a process's arguments.
 */
async function request(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number },
) {
  const method = options.method ?? "GET"
  const key = `${method} ${url}`
  if (FIXTURE) {
    const reply = fixture.http[key]
    if (!reply) {
      miss(key)
      return { status: 0, body: "" }
    }
    if (reply.auth !== undefined && options.headers?.authorization !== reply.auth) {
      return { status: 401, body: "" }
    }
    const status = reply.status ?? 200
    const file = nextFile(key, reply.body)
    return { status, body: status >= 200 && status < 300 && file ? fixtureText(file) : "" }
  }
  let status = 0
  let body = ""
  try {
    const response = await fetch(url, {
      method,
      headers: options.headers ?? {},
      body: options.body,
      signal: AbortSignal.timeout(options.timeout ?? 1000),
    })
    status = response.status
    body = response.ok ? await response.text() : ""
  } catch {
    status = 0
  }
  if (RECORD) {
    const before = fixture.http[key]
    const files = typeof before?.body === "string" ? [before.body] : (before?.body ?? [])
    if (files.length < 8) {
      const file = recordFile("http", body)
      fixture.http[key] = { status, body: [...files, file] }
      saveFixture()
    }
  }
  return { status, body }
}

/**
 * A command left running, its output read as it prints. In a fixture it prints its whole file
 * once and never ends.
 */
function stream(
  command: string,
  args: string[],
  on: { data: (chunk: string) => void; error?: () => void; exit?: (code: number | null) => void },
) {
  const key = commandKey(command, args)
  if (FIXTURE) {
    const file = fixture.stream[key]
    if (file) {
      const content = fixtureText(file)
      void Promise.resolve().then(() => {
        on.data(content)
      })
    } else {
      miss(key)
    }
    return
  }
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] })
  let file = ""
  let kept = 0
  child.stdout?.on("data", (chunk) => {
    const content = String(chunk)
    if (RECORD && kept < 256 * 1024) {
      kept += content.length
      file ||= recordFile("stream", "")
      try {
        writeFileSync(`${RECORD}/${file}`, content, { flag: "a" })
      } catch {
        kept = Infinity
      }
      fixture.stream[key] = file
      saveFixture()
    }
    on.data(content)
  })
  child.on("error", () => {
    on.error?.()
  })
  child.on("exit", (code) => {
    on.exit?.(code)
  })
  process.on("exit", () => {
    child.kill()
  })
}

/** Where a file is read from: itself, or its stand-in in a fixture ("" when it has none). */
function filePath(path: string) {
  if (!FIXTURE) {
    return path
  }
  const file = fixture.files[path]
  return file ? `${FIXTURE}/${file}` : ""
}

/** A file's text; it throws when the file can't be read. */
function readText(path: string) {
  const content = readFileSync(filePath(path), "utf8")
  if (RECORD && !fixture.files[path]) {
    const file = recordFile("files", content)
    if (file) {
      fixture.files[path] = file
      saveFixture()
    }
  }
  return content
}

/** Like readText, for a file that holds a key: it is never recorded. */
function readSecret(path: string) {
  return readFileSync(filePath(path), "utf8")
}

/** Writes a file whole, through a temporary one; a fixture writes nothing. */
function writeText(path: string, content: string) {
  if (FIXTURE) {
    return
  }
  mkdirSync(path.replace(/\/[^/]+$/, ""), { recursive: true })
  writeFileSync(`${path}.tmp`, content)
  renameSync(`${path}.tmp`, path)
}

/** The names in a folder; a fixture's folders hold the files it lists under them. */
function listFolder(dir: string) {
  if (FIXTURE) {
    const names = new Set<string>()
    for (const path of Object.keys(fixture.files)) {
      if (path.startsWith(`${dir}/`)) {
        names.add(path.slice(dir.length + 1).split("/")[0] ?? "")
      }
    }
    return [...names].filter(Boolean)
  }
  return readdirSync(dir)
}

// --- The clock: the wall's, or in a fixture one that starts at the fixture's time and moves only
// as the scheduler steps it.
const fixtureClock = {
  at: FIXTURE ? Date.parse(fixture.clock ?? "") || Date.UTC(2026, 2, 14, 15) : 0,
  offset: fixture.utcOffset ?? 0,
}

function now() {
  return FIXTURE ? fixtureClock.at : Date.now()
}

/** A moment in local time, as the screen shows it. */
function localTime(ms: number) {
  if (FIXTURE) {
    const date = new Date(ms + fixtureClock.offset * 60000)
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth(),
      day: date.getUTCDate(),
      hours: date.getUTCHours(),
      minutes: date.getUTCMinutes(),
      seconds: date.getUTCSeconds(),
    }
  }
  const date = new Date(ms)
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    hours: date.getHours(),
    minutes: date.getMinutes(),
    seconds: date.getSeconds(),
  }
}

/** The start of a local day. */
function dayStart(year: number, month: number, day: number) {
  return FIXTURE
    ? Date.UTC(year, month, day) - fixtureClock.offset * 60000
    : new Date(year, month, day).getTime()
}

// --- The host: what Node's os module says, or the fixture's made-up Mac.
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

function pushHistory(list: number[], value: number) {
  list.push(value)
  if (list.length > HISTORY) {
    list.shift()
  }
}

// The last `count` values, with gaps in front, so the newest is always at the right edge.
function recent(list: number[], count: number) {
  const out: number[] = Array.from({ length: Math.max(0, count) }, () => Number.NaN)
  const shown = Math.min(count, list.length)
  for (let at = 0; at < shown; at++) {
    out[count - shown + at] = list[list.length - shown + at] ?? Number.NaN
  }
  return out
}

function bytes(value: number, digits = 1) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"]
  let at = 0
  let n = value
  while (Math.abs(n) >= 1024 && at < units.length - 1) {
    n /= 1024
    at++
  }
  return `${n.toFixed(at === 0 ? 0 : digits)} ${units[at]}`
}

function duration(seconds: number) {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  return `${d ? `${d}d ` : ""}${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`
}

function big(value: number) {
  const names: [number, string][] = [
    [1e18, "quintillion"],
    [1e15, "quadrillion"],
    [1e12, "trillion"],
    [1e9, "billion"],
    [1e6, "million"],
    [1e3, "thousand"],
  ]
  for (const [size, name] of names) {
    if (value >= size) {
      return `${(value / size).toFixed(1)} ${name}`
    }
  }
  return value.toFixed(0)
}

function heat(share: number) {
  return share > 0.85 ? RED : share > 0.6 ? AMBER : share > 0.3 ? TEAL : GREEN
}

// --- What we know about the machine, read once.
const mac = machine()
const info = {
  chip: mac.chip,
  model: "Mac",
  macos: "",
  build: "",
  host: mac.hostname.replace(/\.local$/, ""),
  gpuCores: 0,
  display: "",
  pixels: 0,
  perf0: { name: "P", count: 0 },
  perf1: { name: "E", count: 0 },
  memory: mac.memory,
  boot: now() / 1000 - mac.uptime,
  /** How much memory the GPU may wire, and whether that's macOS's default or a set limit. */
  gpuCap: 0,
  gpuCapSet: false,
}

// --- What changes, sampled in the background.
const state = {
  cores: cpuTimes().map(() => 0),
  cpu: 0,
  cpuHistory: [] as number[],
  gpu: { device: 0, renderer: 0, tiler: 0, memory: 0, allocated: 0 },
  gpuHistory: [] as number[],
  rendererHistory: [] as number[],
  mem: { used: 0, wired: 0, compressed: 0, cached: 0, swapUsed: 0, swapTotal: 0, swapping: 0 },
  /** The kernel's memory pressure: 1 normal, 2 warning, 4 critical. */
  pressure: 1,
  /** Thermal pressure: 0 nominal, 1 moderate, 2 heavy, 3 trapping, 4 sleeping. Above 0 the chip slows. */
  thermal: 0,
  memHistory: [] as number[],
  net: { rx: 0, tx: 0, rxTotal: 0, txTotal: 0 },
  rxHistory: [] as number[],
  txHistory: [] as number[],
  battery: {
    present: false,
    percent: 0,
    charging: false,
    external: false,
    watts: 0,
    cycles: 0,
    health: 0,
    remaining: "",
    adapter: 0,
    mode: "",
  },
  wattHistory: [] as number[],
  /** Fan speeds and their maximums in rpm, read from the SMC. Empty on Macs without fans. */
  fans: [] as { rpm: number; max: number }[],
  /** Degrees Celsius: the die sensors' hottest and mean, the warmest battery cell, and the SSD. 0 until read. */
  temps: { hottest: 0, average: 0, battery: 0, ssd: 0 },
  tempHistory: [] as number[],
  sensorsRead: false,
  disk: { used: 0, total: 0, free: 0 },
  procs: [] as AppUsage[],
  processCount: 0,
  load: loadAverage(),
  paused: false,
  sortBy: "memory" as "memory" | "gpu" | "cpu",
}

// Shown values glide toward the sampled ones.
const shown = { cpu: 0, gpu: 0, renderer: 0, tiler: 0, cores: state.cores.map(() => 0) }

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

async function sampleGpu() {
  const out = await run("ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"])
  const pick = (key: string) => {
    const match = out.match(new RegExp(`"${key}"=(\\d+)`))
    return match ? Number(match[1]) : 0
  }
  state.gpu.device = pick("Device Utilization %") / 100
  state.gpu.renderer = pick("Renderer Utilization %") / 100
  state.gpu.tiler = pick("Tiler Utilization %") / 100
  state.gpu.memory = pick("In use system memory")
  state.gpu.allocated = pick("Alloc system memory")
  const cores = out.match(/"gpu-core-count" = (\d+)/)
  if (cores) {
    info.gpuCores = Number(cores[1])
  }
  pushHistory(state.gpuHistory, state.gpu.device * 100)
  pushHistory(state.rendererHistory, state.gpu.renderer * 100)
}

const lastPaging = { out: 0, at: 0 }

async function sampleMemory() {
  const [vm, swap, pressure] = await Promise.all([
    run("vm_stat", []),
    run("sysctl", ["-n", "vm.swapusage"]),
    run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]),
  ])
  state.pressure = Number(pressure.trim()) || 1
  const page = Number(vm.match(/page size of (\d+)/)?.[1] ?? 16384)
  const pages = (key: string) => Number(vm.match(new RegExp(`${key}:\\s+(\\d+)`))?.[1] ?? 0) * page
  const wired = pages("Pages wired down")
  const compressed = pages("Pages occupied by compressor")
  const anonymous = pages("Anonymous pages")
  const purgeable = pages("Pages purgeable")
  const cached = pages("File-backed pages") + purgeable
  const app = Math.max(0, anonymous - purgeable)
  state.mem.wired = wired
  state.mem.compressed = compressed
  state.mem.cached = cached
  state.mem.used = app + wired + compressed
  const mb = (key: string) =>
    Number(swap.match(new RegExp(`${key} = ([\\d.]+)M`))?.[1] ?? 0) * 1024 * 1024
  state.mem.swapUsed = mb("used")
  state.mem.swapTotal = mb("total")
  // What's being written out to swap right now, not what was swapped long ago: the moment a
  // model starts paging, generation slows down.
  const out = pages("Pageouts") + pages("Swapouts")
  const at = now()
  if (lastPaging.at) {
    state.mem.swapping =
      Math.max(0, out - lastPaging.out) / Math.max(0.001, (at - lastPaging.at) / 1000)
  }
  lastPaging.out = out
  lastPaging.at = at
  pushHistory(state.memHistory, (state.mem.used / info.memory) * 100)
}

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

function signed64(raw: string) {
  const value = BigInt(raw)
  return Number(value >= 1n << 63n ? value - (1n << 64n) : value)
}

async function samplePower() {
  const out = await run("ioreg", ["-rn", "AppleSmartBattery"])
  if (!out) {
    state.battery.present = false
    return
  }
  const top = (key: string) => out.match(new RegExp(`"${key}" = (\\S+)`))?.[1] ?? ""
  const inner = (key: string) => out.match(new RegExp(`"${key}"=(\\d+)`))?.[1] ?? ""
  const voltage = Number(top("Voltage"))
  const amperage = top("InstantAmperage") ? signed64(top("InstantAmperage")) : 0
  const design = Number(inner("DesignCapacity"))
  const full = Number(inner("AppleRawMaxCapacity") || inner("FullChargeCapacity"))
  state.battery.present = true
  state.battery.percent =
    Number(top("CurrentCapacity")) / Math.max(1, Number(top("MaxCapacity")) || 100)
  state.battery.charging = top("IsCharging") === "Yes"
  state.battery.external = top("ExternalConnected") === "Yes"
  state.battery.watts = (voltage * amperage) / 1e6
  state.battery.cycles = Number(top("CycleCount"))
  state.battery.health = design ? full / design : 0
  state.battery.adapter = Number(out.match(/"Watts"=(\d+)/)?.[1] ?? 0)
  // Low Power Mode slows the GPU by about a third: worth knowing while a model runs.
  const settings = await run("pmset", ["-g"])
  const mode = Number(
    settings.match(/^\s*powermode\s+(\d)/m)?.[1] ??
      settings.match(/^\s*lowpowermode\s+(\d)/m)?.[1] ??
      0,
  )
  state.battery.mode = mode === 1 ? "Low Power" : mode === 2 ? "High Power" : "Automatic"
  const minutes = Number(top("TimeRemaining"))
  state.battery.remaining =
    minutes > 0 && minutes < 65535
      ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`
      : ""
  pushHistory(state.wattHistory, Math.abs(state.battery.watts))
  const thermal = await run("notifyutil", ["-g", "com.apple.system.thermalpressurelevel"])
  state.thermal = Number(thermal.trim().split(/\s+/)[1] ?? 0) || 0
}

// Helpers, renderers and services are folded into the app they belong to.
function appName(command: string) {
  if (command.startsWith("com.apple.WebKit")) {
    return "WebKit"
  }
  if (command.startsWith("com.apple.Virtualization")) {
    return "Virtual Machine"
  }
  if (command === "llama-server") {
    return "llama.cpp"
  }
  return command
    .replace(/^com\.apple\./, "")
    .replace(/ Helper( \(.*\))?$/, "")
    .replace(/ \((Renderer|GPU|Plugin|Aperitif.*|.* Renderer|.* Helper)\)$/, "")
}

/** One app's processes, added up. */
interface AppUsage {
  name: string
  count: number
  cpu: number
  /** What Activity Monitor calls Memory: the footprint, not the resident size. */
  memory: number
  /** Share of the GPU's time, from each process's own Metal clients. */
  gpu: number
  /** Activity Monitor's Energy Impact. */
  power: number
  /** The models these processes serve, when they're a model's. */
  model: string
  system: boolean
}

// Footprint and energy come from one top left running, read as it prints: starting top costs
// most of a second of CPU, so starting it every few seconds would make macpulse a load itself.
const footprints = new Map<number, { memory: number; power: number }>()
const gpuTimes = new Map<number, number>()
const gpuShares = new Map<number, number>()
let gpuSampledAt = 0

function sizeOf(value: string) {
  const match = value.match(/^([\d.]+)([BKMGT])/)
  const scale = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }
  return match ? Number(match[1]) * (scale[match[2] as keyof typeof scale] ?? 1) : 0
}

function readFootprints(sample: string) {
  const table = sample.split(/^PID\s+MEM\s+POWER\s*$/m)[1]
  if (!table) {
    return
  }
  footprints.clear()
  for (const line of table.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)/)
    if (match) {
      footprints.set(Number(match[1]), { memory: sizeOf(match[2] ?? ""), power: Number(match[3]) })
    }
  }
}

function watchFootprints() {
  let buffer = ""
  stream("top", ["-l", "0", "-s", "3", "-stats", "pid,mem,power"], {
    data: (chunk) => {
      buffer += chunk
      // Each sample starts with its "Processes:" line, so a sample is whole once the next begins.
      const samples = buffer.split(/^(?=Processes:)/m)
      if (samples.length < 2) {
        return
      }
      readFootprints(samples[samples.length - 2] ?? "")
      buffer = samples[samples.length - 1] ?? ""
    },
    exit: () => {
      setTimeout(watchFootprints, 5000).unref()
    },
  })
}

// Fans come from the SMC and temperatures from the HID sensors the kernel exposes, neither of which
// needs sudo, but only native code can reach them. One Swift loop prints a line every two seconds:
// "fan:<rpm>:<max>" per fan, then "<kind>:<celsius>" per sensor.
const SENSORS = `
import Foundation
import IOKit
var smc: io_connect_t = 0
let smcOpen = IOServiceOpen(IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSMC")), mach_task_self_, 0, &smc) == KERN_SUCCESS
func smcRead(_ key: String) -> Float? {
  var input = [UInt8](repeating: 0, count: 80)
  var output = [UInt8](repeating: 0, count: 80)
  var size = 80
  let code = key.utf8.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
  withUnsafeBytes(of: code) { input.replaceSubrange(0..<4, with: $0) }
  input[42] = 9
  guard IOConnectCallStructMethod(smc, 2, input, 80, &output, &size) == KERN_SUCCESS, output[40] == 0 else { return nil }
  let length = Int(output[28])
  input.replaceSubrange(28..<37, with: output[28..<37])
  input[42] = 5
  guard IOConnectCallStructMethod(smc, 2, input, 80, &output, &size) == KERN_SUCCESS, output[40] == 0 else { return nil }
  if length == 4 { return output[48..<52].withUnsafeBytes { $0.loadUnaligned(as: Float.self) } }
  if length == 1 { return Float(output[48]) }
  return nil
}
let handle = dlopen(nil, RTLD_NOW)
func sym<T>(_ name: String, _ type: T.Type) -> T? { dlsym(handle, name).map { unsafeBitCast($0, to: type) } }
typealias Create = @convention(c) (CFAllocator?) -> Unmanaged<AnyObject>?
typealias Match = @convention(c) (AnyObject, CFDictionary) -> Void
typealias Services = @convention(c) (AnyObject) -> Unmanaged<CFArray>?
typealias Property = @convention(c) (AnyObject, CFString) -> Unmanaged<AnyObject>?
typealias Event = @convention(c) (AnyObject, Int64, Int32, Int64) -> Unmanaged<AnyObject>?
typealias Value = @convention(c) (AnyObject, Int32) -> Double
var sensors: [(String, AnyObject)] = []
var hid: AnyObject?
let copyEvent = sym("IOHIDServiceClientCopyEvent", Event.self)
let floatValue = sym("IOHIDEventGetFloatValue", Value.self)
if let create = sym("IOHIDEventSystemClientCreate", Create.self),
  let match = sym("IOHIDEventSystemClientSetMatching", Match.self),
  let services = sym("IOHIDEventSystemClientCopyServices", Services.self),
  let property = sym("IOHIDServiceClientCopyProperty", Property.self),
  let client = create(kCFAllocatorDefault)?.takeRetainedValue() {
  hid = client
  match(client, ["PrimaryUsagePage": 0xff00, "PrimaryUsage": 5] as CFDictionary)
  for service in (services(client)?.takeRetainedValue() as [AnyObject]?) ?? [] {
    let name = property(service, "Product" as CFString)?.takeRetainedValue() as? String ?? ""
    let kind = name.contains("tdie") || name.contains("MTR") || name.contains("SOC") ? "die"
      : name.contains("battery") ? "battery" : name.contains("NAND") ? "ssd" : ""
    if !kind.isEmpty { sensors.append((kind, service)) }
  }
}
setvbuf(stdout, nil, _IOLBF, 0)
while true {
  var line: [String] = []
  let fans = smcOpen ? Int(smcRead("FNum") ?? 0) : 0
  for fan in 0..<fans {
    if let now = smcRead("F" + String(fan) + "Ac"), let top = smcRead("F" + String(fan) + "Mx") {
      line.append("fan:" + String(Int(now)) + ":" + String(Int(top)))
    }
  }
  if let copyEvent, let floatValue {
    for (kind, service) in sensors {
      if let event = copyEvent(service, 15, 0, 0)?.takeRetainedValue() {
        let value = floatValue(event, 15 << 16)
        if value > 0 && value < 150 { line.append(kind + ":" + String(format: "%.1f", value)) }
      }
    }
  }
  print(line.joined(separator: " "))
  Thread.sleep(forTimeInterval: 2)
}
`

function readSensors(line: string) {
  const fans: { rpm: number; max: number }[] = []
  const die: number[] = []
  let battery = 0
  let ssd = 0
  for (const field of line.trim().split(" ")) {
    const [kind, a, b] = field.split(":")
    const value = Number(a)
    if (kind === "fan") {
      fans.push({ rpm: value, max: Number(b) || 1 })
    } else if (kind === "die") {
      die.push(value)
    } else if (kind === "battery") {
      battery = Math.max(battery, value)
    } else if (kind === "ssd") {
      ssd = Math.max(ssd, value)
    }
  }
  state.fans = fans
  state.temps.hottest = die.length ? Math.max(...die) : 0
  state.temps.average = die.length ? die.reduce((sum, value) => sum + value, 0) / die.length : 0
  state.temps.battery = battery
  state.temps.ssd = ssd
  state.sensorsRead = true
  if (!state.paused && state.temps.hottest) {
    pushHistory(state.tempHistory, state.temps.hottest)
  }
}

function watchSensors() {
  let buffer = ""
  stream("swift", ["-e", SENSORS], {
    data: (chunk) => {
      buffer += chunk
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      const last = lines[lines.length - 1]
      if (last !== undefined) {
        readSensors(last)
      }
    },
    // Without Swift (no Command Line Tools) the panel says so instead of retrying forever.
    error: () => {
      state.sensorsRead = true
    },
    exit: (code) => {
      if (code !== null) {
        setTimeout(watchSensors, 10000).unref()
      }
    },
  })
}

async function sampleGpuClients() {
  const out = await run("ioreg", ["-r", "-c", "AGXDeviceUserClient", "-l"])
  const totals = new Map<number, number>()
  // Each client is a block of its own, and its GPU time can come before the line naming its
  // process: read the block whole.
  for (const block of out.split("+-o ").slice(1)) {
    const pid = Number(block.match(/"IOUserClientCreator" = "pid (\d+),/)?.[1] ?? 0)
    if (!pid) {
      continue
    }
    let sum = 0
    for (const time of block.matchAll(/"accumulatedGPUTime"=(\d+)/g)) {
      sum += Number(time[1])
    }
    totals.set(pid, (totals.get(pid) ?? 0) + sum)
  }
  const at = now()
  const elapsed = (at - gpuSampledAt) * 1e6
  gpuShares.clear()
  if (gpuSampledAt) {
    for (const [owner, total] of totals) {
      const before = gpuTimes.get(owner)
      if (before !== undefined && total > before) {
        gpuShares.set(owner, (total - before) / elapsed)
      }
    }
  }
  gpuTimes.clear()
  for (const [owner, total] of totals) {
    gpuTimes.set(owner, total)
  }
  gpuSampledAt = at
}

// The tools macpulse runs to sample: they'd only ever show up as macpulse itself.
const SAMPLERS = new Set([
  "curl",
  "ps",
  "ioreg",
  "vm_stat",
  "netstat",
  "stat",
  "sysctl",
  "df",
  "lms",
  "pmset",
  "swift",
])
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "login", "tmux", "screen", "sudo", "nohup"])
const INTERPRETERS = /^(node|python[\d.]*|Python|bun|deno|ruby|java)$/
// Words a script is often called that say nothing: its folder says more.
const GENERIC = /^(index|main|server|cli|launch|run|app|bundle|start|__main__)$/

/** The app a path belongs to: the innermost .app, so a helper bundle inside another app is named for itself. */
function bundleOf(path: string) {
  const apps = [...path.matchAll(/([^/]+)\.app\//g)].map((match) => match[1] ?? "")
  const app = apps[apps.length - 1]
  if (app) {
    return app === "CodexCLI" ? "Codex" : app === "Unsloth" ? "Unsloth Studio" : app
  }
  return path.includes("/.lmstudio/")
    ? "LM Studio"
    : path.includes("/.unsloth/")
      ? "Unsloth Studio"
      : path.includes("/.hermes/")
        ? "Hermes"
        : path.includes("/.ollama/")
          ? "Ollama"
          : path.includes("/.codex/")
            ? "Codex"
            : ""
}

function isSystem(path: string, name: string) {
  // A virtual machine runs from a system framework, but it's the user's to quit.
  if (name === "Virtual Machine") {
    return false
  }
  return (
    name === "kernel_task" ||
    /^\/(System|usr\/libexec|usr\/sbin|usr\/bin|sbin|bin|Library\/Apple)\//.test(path) ||
    // ps shows root's processes by bare name: a lowercase name ending in d is a daemon.
    (!path.includes("/") && /^[a-z][\w.-]*d$/.test(name))
  )
}

/** What an interpreter is running: `python -m personaplex_mlx.web` is personaplex_mlx. */
function scriptOf(args: string) {
  const parts = args.split(/\s+/).slice(1)
  const module = parts.indexOf("-m")
  if (module >= 0) {
    return (parts[module + 1] ?? "").split(".")[0] ?? ""
  }
  const script = parts.find((part) => part && !part.startsWith("-"))
  if (!script) {
    return ""
  }
  const pieces = script.split("/")
  const file = (pieces.pop() ?? "").replace(/\.(m?js|cjs|ts|py)$/, "").replace(/\.bundle$/, "")
  return GENERIC.test(file) ? (pieces.pop() ?? file).replace(/^\.$/, file) : file
}

// The command line of every process, from the models' sampler, which reads them anyway.
const processArgs = new Map<number, string>()

async function sampleProcesses() {
  const [out] = await Promise.all([
    run("ps", ["-Ao", "pid=,ppid=,pcpu=,rss=,comm="]),
    sampleGpuClients(),
  ])
  const rows = new Map<number, { ppid: number; cpu: number; rss: number; path: string }>()
  for (const line of out.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (match) {
      rows.set(Number(match[1]), {
        ppid: Number(match[2]),
        cpu: Number(match[3]),
        rss: Number(match[4]) * 1024,
        path: match[5] ?? "",
      })
    }
  }
  state.processCount = rows.size

  // Which processes hold a model. LM Studio runs its models inside its own node worker, so the
  // big one under ~/.lmstudio is them.
  const owners = new Map<number, LocalModel[]>()
  for (const model of models.values()) {
    if (model.pid) {
      owners.set(model.pid, [model])
    }
  }
  const studio = [...models.values()].filter((model) => model.owner === "LM Studio" && !model.pid)
  if (studio.length) {
    let biggest = 0
    let most = 0
    for (const [pid, row] of rows) {
      const memory = footprints.get(pid)?.memory ?? row.rss
      if (row.path.includes("/.lmstudio/") && memory > most) {
        biggest = pid
        most = memory
      }
    }
    if (biggest && most > 1024 ** 3) {
      owners.set(biggest, studio)
    }
  }

  function groupOf(pid: number, row: { ppid: number; path: string }) {
    if (pid === SELF || row.ppid === SELF) {
      return { name: "macpulse", model: "" }
    }
    const held = owners.get(pid)
    if (held) {
      return {
        name: `${held[0]?.owner ?? "local"} model`,
        model: held.map((model) => model.name).join(" + "),
      }
    }
    const base = row.path.split("/").pop() ?? row.path
    const bundle = bundleOf(row.path)
    if (bundle) {
      return { name: appName(bundle), model: "" }
    }
    // A process started by an app belongs to it, up to the first shell: what runs in a terminal
    // is its own thing, not the terminal's.
    let parent = rows.get(row.ppid)
    for (let depth = 0; parent && depth < 6; depth++) {
      const parentBase = parent.path.split("/").pop() ?? ""
      if (SHELLS.has(parentBase.replace(/^-/, ""))) {
        break
      }
      const parentBundle = bundleOf(parent.path)
      if (parentBundle) {
        return { name: appName(parentBundle), model: "" }
      }
      parent = rows.get(parent.ppid)
    }
    if (INTERPRETERS.test(base)) {
      const script = scriptOf(processArgs.get(pid) ?? "")
      const interpreter = base.replace(/[\d.]+$/, "")
      return { name: script ? `${interpreter} · ${script}` : interpreter, model: "" }
    }
    return { name: appName(base), model: "" }
  }

  const apps = new Map<string, AppUsage>()
  appOfPid.clear()
  for (const [pid, row] of rows) {
    const group = groupOf(pid, row)
    if (SAMPLERS.has(group.name)) {
      continue
    }
    const app = apps.get(group.name) ?? {
      name: group.name,
      count: 0,
      cpu: 0,
      memory: 0,
      gpu: 0,
      power: 0,
      model: group.model,
      system: !group.model && isSystem(row.path, group.name),
    }
    const footprint = footprints.get(pid)
    appOfPid.set(pid, group.name)
    app.count++
    app.cpu += row.cpu
    // A model's weights are mapped from disk and wired for Metal, which the footprint leaves out.
    app.memory += group.model
      ? Math.max(footprint?.memory ?? 0, row.rss)
      : footprint
        ? footprint.memory
        : row.rss
    app.power += footprint?.power ?? 0
    app.gpu += gpuShares.get(pid) ?? 0
    // A group is system only if every process in it is.
    app.system &&= isSystem(row.path, group.name)
    apps.set(group.name, app)
  }
  // Docker Desktop runs its containers in a Virtualization.framework VM, which macOS names only
  // "Virtual Machine".
  const vm = apps.get("Virtual Machine")
  const dockerVm = [...rows.values()].some((row) => row.path.includes("com.docker.virtualization"))
  if (vm && vm.count === 1 && dockerVm) {
    apps.delete(vm.name)
    vm.name = "Docker VM"
    apps.set(vm.name, vm)
  }
  state.procs = [...apps.values()]
}

// Who is talking to each model: the processes with a connection open to its port. When that's an
// app's own server, like Unsloth Studio's, the requests come from whoever talks to that server.
// A container's requests arrive through Docker's process, so the container is found by the port
// its settings point at.
const appOfPid = new Map<number, string>()
const containers = { at: 0, byPort: new Map<number, string[]>() }

/** A container working a model: who started it, when, and how far it says it has got. */
interface Job {
  name: string
  by: string
  started: number
  done: number
  total: number
  /** When the log last reported progress. */
  at: number
  /** Seconds an item takes, from the log's own timestamps. */
  pace: number
  /** The usual wait between progress lines, in seconds. */
  gap: number
}
const jobs = new Map<string, Job>()

// Each container's progress is the last "done/total" its log printed, like a batch's "175/786".
async function sampleContainers() {
  containers.at = now()
  containers.byPort.clear()
  const ids = (await run("docker", ["ps", "-q"])).split("\n").filter(Boolean)
  if (!ids.length) {
    jobs.clear()
    return
  }
  const out = await run("docker", [
    "inspect",
    "--format",
    "{{.Name}} {{.Created}} {{range .Config.Env}}{{.}} {{end}}",
    ...ids,
  ])
  // Whoever ran `docker run --name` owns the container, while that client stays attached.
  const launchers = new Map<string, string>()
  for (const [pid, command] of processArgs) {
    const name = command.match(/^\S*docker run .*--name[ =](\S+)/)?.[1]
    if (name) {
      launchers.set(name, appOfPid.get(pid) ?? "")
    }
  }
  const running = new Set<string>()
  const reading: Promise<void>[] = []
  for (const line of out.split("\n")) {
    const [name = "", created = ""] = line.replace(/^\//, "").split(" ")
    const ports = [...line.matchAll(/host\.docker\.internal:(\d+)/g)].map((match) =>
      Number(match[1]),
    )
    if (!name || !ports.length) {
      continue
    }
    running.add(name)
    for (const port of ports) {
      const names = containers.byPort.get(port) ?? []
      if (!names.includes(name)) {
        containers.byPort.set(port, [...names, name])
      }
    }
    const job = jobs.get(name) ?? {
      name,
      by: "",
      started: Date.parse(created) || 0,
      done: 0,
      total: 0,
      at: 0,
      pace: 0,
      gap: 0,
    }
    job.by = launchers.get(name) || job.by
    jobs.set(name, job)
    reading.push(readJob(job))
  }
  await Promise.all(reading)
  for (const name of jobs.keys()) {
    if (!running.has(name)) {
      jobs.delete(name)
    }
  }
}

// Progress is the last "done/total" the log printed, timed by Docker's own timestamps.
async function readJob(job: Job) {
  const log = await run("docker", ["logs", "--timestamps", "--tail", "8", job.name])
  const marks: { done: number; total: number; at: number }[] = []
  for (const line of log.split("\n")) {
    const at = Date.parse(line.split(" ")[0] ?? "")
    const match = [...line.matchAll(/\b(\d+)\s*\/\s*(\d+)\b/g)].at(-1)
    const done = Number(match?.[1] ?? 0)
    const total = Number(match?.[2] ?? 0)
    if (at && total && done <= total) {
      marks.push({ done, total, at })
    }
  }
  const first = marks[0]
  const last = marks.at(-1)
  if (!first || !last) {
    return
  }
  job.done = last.done
  job.total = last.total
  job.at = last.at
  const seconds = (last.at - first.at) / 1000
  job.pace = last.done > first.done ? seconds / (last.done - first.done) : 0
  job.gap = marks.length > 1 ? seconds / (marks.length - 1) : 0
}

/** Seconds a job has left at its pace so far. */
function jobLeft(job: Job) {
  return job.pace * (job.total - job.done)
}

/** Seconds since a job last reported, when that's well past its usual wait. */
function jobStalled(job: Job) {
  const silent = (now() - job.at) / 1000
  return job.gap && job.at && silent > Math.max(180, job.gap * 3) ? silent : 0
}

/** The jobs working a model, through any of its clients. */
function jobsOf(model: LocalModel) {
  return [...jobs.values()].filter((job) =>
    [...model.clients.keys()].some((client) => client.startsWith(`${job.name} `)),
  )
}

async function sampleClients() {
  const ports = new Map<number, LocalModel[]>()
  for (const model of models.values()) {
    const port = Number(model.endpoint.match(/:(\d+)(\/|$)/)?.[1] ?? 0)
    model.clients.clear()
    if (port) {
      ports.set(port, [...(ports.get(port) ?? []), model])
    }
  }
  if (!ports.size) {
    return
  }
  const out = await run("lsof", ["-nP", "-iTCP", "-FpnT"])
  const listening = new Map<number, number[]>()
  const links: { pid: number; port: number }[] = []
  let pid = 0
  let name = ""
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1))
    } else if (line.startsWith("n")) {
      name = line.slice(1)
    } else if (line === "TST=LISTEN") {
      listening.set(pid, [...(listening.get(pid) ?? []), Number(name.split(":").pop())])
    } else if (line === "TST=ESTABLISHED" && name.includes("->")) {
      links.push({ pid, port: Number(name.split(":").pop()) })
    }
  }
  const callers = (port: number, except: number) =>
    links.filter((link) => link.port === port && link.pid !== except && link.pid !== SELF)
  let docker = false
  for (const [port, held] of ports) {
    const server = held[0]?.pid ?? 0
    const owner = [...listening].find(([, open]) => open.includes(port))?.[0] ?? server
    const counts = new Map<string, number>()
    const add = (who: string) => counts.set(who, (counts.get(who) ?? 0) + 1)
    for (const client of new Set(callers(port, owner).map((link) => link.pid))) {
      const app = appOfPid.get(client) ?? `pid ${client}`
      // One hop back through an app's own server, to whoever it's serving.
      const upstream = [...new Set(listening.get(client) ?? [])].flatMap((open) =>
        callers(open, client).map((caller) => ({ caller, open })),
      )
      if (!upstream.length) {
        for (const link of callers(port, owner)) {
          if (link.pid === client) {
            add(app)
          }
        }
      }
      for (const { caller, open } of upstream) {
        const from = appOfPid.get(caller.pid) ?? `pid ${caller.pid}`
        const inDocker = /docker/i.test(from)
        docker ||= inDocker
        const container = inDocker ? containers.byPort.get(open)?.join("+") : ""
        const by = container ? jobs.get(container)?.by : ""
        add(`${container ? `${container}${by ? ` (${by})` : ""}` : from} via ${app}`)
      }
    }
    for (const model of held) {
      model.clients = counts
    }
  }
  if (docker && now() - containers.at > 5000) {
    void sampleContainers()
  }
}

/** Who uses a model, busiest first: "Docker ×4, Hermes". */
function isJob(client: string) {
  return [...jobs.keys()].some((job) => client.startsWith(`${job} `))
}

function clientsOf(model: LocalModel, most = Infinity) {
  return [...model.clients]
    .toSorted((a, b) => Number(isJob(b[0])) - Number(isJob(a[0])) || b[1] - a[1])
    .slice(0, most)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(", ")
}

async function sampleDisk() {
  const out = await run("df", ["-k", "/System/Volumes/Data"])
  const cols = out.split("\n")[1]?.trim().split(/\s+/) ?? []
  const total = Number(cols[1] ?? 0) * 1024
  const free = Number(cols[3] ?? 0) * 1024
  state.disk = { total, free, used: total - free }
}

// --- Local models: whatever is loaded in llama.cpp, Ollama, LM Studio or MLX, and what each one
// says about itself. llama.cpp servers are found by their arguments; Ollama and LM Studio are asked.
interface Slot {
  id: number
  task: number
  ctx: number
  busy: boolean
  prompt: number
  processed: number
  cached: number
  decoded: number
}

interface LocalModel {
  id: string
  /** The engine running it: llama.cpp, MLX. */
  engine: string
  /** The app that loaded it: Hermes, Ollama, LM Studio, or the engine itself. */
  owner: string
  name: string
  quant: string
  params: string
  size: number
  ctx: number
  maxCtx: number
  kv: string
  flash: boolean
  spec: string
  vision: boolean
  pid: number
  uptime: number
  rss: number
  cpu: number
  build: string
  endpoint: string
  path: string
  reachable: boolean
  /** Its stats need the API key it was started with: it's running, just not saying how. */
  locked: boolean
  /** What it serves when it isn't chat: embeddings, reranking. */
  kind: string
  /** What the app says it's doing; empty when the slots tell. */
  status: string
  notes: string[]
  metrics: Map<string, number>
  slots: Slot[]
  decoded: Map<string, number>
  rate: number
  lastRate: number
  prefill: number
  history: number[]
  last: { predicted: number; prompt: number; at: number } | null
  /** The server's totals when the last finished run was saved. */
  mark: { predicted: number; seconds: number; prompt: number; promptSeconds: number } | null
  /** The deepest a conversation got since then, in tokens. */
  depth: number
  /** When it last generated, 0 if not seen generating. */
  activeAt: number
  /** Who has a connection open to it: app name to connection count. */
  clients: Map<string, number>
  seen: boolean
}

const OLLAMA = `http://${((FIXTURE ? "" : process.env.OLLAMA_HOST) || "127.0.0.1:11434").replace(/^https?:\/\//, "")}`
const LMS = `${mac.home}/.lmstudio/bin/lms`
const models = new Map<string, LocalModel>()
const llamaKeys = new Map<string, string>()
const installed = new Map<string, number>()
const ollamaBlobs = new Map<string, { blob: string; maxCtx: number }>()
const pick = { id: "", manual: false }
let modelTick = 0

function newModel(id: string, engine: string, owner: string, name: string): LocalModel {
  return {
    id,
    engine,
    owner,
    name,
    quant: "",
    params: "",
    size: 0,
    ctx: 0,
    maxCtx: 0,
    kv: "",
    flash: false,
    spec: "",
    vision: false,
    pid: 0,
    uptime: 0,
    rss: 0,
    cpu: 0,
    build: "",
    endpoint: "",
    path: "",
    reachable: true,
    locked: false,
    kind: "",
    status: "",
    notes: [],
    metrics: new Map(),
    slots: [],
    decoded: new Map(),
    rate: 0,
    lastRate: 0,
    prefill: 0,
    history: [],
    last: null,
    mark: null,
    depth: 0,
    activeAt: 0,
    clients: new Map(),
    seen: true,
  }
}

function etimeSeconds(value: string) {
  const [days, clock] = value.includes("-") ? value.split("-") : ["0", value]
  const parts = (clock ?? "").split(":").map(Number).toReversed()
  return Number(days) * 86400 + (parts[0] ?? 0) + (parts[1] ?? 0) * 60 + (parts[2] ?? 0) * 3600
}

function short(value: number) {
  return value >= 1e6
    ? `${(value / 1e6).toFixed(1)}M`
    : value >= 1e3
      ? `${(value / 1e3).toFixed(value >= 1e5 ? 0 : 1)}K`
      : String(Math.round(value))
}

// Context sizes are powers of two: 32768 is 32K.
function tokens(value: number) {
  return value >= 1048576 && value % 1048576 === 0
    ? `${value / 1048576}M`
    : value >= 1024 && value % 1024 === 0
      ? `${value / 1024}K`
      : short(value)
}

function compactDuration(seconds: number) {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${Math.floor(seconds)}s`
}

/** An owner's name where room is short. */
function shortOwner(owner: string) {
  return owner === "Unsloth Studio" ? "Unsloth" : owner
}

function ownerOf(path: string) {
  return path.includes("/.unsloth/")
    ? "Unsloth Studio"
    : path.includes("Ollama.app/")
      ? "Ollama"
      : path.includes("/.hermes/")
        ? "Hermes"
        : path.includes("/.ollama/")
          ? "Ollama"
          : path.includes("lmstudio")
            ? "LM Studio"
            : path.includes("/.jan/") || path.includes("/Jan/")
              ? "Jan"
              : ""
}

function shards(path: string) {
  const match = path.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/)
  if (!match) {
    return [path]
  }
  return Array.from(
    { length: Number(match[3]) },
    (_, at) => `${match[1]}-${String(at + 1).padStart(5, "0")}-of-${match[3]}.gguf`,
  )
}

function json<T>(value: string) {
  try {
    return JSON.parse(value) as T
  } catch {
    return null
  }
}

function flagOf(args: string[], ...names: string[]) {
  const at = args.findIndex((arg) => names.includes(arg))
  return at >= 0 ? (args[at + 1] ?? "") : ""
}

async function openLlama(id: string, pid: number, args: string[]) {
  const path = flagOf(args, "--model", "-m")
  const file = path.split("/").pop() ?? path
  const base = file.replace(/-\d{5}-of-\d{5}\.gguf$/, "").replace(/\.gguf$/, "")
  const quant =
    base.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4))$/i)?.[1] ?? ""
  const alias = flagOf(args, "--alias", "-a") || base
  const specType = flagOf(args, "--spec-type")
  const model = newModel(
    id,
    "llama.cpp",
    ownerOf(args[0] ?? "") || ownerOf(path) || "llama.cpp",
    quant ? alias.replace(new RegExp(`[-_.]${quant}$`, "i"), "") : alias,
  )
  model.pid = pid
  model.path = path
  model.quant = quant
  // Some apps delete the key file once the server has read it; then its stats stay locked.
  const keyFile = flagOf(args, "--api-key-file")
  if (keyFile) {
    try {
      llamaKeys.set(id, readSecret(keyFile).trim())
    } catch {
      llamaKeys.delete(id)
    }
  }
  model.endpoint = `http://${flagOf(args, "--host") || "127.0.0.1"}:${flagOf(args, "--port") || "8080"}`
  model.ctx = Number(flagOf(args, "--ctx-size", "-c")) || 0
  model.kv = flagOf(args, "--cache-type-k", "-ctk") || "f16"
  model.flash = ["on", "1", "true"].includes(flagOf(args, "--flash-attn", "-fa"))
  model.spec = specType
    ? specType.replace(/^draft-/, "").toUpperCase()
    : flagOf(args, "--model-draft", "-md")
      ? "draft"
      : ""
  model.vision = Boolean(flagOf(args, "--mmproj"))
  model.kind =
    args.includes("--embedding") || args.includes("--embeddings")
      ? "embeddings"
      : args.includes("--reranking") || args.includes("--rerank")
        ? "reranking"
        : ""
  models.set(id, model)
  const [sizes, props] = await Promise.all([
    run("stat", ["-L", "-f", "%z", ...shards(path)]),
    run("curl", ["-s", "-m", "1", `${model.endpoint}/props`]),
  ])
  model.size = sizes.split("\n").reduce((sum, line) => sum + (Number(line) || 0), 0)
  const parsed = json<{ build_info?: string; modalities?: { vision?: boolean } }>(props)
  // Ollama's own builds call themselves b1: only a real llama.cpp build number is worth showing.
  const build = parsed?.build_info?.split("-")[0] ?? ""
  model.build = /^b\d{3,}$/.test(build) ? build : ""
  model.vision = model.vision || Boolean(parsed?.modalities?.vision)
}

// Asked with fetch, so a key never sits in a process's arguments for `ps` to show.
function llamaGet(model: LocalModel, path: string) {
  const key = llamaKeys.get(model.id)
  return request(`${model.endpoint}${path}`, {
    headers: key ? { authorization: `Bearer ${key}` } : {},
  })
}

async function pollLlama(model: LocalModel) {
  const [metricsReply, slotsReply] = await Promise.all([
    llamaGet(model, "/metrics"),
    llamaGet(model, "/slots"),
  ])
  const metrics = metricsReply.body
  const slots = slotsReply.body
  model.locked = slotsReply.status === 401
  for (const line of metrics.split("\n")) {
    const match = line.match(/^llamacpp:([a-z_]+) ([\d.e+-]+)$/)
    if (match?.[1]) {
      model.metrics.set(match[1], Number(match[2]))
    }
  }
  const parsed = json<
    {
      id: number
      id_task?: number
      n_ctx: number
      is_processing: boolean
      n_prompt_tokens?: number
      n_prompt_tokens_processed?: number
      n_prompt_tokens_cache?: number
      next_token?: { n_decoded?: number }[]
    }[]
  >(slots)
  // A busy server can miss the timeout: the slots from last time stand until it answers.
  model.slots = Array.isArray(parsed)
    ? parsed.map((slot) => ({
        id: slot.id,
        task: slot.id_task ?? 0,
        ctx: slot.n_ctx,
        busy: slot.is_processing,
        prompt: slot.n_prompt_tokens ?? 0,
        processed: slot.n_prompt_tokens_processed ?? 0,
        cached: slot.n_prompt_tokens_cache ?? 0,
        decoded: slot.next_token?.[0]?.n_decoded ?? 0,
      }))
    : model.slots
  model.reachable =
    model.locked || model.metrics.size > 0 || Array.isArray(parsed) || model.slots.length > 0
  const at = now()
  const seconds = model.last ? Math.max(0.001, (at - model.last.at) / 1000) : 0
  const predicted = model.metrics.get("tokens_predicted_total") ?? 0
  const prompt = model.metrics.get("prompt_tokens_total") ?? 0
  // The totals only move when a request finishes, so while one runs the speed is what the slots
  // decoded since last time; prefill is only known from the totals.
  let fresh = 0
  const decoded = new Map<string, number>()
  for (const slot of model.slots) {
    const key = `${slot.id}:${slot.task}`
    decoded.set(key, slot.decoded)
    fresh += Math.max(0, slot.decoded - (model.decoded.get(key) ?? slot.decoded))
  }
  model.decoded = decoded
  if (seconds) {
    const finished = Math.max(0, predicted - (model.last?.predicted ?? predicted))
    model.rate = Math.max(fresh, model.slots.some((slot) => slot.busy) ? 0 : finished) / seconds
    model.prefill = Math.max(0, prompt - (model.last?.prompt ?? prompt)) / seconds
  }
  if (model.rate > 0) {
    model.lastRate = model.rate
    model.activeAt = at
  }
  for (const slot of model.slots) {
    if (slot.busy) {
      model.depth = Math.max(model.depth, slot.prompt + slot.decoded)
    }
  }
  // The totals only count finished requests, so whatever they gained is a finished run, timed by
  // the server's own clock.
  const done = {
    predicted,
    seconds: model.metrics.get("tokens_predicted_seconds_total") ?? 0,
    prompt,
    promptSeconds: model.metrics.get("prompt_seconds_total") ?? 0,
  }
  if (!model.mark || done.predicted < model.mark.predicted) {
    model.mark = model.metrics.size ? done : null
  } else if (done.predicted - model.mark.predicted >= 16 && done.seconds > model.mark.seconds) {
    const written = done.predicted - model.mark.predicted
    const read = done.prompt - model.mark.prompt
    const reading = done.promptSeconds - model.mark.promptSeconds
    saveRun(model, {
      at,
      rate: written / (done.seconds - model.mark.seconds),
      prefill: reading > 0 ? read / reading : 0,
      tokens: written,
      depth: model.depth,
      battery: state.battery.present && !state.battery.external,
      low: state.battery.mode === "Low Power",
      heat: state.thermal,
    })
    model.mark = done
    model.depth = 0
  }
  if (seconds) {
    pushHistory(model.history, model.rate)
  }
  model.last = { predicted, prompt, at }
}

// --- Speed history: each finished run's speed, saved per model, so today's speed can be held
// against what's normal for that model on this Mac.
interface Run {
  at: number
  /** Tokens written a second, by the server's own clock. */
  rate: number
  /** Prompt tokens read a second. */
  prefill: number
  tokens: number
  /** How deep the conversation was: speed falls as the context fills. */
  depth: number
  battery: boolean
  low: boolean
  heat: number
}

const SPEED_FILE = `${mac.home}/.config/macpulse/speeds.json`
const speeds = loadSpeeds()
let speedsDirty = false

function loadSpeeds(): Record<string, Run[]> {
  try {
    const parsed = JSON.parse(readText(SPEED_FILE)) as Record<string, Run[]>
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function saveSpeeds() {
  if (!speedsDirty) {
    return
  }
  speedsDirty = false
  try {
    writeText(SPEED_FILE, JSON.stringify(speeds))
  } catch {
    // A read-only home only costs the history.
  }
}

/** The same weights at the same quant are the same model, whichever app loaded them. */
function speedKey(model: LocalModel) {
  return model.quant && !model.name.toLowerCase().includes(model.quant.toLowerCase())
    ? `${model.name} ${model.quant}`
    : model.name
}

function saveRun(model: LocalModel, entry: Run) {
  if (!Number.isFinite(entry.rate) || entry.rate <= 0) {
    return
  }
  const key = speedKey(model)
  const runs = speeds[key] ?? []
  runs.push(entry)
  speeds[key] = runs.slice(-500)
  speedsDirty = true
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

function speedStats(model: LocalModel) {
  const runs = speeds[speedKey(model)] ?? []
  if (runs.length < 3) {
    return null
  }
  const latest = runs.slice(-50)
  const best = runs.reduce((top, entry) => (entry.rate > top.rate ? entry : top))
  return {
    runs,
    typical: median(latest.map((entry) => entry.rate)),
    depth: median(latest.map((entry) => entry.depth)),
    best,
    tokens: runs.reduce((sum, entry) => sum + entry.tokens, 0),
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
function monthDay(ms: number) {
  const date = localTime(ms)
  return `${MONTHS[date.month]} ${date.day}`
}

/** What's slowing a model down right now, from what macpulse already watches. */
function slowdowns(model: LocalModel, depth: number, usual: number) {
  const reasons: string[] = []
  const rival = [...models.values()].find(
    (other) => other !== model && statusOf(other)[0] === "generating",
  )
  if (rival) {
    reasons.push(`${rival.name} generating at the same time`)
  }
  if (state.battery.mode === "Low Power") {
    reasons.push("Low Power Mode on")
  }
  if (state.battery.present && !state.battery.external) {
    reasons.push("on battery")
  }
  if (state.thermal >= 1) {
    reasons.push(state.thermal >= 2 ? "throttling hard for heat" : "chip throttling for heat")
  }
  if (state.mem.swapping > 1024 ** 2) {
    reasons.push(`swapping ${bytes(state.mem.swapping, 0)}/s`)
  }
  const others = state.procs.filter((app) => !app.model).reduce((sum, app) => sum + app.gpu, 0)
  if (others > 0.25) {
    reasons.push(`other apps using ${(others * 100).toFixed(0)}% of the GPU`)
  }
  if (depth > 4096 && depth > usual * 2) {
    reasons.push(`context ${tokens(depth)} deep (usually ${tokens(Math.max(1, usual))})`)
  }
  return reasons
}

async function sampleOllama() {
  const ps = json<{
    models?: {
      name: string
      size: number
      size_vram?: number
      expires_at?: string
      context_length?: number
      runner?: string
      details?: { quantization_level?: string; parameter_size?: string; family?: string }
    }[]
  }>(await run("curl", ["-s", "-m", "1", `${OLLAMA}/api/ps`]))
  const loadedModels = ps?.models ?? []
  // Which blob each one runs from, asked once a model.
  await Promise.all(
    loadedModels
      .filter((loaded) => !ollamaBlobs.has(loaded.name))
      .map(async (loaded) => {
        const show = json<{ modelfile?: string; model_info?: Record<string, unknown> }>(
          await run("curl", [
            "-s",
            "-m",
            "2",
            `${OLLAMA}/api/show`,
            "-d",
            JSON.stringify({ model: loaded.name }),
          ]),
        )
        const contextKey = Object.keys(show?.model_info ?? {}).find((key) =>
          key.endsWith(".context_length"),
        )
        ollamaBlobs.set(loaded.name, {
          blob: show?.modelfile?.match(/^FROM (.+)$/m)?.[1]?.trim() ?? "",
          maxCtx: Number(contextKey ? show?.model_info?.[contextKey] : 0) || 0,
        })
      }),
  )
  for (const loaded of loadedModels) {
    const known = ollamaBlobs.get(loaded.name) ?? { blob: "", maxCtx: 0 }
    // Newer Ollama runs the model in a llama-server of its own: that's the same model, named.
    const runner = [...models.values()].find((model) => known?.blob && model.path === known.blob)
    const id = `ollama:${loaded.name}`
    const model =
      runner ??
      models.get(id) ??
      newModel(id, loaded.runner === "mlx" ? "MLX" : "llama.cpp", "Ollama", loaded.name)
    models.set(model.id, model)
    model.seen = true
    model.owner = "Ollama"
    model.name = loaded.name
    model.quant = loaded.details?.quantization_level ?? model.quant
    model.params = loaded.details?.parameter_size ?? ""
    model.size = runner ? model.size : loaded.size
    model.ctx = loaded.context_length ?? model.ctx
    model.maxCtx = known.maxCtx
    const gpu = loaded.size ? (loaded.size_vram ?? 0) / loaded.size : 0
    const notes = [
      `${bytes(loaded.size)} in memory`,
      gpu >= 0.995 ? "100% GPU" : `${(gpu * 100).toFixed(0)}% GPU`,
    ]
    const left = loaded.expires_at ? (Date.parse(loaded.expires_at) - now()) / 1000 : 0
    notes.push(
      left > 365 * 86400
        ? "stays loaded"
        : left > 0
          ? `unloads in ${compactDuration(left)}`
          : "unloading",
    )
    model.notes = notes
  }
}

async function sampleLmStudio() {
  const list = json<
    {
      identifier: string
      displayName?: string
      quantization?: { name?: string; bits?: number }
      sizeBytes?: number
      contextLength?: number
      maxContextLength?: number
      vision?: boolean
      trainedForToolUse?: boolean
      engine?: string
      status?: string
      queued?: number
      parallel?: number
      architecture?: string
      paramsString?: string
    }[]
  >(await run(LMS, ["ps", "--json"]))
  for (const loaded of Array.isArray(list) ? list : []) {
    const id = `lms:${loaded.identifier}`
    const engine = loaded.engine?.startsWith("mlx")
      ? "MLX"
      : loaded.engine?.includes("llama")
        ? "llama.cpp"
        : (loaded.engine ?? "")
    const model =
      models.get(id) ?? newModel(id, engine, "LM Studio", loaded.displayName ?? loaded.identifier)
    models.set(id, model)
    model.seen = true
    model.quant = loaded.quantization?.name ?? ""
    model.params = loaded.paramsString ?? ""
    model.size = loaded.sizeBytes ?? 0
    model.ctx = loaded.contextLength ?? 0
    model.maxCtx = loaded.maxContextLength ?? 0
    model.vision = Boolean(loaded.vision)
    model.status = loaded.status === "idle" ? "idle" : (loaded.status ?? "")
    model.notes = [
      loaded.architecture ? `arch ${loaded.architecture}` : "",
      loaded.parallel ? `parallel ${loaded.parallel}` : "",
      loaded.queued ? `${loaded.queued} queued` : "",
      loaded.trainedForToolUse ? "tool use" : "",
    ].filter(Boolean)
  }
}

// oMLX: its server renames itself `omlx-server`, so its arguments name no model. It says what it has
// loaded at /v1/models/status, on the host and port in its settings, to whoever has its API key.
const omlx = { pid: 0, uptime: 0, cpu: 0, rss: 0 }
const OMLX_SETTINGS = `${mac.home}/.omlx/settings.json`
// The key lives in the login keychain; oMLX's own settings hold it too. Read once, again on a 401.
const OMLX_KEYCHAIN = { service: "Hermes oMLX API Key", account: "jack" }
let omlxKey: string | undefined

// What the server process is doing, given to each model it holds.
function fromOmlx(model: LocalModel, endpoint: string, locked: boolean) {
  model.pid = omlx.pid
  model.uptime = omlx.uptime
  model.cpu = omlx.cpu
  model.rss = omlx.rss
  model.endpoint = endpoint
  model.locked = locked
  model.seen = true
}

interface OmlxSettings {
  server?: { host?: string; port?: number }
  auth?: { api_key?: string }
}

function omlxSettings() {
  try {
    return json<OmlxSettings>(readSecret(OMLX_SETTINGS)) ?? undefined
  } catch {
    return undefined
  }
}

function omlxEndpoint(settings: OmlxSettings | undefined) {
  const server = settings?.server
  const host = !server?.host || server.host === "0.0.0.0" ? "127.0.0.1" : server.host
  return `http://${host}:${server?.port || 8000}`
}

async function omlxApiKey(settings: OmlxSettings | undefined) {
  if (omlxKey === undefined) {
    const stored = await runSecret("security", [
      "find-generic-password",
      "-s",
      OMLX_KEYCHAIN.service,
      "-a",
      OMLX_KEYCHAIN.account,
      "-w",
    ])
    omlxKey = stored.trim() || settings?.auth?.api_key || ""
  }
  return omlxKey
}

// Asked with fetch, not curl, so the key never sits in a process's arguments for `ps` to show.
async function omlxGet(url: string, key: string) {
  const reply = await request(url, { headers: key ? { authorization: `Bearer ${key}` } : {} })
  if (reply.status === 401 || reply.status === 403) {
    omlxKey = undefined
  }
  return reply.body
}

async function sampleOmlx() {
  const settings = omlxSettings()
  const endpoint = omlxEndpoint(settings)
  const key = await omlxApiKey(settings)
  const status = json<{
    model_count?: number
    models?: {
      id: string
      model_path?: string
      loaded?: boolean
      is_loading?: boolean
      estimated_size?: number
      actual_size?: number | null
      engine_type?: string
      model_type?: string
      config_model_type?: string
      model_context_length?: number
      max_context_window?: number
      pinned?: boolean
      last_access?: number | null
    }[]
  }>(await omlxGet(`${endpoint}/v1/models/status`, key))
  if (!status?.models) {
    // Up but not answering, or wanting the API key: it's running, just not saying what.
    const model = models.get("omlx:") ?? newModel("omlx:", "MLX", "oMLX", "oMLX server")
    models.set(model.id, model)
    fromOmlx(model, endpoint, true)
    return
  }
  if (status.model_count !== undefined) {
    installed.set("oMLX", status.model_count)
  }
  for (const loaded of status.models) {
    if (!loaded.loaded && !loaded.is_loading) {
      continue
    }
    const id = `omlx:${loaded.id}`
    const model = models.get(id) ?? newModel(id, "MLX", "oMLX", loaded.id)
    models.set(id, model)
    fromOmlx(model, endpoint, false)
    model.path = loaded.model_path ?? ""
    model.size = loaded.actual_size || loaded.estimated_size || 0
    model.ctx = loaded.max_context_window ?? 0
    model.maxCtx = loaded.model_context_length ?? 0
    model.vision = loaded.engine_type === "vlm" || loaded.model_type === "vlm"
    model.quant = loaded.id.match(/(?:^|-)(o?Q\d\w*|\d+bit|bf16|fp16|f16)(?:-|$)/i)?.[1] ?? ""
    model.params =
      loaded.id.match(/(?:^|-)(\d+(?:\.\d+)?B(?:-A\d+(?:\.\d+)?B)?)(?:-|$)/i)?.[1] ?? ""
    model.kind = loaded.engine_type === "embedding" ? "embeddings" : ""
    model.status = loaded.is_loading ? "loading" : model.cpu > 15 ? "busy" : "idle"
    if (model.status === "busy") {
      model.activeAt = now()
    }
    model.notes = [
      loaded.config_model_type ? `arch ${loaded.config_model_type}` : "",
      loaded.pinned ? "pinned" : "",
    ].filter(Boolean)
  }
}

async function sampleInstalled() {
  const [tags, lms] = await Promise.all([
    run("curl", ["-s", "-m", "1", `${OLLAMA}/api/tags`]),
    run(LMS, ["ls", "--json"]),
  ])
  const ollama = json<{ models?: unknown[] }>(tags)?.models
  if (ollama) {
    installed.set("Ollama", ollama.length)
  }
  const studio = json<unknown[]>(lms)
  if (Array.isArray(studio)) {
    installed.set("LM Studio", studio.length)
  }
}

// Unsloth Studio: its health says whether it's serving, without a login. Fine-tuning runs leave a
// Hugging Face trainer_state.json in each checkpoint, read straight off disk.
const unsloth = { port: 0, host: "127.0.0.1", seen: false, inference: false }
const UNSLOTH_OUTPUTS = `${mac.home}/.unsloth/studio/outputs`

async function sampleUnsloth() {
  const [health, states] = await Promise.all([
    run("curl", ["-s", "-m", "1", `http://${unsloth.host}:${unsloth.port}/api/health`]),
    run("find", [UNSLOTH_OUTPUTS, "-name", "trainer_state.json", "-mmin", "-30"]),
  ])
  unsloth.inference = Boolean(json<{ inference_active?: boolean }>(health)?.inference_active)
  for (const model of models.values()) {
    if (model.owner === "Unsloth Studio" && model.engine === "llama.cpp") {
      model.notes = [unsloth.inference ? "Studio serving" : "Studio idle"]
    }
  }
  // The newest checkpoint of each run: its folder is the run, its log the progress.
  const latest = new Map<string, string>()
  for (const path of states.split("\n").filter(Boolean).toSorted()) {
    const folder = path
      .replace(/\/checkpoint-\d+\/trainer_state\.json$/, "")
      .replace(/\/trainer_state\.json$/, "")
    latest.set(folder, path)
  }
  await Promise.all(
    [...latest].map(async ([folder, path]) => {
      const trainer = json<{
        global_step?: number
        max_steps?: number
        epoch?: number
        num_train_epochs?: number
        log_history?: { loss?: number; learning_rate?: number; step?: number }[]
      }>(await run("cat", [path]))
      if (!trainer) {
        return
      }
      const id = `unsloth:${folder}`
      const model =
        models.get(id) ??
        newModel(id, "Unsloth", "Unsloth Studio", folder.split("/").pop() ?? "fine-tune")
      models.set(id, model)
      model.seen = true
      const step = trainer.global_step ?? 0
      const steps = trainer.max_steps ?? 0
      model.status = steps && (trainer.global_step ?? 0) >= steps ? "finished" : "training"
      const losses = (trainer.log_history ?? []).filter((entry) => entry.loss !== undefined)
      const loss = losses[losses.length - 1]?.loss
      const first = losses[0]?.loss
      model.notes = [
        steps ? `step ${step}/${steps} (${((step / steps) * 100).toFixed(0)}%)` : `step ${step}`,
        loss !== undefined
          ? `loss ${loss.toFixed(3)}${first !== undefined ? ` from ${first.toFixed(3)}` : ""}`
          : "",
        trainer.epoch !== undefined
          ? `epoch ${trainer.epoch.toFixed(2)}${trainer.num_train_epochs ? `/${trainer.num_train_epochs}` : ""}`
          : "",
      ].filter(Boolean)
      model.history = losses.map((entry) => entry.loss ?? 0)
    }),
  )
}

async function sampleModels() {
  const out = await run("ps", ["-Ao", "pid=,etime=,pcpu=,rss=,args="])
  for (const model of models.values()) {
    model.seen = false
  }
  processArgs.clear()
  let ollama = false
  let studio = false
  omlx.pid = 0
  unsloth.seen = false
  const opening: Promise<void>[] = []
  for (const line of out.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    const command = match[5] ?? ""
    processArgs.set(pid, command)
    const args = command.split(/\s+/)
    const exe = args[0] ?? ""
    ollama ||= exe.endsWith("/ollama") && args[1] === "serve"
    ollama ||= exe.endsWith("Ollama.app/Contents/MacOS/Ollama")
    studio ||= command.includes("LM Studio.app/Contents/MacOS/LM Studio")
    if (/unsloth studio/.test(command)) {
      unsloth.port = Number(flagOf(args, "-p", "--port")) || 8888
      unsloth.host = flagOf(args, "-H", "--host") || "127.0.0.1"
      unsloth.seen = true
    }
    let id = ""
    if (exe === "omlx-server" || exe.endsWith("/omlx-server")) {
      omlx.pid = pid
      omlx.uptime = etimeSeconds(match[2] ?? "0")
      omlx.cpu = Number(match[3])
      omlx.rss = Math.max(Number(match[4]) * 1024, footprints.get(pid)?.memory ?? 0)
      continue
    }
    if (
      (exe.endsWith("llama-server") || exe.endsWith("llamafile")) &&
      args.some((arg) => arg === "--model" || arg === "-m")
    ) {
      id = `llama:${pid}`
      if (!models.has(id)) {
        opening.push(openLlama(id, pid, args))
      }
    } else if (
      /mlx_(lm|vlm)[. ]server/.test(command) ||
      (/python/i.test(exe) &&
        /mlx/i.test(command) &&
        Math.max(Number(match[4]) * 1024, footprints.get(pid)?.memory ?? 0) > 512 * 1024 ** 2)
    ) {
      id = `mlx:${pid}`
      if (!models.has(id)) {
        const path = flagOf(args, "--model")
        const model = newModel(
          id,
          "MLX",
          bundleOf(exe) || "MLX",
          path.split("/").pop() || scriptOf(command) || "MLX model",
        )
        model.endpoint = `http://${flagOf(args, "--host") || "127.0.0.1"}:${flagOf(args, "--port") || "8080"}`
        model.pid = pid
        models.set(id, model)
      }
    }
    const model = models.get(id)
    if (model) {
      model.seen = true
      model.uptime = etimeSeconds(match[2] ?? "0")
      model.cpu = Number(match[3])
      model.rss = Number(match[4]) * 1024
      if (model.engine === "MLX") {
        model.status = model.cpu > 15 ? "busy" : "idle"
      }
    }
  }
  await Promise.all(opening)
  const asks: Promise<void>[] = []
  if (ollama) {
    asks.push(sampleOllama())
  }
  if (omlx.pid) {
    asks.push(sampleOmlx())
  }
  // LM Studio's CLI costs a tenth of a second of CPU to ask, so it's asked every five seconds.
  if (studio && modelTick % 5 === 0) {
    asks.push(sampleLmStudio())
  } else if (studio) {
    for (const model of models.values()) {
      model.seen ||= model.owner === "LM Studio"
    }
  }
  if (modelTick % 30 === 0) {
    asks.push(sampleInstalled())
  }
  if (unsloth.port && modelTick % 5 === 0) {
    asks.push(sampleUnsloth())
  } else if (unsloth.port) {
    for (const model of models.values()) {
      model.seen ||= model.id.startsWith("unsloth:")
    }
  }
  modelTick++
  await Promise.all(asks)
  if (!unsloth.seen) {
    unsloth.port = 0
  }
  for (const [id, model] of models) {
    if (!model.seen) {
      models.delete(id)
    }
  }
  await Promise.all(
    [...models.values()]
      .filter((model) => model.engine === "llama.cpp" && model.pid)
      .map(pollLlama),
  )
}

function statusOf(model: LocalModel): [string, Color] {
  if (!model.reachable) {
    return ["offline", FAINT]
  }
  if (model.locked) {
    return ["running", MUTED]
  }
  if (model.slots.some((slot) => slot.busy && slot.decoded > 0) || model.rate > 0) {
    return ["generating", GREEN]
  }
  if (model.slots.some((slot) => slot.busy)) {
    return ["reading prompt", AMBER]
  }
  if (model.status && model.status !== "idle") {
    return [model.status, ["busy", "generating", "finished"].includes(model.status) ? GREEN : AMBER]
  }
  return ["idle", MUTED]
}

// --- Cloud models: the agent sessions on this Mac that talk to models in the cloud, read from
// the logs Claude Code and Codex already keep. Nothing is sent anywhere: the logs are read where
// they lie, and only what was added since the last look.
interface CloudSession {
  path: string
  app: "Claude Code" | "Codex"
  title: string
  project: string
  model: string
  agent: boolean
  /** The latest tool call: what it's doing right now. */
  activity: string
  updated: number
  /** Today's tokens: fresh input, read from cache, written to cache, and output. */
  input: number
  cached: number
  written: number
  output: number
  cost: number
  /** The context the latest turn used, and the window it has. */
  context: number
  window: number
}

/** Price per million tokens: input, output, cache read, 5-minute write, 1-hour write. */
const PRICES: [RegExp, number[]][] = [
  [/fable|mythos/, [8, 40, 0.2, 10, 16]],
  [/opus/, [4, 20, 0.2, 5, 8]],
  [/sonnet/, [2, 10, 0.1, 2.5, 4]],
  [/haiku/, [0.1, 0.5, 0.01, 0.125, 0.2]],
]

function priceOf(model: string) {
  return PRICES.find(([pattern]) => pattern.test(model))?.[1]
}

const CLAUDE_PROJECTS = `${mac.home}/.claude/projects`
const CODEX_SESSIONS = `${mac.home}/.codex/sessions`
const sessions = new Map<string, CloudSession>()
const readers = new Map<string, { offset: number; rest: string; messages: Map<string, number[]> }>()
const codexLimit = { used: 0, window: 0, resets: 0, plan: "", seen: false }
// Off for now: the cloud panel took half of the aura's column.
const SHOW_CLOUD = false
const cloudFlow: number[] = []
let cloudOutput = -1
let cloudSampledAt = 0

function midnight() {
  const today = localTime(now())
  return dayStart(today.year, today.month, today.day)
}

/** The lines added to a file since the last read; the first read takes at most its last 24 MB. */
function newLines(path: string) {
  const reader = readers.get(path) ?? {
    offset: -1,
    rest: "",
    messages: new Map<string, number[]>(),
  }
  readers.set(path, reader)
  let size = 0
  try {
    size = statSync(filePath(path)).size
  } catch {
    return []
  }
  if (reader.offset < 0 || size < reader.offset) {
    reader.offset = Math.max(0, size - 24 * 1024 * 1024)
    reader.rest = ""
  }
  if (size === reader.offset) {
    return []
  }
  const length = Math.min(size - reader.offset, 8 * 1024 * 1024)
  const buffer = Buffer.alloc(length)
  const file = openSync(filePath(path), "r")
  const read = readSync(file, buffer, 0, length, reader.offset)
  closeSync(file)
  reader.offset += read
  const lines = (reader.rest + buffer.toString("utf8", 0, read)).split("\n")
  reader.rest = lines.pop() ?? ""
  return lines
}

function listDir(dir: string) {
  try {
    return listFolder(dir)
  } catch {
    return []
  }
}

// A fixture's files were all changed just now.
function modified(path: string) {
  try {
    return FIXTURE ? (filePath(path) ? now() : 0) : statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** A tool call in a few words: `Bash npx`, `Edit macpulse.ts`, `WebSearch mac llm`. */
function describe(name: string, input: Record<string, unknown> | string | undefined) {
  if (typeof input === "string") {
    const first = input.trim().split("\n")[0] ?? ""
    return `${name} ${first}`.trim()
  }
  const file =
    typeof input?.file_path === "string"
      ? input.file_path
      : typeof input?.path === "string"
        ? input.path
        : ""
  if (file) {
    return `${name} ${file.split("/").pop()}`
  }
  const command =
    typeof input?.command === "string"
      ? input.command
      : typeof input?.cmd === "string"
        ? input.cmd
        : ""
  if (command) {
    // The program that does the work: past the cd, the exports and the env assignments.
    const words = command
      .split(/&&|;|\|/)
      .map((part) =>
        part
          .trim()
          .split(/\s+/)
          .filter((word) => word && !word.includes("=")),
      )
      .find(
        (part) => part[0] && !["cd", "export", "source", "set", "sudo", "time"].includes(part[0]),
      )
    return `${name} ${words?.[0] ?? ""}`.trim()
  }
  const query = input?.query ?? input?.description ?? input?.pattern ?? input?.skill
  return typeof query === "string" ? `${name} ${query}` : name
}

function readClaude(path: string, agent: boolean) {
  const session =
    sessions.get(path) ??
    ({
      path,
      app: "Claude Code",
      title: "",
      project: "",
      model: "",
      agent,
      activity: "",
      updated: 0,
      input: 0,
      cached: 0,
      written: 0,
      output: 0,
      cost: 0,
      context: 0,
      window: 0,
    } satisfies CloudSession)
  sessions.set(path, session)
  if (agent && !session.title) {
    const meta = json<{ description?: string }>(
      (() => {
        try {
          const file = openSync(filePath(path.replace(/\.jsonl$/, ".meta.json")), "r")
          const buffer = Buffer.alloc(4096)
          const read = readSync(file, buffer, 0, 4096, 0)
          closeSync(file)
          return buffer.toString("utf8", 0, read)
        } catch {
          return ""
        }
      })(),
    )
    session.title = meta?.description ?? "subagent"
  }
  const today = midnight()
  const lines = newLines(path)
  const messages = readers.get(path)?.messages ?? new Map<string, number[]>()
  for (const line of lines) {
    if (
      !line.includes('"type":"assistant"') &&
      !line.includes('"ai-title"') &&
      !line.includes('"cwd"')
    ) {
      continue
    }
    const entry = json<{
      type?: string
      aiTitle?: string
      cwd?: string
      timestamp?: string
      message?: {
        id?: string
        model?: string
        usage?: {
          input_tokens?: number
          output_tokens?: number
          cache_read_input_tokens?: number
          cache_creation_input_tokens?: number
          cache_creation?: {
            ephemeral_5m_input_tokens?: number
            ephemeral_1h_input_tokens?: number
          }
        }
        content?: { type?: string; name?: string; input?: Record<string, unknown> }[]
      }
    }>(line)
    if (!entry) {
      continue
    }
    if (entry.type === "ai-title" && entry.aiTitle && !agent) {
      session.title = entry.aiTitle
    }
    if (entry.cwd) {
      session.project = entry.cwd.split("/").pop() || "~"
    }
    const message = entry.message
    if (entry.type !== "assistant" || !message) {
      continue
    }
    const at = entry.timestamp ? Date.parse(entry.timestamp) : 0
    session.updated = Math.max(session.updated, at)
    if (message.model && !message.model.startsWith("<")) {
      session.model = message.model
    }
    for (const block of message.content ?? []) {
      if (block.type === "tool_use" && block.name) {
        session.activity = describe(block.name, block.input)
      }
    }
    const usage = message.usage
    if (usage && message.id) {
      const fresh = usage.input_tokens ?? 0
      const read = usage.cache_read_input_tokens ?? 0
      const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
      const written = usage.cache_creation_input_tokens ?? 0
      session.context = fresh + read + written
      session.window = 1_000_000
      // A streamed message is logged once a block, each with the usage so far: the last one counts.
      if (at >= today) {
        messages.set(message.id, [fresh, read, written - hour, hour, usage.output_tokens ?? 0, at])
      }
    }
  }
  const prices = priceOf(session.model)
  let input = 0
  let cached = 0
  let written = 0
  let output = 0
  let cost = 0
  for (const [fresh = 0, read = 0, minutes = 0, hour = 0, out = 0] of messages.values()) {
    input += fresh
    cached += read
    written += minutes + hour
    output += out
    if (prices) {
      cost +=
        (fresh * (prices[0] ?? 0) +
          out * (prices[1] ?? 0) +
          read * (prices[2] ?? 0) +
          minutes * (prices[3] ?? 0) +
          hour * (prices[4] ?? 0)) /
        1e6
    }
  }
  Object.assign(session, { input, cached, written, output, cost })
}

function readCodex(path: string) {
  const session =
    sessions.get(path) ??
    ({
      path,
      app: "Codex",
      title: "",
      project: "",
      model: "",
      agent: false,
      activity: "",
      updated: 0,
      input: 0,
      cached: 0,
      written: 0,
      output: 0,
      cost: 0,
      context: 0,
      window: 0,
    } satisfies CloudSession)
  sessions.set(path, session)
  // Codex logs running totals: today's share is the latest less the last one before midnight.
  const lines = newLines(path)
  const totals = readers.get(path)?.messages ?? new Map<string, number[]>()
  const today = midnight()
  for (const line of lines) {
    const entry = json<{
      timestamp?: string
      type?: string
      payload?: {
        type?: string
        cwd?: string
        model?: string
        name?: string
        arguments?: string
        input?: string
        role?: string
        content?: { type?: string; text?: string }[]
        info?: {
          total_token_usage?: {
            input_tokens?: number
            cached_input_tokens?: number
            output_tokens?: number
          }
          last_token_usage?: { input_tokens?: number }
          model_context_window?: number
        } | null
        rate_limits?: {
          primary?: { used_percent?: number; window_minutes?: number; resets_at?: number }
          plan_type?: string
        } | null
      }
    }>(line)
    const payload = entry?.payload
    if (!entry || !payload) {
      continue
    }
    const at = entry.timestamp ? Date.parse(entry.timestamp) : 0
    if (payload.cwd) {
      session.project = payload.cwd.split("/").pop() || "~"
    }
    if (entry.type === "turn_context" && payload.model) {
      session.model = payload.model
    }
    if (payload.type === "message" && payload.role === "user" && !session.title) {
      const said = (payload.content ?? [])
        .map((part) => part.text ?? "")
        .join(" ")
        .trim()
      if (said && !said.startsWith("#") && !said.startsWith("<")) {
        session.title = said.split("\n")[0] ?? said
      }
    }
    if ((payload.type === "function_call" || payload.type === "custom_tool_call") && payload.name) {
      const input = payload.input ?? payload.arguments ?? ""
      const parsed = json<Record<string, unknown>>(input)
      session.activity = describe(payload.name, parsed ?? input)
      session.updated = Math.max(session.updated, at)
    }
    if (payload.type === "token_count" && payload.info?.total_token_usage) {
      const total = payload.info.total_token_usage
      const values = [
        total.input_tokens ?? 0,
        total.cached_input_tokens ?? 0,
        total.output_tokens ?? 0,
      ]
      totals.set(at < today ? "before" : "latest", values)
      session.context = payload.info.last_token_usage?.input_tokens ?? session.context
      session.window = payload.info.model_context_window ?? session.window
      session.updated = Math.max(session.updated, at)
      const limit = payload.rate_limits
      if (limit?.primary) {
        codexLimit.used = limit.primary.used_percent ?? 0
        codexLimit.window = limit.primary.window_minutes ?? 0
        codexLimit.resets = (limit.primary.resets_at ?? 0) * 1000
        codexLimit.plan = limit.plan_type ?? codexLimit.plan
        codexLimit.seen = true
      }
    }
  }
  const before = totals.get("before") ?? [0, 0, 0]
  const latest = totals.get("latest") ?? before
  const input = Math.max(0, (latest[0] ?? 0) - (before[0] ?? 0))
  const cached = Math.max(0, (latest[1] ?? 0) - (before[1] ?? 0))
  Object.assign(session, {
    // Codex counts cached tokens inside its input; here input is only the fresh part.
    input: Math.max(0, input - cached),
    cached,
    output: Math.max(0, (latest[2] ?? 0) - (before[2] ?? 0)),
  })
}

function sampleCloud() {
  const today = midnight()
  for (const project of listDir(CLAUDE_PROJECTS)) {
    const dir = `${CLAUDE_PROJECTS}/${project}`
    for (const name of listDir(dir)) {
      if (name.endsWith(".jsonl")) {
        const path = `${dir}/${name}`
        if (modified(path) >= today) {
          readClaude(path, false)
        }
      } else if (!name.includes(".")) {
        const agents = `${dir}/${name}/subagents`
        for (const agent of listDir(agents)) {
          const path = `${agents}/${agent}`
          if (agent.endsWith(".jsonl") && modified(path) >= today) {
            readClaude(path, true)
          }
        }
      }
    }
  }
  // Codex files by the day they started: today's and yesterday's can still be running.
  for (const offset of [0, 1]) {
    const day = localTime(today - offset * 86400000)
    const dir = `${CODEX_SESSIONS}/${day.year}/${String(day.month + 1).padStart(2, "0")}/${String(day.day).padStart(2, "0")}`
    for (const name of listDir(dir)) {
      const path = `${dir}/${name}`
      if (name.endsWith(".jsonl") && modified(path) >= today) {
        readCodex(path)
      }
    }
  }
  // Yesterday's sessions leave the list at midnight.
  for (const [path, session] of sessions) {
    if (modified(path) < today && session.updated < today) {
      sessions.delete(path)
      readers.delete(path)
    }
  }
  const output = [...sessions.values()].reduce((sum, session) => sum + session.output, 0)
  const at = now()
  if (cloudOutput >= 0 && cloudSampledAt) {
    pushHistory(
      cloudFlow,
      (Math.max(0, output - cloudOutput) / Math.max(0.001, (at - cloudSampledAt) / 1000)) * 60,
    )
  }
  cloudOutput = output
  cloudSampledAt = at
}

async function readInfo() {
  const [version, build, hardware, displays, sysctl] = await Promise.all([
    run("sw_vers", ["-productVersion"]),
    run("sw_vers", ["-buildVersion"]),
    run("sysctl", ["-n", "hw.model"]),
    run("system_profiler", ["SPDisplaysDataType", "SPHardwareDataType"]),
    run("sysctl", [
      "hw.perflevel0.name",
      "hw.perflevel0.logicalcpu",
      "hw.perflevel1.name",
      "hw.perflevel1.logicalcpu",
    ]),
  ])
  info.macos = version.trim()
  info.build = build.trim()
  info.model = displays.match(/Model Name: (.+)/)?.[1]?.trim() ?? hardware.trim()
  const resolution = displays.match(/Resolution: (\d+) x (\d+)/)
  if (resolution) {
    info.display = `${resolution[1]}×${resolution[2]}`
    info.pixels = Number(resolution[1]) * Number(resolution[2])
  }
  const value = (key: string) => sysctl.match(new RegExp(`${key}: (.+)`))?.[1]?.trim() ?? ""
  info.perf0 = {
    name: value("hw.perflevel0.name") || "P",
    count: Number(value("hw.perflevel0.logicalcpu")),
  }
  info.perf1 = {
    name: value("hw.perflevel1.name") || "E",
    count: Number(value("hw.perflevel1.logicalcpu")),
  }
  // 0 means macOS's default: about three quarters of memory on Macs with more than 36 GB, two
  // thirds below. Raising it with sysctl is how people fit bigger models, and a reboot resets it.
  const limit = Number((await run("sysctl", ["-n", "iogpu.wired_limit_mb"])).trim()) || 0
  info.gpuCapSet = limit > 0
  if (limit > 0) {
    info.gpuCap = limit * 1024 * 1024
    return
  }
  // Without a limit set, Metal's own recommendation is the cap (84% of memory on this Mac, not the
  // 75% often quoted). Only Metal knows it, so ask Swift once; the guess stands if it can't.
  info.gpuCap = info.memory * (info.memory > 36 * 1024 ** 3 ? 0.75 : 0.67)
  const metal = Number(
    (
      await run("swift", [
        "-e",
        "import Metal; print(MTLCreateSystemDefaultDevice()?.recommendedMaxWorkingSetSize ?? 0)",
      ])
    ).trim(),
  )
  if (metal > 0) {
    info.gpuCap = metal
  }
}

// In a fixture the timers are the scheduler's own, run as advance() steps the clock, so every run
// samples the same things in the same order.
const timers: { due: number; ms: number; tick: () => Promise<void> }[] = []

function every(ms: number, task: () => unknown) {
  let busy = false
  const tick = async () => {
    if (busy || state.paused) {
      return
    }
    busy = true
    try {
      await task()
    } finally {
      busy = false
    }
  }
  void tick()
  if (FIXTURE) {
    timers.push({ due: now() + ms, ms, tick })
  } else {
    setInterval(tick, ms).unref()
  }
}

/** Moves a fixture's clock on by `ms`, running each timer as it comes due and letting it finish. */
async function advance(ms: number) {
  const end = fixtureClock.at + ms
  // Whatever was started before, like the first samples, lands first.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await stepTo(end)
}

async function stepTo(end: number) {
  let next: (typeof timers)[number] | undefined
  for (const timer of timers) {
    if (timer.due <= end && (!next || timer.due < next.due)) {
      next = timer
    }
  }
  if (!next) {
    fixtureClock.at = end
    return
  }
  fixtureClock.at = next.due
  next.due += next.ms
  void next.tick()
  // A fixture answers at once, so one turn of the event loop lets every reply land.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await stepTo(end)
}

void readInfo()
every(1000, () => {
  sampleCpu()
  return Promise.all([sampleGpu(), sampleMemory(), sampleNetwork()])
})
every(2000, samplePower)
every(2000, sampleProcesses)
every(3000, sampleClients)
watchFootprints()
watchSensors()
every(15000, sampleDisk)
every(1000, sampleModels)
every(10000, saveSpeeds)
process.on("exit", saveSpeeds)
if (SHOW_CLOUD) {
  every(2000, sampleCloud)
}

// --- Facts, worked out from what's sampled.
let factIndex = 0
let factChanged = 0
let factSkip = false
function facts() {
  const uptime = now() / 1000 - info.boot
  const list: string[] = []
  const cores = state.cores.length
  list.push(
    `Since boot, ${cores} cores × ~4 GHz have had about ${big(uptime * cores * 4e9)} clock ticks to play with.`,
  )
  list.push(
    `Light has traveled ${((uptime * 299792.458) / 149597870.7).toFixed(0)} AU since you last rebooted.`,
  )
  list.push(
    `The Earth has spun ${((uptime / 86164.1) * 360).toFixed(0)}° under this Mac since it booted.`,
  )
  list.push(
    `${bytes(info.memory, 0)} of RAM is ${big(info.memory / 4096)} Apollo Guidance Computers' worth of erasable memory.`,
  )
  if (state.disk.free) {
    list.push(
      `Free disk: ${bytes(state.disk.free)} — that's ${big(state.disk.free / 1474560)} 3.5" floppies.`,
    )
  }
  if (state.net.rxTotal) {
    list.push(
      `Downloaded since boot: ${bytes(state.net.rxTotal)}, or ${big(state.net.rxTotal / 1_276_201)} copies of Moby-Dick.`,
    )
  }
  if (state.battery.present && state.battery.health) {
    const health = state.battery.health * 100
    list.push(
      `Battery holds ${health.toFixed(1)}% of its design capacity after ${state.battery.cycles} cycles${health > 100 ? " — better than new!" : "."}`,
    )
  }
  if (info.pixels) {
    list.push(
      `Your ${info.display} display is pushing ${big(info.pixels)} pixels; at 120 Hz that's ${big(info.pixels * 120)} a second.`,
    )
  }
  if (info.gpuCores) {
    list.push(
      `${info.gpuCores} GPU cores are sharing ${bytes(state.gpu.memory)} of unified memory right now.`,
    )
  }
  // The loaded models: what they're doing, put in terms a person can picture. A token is about
  // three quarters of a word, a paperback page about 250 words, a fast typist about 1.3 tokens a second.
  const system = list.splice(0)
  const loaded = [...models.values()]
  if (loaded.length > 1) {
    const weights = loaded.reduce((sum, model) => sum + model.size, 0)
    list.push(
      `${loaded.length} models are loaded at once: ${bytes(weights)} of weights sitting in unified memory, ${((weights / info.memory) * 100).toFixed(0)}% of all your RAM.`,
    )
  }
  for (const model of loaded) {
    const name = model.name
    const metric = (key: string) => model.metrics.get(key) ?? 0
    const out = metric("tokens_predicted_total")
    if (out) {
      list.push(
        `${name} has written ${short(out)} tokens this session — roughly ${short(out * 0.75)} words, or ${((out * 0.75) / 250).toFixed(0)} paperback pages.`,
      )
    }
    for (const slot of model.slots) {
      if (!slot.busy) {
        continue
      }
      const used = slot.prompt + slot.decoded
      const pages = (used * 0.75) / 250
      list.push(
        slot.decoded > 0
          ? `Right now ${name} is ${short(slot.decoded)} tokens into a reply, with ${short(slot.prompt)} tokens of conversation behind it — about ${pages.toFixed(0)} pages it's keeping in mind.`
          : `Right now ${name} is reading a ${short(slot.prompt)}-token prompt (about ${pages.toFixed(0)} pages), ${short(slot.cached)} of it already cached from last time.`,
      )
      if (slot.ctx) {
        list.push(
          `That conversation fills ${((used / slot.ctx) * 100).toFixed(1)}% of ${name}'s ${tokens(slot.ctx)} window: room for about ${short(((slot.ctx - used) * 0.75) / 250)} more pages before it has to forget.`,
        )
      }
    }
    const speed = model.rate || model.lastRate
    if (speed) {
      list.push(
        `At ${speed.toFixed(0)} tok/s, ${name} writes about ${(speed / 1.3).toFixed(0)}× faster than a fast typist, a paperback page every ${(250 / 0.75 / speed).toFixed(1)}s.`,
      )
    }
    const prefill = metric("prompt_tokens_total") / Math.max(0.001, metric("prompt_seconds_total"))
    if (prefill > 1) {
      list.push(
        `${name} reads at ${short(prefill)} tok/s: a 300-page novel (~100K tokens) in ${(100_000 / prefill).toFixed(0)} seconds.`,
      )
    }
    const reused = metric("prompt_tokens_cached_total")
    if (reused && prefill > 1) {
      list.push(
        `${name}'s prompt cache has reused ${short(reused)} tokens, saving about ${compactDuration(reused / prefill)} of rereading.`,
      )
    }
    const accepted = metric("spec_decode_num_accepted_tokens_total")
    const drafted = metric("spec_decode_num_draft_tokens_total")
    if (accepted && drafted) {
      list.push(
        `${name}'s ${model.spec || "draft"} drafter guessed ${short(accepted)} of ${short(drafted)} tokens right (${((accepted / drafted) * 100).toFixed(0)}%): that's ${out ? ((accepted / out) * 100).toFixed(0) : "?"}% of everything it wrote, nearly free.`,
      )
    }
    if (model.size && model.params) {
      const params =
        Number.parseFloat(model.params) *
        (/b/i.test(model.params) ? 1e9 : /m/i.test(model.params) ? 1e6 : 1)
      if (params) {
        list.push(
          `${name} squeezes ${model.params} parameters into ${bytes(model.size)}: ${((model.size * 8) / params).toFixed(1)} bits each, down from 16.`,
        )
      }
    } else if (model.size) {
      list.push(
        `${name} weighs ${bytes(model.size)}: ${big(model.size / 1474560)} floppies of pure weights.`,
      )
    }
    if (model.maxCtx > model.ctx && model.ctx) {
      list.push(
        `${name} could hold ${tokens(model.maxCtx)} tokens of context (~${short((model.maxCtx * 0.75) / 250)} pages) but is loaded with ${tokens(model.ctx)}.`,
      )
    }
    const unloads = model.notes.find((note) => note.startsWith("unloads in"))
    if (unloads) {
      list.push(
        `${name} ${unloads.replace("unloads", "goes back to disk")} unless someone talks to it.`,
      )
    }
  }

  const cloud = [...sessions.values()]
  const cloudOut = cloud.reduce((sum, session) => sum + session.output, 0)
  const cloudCost = cloud.reduce((sum, session) => sum + session.cost, 0)
  if (cloudOut) {
    list.push(
      `Cloud agents wrote ${short(cloudOut)} tokens today${cloudCost >= 0.01 ? `, about $${cloudCost.toFixed(2)} at API list prices` : ""}: roughly ${((cloudOut * 0.75) / 250).toFixed(0)} pages.`,
    )
  }
  // What the cache saved: every cached token billed at the cache price instead of full input.
  let cacheSaved = 0
  for (const session of cloud) {
    const prices = priceOf(session.model)
    if (prices) {
      cacheSaved += (session.cached * ((prices[0] ?? 0) - (prices[2] ?? 0))) / 1e6
    }
  }
  if (cacheSaved >= 0.01) {
    list.push(`Prompt caching saved your cloud sessions about $${cacheSaved.toFixed(2)} today.`)
  }
  const busiest = cloud.toSorted((a, b) => b.output - a.output)[0]
  if (busiest?.output) {
    list.push(
      `The chattiest cloud session today is "${truncate(busiest.title || busiest.project, 40)}" (${shortModel(busiest.model)}), ${short(busiest.output)} tokens out.`,
    )
  }
  const saved = localSavings()
  if (saved.out && saved.cost >= 0.01) {
    list.push(
      `Your local models wrote ${short(saved.out)} tokens that would have cost about $${saved.cost.toFixed(2)} on Claude Sonnet 5.5.`,
    )
  }
  if (state.processCount) {
    list.push(
      `${state.processCount} processes are alive. The busiest is ${state.procs[0]?.name ?? "?"}.`,
    )
  }
  const about = list.splice(0)

  if (state.mem.swapUsed > 1024 ** 3) {
    list.push(`${bytes(state.mem.swapUsed)} is swapped out: your SSD is moonlighting as RAM.`)
  }
  list.unshift(...system)
  // Every other fact is about the loaded models, so what they're doing comes round often.
  const mixed: string[] = []
  for (let at = 0; at < Math.max(list.length, about.length); at++) {
    const own = list[at]
    const model = about[at]
    if (own) {
      mixed.push(own)
    }
    if (model) {
      mixed.push(model)
    }
  }
  return mixed
}

// --- Drawing.
const cpuChart = createChart()
const gpuChart = createChart()

function panel(frame: Frame, rect: Rect, title: string, color: Color) {
  return drawBox(frame.cells, rect, {
    style: frame.styles.style({ fg: FAINT }),
    title,
    titleStyle: frame.styles.style({ fg: color, bold: true }),
  })
}

function label(
  frame: Frame,
  x: number,
  y: number,
  name: string,
  value: string,
  clip: Rect,
  color: Color = TEXT,
) {
  const end = text(frame, x, y, name, { fg: MUTED }, clip)
  return text(frame, end + 1, y, value, { fg: color, bold: true }, clip)
}

function meterRow(
  frame: Frame,
  rect: Rect,
  y: number,
  name: string,
  share: number,
  value: string,
  color?: Color,
  widths?: { name: number; value: number },
) {
  if (y >= rect.y + rect.rows) {
    return
  }
  const nameWidth = Math.max(widths?.name ?? 9, name.length + 1)
  const valueWidth = Math.max(widths?.value ?? 7, value.length + 1)
  text(frame, rect.x, y, name, { fg: MUTED }, rect)
  const fill = color ?? heat(share)
  drawMeter(
    frame,
    {
      x: rect.x + nameWidth,
      y,
      columns: Math.max(0, rect.columns - nameWidth - valueWidth),
      rows: 1,
    },
    share,
    { style: { fg: fill }, track: { fg: "#262626" } },
  )
  const right = rect.x + rect.columns
  text(frame, right - value.length, y, value, { fg: fill, bold: true }, rect)
}

// Per-core bars, rising from the bottom in eighths, colored by cluster.
function drawCores(frame: Frame, rect: Rect) {
  const count = shown.cores.length
  if (!count || rect.rows < 2) {
    return
  }
  // On Apple silicon the lower performance level is numbered first.
  const firstLevel = info.perf1.count || 0
  const barWidth = Math.max(1, Math.min(3, Math.floor((rect.columns + 1) / count) - 1))
  const span = count * (barWidth + 1) - 1
  const left = rect.x + Math.max(0, Math.floor((rect.columns - span) / 2))
  const height = rect.rows - 1
  const BARS = " ▁▂▃▄▅▆▇█"
  for (let core = 0; core < count; core++) {
    const share = shown.cores[core] ?? 0
    const color = core < firstLevel ? TEAL : PINK
    const style = frame.styles.style({ fg: share > 0.85 ? RED : color })
    const x = left + core * (barWidth + 1)
    const eighths = Math.round(share * height * 8)
    for (let row = 0; row < height; row++) {
      const fromBottom = height - 1 - row
      const level = Math.max(0, Math.min(8, eighths - fromBottom * 8))
      const glyph = level === 0 ? "·" : (BARS[level] ?? "█")
      text(
        frame,
        x,
        rect.y + row,
        glyph.repeat(barWidth),
        level === 0 ? { fg: "#262626" } : style,
        rect,
      )
    }
  }
  const legend = info.perf1.count
    ? `■ ${info.perf1.count} ${info.perf1.name}  ■ ${info.perf0.count} ${info.perf0.name}`
    : `${count} cores`
  const at = rect.x + Math.max(0, Math.floor((rect.columns - legend.length) / 2))
  if (info.perf1.count) {
    const half = `■ ${info.perf1.count} ${info.perf1.name}  `
    text(frame, at, rect.y + height, half, { fg: TEAL }, rect)
    text(
      frame,
      at + half.length,
      rect.y + height,
      `■ ${info.perf0.count} ${info.perf0.name}`,
      { fg: PINK },
      rect,
    )
  } else {
    text(frame, at, rect.y + height, legend, { fg: MUTED }, rect)
  }
}

function drawCpu(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `CPU · ${info.chip}`, TEAL)
  if (inner.rows < 3) {
    return
  }
  const pct = `${(shown.cpu * 100).toFixed(0)}%`
  const load = state.load.map((value) => value.toFixed(2)).join(" ")
  const end = label(frame, inner.x, inner.y, "total", pct, inner, heat(shown.cpu))
  label(frame, end + 3, inner.y, "load", load, inner)
  const body = { ...inner, y: inner.y + 1, rows: inner.rows - 1 }
  const [bars, chart] = split(body, "rows", [-1, -1])
  if (bars) {
    drawCores(frame, bars)
  }
  if (chart && chart.rows > 1) {
    cpuChart.draw(frame, chart, {
      series: [{ values: recent(state.cpuHistory, (chart.columns - 5) * 2), style: { fg: TEAL } }],
      min: 0,
      max: 100,
      format: (value) => `${Math.round(value)}%`,
    })
  }
}

function drawGpu(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `GPU · ${info.gpuCores || "?"} cores · Metal`, VIOLET)
  if (inner.rows < 3) {
    return
  }
  meterRow(frame, inner, inner.y, "device", shown.gpu, `${(shown.gpu * 100).toFixed(0)}%`, VIOLET)
  meterRow(
    frame,
    inner,
    inner.y + 1,
    "renderer",
    shown.renderer,
    `${(shown.renderer * 100).toFixed(0)}%`,
    PINK,
  )
  meterRow(
    frame,
    inner,
    inner.y + 2,
    "tiler",
    shown.tiler,
    `${(shown.tiler * 100).toFixed(0)}%`,
    BLUE,
  )
  if (inner.rows > 3) {
    label(frame, inner.x, inner.y + 3, "gpu memory", bytes(state.gpu.memory), inner, VIOLET)
  }
  const chart = { ...inner, y: inner.y + 5, rows: inner.rows - 5 }
  if (chart.rows > 1) {
    gpuChart.draw(frame, chart, {
      series: [
        { values: recent(state.rendererHistory, (chart.columns - 5) * 2), style: { fg: PINK } },
        { values: recent(state.gpuHistory, (chart.columns - 5) * 2), style: { fg: VIOLET } },
      ],
      min: 0,
      max: 100,
      format: (value) => `${Math.round(value)}%`,
    })
  }
}

function drawMemory(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `Memory · ${bytes(info.memory, 0)} unified`, BLUE)
  const used = state.mem.used / info.memory
  meterRow(frame, inner, inner.y, "used", used, bytes(state.mem.used), BLUE)
  meterRow(
    frame,
    inner,
    inner.y + 1,
    "wired",
    state.mem.wired / info.memory,
    bytes(state.mem.wired),
    AMBER,
  )
  meterRow(
    frame,
    inner,
    inner.y + 2,
    "compress",
    state.mem.compressed / info.memory,
    bytes(state.mem.compressed),
    PINK,
  )
  meterRow(
    frame,
    inner,
    inner.y + 3,
    "cached",
    state.mem.cached / info.memory,
    bytes(state.mem.cached),
    MUTED,
  )
  // macOS grows swap as it needs it, so what's in it is history; paging now is what hurts.
  const paging = state.mem.swapping
  meterRow(
    frame,
    inner,
    inner.y + 4,
    "swap",
    state.mem.swapUsed / info.memory,
    paging > 0 ? `${bytes(state.mem.swapUsed)} +${bytes(paging, 0)}/s` : bytes(state.mem.swapUsed),
    paging > 1024 ** 2 ? RED : paging > 0 ? AMBER : MUTED,
  )
  const spark = { ...inner, y: inner.y + 5, rows: inner.rows - 5 }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.memHistory, { min: 0, max: 100, style: { fg: BLUE } })
  }
}

function drawPower(frame: Frame, rect: Rect) {
  const b = state.battery
  const inner = panel(frame, rect, "Power", GREEN)
  if (!b.present) {
    text(
      frame,
      inner.x,
      inner.y,
      "No battery — plugged into the wall for life.",
      { fg: MUTED },
      inner,
    )
    return
  }
  const color = b.percent < 0.2 ? RED : b.percent < 0.4 ? AMBER : GREEN
  const status = b.charging ? "⚡ charging" : b.external ? "🔌 on AC" : "🔋 on battery"
  meterRow(frame, inner, inner.y, "charge", b.percent, `${(b.percent * 100).toFixed(0)}%`, color)
  if (b.mode) {
    const badge = ` ${b.mode} `
    const modeColor = b.mode === "Low Power" ? AMBER : b.mode === "High Power" ? GREEN : FAINT
    text(
      frame,
      inner.x + inner.columns - badge.length,
      inner.y + 1,
      badge,
      { fg: modeColor, inverse: b.mode !== "Automatic" },
      inner,
    )
  }
  let end = text(frame, inner.x, inner.y + 1, status, { fg: TEXT }, inner)
  if (b.remaining && !b.external) {
    text(frame, end + 2, inner.y + 1, `${b.remaining} left`, { fg: MUTED }, inner)
  }
  const flow = b.watts >= 0 ? "in " : "out"
  end = label(
    frame,
    inner.x,
    inner.y + 2,
    `power ${flow}`,
    `${Math.abs(b.watts).toFixed(1)} W`,
    inner,
    b.watts >= 0 ? GREEN : AMBER,
  )
  if (b.adapter) {
    label(frame, end + 2, inner.y + 2, "adapter", `${b.adapter} W`, inner)
  }
  end = label(
    frame,
    inner.x,
    inner.y + 3,
    "health",
    `${(b.health * 100).toFixed(1)}%`,
    inner,
    b.health >= 0.8 ? GREEN : AMBER,
  )
  label(frame, end + 2, inner.y + 3, "cycles", String(b.cycles), inner)
  const spark = { ...inner, y: inner.y + 4, rows: inner.rows - 4 }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.wattHistory, {
      min: 0,
      style: { fg: b.watts >= 0 ? GREEN : AMBER },
    })
  }
}

// Apple Silicon starts slowing itself somewhere past 100 °C; these marks are where to start looking.
function tempColor(celsius: number) {
  return celsius >= 100 ? RED : celsius >= 90 ? AMBER : celsius >= 70 ? TEAL : GREEN
}

// A rotor is a two-bladed propeller in a 5×3 box. Its eight compass points run clockwise from
// north, each with the stroke that points out from the hub, and a blade sits on opposite points.
const ROTOR_POINTS: [number, number, string][] = [
  [2, 0, "│"],
  [4, 0, "╱"],
  [4, 1, "─"],
  [4, 2, "╲"],
  [2, 2, "│"],
  [0, 2, "╱"],
  [0, 1, "─"],
  [0, 0, "╲"],
]
const rotorPhases: number[] = []

// The real fans turn 80 times a second, too fast to draw, so a rotor's spin only tracks the share
// of top speed: a slow turn at idle, a blur near the top.
function drawRotors(frame: Frame, inner: Rect) {
  const width = 16
  const names = state.fans.length === 2 ? ["L", "R"] : []
  state.fans.forEach((fan, at) => {
    const x = inner.x + at * Math.max(width, Math.floor(inner.columns / state.fans.length))
    if (x + width > inner.x + inner.columns + 2) {
      return
    }
    const share = Math.min(1, fan.rpm / fan.max)
    const color = heat(share)
    const turns = fan.rpm > 0 ? 1.5 + share * 14 : 0
    const phase = ((rotorPhases[at] ?? 0) + (frame.delta / 1000) * turns) % 8
    rotorPhases[at] = phase
    const step = Math.floor(phase)
    ROTOR_POINTS.forEach(([dx, dy, glyph], point) => {
      const behind = (step - point + 8) % 4
      const style: StyleInput =
        behind === 0
          ? { fg: color, bold: true }
          : behind === 1 && fan.rpm > 0
            ? { fg: color, dim: true }
            : { fg: FAINT }
      text(frame, x + dx, inner.y + dy, behind <= 1 ? glyph : "·", style, inner)
    })
    text(frame, x + 2, inner.y + 1, "●", { fg: TEXT }, inner)
    text(frame, x + 6, inner.y, `fan ${names[at] ?? at + 1}`, { fg: MUTED }, inner)
    text(frame, x + 6, inner.y + 1, `${fan.rpm} rpm`, { fg: color, bold: true }, inner)
    text(frame, x + 6, inner.y + 2, `${(share * 100).toFixed(0)}% max`, { fg: MUTED }, inner)
  })
}

function drawThermals(frame: Frame, rect: Rect) {
  const t = state.temps
  const pressure =
    ["", " · moderate", " · heavy", " · trapping", " · sleeping"][state.thermal] ?? ""
  const inner = panel(frame, rect, `Fans & Temps${pressure}`, state.thermal ? RED : TEAL)
  if (!state.sensorsRead) {
    text(frame, inner.x, inner.y, "reading sensors…", { fg: MUTED }, inner)
    return
  }
  let y = inner.y
  if (!state.fans.length) {
    text(frame, inner.x, y++, "no fans · passive cooling", { fg: MUTED }, inner)
  }
  if (state.fans.length && inner.rows >= 3) {
    drawRotors(frame, inner)
    y += 3
  }
  if (!t.hottest && !t.battery) {
    text(frame, inner.x, y, "no temperature sensors", { fg: MUTED }, inner)
    return
  }
  if (t.hottest && y < inner.y + inner.rows) {
    const end = label(
      frame,
      inner.x,
      y,
      "chip",
      `${t.hottest.toFixed(0)}°C`,
      inner,
      tempColor(t.hottest),
    )
    label(frame, end + 2, y, "avg", `${t.average.toFixed(0)}°C`, inner, tempColor(t.average))
    y++
  }
  if ((t.battery || t.ssd) && y < inner.y + inner.rows) {
    let end = inner.x - 2
    if (t.battery) {
      end = label(
        frame,
        end + 2,
        y,
        "battery",
        `${t.battery.toFixed(0)}°C`,
        inner,
        t.battery >= 40 ? AMBER : TEXT,
      )
    }
    if (t.ssd) {
      label(frame, end + 2, y, "ssd", `${t.ssd.toFixed(0)}°C`, inner)
    }
    y++
  }
  const spark = { ...inner, y, rows: inner.y + inner.rows - y }
  if (spark.rows > 0) {
    drawSparkline(frame, spark, state.tempHistory, {
      min: 30,
      max: 110,
      style: { fg: tempColor(t.hottest) },
    })
  }
}

function drawNetwork(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "Network & Disk", AMBER)
  const half = Math.floor(inner.columns / 2)
  label(frame, inner.x, inner.y, "↓", `${bytes(state.net.rx)}/s`, inner, BLUE)
  label(frame, inner.x + half, inner.y, "↑", `${bytes(state.net.tx)}/s`, inner, PINK)
  const graphs = { ...inner, y: inner.y + 1, rows: Math.max(0, inner.rows - 3) }
  if (graphs.rows > 0) {
    const [down, up] = split(graphs, "columns", [-1, -1], 1)
    if (down && up) {
      drawSparkline(frame, down, state.rxHistory, { style: { fg: BLUE } })
      drawSparkline(frame, up, state.txHistory, { style: { fg: PINK } })
    }
  }
  const y = inner.y + inner.rows - 2
  if (state.disk.total && y > inner.y) {
    text(
      frame,
      inner.x,
      y,
      `total ↓ ${bytes(state.net.rxTotal)}  ↑ ${bytes(state.net.txTotal)}`,
      { fg: MUTED },
      inner,
    )
    meterRow(
      frame,
      inner,
      y + 1,
      "disk",
      state.disk.used / state.disk.total,
      `${bytes(state.disk.free, 0)} free`,
      AMBER,
    )
  }
}

// Noise: a daemon or small app doing nothing. Shown again the moment it does something.
function quiet(app: AppUsage) {
  return (
    !app.model &&
    app.cpu < (app.system ? 5 : 1) &&
    app.gpu < 0.02 &&
    app.memory < (app.system ? 1024 ** 3 : 256 * 1024 ** 2)
  )
}

function quitWorthy(app: AppUsage) {
  return !app.model && !app.system && app.memory >= 2 * 1024 ** 3
}

// The apps, as a memory budget: memory decides whether a model fits, so the models come first,
// then whatever else holds memory, the GPU or the CPU. Idle daemons fold into one line.
function drawProcesses(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, `Apps by ${state.sortBy}`, RED)
  if (inner.rows < 2) {
    return
  }
  const total = info.memory
  const free = Math.max(0, total - state.mem.used)
  const freeShare = free / total
  const paging = state.mem.swapping
  const bottom = inner.y + inner.rows
  const roomy = inner.rows >= 9
  let y = inner.y

  // What quitting would give back: the biggest apps that aren't models or the system.
  const candidates = state.procs.filter(quitWorthy).toSorted((a, b) => b.memory - a.memory)
  const tight = freeShare < 0.15 || paging > 0
  const freed = candidates.slice(0, 2).reduce((sum, app) => sum + app.memory, 0)
  const advice = tight && candidates.length ? `quit ↓ → +${bytes(freed, 0)}` : ""

  // What's allocated to the GPU against what Metal lets it have: the next model has to fit in
  // the gap. Idle models can sit allocated with little of it in active use, shown after.
  const gpuShare = info.gpuCap ? state.gpu.allocated / info.gpuCap : 0
  if (roomy) {
    const freeText = `${bytes(free)} of ${bytes(total, 0)}`
    const gpuText = `${bytes(state.gpu.allocated, 0)} of ${bytes(info.gpuCap, 0)}`
    const widths = { name: 10, value: Math.max(freeText.length, gpuText.length) + 1 }
    meterRow(
      frame,
      inner,
      y++,
      "free",
      freeShare,
      freeText,
      freeShare < 0.1 ? RED : freeShare < 0.2 ? AMBER : GREEN,
      widths,
    )
    meterRow(
      frame,
      inner,
      y++,
      "gpu alloc",
      gpuShare,
      gpuText,
      gpuShare > 0.92 ? RED : gpuShare > 0.8 ? AMBER : VIOLET,
      widths,
    )
  }
  // A line only when there's something to do: paging now is what slows a model, and swap left
  // over from hours ago isn't. Metal's default cap only matters once the GPU nears it.
  const lowPower = state.battery.mode === "Low Power"
  const capNote = roomy && !info.gpuCapSet && gpuShare > 0.8 ? "cap is Metal's default" : ""
  if (paging > 0 || lowPower || advice || capNote) {
    let x = inner.x
    if (paging > 0) {
      x = text(
        frame,
        x,
        y,
        `paging ${bytes(paging)}/s`,
        { fg: paging > 1024 ** 2 ? RED : AMBER, bold: true },
        inner,
      )
      x += 2
    }
    if (lowPower) {
      x = text(frame, x, y, "low power: GPU −⅓", { fg: AMBER, bold: true }, inner) + 2
    }
    if (advice) {
      x = text(frame, x, y, advice, { fg: AMBER }, inner) + 2
    }
    if (capNote) {
      text(frame, x, y, capNote, { fg: FAINT }, inner)
    }
    y++
  }

  const owners = new Set([...models.values()].map((model) => model.owner))
  const busyModel = [...models.values()].some((model) => statusOf(model)[0] === "generating")
  const modelApps = state.procs.filter((app) => app.model).toSorted((a, b) => b.memory - a.memory)
  const hidden = state.procs.filter(quiet)
  let others = state.procs.filter((app) => !app.model && !quiet(app))
  if (state.sortBy === "gpu") {
    others = others.filter((app) => app.gpu >= 0.02)
  }
  const key = (app: AppUsage) =>
    state.sortBy === "gpu" ? app.gpu : state.sortBy === "cpu" ? app.cpu : app.memory
  others = others.toSorted((a, b) => key(b) - key(a) || b.memory - a.memory)
  // Each model's host app follows it, so what a model costs reads as one block.
  const hosts = others.filter((app) => owners.has(app.name))
  others = others.filter((app) => !owners.has(app.name))
  const sorted = [...modelApps, ...hosts, ...others]

  // Columns, narrowest first to go: CPU, then GPU. Names keep at least 12 cells.
  const memWidth = 7
  const showGpu = inner.columns >= 2 + 12 + memWidth + 5
  const showCpu = inner.columns >= 2 + 12 + memWidth + 10
  const nameWidth = inner.columns - 2 - memWidth - (showGpu ? 5 : 0) - (showCpu ? 5 : 0) - 1
  const memX = inner.x + 2 + nameWidth + 1
  const gpuX = memX + memWidth
  const cpuX = gpuX + (showGpu ? 5 : 0)
  const heading: StyleInput = { fg: FAINT, bold: true }
  if (y < bottom - 1) {
    text(frame, inner.x + 2, y, "APP", heading, inner)
    text(frame, memX, y, "MEM".padStart(memWidth), heading, inner)
    if (showGpu) {
      text(frame, gpuX, y, "GPU".padStart(5), heading, inner)
    }
    if (showCpu) {
      text(frame, cpuX, y, "CPU".padStart(5), heading, inner)
    }
    y++
  }

  const rows = Math.max(0, bottom - y - 1)
  const shownApps = sorted.slice(0, rows)
  for (const app of shownApps) {
    const gpu = Math.min(1, app.gpu)
    // A non-model app using the GPU while a model generates is taking time from it.
    const competing = !app.model && !app.system && !owners.has(app.name) && busyModel && gpu > 0.05
    const quit = tight && quitWorthy(app) && candidates.slice(0, 2).includes(app)
    const marker = app.model ? "◆" : competing ? "!" : quit ? "↓" : " "
    text(
      frame,
      inner.x,
      y,
      marker,
      { fg: app.model ? GREEN : competing ? RED : AMBER, bold: true },
      inner,
    )
    const suffix = app.model
      ? ` ${shortOwner(app.name.replace(/ model$/, ""))}`
      : app.count > 1
        ? ` ×${app.count}`
        : ""
    const indent = hosts.includes(app) ? 2 : 0
    const title = truncate(
      `${indent ? "└ " : ""}${app.model || app.name}`,
      Math.max(4, nameWidth - suffix.length),
    )
    const after = text(
      frame,
      inner.x + 2,
      y,
      title,
      { fg: app.system ? MUTED : TEXT, bold: Boolean(app.model) },
      inner,
    )
    text(frame, after, y, suffix, { fg: FAINT }, { ...inner, columns: memX - inner.x - 1 })
    // A model is meant to be big: only other apps get warning colors for their size.
    const memShare = app.memory / total
    const memColor = app.model ? GREEN : memShare > 0.1 ? AMBER : quit ? AMBER : BLUE
    const memText = bytes(
      app.memory,
      app.memory >= 1024 ** 3 && app.memory < 10 * 1024 ** 3 ? 1 : 0,
    )
    text(frame, memX, y, memText.padStart(memWidth), { fg: memColor }, inner)
    if (showGpu) {
      const gpuText = gpu >= 0.005 ? `${(gpu * 100).toFixed(0)}%` : "·"
      text(
        frame,
        gpuX,
        y,
        gpuText.padStart(5),
        { fg: competing ? RED : gpu > 0.05 ? VIOLET : FAINT, bold: competing },
        inner,
      )
    }
    if (showCpu) {
      const cpuText = app.cpu >= 0.5 ? `${app.cpu.toFixed(0)}%` : "·"
      text(
        frame,
        cpuX,
        y,
        cpuText.padStart(5),
        { fg: app.cpu > 100 ? RED : app.cpu > 25 ? AMBER : app.cpu >= 0.5 ? MUTED : FAINT },
        inner,
      )
    }
    y++
  }
  // The key for the marks, only those on screen.
  const marks = new Set<string>()
  for (const app of shownApps) {
    const competing =
      !app.model && !app.system && !owners.has(app.name) && busyModel && Math.min(1, app.gpu) > 0.05
    if (competing) {
      marks.add("! GPU")
    } else if (tight && candidates.slice(0, 2).includes(app)) {
      marks.add("↓ quit")
    }
  }
  if (marks.size) {
    const legend = ` ${[...marks].join(" ")} `
    text(frame, rect.x + rect.columns - legend.length - 2, rect.y, legend, { fg: AMBER }, rect)
  }
  if (state.sortBy === "gpu" && !others.length && y < bottom - 1) {
    text(frame, inner.x + 2, y, "nothing else on the GPU", { fg: GREEN }, inner)
  }

  // Everything not listed, counted and added up the same way.
  const unlisted = [...hidden, ...sorted.slice(shownApps.length)]
  const unlistedMemory = unlisted.reduce((sum, app) => sum + app.memory, 0)
  text(
    frame,
    inner.x,
    bottom - 1,
    `+${unlisted.length} more · ${bytes(unlistedMemory)}`,
    { fg: FAINT },
    inner,
  )
}

function drawModels(frame: Frame, rect: Rect) {
  const list = [...models.values()].toSorted((a, b) => a.id.localeCompare(b.id))
  const inner = panel(
    frame,
    rect,
    list.length ? `Local models · ${list.length} loaded` : "Local models",
    GREEN,
  )
  const bottom = inner.y + inner.rows
  const shelf = [...installed].map(([app, count]) => `${app} ${count}`).join(" · ")
  if (!list.length) {
    text(frame, inner.x, inner.y, "Nothing loaded right now.", { fg: MUTED }, inner)
    text(
      frame,
      inner.x,
      inner.y + 1,
      "llama.cpp, Ollama, LM Studio, oMLX and MLX show up here.",
      { fg: FAINT },
      inner,
    )
    if (shelf) {
      text(frame, inner.x, inner.y + 3, `installed · ${shelf}`, { fg: FAINT }, inner)
    }
    return
  }
  // Unless one was picked with m, follow whichever is generating.
  const busy = list.find((model) => statusOf(model)[0] === "generating")
  if (!pick.manual && busy) {
    pick.id = busy.id
  }
  const model = list.find((candidate) => candidate.id === pick.id) ?? list[0]
  if (!model) {
    return
  }
  pick.id = model.id
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
  let y = inner.y

  // With more than one loaded, a line each, and the chosen one in full below.
  const lines = list.length > 1 ? Math.min(list.length, Math.max(1, Math.floor(inner.rows / 4))) : 0
  const sizeWidth = 9
  for (let at = 0; at < lines; at++) {
    const item = list[at]
    if (!item) {
      break
    }
    const [status, color] = statusOf(item)
    const chosen = item.id === model.id
    const live = status === "generating" || status === "reading prompt" || status === "busy"
    text(frame, inner.x, y, chosen ? "▸" : " ", { fg: TEXT, bold: true }, inner)
    text(
      frame,
      inner.x + 1,
      y,
      "●",
      { fg: live ? rgb(pulse * 0.4, 0.5 + pulse * 0.5, 0.4) : FAINT },
      inner,
    )
    const right = `${shortOwner(item.owner).padStart(9)} ${(item.size ? bytes(item.size, 0) : "").padStart(sizeWidth - 3)}  ${status.padEnd(10)}`
    const nameWidth = Math.max(4, inner.columns - 3 - right.length - 1)
    text(
      frame,
      inner.x + 3,
      y,
      truncate(item.name, nameWidth),
      { fg: chosen ? TEXT : MUTED, bold: chosen },
      inner,
    )
    const rightX = inner.x + inner.columns - right.length
    text(frame, rightX, y, shortOwner(item.owner).padStart(9), { fg: FAINT }, inner)
    text(
      frame,
      rightX + 10,
      y,
      (item.size ? bytes(item.size, 0) : "").padStart(sizeWidth - 3),
      { fg: FAINT },
      inner,
    )
    text(frame, rightX + 10 + sizeWidth - 1, y, status, { fg: color }, inner)
    y++
  }
  if (lines) {
    text(frame, inner.x, y++, "─".repeat(inner.columns), { fg: "#262626" }, inner)
  } else {
    const [status, color] = statusOf(model)
    const live = status !== "idle" && status !== "offline"
    const x = text(
      frame,
      inner.x,
      y,
      "●",
      { fg: live ? rgb(pulse * 0.4, 0.5 + pulse * 0.5, 0.4) : FAINT },
      inner,
    )
    text(
      frame,
      x + 1,
      y,
      truncate(model.name, inner.columns - status.length - 3),
      { fg: TEXT, bold: true },
      inner,
    )
    text(
      frame,
      inner.x + inner.columns - status.length,
      y,
      status,
      { fg: color, bold: true },
      inner,
    )
    y++
  }

  const via = model.owner === model.engine ? model.engine : `${model.engine} via ${model.owner}`
  const about = [
    model.params,
    model.quant,
    model.size ? `${bytes(model.size)} on disk` : "",
    model.kind,
    model.quant.toUpperCase().startsWith("UD-") ? "Unsloth Dynamic" : "",
    model.vision ? "vision" : "",
    via,
  ]
  text(frame, inner.x, y++, about.filter(Boolean).join(" · "), { fg: MUTED }, inner)
  const setup = [
    model.ctx
      ? `ctx ${tokens(model.ctx)}${model.maxCtx > model.ctx ? ` of ${tokens(model.maxCtx)}` : ""}`
      : "",
    model.kv ? `KV ${model.kv}` : "",
    model.flash ? "flash-attn" : "",
    model.spec ? `spec ${model.spec}` : "",
    model.uptime ? `up ${compactDuration(model.uptime)}` : "",
  ]
  text(frame, inner.x, y++, setup.filter(Boolean).join(" · "), { fg: FAINT }, inner)
  const users = clientsOf(model)
  label(frame, inner.x, y++, "used by", users || "no one connected", inner, users ? TEXT : FAINT)
  // A batch job working the model: who started it, and how far it has got.
  for (const job of jobsOf(model)) {
    if (y >= bottom - 3) {
      break
    }
    const since = localTime(job.started)
    const when = job.started ? ` at ${pad(since.hours)}:${pad(since.minutes)}` : ""
    const x = text(frame, inner.x, y, "▶ ", { fg: GREEN, bold: true }, inner)
    const after = text(frame, x, y, job.name, { fg: TEXT, bold: true }, inner)
    text(
      frame,
      after,
      y++,
      ` · started${job.by ? ` by ${job.by}` : ""}${when}`,
      { fg: MUTED },
      inner,
    )
    if (job.total) {
      const stalled = jobStalled(job)
      const left = jobLeft(job)
      const status = stalled
        ? `no progress for ${compactDuration(stalled)}`
        : left
          ? `~${compactDuration(left)} left`
          : ""
      const value = `${job.done}/${job.total} · ${((job.done / job.total) * 100).toFixed(0)}%${status ? ` · ${status}` : ""}`
      const color = stalled ? AMBER : TEAL
      meterRow(frame, inner, y++, "", job.done / job.total, value, color, { name: 2, value: 7 })
      if (stalled && job.gap && y < bottom - 3) {
        text(
          frame,
          inner.x + 2,
          y++,
          `stuck? it usually reports every ${compactDuration(job.gap)}; check its longest generations`,
          { fg: AMBER },
          inner,
        )
      }
    }
  }
  if (model.notes.length) {
    text(frame, inner.x, y++, model.notes.join(" · "), { fg: FAINT }, inner)
  }
  y++

  const metric = (key: string) => model.metrics.get(key) ?? 0
  const footer = 2
  // A fine-tune: its loss so far, falling as it learns.
  if (model.engine === "Unsloth" && model.history.length > 1 && y < bottom - footer - 1) {
    text(frame, inner.x, y++, "loss", { fg: MUTED }, inner)
    const graph = Math.min(4, bottom - footer - y)
    drawSparkline(frame, { x: inner.x, y, columns: inner.columns, rows: graph }, model.history, {
      min: 0,
      style: { fg: AMBER },
    })
    y += graph
  }
  if (model.engine === "llama.cpp" && model.pid && y < bottom - footer) {
    // Speed: live while it writes, the session's average otherwise.
    const average =
      metric("tokens_predicted_total") / Math.max(0.001, metric("tokens_predicted_seconds_total"))
    const prefillAverage =
      metric("prompt_tokens_total") / Math.max(0.001, metric("prompt_seconds_total"))
    const live = model.rate > 0
    const speed = live ? model.rate : average
    let x = inner.x
    if (live || model.metrics.size) {
      x = label(
        frame,
        x,
        y,
        live ? "speed" : "session avg",
        `${speed.toFixed(1)} tok/s`,
        inner,
        GREEN,
      )
    } else {
      x = model.lastRate
        ? label(frame, x, y, "last speed", `${model.lastRate.toFixed(1)} tok/s`, inner, GREEN)
        : model.locked
          ? label(
              frame,
              x,
              y,
              "speed",
              "unknown · its stats need the key it was started with",
              inner,
              MUTED,
            )
          : label(frame, x, y, "speed", "— no tokens yet", inner, MUTED)
    }
    const prefill = model.prefill > 0 ? model.prefill : prefillAverage
    if (prefill) {
      label(frame, x + 3, y, "prefill", `${short(prefill)} tok/s`, inner, AMBER)
    }
    y++
    // Against its own history: is this speed normal for this model on this Mac?
    const stats = speedStats(model)
    const previous = stats?.runs[stats.runs.length - 1]
    const current = live ? model.rate : (previous?.rate ?? 0)
    if (stats && current && y < bottom - footer) {
      const change = current / Math.max(0.001, stats.typical) - 1
      const slow = change < -0.2
      const fast = change > 0.1
      const after = label(
        frame,
        inner.x,
        y,
        live ? "vs typical" : "last run vs typical",
        `${stats.typical.toFixed(1)} tok/s`,
        inner,
        MUTED,
      )
      const verdict =
        Math.abs(change) < 0.05
          ? "  normal"
          : `  ${change < 0 ? "▼" : "▲"} ${Math.abs(change * 100).toFixed(0)}% ${change < 0 ? "slower" : "faster"}`
      text(frame, after, y, verdict, { fg: slow ? AMBER : fast ? GREEN : MUTED, bold: slow }, inner)
      y++
      if (slow && y < bottom - footer) {
        const depth = live
          ? Math.max(
              0,
              ...model.slots.filter((slot) => slot.busy).map((slot) => slot.prompt + slot.decoded),
            )
          : (previous?.depth ?? 0)
        const reasons = slowdowns(model, depth, stats.depth)
        text(
          frame,
          inner.x,
          y++,
          `why: ${reasons.length ? reasons.join(" · ") : "nothing obvious here"}`,
          { fg: AMBER },
          inner,
        )
      }
    }
    const graph = Math.min(
      3,
      Math.max(0, bottom - footer - y - model.slots.length - (stats ? 4 : 2)),
    )
    if (graph > 0) {
      drawSparkline(frame, { x: inner.x, y, columns: inner.columns, rows: graph }, model.history, {
        min: 0,
        style: { fg: GREEN },
      })
      y += graph
    }
    if (stats && y < bottom - footer - model.slots.length - 1) {
      const width = Math.min(inner.columns - 5, stats.runs.length)
      text(frame, inner.x, y, "runs", { fg: FAINT }, inner)
      drawSparkline(
        frame,
        { x: inner.x + 5, y, columns: width, rows: 1 },
        stats.runs.slice(-width).map((entry) => entry.rate),
        { min: 0, style: { fg: TEAL } },
      )
      y++
      text(
        frame,
        inner.x,
        y++,
        `best ${stats.best.rate.toFixed(1)} tok/s (${monthDay(stats.best.at)}${stats.best.battery ? ", on battery" : ""}) · ${stats.runs.length} runs · ${short(stats.tokens)} tokens`,
        { fg: FAINT },
        inner,
      )
    }
  }

  const drafted = metric("spec_decode_num_draft_tokens_total")
  const accepted = metric("spec_decode_num_accepted_tokens_total")
  if (drafted && y < bottom - footer) {
    meterRow(
      frame,
      inner,
      y++,
      "drafts",
      accepted / drafted,
      `${((accepted / drafted) * 100).toFixed(0)}% kept`,
      VIOLET,
    )
  }
  const fresh = metric("prompt_tokens_total")
  const reused = metric("prompt_tokens_cached_total")
  if (fresh + reused && y < bottom - footer) {
    meterRow(
      frame,
      inner,
      y++,
      "cache",
      reused / (fresh + reused),
      `${((reused / (fresh + reused)) * 100).toFixed(0)}% reused`,
      TEAL,
    )
  }

  // Slots, each a conversation: how much of its context is filled, and what it's doing.
  for (const slot of model.slots) {
    if (y >= bottom - footer) {
      break
    }
    const used = slot.busy ? slot.prompt + slot.decoded : 0
    const doing = !slot.busy
      ? "idle"
      : slot.decoded > 0
        ? `+${short(slot.decoded)} out`
        : `${(((slot.cached + slot.processed) / Math.max(1, slot.prompt)) * 100).toFixed(0)}% read`
    const value = slot.busy ? `${short(used)}/${tokens(slot.ctx)} ${doing}` : doing
    const color = !slot.busy ? FAINT : slot.decoded > 0 ? GREEN : AMBER
    meterRow(frame, inner, y++, `slot ${slot.id}`, slot.ctx ? used / slot.ctx : 0, value, color)
  }

  const out = metric("tokens_predicted_total")
  const running = metric("requests_processing")
  const queued = metric("requests_deferred")
  const session = model.metrics.size
    ? `session ${short(fresh + reused)} in · ${short(out)} out${running || queued ? ` · ${running} running, ${queued} queued` : ""}`
    : shelf
      ? `installed · ${shelf}`
      : ""
  text(frame, inner.x, bottom - 2, session, { fg: MUTED }, inner)
  const meta = [
    model.engine === "llama.cpp" && model.build ? `llama.cpp ${model.build}` : "",
    model.endpoint.replace(/^https?:\/\//, ""),
    model.rss ? `${bytes(model.rss)} rss` : "",
    model.pid ? `pid ${model.pid}` : "",
  ]
  text(frame, inner.x, bottom - 1, meta.filter(Boolean).join(" · "), { fg: FAINT }, inner)
}

/** `claude-opus-5-5` reads as `opus 5.5`. */
function shortModel(model: string) {
  const claude = model.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/)
  return claude ? `${claude[1]} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}` : model || "?"
}

function ago(ms: number) {
  const seconds = Math.max(0, ms / 1000)
  return seconds < 5
    ? "now"
    : seconds < 60
      ? `${Math.floor(seconds)}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : `${Math.floor(seconds / 3600)}h`
}

/** What the local models wrote, priced as if Claude Sonnet 5.5 had: what running them saved. */
function localSavings() {
  let out = 0
  let fresh = 0
  let reused = 0
  for (const model of models.values()) {
    out += model.metrics.get("tokens_predicted_total") ?? 0
    fresh += model.metrics.get("prompt_tokens_total") ?? 0
    reused += model.metrics.get("prompt_tokens_cached_total") ?? 0
  }
  return { out, cost: (fresh * 2 + reused * 0.1 + out * 10) / 1e6 }
}

function drawCloud(frame: Frame, rect: Rect) {
  const all = [...sessions.values()]
  const time = now()
  const working = all.filter((session) => time - session.updated < 30_000)
  const spend = all.reduce((sum, session) => sum + session.cost, 0)
  const title = `Cloud models · ${working.length} working${spend >= 0.01 ? ` · ~$${spend.toFixed(2)} today` : ""}`
  const inner = panel(frame, rect, title, BLUE)
  if (inner.rows < 1) {
    return
  }
  if (!all.length) {
    text(frame, inner.x, inner.y, "No cloud sessions today.", { fg: MUTED }, inner)
    text(
      frame,
      inner.x,
      inner.y + 1,
      "Claude Code and Codex sessions show up here.",
      { fg: FAINT },
      inner,
    )
    return
  }
  const bottom = inner.y + inner.rows
  const footer = Math.min(4, Math.max(0, inner.rows - 2))
  const active = all
    .filter((session) => time - session.updated < 15 * 60_000)
    .toSorted((a, b) => b.updated - a.updated)
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 200)
  let y = inner.y
  for (const session of active) {
    if (y >= bottom - footer) {
      break
    }
    const live = time - session.updated < 30_000
    const dot = live ? rgb(0.3 * pulse, 0.5 + 0.2 * pulse, 0.7 + 0.3 * pulse) : FAINT
    text(frame, inner.x, y, live ? "●" : "○", { fg: dot }, inner)
    const doing = live ? session.activity || "thinking" : `idle ${ago(time - session.updated)}`
    const right = ` ${shortModel(session.model).padEnd(9)} ${truncate(doing, 13).padEnd(13)}`
    const nameWidth = Math.max(6, inner.columns - 2 - right.length)
    const name = `${session.agent ? "↳ " : ""}${session.title || session.project || session.app}`
    text(
      frame,
      inner.x + 2,
      y,
      truncate(name, nameWidth),
      { fg: live ? TEXT : MUTED, bold: live && !session.agent },
      inner,
    )
    const rightX = inner.x + inner.columns - right.length
    text(frame, rightX, y, ` ${shortModel(session.model).padEnd(9)}`, { fg: FAINT }, inner)
    text(frame, rightX + 11, y, truncate(doing, 13), { fg: live ? BLUE : FAINT }, inner)
    y++
  }
  if (!active.length && y < bottom - footer) {
    text(
      frame,
      inner.x,
      y++,
      `${all.length} sessions today, none in the last 15m`,
      { fg: FAINT },
      inner,
    )
  }

  // The footer, from the bottom up, as room allows: savings, the Codex limit, today, and flow.
  let row = bottom - 1
  const saved = localSavings()
  if (footer >= 1 && saved.out) {
    text(
      frame,
      inner.x,
      row--,
      `local ${short(saved.out)} tok out ≈ $${saved.cost.toFixed(2)} on Sonnet`,
      { fg: GREEN },
      inner,
    )
  }
  if (footer >= 2 && codexLimit.seen) {
    const resets =
      codexLimit.resets > time
        ? ` · resets ${compactDuration((codexLimit.resets - time) / 1000)}`
        : ""
    const span =
      codexLimit.window >= 10080
        ? "wk"
        : codexLimit.window >= 300
          ? `${Math.round(codexLimit.window / 60)}h`
          : "limit"
    const share = codexLimit.used / 100
    meterRow(
      frame,
      inner,
      row--,
      `codex ${span}`,
      share,
      `${codexLimit.used.toFixed(0)}%${resets}`,
      share > 0.8 ? RED : share > 0.5 ? AMBER : BLUE,
    )
  }
  const fresh = all.reduce((sum, session) => sum + session.input + session.written, 0)
  const cached = all.reduce((sum, session) => sum + session.cached, 0)
  const out = all.reduce((sum, session) => sum + session.output, 0)
  if (footer >= 3) {
    const hit = fresh + cached ? (cached / (fresh + cached)) * 100 : 0
    text(
      frame,
      inner.x,
      row--,
      `today ${short(fresh + cached)} in (${hit.toFixed(0)}% cached) · ${short(out)} out`,
      { fg: MUTED },
      inner,
    )
  }
  if (footer >= 4) {
    const rate = cloudFlow[cloudFlow.length - 1] ?? 0
    const flow = `${short(rate)} tok/min out`
    text(frame, inner.x + inner.columns - flow.length, row, flow, { fg: BLUE }, inner)
    drawSparkline(
      frame,
      { x: inner.x, y: row, columns: Math.max(0, inner.columns - flow.length - 1), rows: 1 },
      cloudFlow,
      {
        min: 0,
        style: { fg: BLUE },
      },
    )
  }
}

// A plasma that runs faster and hotter the busier the GPU is.
let auraPhase = 0
function drawAura(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "GPU aura · fun facts", PINK)
  if (inner.rows < 2) {
    return
  }
  const list = facts()
  if (factSkip) {
    factSkip = false
    factChanged = frame.time
    factIndex++
  } else if (frame.time - factChanged > 7000) {
    factChanged = frame.time
    factIndex++
  }
  const fact = list.length ? list[factIndex % list.length] : ""
  const factRows = 3
  const aura = { ...inner, rows: Math.max(0, inner.rows - factRows) }
  const load = shown.gpu
  auraPhase += (frame.delta / 1000) * (0.4 + load * 3)
  const t = auraPhase
  const w = Math.max(1, aura.columns)
  const h = Math.max(1, aura.rows * 2)
  drawShader(frame, aura, (x, y) => {
    const u = x / w
    const v = y / h
    const a = Math.sin(u * 7 + t) + Math.sin(v * 9 - t * 1.3) + Math.sin((u + v) * 6 + t * 0.7)
    const r = Math.sin(Math.sqrt((u - 0.5) ** 2 * 40 + (v - 0.5) ** 2 * 18) * 5 - t * 2)
    const value = (a + r) / 4 + 0.5
    const glow = 0.25 + load * 0.75
    return rgb(
      (0.45 + 0.55 * Math.sin(value * 6.28 + 0.0)) * glow,
      (0.25 + 0.35 * Math.sin(value * 6.28 + 2.1)) * glow * (1 - load * 0.5),
      (0.55 + 0.45 * Math.sin(value * 6.28 + 4.2)) * glow,
    )
  })
  const lines = fact ? wrapText(`✦ ${fact}`, inner.columns) : []
  for (let at = 0; at < Math.min(factRows, lines.length); at++) {
    text(
      frame,
      inner.x,
      aura.y + aura.rows + at,
      lines[at] ?? "",
      { fg: at === 0 ? TEXT : MUTED },
      inner,
    )
  }
}

function wrapText(value: string, width: number) {
  const words = value.split(" ")
  const out: string[] = []
  let line = ""
  for (const word of words) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) {
    out.push(line)
  }
  return out
}

// --- Trouble: a warning under the header before the Mac starts to choke, gone when it's over.
interface Trouble {
  kind: string
  red: boolean
  text: string
}

const trouble = {
  active: [] as Trouble[],
  /** Seconds each kind has held, or been gone, so one bad sample doesn't flash a warning. */
  held: new Map<string, { on: number; off: number; last: Trouble }>(),
  notified: new Map<string, number>(),
  dismissed: "",
}

// MACPULSE_TROUBLE=gpu,swap,heat fakes trouble, to see the warning without causing it.
const FAKE_TROUBLE = new Set((process.env.MACPULSE_TROUBLE ?? "").split(",").filter(Boolean))

function generating() {
  return [...models.values()].some((model) => statusOf(model)[0] === "generating")
}

function troubleNow() {
  const found: Trouble[] = []
  const cap = info.gpuCap
  const gpuShare = FAKE_TROUBLE.has("gpu") ? 0.95 : cap ? state.gpu.allocated / cap : 0
  if (gpuShare >= 0.9) {
    found.push({
      kind: "gpu",
      red: gpuShare >= 0.97,
      text: `GPU memory ${bytes(gpuShare * cap, 0)} / ${bytes(cap, 0)} (${(gpuShare * 100).toFixed(0)}%)`,
    })
  }
  const swapping = FAKE_TROUBLE.has("swap") ? 38 * 1024 ** 2 : state.mem.swapping
  if (swapping > 1024 ** 2) {
    found.push({ kind: "swap", red: models.size > 0, text: `swapping ${bytes(swapping, 0)}/s` })
  }
  if (state.pressure >= 2) {
    found.push({
      kind: "pressure",
      red: state.pressure >= 4,
      text: `memory pressure ${state.pressure >= 4 ? "critical" : "high"}`,
    })
  }
  const thermal = FAKE_TROUBLE.has("heat") ? 2 : state.thermal
  if (thermal >= 1) {
    found.push({
      kind: "heat",
      red: thermal >= 2,
      text: thermal >= 2 ? "throttling hard for heat" : "chip throttling for heat",
    })
  }
  const busy = generating()
  if (busy && state.battery.mode === "Low Power") {
    found.push({
      kind: "low",
      red: false,
      text: "Low Power Mode on while generating (GPU about ⅓ slower)",
    })
  }
  if (busy && state.battery.present && !state.battery.external && state.battery.percent < 0.15) {
    found.push({
      kind: "battery",
      red: state.battery.percent < 0.07,
      text: `battery ${(state.battery.percent * 100).toFixed(0)}% while generating`,
    })
  }
  return found
}

function checkTrouble() {
  const current = troubleNow()
  for (const kind of new Set([...trouble.held.keys(), ...current.map((item) => item.kind)])) {
    const found = current.find((item) => item.kind === kind)
    const held = trouble.held.get(kind) ?? { on: 0, off: 0, last: found as Trouble }
    if (found) {
      held.on++
      held.off = 0
      held.last = found
    } else {
      held.off++
    }
    if (held.off >= 3) {
      trouble.held.delete(kind)
    } else {
      trouble.held.set(kind, held)
    }
  }
  const order = ["swap", "pressure", "gpu", "heat", "low", "battery"]
  trouble.active = [...trouble.held.values()]
    .filter((held) => held.on >= 2 || FAKE_TROUBLE.size > 0)
    .map((held) => held.last)
    .toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  if (!trouble.active.length) {
    trouble.dismissed = ""
  }
  for (const item of trouble.active) {
    notify(item)
  }
}

function notify(item: Trouble) {
  const at = now()
  if (
    process.env.MACPULSE_NOTIFY === "0" ||
    process.env.MACPULSE_SNAPSHOT ||
    at - (trouble.notified.get(item.kind) ?? 0) < 15 * 60 * 1000
  ) {
    return
  }
  trouble.notified.set(item.kind, at)
  const message =
    `${item.text}${troubleAdvice([item]) ? ` · ${troubleAdvice([item])}` : ""}`.replace(
      /["\\]/g,
      "",
    )
  run("osascript", ["-e", `display notification "${message}" with title "macpulse"`]).catch(
    () => {},
  )
}

/** What would help: an idle model to unload, an app to quit, or what to change. */
function troubleAdvice(items: Trouble[]) {
  const kinds = new Set(items.map((item) => item.kind))
  if (kinds.has("gpu") || kinds.has("swap") || kinds.has("pressure")) {
    const at = now()
    const idle = [...models.values()]
      .filter(
        (model) =>
          model.activeAt &&
          at - model.activeAt > 5 * 60 * 1000 &&
          statusOf(model)[0] !== "generating",
      )
      .toSorted((a, b) => (b.rss || b.size) - (a.rss || a.size))[0]
    const app = state.procs.filter(quitWorthy).toSorted((a, b) => b.memory - a.memory)[0]
    const steps = [
      idle
        ? `unload ${idle.name} (${bytes(idle.rss || idle.size, 0)}, idle ${compactDuration((at - idle.activeAt) / 1000)})`
        : "",
      app ? `quit ${app.name} (${bytes(app.memory, 0)})` : "",
    ].filter(Boolean)
    return steps.length ? `→ ${steps.join(" or ")}` : "→ use a smaller quant or a shorter context"
  }
  if (kinds.has("heat")) {
    const hottest = state.procs.toSorted((a, b) => b.gpu - a.gpu || b.cpu - a.cpu)[0]
    const model = [...models.values()].find((candidate) => candidate.clients.size)
    const cause =
      hottest && (hottest.gpu > 0.3 || hottest.cpu > 100)
        ? `${hottest.model || hottest.name} at ${hottest.gpu > 0.3 ? `${(hottest.gpu * 100).toFixed(0)}% GPU` : `${hottest.cpu.toFixed(0)}% CPU`}${hottest.model && model ? ` for ${clientsOf(model, 1)}` : ""}`
        : ""
    const fix =
      state.battery.mode && state.battery.mode !== "High Power"
        ? "give it air, or High Power Mode to let the fans run"
        : "give it air"
    return `→ ${cause ? `${cause} · ` : ""}${fix}`
  }
  if (kinds.has("low")) {
    return "→ switch Energy Mode to Automatic in Battery settings"
  }
  if (kinds.has("battery")) {
    return "→ plug in"
  }
  return ""
}

function troubleSignature() {
  return trouble.active.map((item) => `${item.kind}${item.red ? "!" : ""}`).join(",")
}

function showTrouble() {
  return trouble.active.length > 0 && trouble.dismissed !== troubleSignature()
}

function drawTrouble(frame: Frame, rect: Rect) {
  const red = trouble.active.some((item) => item.red)
  const color = red ? RED : AMBER
  const bg = red ? "#3a1012" : "#3a2a06"
  for (let row = 0; row < rect.rows; row++) {
    text(frame, rect.x, rect.y + row, " ".repeat(rect.columns), { bg }, rect)
  }
  const pulse = 0.6 + 0.4 * Math.sin(frame.time / 250)
  let x = text(
    frame,
    rect.x + 1,
    rect.y,
    "▲",
    { fg: red ? rgb(1, 0.38 * pulse, 0.4 * pulse) : color, bg, bold: true },
    rect,
  )
  text(
    frame,
    x + 1,
    rect.y,
    trouble.active.map((item) => item.text).join(" · "),
    { fg: color, bg, bold: true },
    rect,
  )
  const advice = troubleAdvice(trouble.active)
  const loaded = [...models.values()].filter((model) => model.size || model.rss)
  const context =
    loaded.length && !advice.includes(" for ")
      ? ` · loaded: ${loaded.map((model) => model.name).join(", ")}`
      : ""
  const hint = "x dismiss "
  x = text(
    frame,
    rect.x + 3,
    rect.y + 1,
    truncate(`${advice}${context}`, rect.columns - hint.length - 5),
    { fg: TEXT, bg },
    rect,
  )
  text(frame, rect.x + rect.columns - hint.length, rect.y + 1, hint, { fg: MUTED, bg }, rect)
}

// Scheduled here, below what it reads, since every() runs its task straight away.
every(1000, checkTrouble)

function pad(value: number) {
  return String(value).padStart(2, "0")
}

function drawHeader(frame: Frame, rect: Rect) {
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 300)
  const dot = rgb(0.2 + pulse * 0.8, 0.3 + pulse * 0.3, 0.6 + pulse * 0.4)
  let x = text(frame, rect.x + 1, rect.y, "◉", { fg: dot }, rect)
  x = text(frame, x + 1, rect.y, "macpulse", { fg: TEXT, bold: true }, rect)
  const parts = [
    info.host,
    info.model,
    info.chip,
    info.macos ? `macOS ${info.macos} (${info.build})` : "",
  ].filter(Boolean)
  x = text(frame, x + 2, rect.y, parts.join(" · "), { fg: MUTED }, rect)
  const time = now()
  const uptime = `up ${duration(time / 1000 - info.boot)}`
  const local = localTime(time)
  const hhmmss = `${pad(local.hours)}:${pad(local.minutes)}:${pad(local.seconds)}`
  const right = `${uptime}  ${hhmmss} `
  if (rect.columns - right.length > x + 2) {
    const y = rect.y
    text(frame, rect.x + rect.columns - right.length, y, uptime, { fg: GREEN }, rect)
    text(
      frame,
      rect.x + rect.columns - hhmmss.length - 1,
      y,
      hhmmss,
      { fg: TEXT, bold: true },
      rect,
    )
  }
}

function drawFooter(frame: Frame, rect: Rect) {
  const keys: [string, string][] = [
    ["q", "quit"],
    ["p", state.paused ? "resume" : "pause"],
    ["f", "next fact"],
    ["s", `sort apps: ${state.sortBy}`],
    ...(models.size > 1 ? [["m", "next model"] as [string, string]] : []),
    ...(showTrouble() ? [["x", "dismiss warning"] as [string, string]] : []),
  ]
  let x = rect.x + 1
  for (const [key, action] of keys) {
    x = text(frame, x, rect.y, ` ${key} `, { fg: "#000000", bg: TEAL, bold: true }, rect)
    x = text(frame, x + 1, rect.y, action, { fg: MUTED }, rect) + 2
  }
  const fps = `${frame.fps} fps`
  text(frame, rect.x + rect.columns - fps.length - 1, rect.y, fps, { fg: FAINT }, rect)
}

function view(frame: Frame) {
  const glide = Math.min(1, frame.delta / 250)
  shown.cpu += (state.cpu - shown.cpu) * glide
  shown.gpu += (state.gpu.device - shown.gpu) * glide
  shown.renderer += (state.gpu.renderer - shown.renderer) * glide
  shown.tiler += (state.gpu.tiler - shown.tiler) * glide
  for (let core = 0; core < shown.cores.length; core++) {
    const target = state.cores[core] ?? 0
    shown.cores[core] = (shown.cores[core] ?? 0) + (target - (shown.cores[core] ?? 0)) * glide
  }

  const warning = showTrouble()
  const [header, banner, top, middle, bottom, footer] = split(frame.rect, "rows", [
    1,
    warning ? 2 : 0,
    -3,
    8,
    -6,
    1,
  ])
  if (header) {
    drawHeader(frame, header)
  }
  if (banner && warning) {
    drawTrouble(frame, banner)
  }
  if (top) {
    const [cpu, gpu] = split(top, "columns", [-1, -1])
    if (cpu && gpu) {
      drawCpu(frame, cpu)
      drawGpu(frame, gpu)
    }
  }
  if (middle) {
    // Fans & Temps shares the middle row, so the bottom row and the aura keep their room.
    const [mem, power, thermals, net] = split(middle, "columns", [-1, -1, -1, -1])
    if (mem && power && thermals && net) {
      drawMemory(frame, mem)
      drawPower(frame, power)
      drawThermals(frame, thermals)
      drawNetwork(frame, net)
    }
  }
  if (bottom) {
    const [procs, modelArea, aura] = split(bottom, "columns", [-3, -4, -3])
    if (procs && modelArea && aura) {
      drawProcesses(frame, procs)
      drawModels(frame, modelArea)
      // The cloud panel is off for now, so the aura keeps the whole column.
      if (SHOW_CLOUD && aura.rows >= 16) {
        const [cloud, rest] = split(aura, "rows", [-3, -2])
        if (cloud && rest) {
          drawCloud(frame, cloud)
          drawAura(frame, rest)
        }
      } else {
        drawAura(frame, aura)
      }
    }
  }
  if (footer) {
    drawFooter(frame, footer)
  }
}

const keys = (key: Key) => {
  if (matchesShortcut(key, "q")) {
    process.exit(0)
  }
  if (matchesShortcut(key, "p")) {
    state.paused = !state.paused
    return true
  }
  if (matchesShortcut(key, "m")) {
    const ids = [...models.keys()].toSorted((a, b) => a.localeCompare(b))
    const at = Math.max(0, ids.indexOf(pick.id))
    pick.id = ids[(at + 1) % Math.max(1, ids.length)] ?? ""
    pick.manual = true
    return true
  }
  if (matchesShortcut(key, "s")) {
    state.sortBy = state.sortBy === "memory" ? "gpu" : state.sortBy === "gpu" ? "cpu" : "memory"
    return true
  }
  if (matchesShortcut(key, "f")) {
    factSkip = true
    return true
  }
  if (matchesShortcut(key, "x") && showTrouble()) {
    // Hidden until something new goes wrong, or it gets worse.
    trouble.dismissed = troubleSignature()
    return true
  }
  return false
}

// MACPULSE_SNAPSHOT=1 prints one screen as text after a few samples, without a terminal.
if (process.env.MACPULSE_SNAPSHOT) {
  const app = createTestApp({
    fps: 30,
    view,
    keys,
    columns: Number(process.env.COLUMNS ?? 140),
    rows: Number(process.env.LINES ?? 44),
  })
  const shoot = () => {
    for (const shortcut of (process.env.MACPULSE_PRESS ?? "").split(" ").filter(Boolean)) {
      app.press(shortcut)
    }
    for (let at = 0; at < 40; at++) {
      app.advance(100)
    }
    console.log(app.screen())
    if (process.env.MACPULSE_FACTS) {
      console.log(
        facts()
          .map((fact) => `✦ ${fact}`)
          .join("\n"),
      )
    }
    process.exit(0)
  }
  if (FIXTURE) {
    void advance(6500).then(shoot)
  } else {
    setTimeout(shoot, 6500)
  }
} else {
  if (FIXTURE) {
    let stepping = false
    setInterval(() => {
      if (!stepping) {
        stepping = true
        void advance(100).then(() => {
          stepping = false
        })
      }
    }, 100).unref()
  }
  runApp({ fps: 30, view, keys })
}
