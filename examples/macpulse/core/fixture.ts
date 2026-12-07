import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"

// Fixtures: MACPULSE_FIXTURE=<dir> replays commands, HTTP, streams and files from a folder, with
// the clock stepped by the scheduler instead of the wall; MACPULSE_RECORD=<dir> writes what was
// really seen there, to make a fixture from. io.ts, clock.ts and host.ts read them.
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

export {
  commandKey,
  FIXTURE,
  fixture,
  fixtureText,
  miss,
  nextFile,
  RECORD,
  recordAnswer,
  recordFile,
  saveFixture,
}
