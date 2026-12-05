import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { closeSync, openSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  createCells,
  createRenderer,
  createStyles,
  runApp,
  text,
  type TerminalInput,
  type TerminalOutput,
  write,
} from "../src/index.ts"
import { plainOutput } from "../src/terminal/terminal.ts"

const moduleUrl = JSON.stringify(new URL("../src/index.ts", import.meta.url).href)
const promptUrl = JSON.stringify(new URL("../src/prompt/prompt.ts", import.meta.url).href)
const escape = String.fromCharCode(27)

/** Runs a child with its stdin pipe left open after the answer, as a terminal that stays. */
function runWithOpenStdin(code: string, answer: string) {
  return new Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }>(
    (resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "--eval", code], {
        stdio: ["pipe", "pipe", "pipe"],
      })
      child.stdin.on("error", () => {})
      let stdout = ""
      let stderr = ""
      let settled = false
      child.stdout.setEncoding("utf8").on("data", (value: string) => (stdout += value))
      child.stderr.setEncoding("utf8").on("data", (value: string) => (stderr += value))
      const timer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        child.kill("SIGKILL")
        resolve({ status: null, stdout, stderr, timedOut: true })
      }, 15000)
      child.on("exit", (status) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve({ status, stdout, stderr, timedOut: false })
      })
      child.stdin.write(answer)
    },
  )
}

interface Run {
  status: number | null
  stdout: string
  stderr: string
}

function run(code: string, input: string | null = "", env: Record<string, string> = {}): Run {
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], {
    input: input === null ? undefined : input,
    stdio: input === null ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 10000,
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

const PYTHON_PTY = `
import select, sys, os, pty, fcntl, termios, struct, time
limit = float(sys.argv[1])
feed = bytes.fromhex(sys.argv[2]) if sys.argv[2] else b""
command = sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
out = bytearray()
sent = 0
start = time.time()
last = 0.0
until = start + limit
while time.time() < until:
    ready, _, _ = select.select([fd], [], [], 0.02)
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        out.extend(data)
    if feed and sent < len(feed) and out and time.time() - last > 0.03:
        os.write(fd, feed[sent : sent + 1])
        sent += 1
        last = time.time()
try:
    os.kill(pid, 9)
except OSError:
    pass
try:
    os.waitpid(pid, 0)
except OSError:
    pass
sys.stdout.buffer.write(bytes(out))
`

const PYTHON_SPLIT = `
import base64, json, os, pty, select, sys, time
request = json.load(sys.stdin)
master, slave = pty.openpty()
read_fd, write_fd = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(master)
    os.close(read_fd)
    os.dup2(slave, 0)
    os.dup2(write_fd, 1)
    os.dup2(write_fd, 2)
    os.close(slave)
    os.close(write_fd)
    for name, value in request.get("env", {}).items():
        os.environ[name] = value
    os.execvp("node", ["node", "--input-type=module", "-e", request["code"]])
os.close(slave)
os.close(write_fd)
out = bytearray()
term = bytearray()

def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([master, read_fd], [], [], 0.02)
        if read_fd in ready:
            try:
                chunk = os.read(read_fd, 65536)
            except OSError:
                return
            if not chunk:
                return
            out.extend(chunk)
        if master in ready:
            try:
                term.extend(os.read(master, 65536))
            except OSError:
                pass

def until(marker, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if marker in out:
            return True
        pump(0.05)
    return marker in out

until(b"? Name", 5)
os.write(master, base64.b64decode(request["paste"]))
pump(0.2)
os.write(master, b"\\r")
until(b"Confirm?", 4)
before = b"RESULT" in out
os.write(master, base64.b64decode(request["answer"]))
pump(0.2)
os.write(master, b"\\r")
until(b"RESULT", 4)
try:
    os.kill(pid, 9)
except OSError:
    pass
try:
    os.waitpid(pid, 0)
except OSError:
    pass
print(json.dumps({"before": before, "output": base64.b64encode(bytes(out)).decode()}))
`

const PYTHON_CONFIRM = `
import base64, json, os, pty, select, sys, time
request = json.load(sys.stdin)
master, slave = pty.openpty()
read_fd, write_fd = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(master)
    os.close(read_fd)
    os.dup2(slave, 0)
    os.dup2(write_fd, 1)
    os.dup2(write_fd, 2)
    os.close(slave)
    os.close(write_fd)
    for name, value in request.get("env", {}).items():
        os.environ[name] = value
    os.execvp("node", ["node", "--input-type=module", "-e", request["code"]])
os.close(slave)
os.close(write_fd)
out = bytearray()
term = bytearray()

def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([master, read_fd], [], [], 0.02)
        if read_fd in ready:
            try:
                chunk = os.read(read_fd, 65536)
            except OSError:
                return
            if not chunk:
                return
            out.extend(chunk)
        if master in ready:
            try:
                term.extend(os.read(master, 65536))
            except OSError:
                pass

def until(marker, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if marker in out:
            return True
        pump(0.05)
    return marker in out

until(b"Proceed?", 5)
resolved = []
for step in request["steps"]:
    try:
        os.write(master, base64.b64decode(step))
    except OSError:
        pass
    pump(0.4)
    resolved.append(b"RESULT" in out)
pump(0.2)
try:
    os.kill(pid, 9)
except OSError:
    pass
try:
    os.waitpid(pid, 0)
except OSError:
    pass
print(json.dumps({"resolved": resolved, "output": base64.b64encode(bytes(out)).decode(), "term": base64.b64encode(bytes(term)).decode()}))
`

const hasPython = process.platform !== "win32" && spawnSync("python3", ["--version"]).status === 0

function inConfirmPty(code: string, steps: string[], env: Record<string, string> = {}) {
  const request = {
    code,
    env: { TERM: "dumb", ...env },
    steps: steps.map((step) => Buffer.from(step).toString("base64")),
  }
  const result = spawnSync("python3", ["-c", PYTHON_CONFIRM], {
    input: JSON.stringify(request),
    encoding: "utf8",
    timeout: 20000,
  })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout) as {
    resolved: boolean[]
    output: string
    term: string
  }
  return {
    resolved: parsed.resolved,
    output: Buffer.from(parsed.output, "base64").toString(),
    terminal: Buffer.from(parsed.term, "base64").toString(),
  }
}

function inSplitPty(code: string, paste: string, answer: string) {
  const request = {
    code,
    env: { TERM: "xterm-256color" },
    paste: Buffer.from(paste).toString("base64"),
    answer: Buffer.from(answer).toString("base64"),
  }
  const result = spawnSync("python3", ["-c", PYTHON_SPLIT], {
    input: JSON.stringify(request),
    encoding: "utf8",
    timeout: 20000,
  })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout) as { before: boolean; output: string }
  return { before: parsed.before, output: Buffer.from(parsed.output, "base64").toString() }
}

function inPty(code: string, env: Record<string, string>, feed = ""): string {
  const result = spawnSync(
    "python3",
    [
      "-c",
      PYTHON_PTY,
      "5",
      Buffer.from(feed).toString("hex"),
      process.execPath,
      "--input-type=module",
      "--eval",
      code,
    ],
    { encoding: "utf8", env: { ...process.env, ...env }, timeout: 15000 },
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

test("plainOutput asks for plain output off a terminal and on a dumb one", () => {
  assert.equal(plainOutput({}, false), true, "a pipe or a file")
  assert.equal(plainOutput({ TERM: "dumb" }, true), true, "a dumb terminal")
  assert.equal(plainOutput({ TERM: "DUMB" }, true), true, "whatever its case")
  assert.equal(plainOutput({ TERM: "xterm-256color" }, true), false, "a terminal")
})

function fakeStreams(isTTY: boolean) {
  const written: string[] = []
  const output: TerminalOutput = {
    isTTY,
    columns: 30,
    rows: 4,
    write(bytes) {
      written.push(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes))
      return true
    },
    on() {
      return output
    },
    off() {
      return output
    },
  }
  const input: TerminalInput = {
    isTTY: false,
    on() {
      return input
    },
    off() {
      return input
    },
    resume() {
      return input
    },
    pause() {
      return input
    },
  }
  return { input, output, text: () => written.join("") }
}

test("plain output follows the stream the app draws on, not stdout", () => {
  const stream = fakeStreams(false)
  const app = runApp({
    output: stream.output,
    input: stream.input,
    view: (frame) => text(frame, 0, 0, "custom"),
  })
  app.stop()
  assert.equal(stream.text(), "custom\n", "the stream that isn't a terminal gets plain text")
  assert.ok(!stream.text().includes(escape))
})

test("a stream that is a terminal still gets escapes off a non-tty stdout", () => {
  const stream = fakeStreams(true)
  const app = runApp({
    output: stream.output,
    input: stream.input,
    view: (frame) => text(frame, 0, 0, "custom"),
  })
  app.stop()
  assert.match(stream.text(), /\x1b\[\?1049h/, "the alternate screen is taken on that stream")
  assert.match(stream.text(), /custom/)
})

test("a prompt's plain lines go to the stream it's given", () => {
  const code = `
    import { text } from ${promptUrl}
    const chunks = []
    const output = {
      isTTY: false,
      write(value) {
        chunks.push(typeof value === "string" ? value : new TextDecoder().decode(value))
        return true
      },
    }
    const name = await text({ message: "Name", output })
    process.stdout.write("RESULT " + JSON.stringify({ name, text: chunks.join("") }) + "\\n")
  `
  const result = run(code, "Ada\n")
  assert.equal(result.status, 0, result.stderr)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  const parsed = JSON.parse(line.slice(7))
  assert.equal(parsed.name, "Ada")
  assert.ok(parsed.text.includes("? Name"), parsed.text)
  assert.ok(parsed.text.includes("✔ Name Ada"), parsed.text)
  assert.ok(!result.stdout.replace(line, "").includes("? Name"), "nothing is drawn on stdout")
})

test("a plain frame is its rows as text, without escapes, styles or trailing space", () => {
  const styles = createStyles()
  const cells = createCells(12, 4)
  write(cells, 0, 0, "hello", styles.style({ bold: true }))
  write(cells, 0, 2, "there")
  const bytes = createRenderer(styles, { plain: true }).render(cells)
  const drawn = new TextDecoder().decode(bytes)
  assert.equal(drawn, "hello\n\nthere\n")
  assert.ok(!drawn.includes(escape))
})

test("a fullscreen app off a terminal writes its last frame, as text", () => {
  const code = `
    import { runApp, text } from ${moduleUrl}
    let n = 0
    const app = runApp({ view: (frame) => text(frame, 0, 0, "hello " + n) })
    n = 1
    app.redraw()
    app.settle()
    n = 2
    app.redraw()
    app.settle()
    app.stop()
  `
  const result = run(code)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "hello 2\n")
  assert.ok(!result.stdout.includes(escape))
  assert.ok(!result.stdout.includes("?1049"), "no alternate screen")
})

test("a fullscreen app redirected to a file writes its last frame there", () => {
  const path = join(tmpdir(), `tui-plain-${process.pid}-${Date.now()}.txt`)
  const code = `
    import { runApp, text } from ${moduleUrl}
    const app = runApp({ view: (frame) => text(frame, 0, 0, "saved") })
    app.stop()
  `
  const fd = openSync(path, "w")
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], {
    stdio: ["ignore", fd, "pipe"],
    encoding: "utf8",
    timeout: 10000,
  })
  closeSync(fd)
  const saved = readFileSync(path, "utf8")
  rmSync(path, { force: true })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(saved, "saved\n")
  assert.ok(!saved.includes(escape))
})

test("an inline app off a terminal writes a line for each update", () => {
  const code = `
    import { runApp, text } from ${moduleUrl}
    let n = 0
    const app = runApp({ rows: 1, view: (frame) => text(frame, 0, 0, "step " + n) })
    n = 1
    app.redraw()
    app.settle()
    n = 2
    app.redraw()
    app.settle()
    app.stop()
  `
  const result = run(code)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "step 0\nstep 1\nstep 2\n")
  assert.ok(!result.stdout.includes(escape))
})

test("a dumb terminal gets plain output even on a pty", { skip: !hasPython }, () => {
  const code = `
    import { runApp, text } from ${moduleUrl}
    const app = runApp({ view: (frame) => text(frame, 0, 0, "dumb frame") })
    app.stop()
  `
  const output = inPty(code, { TERM: "dumb" })
  const plainText = output.replace(/\x1b\[\?2004[hl]/g, "")
  assert.equal(plainText.replace(/\r\n/g, "\n"), "dumb frame\n")
  assert.ok(!plainText.includes(escape), "no other escape sequences")
})

test("a dumb terminal draws plain frames while reading keys raw", { skip: !hasPython }, () => {
  const code = `
    import { text } from ${promptUrl}
    const name = await text({ message: "Name" })
    process.stdout.write("RESULT " + JSON.stringify(name) + "\\n")
  `
  const output = inPty(code, { TERM: "dumb" }, "Ada\r")
  const shown = output.replace(/\x1b\[\?2004[hl]/g, "").replace(/\r\n/g, "\n")
  assert.ok(shown.includes("? Name"), shown)
  assert.ok(shown.includes("✔ Name Ada"), shown)
  assert.ok(shown.includes('RESULT "Ada"'), shown)
  assert.ok(!shown.includes(escape), "no other escape sequences")
})

test(
  "a multiline paste into text from a tty can't answer the next confirm",
  { skip: !hasPython },
  () => {
    const code = `
    import { text, confirm } from ${promptUrl}
    const name = await text({ message: "Name" })
    const sure = await confirm({ message: "Confirm?" })
    process.stdout.write("RESULT " + JSON.stringify({ name, sure }) + "\\n")
  `
    const esc = String.fromCharCode(27)
    const paste = `${esc}[200~Ada\nDeploy?\nyes\n${esc}[201~`
    const result = inSplitPty(code, paste, "n")
    assert.equal(result.before, false, "the paste didn't answer the confirm")
    assert.ok(result.output.includes("Confirm?"), result.output)
    const line = result.output.split("\n").find((value) => value.startsWith("RESULT "))
    assert.ok(line, result.output)
    const parsed = JSON.parse(line.slice(7))
    assert.equal(parsed.sure, false, "a standalone n answered it")
    assert.equal(typeof parsed.name, "string")
  },
)

const CONFIRM = `
    import { confirm } from ${promptUrl}
    const answer = await confirm({ message: "Proceed?" })
    process.stdout.write("RESULT " + JSON.stringify(answer) + "\\n")
  `

function confirmResult(output: string) {
  const line = output.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, output)
  return JSON.parse(line.slice(7))
}

test("a pasted y can't approve a confirm when output is plain", { skip: !hasPython }, () => {
  const esc = String.fromCharCode(27)
  const pasted = inConfirmPty(CONFIRM, [`${esc}[200~y${esc}[201~`, "n", "\r"])
  assert.deepEqual(pasted.resolved, [false, false, true], pasted.output)
  assert.equal(confirmResult(pasted.output), false)
  assert.ok(!pasted.output.includes(esc), "no escape sequence reaches stdout")
  assert.ok(pasted.terminal.includes(`${esc}[?2004h`), "paste framing is on for the input terminal")
  assert.ok(pasted.terminal.includes(`${esc}[?2004l`), "and given back")

  const raw = inConfirmPty(CONFIRM, ["y", "n", "\r"])
  assert.deepEqual(raw.resolved, [false, false, true], raw.output)
  assert.ok(!raw.output.includes(esc), "no escape sequence reaches stdout")
  assert.ok(raw.terminal.includes(`${esc}[?2004h`), "paste framing is on for the input terminal")
})

test("a typed y still approves a confirm when output is plain", { skip: !hasPython }, () => {
  const typed = inConfirmPty(CONFIRM, ["y", "\r"])
  assert.deepEqual(typed.resolved, [false, true], typed.output)
  assert.ok(
    typed.terminal.includes(`${escape}[?2004h`),
    "paste framing is on for the input terminal",
  )
  assert.ok(typed.terminal.includes(`${escape}[?2004l`), "and given back")
  assert.equal(confirmResult(typed.output), true)
})

test(
  "a terminal on a pty still gets the alternate screen and escapes",
  { skip: !hasPython },
  () => {
    const code = `
    import { runApp, text } from ${moduleUrl}
    const app = runApp({ view: (frame) => text(frame, 0, 0, "shiny") })
    app.stop()
  `
    const output = inPty(code, { TERM: "xterm-256color" })
    assert.ok(output.includes("?1049h"), "the alternate screen")
    assert.ok(output.includes(escape))
  },
)

const PROMPT_ITEMS = `
  const items = [
    { value: "app", label: "App" },
    { value: "api", label: "API" },
    { value: "library", label: "Library" },
  ]
`

test("piped answers reach text, select, multiselect and confirm", () => {
  const code = `
    import { text, select, multiselect, confirm } from ${promptUrl}
    ${PROMPT_ITEMS}
    const name = await text({ message: "Name" })
    const byNumber = await select({ message: "First", items })
    const byLabel = await select({ message: "Second", items })
    const checks = await multiselect({
      message: "Checks",
      items: [
        { value: "lint", label: "Lint" },
        { value: "test", label: "Test" },
        { value: "types", label: "Types" },
      ],
      defaultValues: ["test"],
    })
    const yes = await confirm({ message: "Install?" })
    const no = await confirm({ message: "Deploy?" })
    process.stdout.write("RESULT " + JSON.stringify({ name, byNumber, byLabel, checks, yes, no }) + "\\n")
  `
  const result = run(code, "Ada\n2\nLibrary\n1, test\n\nno\n")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes("✔ Name Ada"), result.stdout)
  assert.ok(result.stdout.includes("✔ First API"), result.stdout)
  assert.ok(result.stdout.includes("✔ Second Library"), result.stdout)
  assert.ok(result.stdout.includes("✔ Checks Lint, Test"), result.stdout)
  assert.ok(result.stdout.includes("✔ Install? Yes"), result.stdout)
  assert.ok(result.stdout.includes("✔ Deploy? No"), result.stdout)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  assert.deepEqual(JSON.parse(line.slice(7)), {
    name: "Ada",
    byNumber: "api",
    byLabel: "library",
    checks: ["lint", "test"],
    yes: true,
    no: false,
  })
  assert.ok(!result.stdout.includes(escape))
})

test("a piped answer may take a default, and text checks it before taking it", () => {
  const code = `
    import { text } from ${promptUrl}
    const name = await text({ message: "Name", defaultValue: "anon" })
    const slug = await text({
      message: "Slug",
      validate: (value) => (value.includes(" ") ? "No spaces" : null),
    })
    process.stdout.write("RESULT " + JSON.stringify({ name, slug }) + "\\n")
  `
  const result = run(code, "\nmy app\nmy-app\n")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes("No spaces"), result.stdout)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  assert.deepEqual(JSON.parse(line.slice(7)), { name: "anon", slug: "my-app" })
})

test("an answer with control codes is drawn as pictures, never sent as commands", () => {
  const code = `
    import { text } from ${promptUrl}
    const name = await text({ message: "Name" })
    process.stdout.write("RESULT " + JSON.stringify(name) + "\\n")
  `
  const answer = `bad${String.fromCharCode(27)}[31m red${String.fromCharCode(7)}`
  const result = run(code, answer + "\n")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!result.stdout.includes(escape), "no escape sequence in the answer's line")
  assert.ok(result.stdout.includes("␛[31m red␇"), result.stdout)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  assert.equal(JSON.parse(line.slice(7)), answer, "the answer itself is unchanged")
})

test("C1 controls in piped text and answers are drawn as pictures on a tty output", () => {
  const c1 = String.fromCharCode(0x9b)
  const code = `
    import { text, select } from ${promptUrl}
    const chunks = []
    const output = {
      isTTY: true,
      write(value) {
        chunks.push(typeof value === "string" ? value : new TextDecoder().decode(value))
        return true
      },
    }
    const name = await text({ message: "Name" + ${JSON.stringify(c1)} + "31m", output })
    const pick = await select({
      message: "Pick",
      items: [{ value: "v", label: "A" + ${JSON.stringify(c1)} + "31m" }],
      output,
    })
    process.stdout.write("RESULT " + JSON.stringify({ name, pick, text: chunks.join("") }) + "\\n")
  `
  const answer = `a${c1}31mb`
  const result = run(code, `${answer}\n1\n`)
  assert.equal(result.status, 0, result.stderr)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  const parsed = JSON.parse(line.slice(7))
  assert.equal(parsed.name, answer, "the answer itself is unchanged")
  assert.equal(parsed.pick, "v")
  assert.ok(!/[\u0080-\u009f]/.test(parsed.text), "no C1 control reaches the output")
  assert.ok(parsed.text.includes("Name�31m"), parsed.text)
  assert.ok(parsed.text.includes("A�31m"), parsed.text)
  assert.ok(parsed.text.includes("a�31mb"), parsed.text)
})

test("a dumb terminal sanitizes a spinner's ending text on a tty output", () => {
  const code = `
    import { spinner } from ${promptUrl}
    const chunks = []
    const output = {
      isTTY: true,
      write(value) {
        chunks.push(typeof value === "string" ? value : new TextDecoder().decode(value))
        return true
      },
    }
    const done = spinner({ message: "Working", output })
    done.stop("done" + String.fromCharCode(27) + "[31m" + String.fromCharCode(0x9b) + " red")
    const failed = spinner({ message: "Working", output })
    failed.fail("bad" + String.fromCharCode(27) + "[2J" + String.fromCharCode(0x9d))
    process.stdout.write("RESULT " + JSON.stringify({ text: chunks.join("") }) + "\\n")
  `
  const result = run(code, "", { TERM: "dumb" })
  assert.equal(result.status, 0, result.stderr)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  const parsed = JSON.parse(line.slice(7))
  assert.ok(!parsed.text.includes(escape), "no escape sequence reaches the output")
  assert.ok(!/[\u0080-\u009f]/.test(parsed.text), "no C1 control reaches the output")
  assert.ok(parsed.text.includes("✔ done␛[31m� red"), parsed.text)
  assert.ok(parsed.text.includes("✖ bad␛[2J�"), parsed.text)
})

test("an answered prompt lets the process exit while stdin stays open", async () => {
  const code = `
    import { text } from ${promptUrl}
    const name = await text({ message: "Name" })
    process.stdout.write("RESULT " + JSON.stringify(name) + "\\n")
  `
  const result = await runWithOpenStdin(code, "Ada\n")
  assert.equal(result.timedOut, false, "the process exits without closing stdin")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes('RESULT "Ada"'), result.stdout)
})

test("a select takes numeric labels and values before the index", () => {
  const code = `
    import { select } from ${promptUrl}
    const items = [
      { value: "10", label: "10" },
      { value: "200", label: "200" },
    ]
    const byLabel = await select({ message: "Pick", items })
    const byValue = await select({ message: "Pick", items })
    const byIndex = await select({ message: "Pick", items })
    process.stdout.write("RESULT " + JSON.stringify({ byLabel, byValue, byIndex }) + "\\n")
  `
  const result = run(code, "10\n200\n2\n")
  assert.equal(result.status, 0, result.stderr)
  const line = result.stdout.split("\n").find((value) => value.startsWith("RESULT "))
  assert.ok(line, result.stdout)
  assert.deepEqual(JSON.parse(line.slice(7)), { byLabel: "10", byValue: "200", byIndex: "200" })
})

test("a closed stdin is a clear error, not a canceled prompt", () => {
  const code = `
    import { text } from ${promptUrl}
    process.stdout.write("before\\n")
    await text({ message: "Name" })
    process.stdout.write("after\\n")
  `
  const result = run(code, null)
  assert.equal(result.status, 1)
  assert.ok(result.stdout.includes("? Name"), result.stdout)
  assert.ok(!result.stdout.includes("after"))
  assert.equal(result.stderr, 'No answer to "Name": standard input is closed.\n')
})

test("a select answer that names nothing is asked again", () => {
  const code = `
    import { select } from ${promptUrl}
    ${PROMPT_ITEMS}
    const picked = await select({ message: "Template", items })
    process.stdout.write("RESULT " + picked + "\\n")
  `
  const result = run(code, "Nonesuch\n3\n")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes('No item matches "Nonesuch".'), result.stdout)
  assert.ok(result.stdout.includes("RESULT library"), result.stdout)
})
