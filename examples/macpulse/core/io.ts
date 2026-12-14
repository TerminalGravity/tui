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

/**
 * What a file holds from byte `offset` on, read without the rest, and its size; a file that can't
 * be read has size -1. Never recorded, since what it follows is private.
 */
function readFrom(path: string, offset: number) {
  const source = filePath(path)
  if (!source) {
    return { text: "", size: -1 }
  }
  let fd = -1
  try {
    const size = statSync(source).size
    if (size <= offset) {
      return { text: "", size }
    }
    fd = openSync(source, "r")
    const buffer = Buffer.alloc(size - offset)
    const read = readSync(fd, buffer, 0, buffer.length, offset)
    return { text: buffer.toString("utf8", 0, read), size: offset + read }
  } catch {
    return { text: "", size: -1 }
  } finally {
    if (fd >= 0) {
      closeSync(fd)
    }
  }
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

export {
  filePath,
  listFolder,
  readFrom,
  readSecret,
  readText,
  request,
  run,
  runSecret,
  stream,
  writeText,
}
