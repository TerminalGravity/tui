import { execFile, spawn } from "node:child_process"
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import {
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
} from "./fixture.ts"

// The outside world, in one place: every command, request, stream and file macpulse reads goes
// through here, so a fixture can answer instead.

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

/**
 * Something that changes the Mac: a command, a signal or a request. `what` says it in words, like
 * "quit Demo Browser".
 */
type Action =
  | { what: string; kind: "run"; command: string; args: string[] }
  | { what: string; kind: "signal"; pid: number; signal: "SIGTERM" }
  | {
      what: string
      kind: "request"
      method: string
      url: string
      headers?: Record<string, string>
      body?: string
      /** How long to wait for its answer, in milliseconds; 10 seconds unless said. */
      timeout?: number
    }

/** Whether an action ran, was only said (a dry run), or was recorded in place of a fixture's Mac. */
type ActMode = "real" | "dry-run" | "fixture"

// A fixture never acts, and neither does a dry run or a snapshot, which presses keys on the real
// Mac. What they would have done is kept here, and with MACPULSE_ACTIONS=<file>, written to it
// one JSON line each, so a test can read it from another process.
const recorded: Record<string, unknown>[] = []

const effects = { dryRun: Boolean(process.env.MACPULSE_SNAPSHOT), recorded }

function actMode() {
  const mode: ActMode = effects.dryRun ? "dry-run" : FIXTURE ? "fixture" : "real"
  return mode
}

// A record never holds a header's value, since that's where a key goes: only its name.
function recordAction(action: Action, mode: ActMode) {
  const entry: Record<string, unknown> = { ...action, mode }
  if (action.kind === "request") {
    entry.headers = Object.keys(action.headers ?? {})
  }
  effects.recorded.push(entry)
  const file = process.env.MACPULSE_ACTIONS
  if (file) {
    try {
      appendFileSync(file, `${JSON.stringify(entry)}\n`)
    } catch {
      // The record in memory stands.
    }
  }
}

/**
 * Does something to the Mac, the one way macpulse does: in a fixture or a dry run it's recorded
 * and nothing happens. `ok` is whether it worked, or would be sent; `status` and `out` are a
 * request's status and body, or a command's output.
 */
async function act(action: Action) {
  const mode = actMode()
  if (mode !== "real") {
    recordAction(action, mode)
    return { mode, ok: true, status: 0, out: "" }
  }
  if (action.kind === "signal") {
    try {
      process.kill(action.pid, action.signal)
      return { mode, ok: true, status: 0, out: "" }
    } catch {
      return { mode, ok: false, status: 0, out: "" }
    }
  }
  if (action.kind === "run") {
    return new Promise<{ mode: ActMode; ok: boolean; status: number; out: string }>((resolve) => {
      execFile(action.command, action.args, (error, stdout) => {
        resolve({ mode, ok: !error, status: 0, out: String(stdout) })
      })
    })
  }
  try {
    const response = await fetch(action.url, {
      method: action.method,
      headers: action.headers ?? {},
      body: action.body,
      signal: AbortSignal.timeout(action.timeout ?? 10000),
    })
    return { mode, ok: response.ok, status: response.status, out: await response.text() }
  } catch {
    return { mode, ok: false, status: 0, out: "" }
  }
}

/** What an action did, in words: `did` when it ran, `would` (like "quit Notes") when it didn't. */
function told(mode: ActMode, did: string, would: string) {
  return mode === "real"
    ? did
    : mode === "dry-run"
      ? `would ${would}`
      : `recorded, not run: ${would}`
}

export {
  act,
  type Action,
  type ActMode,
  actMode,
  effects,
  filePath,
  listFolder,
  readSecret,
  readText,
  request,
  run,
  runSecret,
  stream,
  told,
  writeText,
}
