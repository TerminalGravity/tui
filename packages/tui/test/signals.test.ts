import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"

// A real pseudo-terminal: the app gets a TTY, and the test sends bytes and signals to it the way
// a shell does. Python's pty module makes one on every Unix; there is none on Windows.
const HARNESS = `
import base64, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time

request = json.load(sys.stdin)
size_path = "/tmp/tui-pty-size-%d-%d" % (os.getpid(), time.time_ns())
with open(size_path, "w") as size_file:
    size_file.write("%d %d" % (request.get("columns", 80), request.get("rows", 24)))
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
pid_read, pid_write = os.pipe()
status_read, status_write = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(master)
    os.close(pid_read)
    os.close(status_read)
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    child = os.fork()
    if child == 0:
        os.setpgid(0, 0)
        for descriptor in (0, 1, 2):
            os.dup2(slave, descriptor)
        if slave > 2:
            os.close(slave)
        for name, value in request.get("env", {}).items():
            os.environ[name] = value
        os.environ["TUI_PTY_SIZE_FILE"] = size_path
        os.execvp("node", ["node", "--input-type=module", "-e", request["code"]])
        os._exit(127)
    # The child sets its own group too: once it has run node, this fails, and it's already done.
    try:
        os.setpgid(child, child)
    except PermissionError:
        pass
    os.write(pid_write, str(child).encode())
    os.close(pid_write)
    try:
        fcntl.ioctl(slave, termios.TIOCSPGRP, struct.pack("i", child))
    except OSError:
        pass
    status = 0
    try:
        _, status = os.waitpid(child, 0)
    except ChildProcessError:
        pass
    os.write(status_write, str(status).encode())
    os.close(status_write)
    os._exit(0)
os.close(slave)
os.close(pid_write)
os.close(status_write)
raw = b""
while True:
    chunk = os.read(pid_read, 64)
    if not chunk:
        break
    raw += chunk
os.close(pid_read)
child_pid = int(raw)
output = bytearray()
exited = False

def pump(seconds):
    global exited
    end = time.time() + seconds
    while time.time() < end and not exited:
        ready, _, _ = select.select([master, status_read], [], [], 0.02)
        if status_read in ready:
            exited = True
            break
        if master in ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                exited = True
                break
            if not chunk:
                exited = True
                break
            output.extend(chunk)

def pump_until(marker, seconds, minimum=1):
    global exited
    end = time.time() + seconds
    while time.time() < end and not exited:
        if output.count(marker.encode()) >= minimum:
            return
        pump(0.02)

def signal_child(name):
    try:
        os.kill(child_pid, getattr(signal, name))
    except ProcessLookupError:
        pass

pump_until(request.get("ready", "READY"), 5)
for _ in range(int(request.get("cycles", 0))):
    signal_child("SIGTSTP")
    pump(0.4)
    signal_child("SIGCONT")
    pump_until("READY", 3, output.count(b"READY") + 1)
    pump(0.1)
if request.get("input") and not exited:
    os.write(master, base64.b64decode(request["input"]))
    pump(request.get("gap", 0.4))
if request.get("signal") and not exited:
    signal_child(request["signal"])
    pump(request.get("gap", 0.4))
state = ""
if request.get("resume") and not exited:
    state = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(child_pid)], capture_output=True, text=True
    ).stdout.strip()
    if request.get("resize"):
        columns, rows = request["resize"]
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
        with open(size_path, "w") as size_file:
            size_file.write("%d %d" % (columns, rows))
        time.sleep(0.05)
    signal_child("SIGCONT")
    pump_until("READY", 3, output.count(b"READY") + 1)
    pump(0.2)
if request.get("wait_exit"):
    deadline = time.time() + 3
    while time.time() < deadline and not exited:
        pump(0.02)
if not exited:
    signal_child("SIGTERM")
    pump(0.6)
if not exited:
    signal_child("SIGKILL")
    pump(0.4)
status = b""
while True:
    ready, _, _ = select.select([status_read], [], [], 2)
    if not ready:
        break
    chunk = os.read(status_read, 64)
    if not chunk:
        break
    status += chunk
pump(0.1)
os.close(master)
os.close(status_read)
try:
    os.unlink(size_path)
except OSError:
    pass
print(json.dumps({
    "status": os.waitstatus_to_exitcode(int(status)) if status else None,
    "state": state,
    "output": base64.b64encode(bytes(output)).decode(),
}))
`

const ENTRY = new URL("../src/index.ts", import.meta.url).href

interface PtyResult {
  status: number | null
  state: string
  output: string
}

const SKIP = process.platform === "win32" ? "no pty without Unix" : false

function run(options: {
  inline: boolean
  action?: "throw" | "exit"
  input?: string
  signal?: string
  resume?: boolean
  killThrows?: boolean
  cycles?: number
  resize?: [number, number]
  customOutput?: boolean
  customInput?: boolean
}): PtyResult {
  const code = `import { readFileSync } from "node:fs"
import { clear, runApp, write } from ${JSON.stringify(ENTRY)}
const action = process.env.TUI_PTY_ACTION
let keys = 0
if (process.env.TUI_PTY_KILL_THROWS === "1") {
  const originalKill = process.kill
  process.kill = (pid, signal) => {
    if (signal === "SIGTSTP") {
      throw new Error("no job control")
    }
    return originalKill(pid, signal)
  }
}
const output = process.env.TUI_PTY_CUSTOM_OUTPUT === "1"
  ? {
      isTTY: true,
      get columns() {
        return readSize()[0]
      },
      get rows() {
        return readSize()[1]
      },
      write(bytes) {
        return process.stdout.write(bytes)
      },
    }
  : undefined
const input = process.env.TUI_PTY_CUSTOM_INPUT === "1"
  ? {
      isTTY: true,
      setRawMode(mode) {
        if (process.stdin.setRawMode) {
          process.stdin.setRawMode(mode)
        }
        return input
      },
      on(event, listener) {
        if (event === "data") {
          process.stdin.on("data", listener)
        }
        return input
      },
      resume() {
        process.stdin.resume()
        return input
      },
      pause() {
        process.stdin.pause()
        return input
      },
    }
  : undefined
function readSize() {
  const path = process.env.TUI_PTY_SIZE_FILE
  if (path) {
    const [columns, rows] = readFileSync(path, "utf8").trim().split(" ").map(Number)
    if (columns && rows) {
      return [columns, rows]
    }
  }
  return [process.stdout.columns || 80, process.stdout.rows || 24]
}
runApp({
  input,
  output,
  rows: process.env.TUI_PTY_INLINE === "1" ? 3 : undefined,
  mouse: true,
  view(frame) {
    clear(frame.cells)
    write(
      frame.cells,
      0,
      0,
      "READY k=" + keys + " size=" + frame.rect.columns + "x" + frame.rect.rows,
      0,
      frame.rect.columns,
    )
  },
  keys: (key, frame) => {
    if (key.ctrl) {
      return false
    }
    keys++
    process.stdout.write("KEY " + keys + "\\n")
    frame.redraw()
    return true
  },
})
if (action === "throw") {
  setTimeout(() => {
    throw new Error("boom")
  }, 100)
}
if (action === "exit") {
  setTimeout(() => process.exit(7), 100)
}
`
  const request = {
    code,
    env: {
      TUI_PTY_INLINE: options.inline ? "1" : "0",
      TUI_PTY_ACTION: options.action ?? "",
      TUI_PTY_KILL_THROWS: options.killThrows ? "1" : "0",
      TUI_PTY_CUSTOM_OUTPUT: options.customOutput ? "1" : "0",
      TUI_PTY_CUSTOM_INPUT: options.customInput ? "1" : "0",
    },
    input: options.input ? Buffer.from(options.input).toString("base64") : "",
    signal: options.signal ?? "",
    resume: options.resume ?? false,
    cycles: options.cycles ?? 0,
    resize: options.resize ?? null,
    wait_exit: options.action !== undefined,
  }
  const child = spawnSync("python3", ["-c", HARNESS], {
    input: JSON.stringify(request),
    encoding: "utf8",
  })
  assert.equal(child.status, 0, child.stderr)
  const result = JSON.parse(child.stdout) as PtyResult
  return { ...result, output: Buffer.from(result.output, "base64").toString() }
}

const FULLSCREEN_LEAVE =
  "\x1b[?2026l\x1b[?1006l\x1b[?1003l\x1b[0m\x1b[?25h\x1b[<u\x1b[?1007l\x1b[?2004l\x1b[?1049l"
const INLINE_LEAVE = "\x1b[?2026l\x1b[0m\x1b[?25h\x1b[<u\x1b[?2004l"
const FULLSCREEN_ENTER =
  "\x1b[?1049h\x1b[?2004h\x1b[?1007h\x1b[>1u\x1b[H\x1b[2J\x1b[?1007l\x1b[?1003h\x1b[?1006h"
const INLINE_ENTER = "\x1b[?2004h\x1b[>1u"

const leave = (inline: boolean) => (inline ? INLINE_LEAVE : FULLSCREEN_LEAVE)
const enter = (inline: boolean) => (inline ? INLINE_ENTER : FULLSCREEN_ENTER)

const SIGNALS: [string, number][] = [
  ["SIGHUP", 129],
  ["SIGINT", 130],
  ["SIGQUIT", 131],
  ["SIGTERM", 143],
]

for (const [name, code] of SIGNALS) {
  for (const inline of [false, true]) {
    test(
      `${name} puts the ${inline ? "inline" : "fullscreen"} terminal back and exits ${code}`,
      { skip: SKIP },
      () => {
        const result = run({ inline, signal: name })
        assert.equal(result.status, code)
        assert.ok(result.output.includes("READY"), result.output)
        assert.ok(result.output.includes(leave(inline)), result.output)
        assert.equal(result.output.includes("\x1b[?1049l"), !inline)
        assert.equal(result.output.includes("\x1b[?1003h"), !inline)
      },
    )
  }
}

for (const inline of [false, true]) {
  test(
    `keyboard Ctrl+C puts the ${inline ? "inline" : "fullscreen"} terminal back and exits 130`,
    { skip: SKIP },
    () => {
      const result = run({ inline, input: "\x03" })
      assert.equal(result.status, 130)
      assert.ok(result.output.includes(leave(inline)), result.output)
    },
  )

  test(
    `an uncaught exception puts the ${inline ? "inline" : "fullscreen"} terminal back and exits 1`,
    { skip: SKIP },
    () => {
      const result = run({ inline, action: "throw" })
      assert.equal(result.status, 1)
      assert.ok(result.output.includes(leave(inline)), result.output)
      assert.ok(result.output.includes("boom"), result.output)
    },
  )

  test(
    `process.exit puts the ${inline ? "inline" : "fullscreen"} terminal back and keeps its code`,
    { skip: SKIP },
    () => {
      const result = run({ inline, action: "exit" })
      assert.equal(result.status, 7)
      assert.ok(result.output.includes(leave(inline)), result.output)
    },
  )
}

for (const inline of [false, true]) {
  for (const [name, input] of [
    ["Ctrl+Z", "\x1a"],
    ["SIGTSTP", ""],
  ] as const) {
    test(
      `${name} suspends a ${inline ? "inline" : "fullscreen"} app and SIGCONT takes the terminal again`,
      { skip: SKIP },
      () => {
        const result = run({ inline, input, signal: input ? "" : "SIGTSTP", resume: true })
        assert.match(result.state, /^T/, `state ${result.state}`)
        assert.ok(result.output.includes(leave(inline)), result.output)
        assert.ok(result.output.includes(enter(inline)), result.output)
        assert.ok(result.output.split("READY").length - 1 >= 2, result.output)
        assert.equal(result.status, 143)
      },
    )
  }
}

for (const inline of [false, true]) {
  test(
    `Ctrl+Z draws the ${inline ? "inline" : "fullscreen"} app again when the process can't be stopped`,
    { skip: SKIP },
    () => {
      const result = run({ inline, input: "\x1a", killThrows: true })
      assert.equal(result.status, 143, "the app kept running")
      assert.ok(result.output.split("READY").length - 1 >= 2, result.output)
    },
  )
}

for (const inline of [false, true]) {
  test(
    `one key is handled once after three suspend/resume cycles in an ${inline ? "inline" : "fullscreen"} app`,
    { skip: SKIP },
    () => {
      const result = run({ inline, cycles: 3, input: "x" })
      assert.equal(result.status, 143, result.output)
      const handled = [...result.output.matchAll(/KEY (\d+)/g)].map((match) => match[1])
      assert.deepEqual(handled, ["1"], result.output)
    },
  )
}

for (const inline of [false, true]) {
  test(
    `a custom stream without off handles one key once after three cycles in an ${inline ? "inline" : "fullscreen"} app`,
    { skip: SKIP },
    () => {
      const result = run({ inline, customInput: true, cycles: 3, input: "x" })
      assert.equal(result.status, 143, result.output)
      const handled = [...result.output.matchAll(/KEY (\d+)/g)].map((match) => match[1])
      assert.deepEqual(handled, ["1"], result.output)
    },
  )
}

for (const inline of [false, true]) {
  test(
    `a resize while suspended is replayed when the ${inline ? "inline" : "fullscreen"} app resumes`,
    { skip: SKIP },
    () => {
      const result = run({
        inline,
        input: "\x1a",
        resume: true,
        resize: [100, 30],
        customOutput: true,
      })
      assert.equal(result.status, 143, result.output)
      assert.ok(
        result.output.includes(inline ? "size=100x3" : "size=100x30"),
        JSON.stringify({ state: result.state, status: result.status }) + result.output,
      )
    },
  )
}
