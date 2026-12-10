import { now } from "../../core/clock.ts"
import { readText, run } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { projectOf, workingFolders } from "./agents.ts"

// omp, a coding agent in the terminal: each session is a process named omp. omp keeps, for each
// terminal, its working folder and the file of the session open there, and that file's first line
// is the title omp gave the session. Only that line is read, never the conversation after it.
const OMP_TERMINALS = `${mac.home}/.omp/agent/terminal-sessions`
const OMP_SESSIONS = `${mac.home}/.omp/agent/sessions`

// Characters that aren't text, ones that turn text around, halves of a broken pair, and the
// icon-font glyphs omp puts before a title, from Unicode's private use areas.
function isText(point: number) {
  return (
    point > 0x1f &&
    (point < 0x7f || point > 0x9f) &&
    !(point >= 0x200e && point <= 0x200f) &&
    !(point >= 0x202a && point <= 0x202e) &&
    !(point >= 0x2066 && point <= 0x2069) &&
    !(point >= 0xd800 && point <= 0xdfff) &&
    !(point >= 0x206a && point <= 0x206f) &&
    point !== 0x061c &&
    !(point >= 0xe000 && point <= 0xf8ff) &&
    point < 0xf0000
  )
}

/** Each omp session by pid: what it's called, its title, and its session file, asked every 30s. */
const ompNames = new Map<
  number,
  { name: string; title: string; path: string; project: string; cwd: string; at: number }
>()

// The title's JSON string, and what its escapes stand for. It's read without JSON.parse, so
// nothing but the one string is taken from the line.
const TITLE_LINE = /^\{"type":"title".*?"title":"((?:[^"\\]|\\.)*)"/
const ESCAPED = /\\(u[0-9a-fA-F]{4}|.)/g

function unescape(text: string) {
  return text.replace(ESCAPED, (_, code: string) =>
    code.startsWith("u") && code.length === 5
      ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
      : code === "n" || code === "t" || code === "r"
        ? " "
        : code,
  )
}

/** An omp session's title, as one short line; "" when the line isn't omp's title. */
function ompTitle(line: string) {
  const raw = line.match(TITLE_LINE)?.[1]
  if (raw === undefined) {
    return ""
  }
  const text = [...unescape(raw).replace(/\s+/g, " ")]
    .filter((char) => isText(char.codePointAt(0) ?? 0))
    .join("")
    .replace(/ +/g, " ")
    .trim()
  return text.length > 48 ? `${text.slice(0, 47)}…` : text
}

async function askOmp(pids: number[]) {
  const at = now()
  for (const pid of ompNames.keys()) {
    if (!pids.includes(pid)) {
      ompNames.delete(pid)
    }
  }
  const asking = pids.filter((pid) => at - (ompNames.get(pid)?.at ?? -Infinity) >= 30_000)
  if (!asking.length) {
    return
  }
  const ttys = await run("ps", ["-o", "pid=,tty=", "-p", asking.join(",")])
  await Promise.all(
    ttys
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([pid, tty]) => pid && tty && /^ttys?\d+$/.test(tty))
      .map(async ([pid = "", tty = ""]) => {
        let pointer = ""
        try {
          pointer = readText(`${OMP_TERMINALS}/${tty}`)
        } catch {
          pointer = ""
        }
        const [cwd = "", file = ""] = pointer.split("\n")
        const title = file.endsWith(".jsonl") ? ompTitle(await run("head", ["-n", "1", file])) : ""
        const about = title || projectOf(cwd)
        ompNames.set(Number(pid), {
          name: about ? `omp · ${about}` : "omp",
          title,
          path: file.endsWith(".jsonl") ? file : "",
          project: projectOf(cwd),
          cwd,
          at,
        })
      }),
  )
  // An omp run without a terminal, like `omp -p` started by another tool, has no pointer: its
  // session is the newest in the folder omp keeps for its working folder.
  const headless = asking.filter((pid) => !ompNames.has(pid) || ompNames.get(pid)?.at !== at)
  if (headless.length) {
    const cwds = await workingFolders(headless)
    await Promise.all(
      [...cwds].map(async ([pid, cwd]) => {
        const dir = sessionsOf(cwd)
        const file = dir
          ? ((await run("ls", ["-t", dir])).split("\n").find((name) => name.endsWith(".jsonl")) ??
            "")
          : ""
        const path = file ? `${dir}/${file}` : ""
        const title = path ? ompTitle(await run("head", ["-n", "1", path])) : ""
        const about = title || projectOf(cwd)
        ompNames.set(pid, {
          name: about ? `omp · ${about}` : "omp",
          title,
          path,
          project: projectOf(cwd),
          cwd,
          at,
        })
      }),
    )
  }
  for (const pid of asking) {
    if (!ompNames.has(pid)) {
      ompNames.set(pid, { name: "omp", title: "", path: "", project: "", cwd: "", at })
    }
  }
}

// omp's titles often lead with a one-word code, "CASEY: Execute TASK_CASEY.md" or "Harness: make
// the broker reconnect": the session's name at a glance.
const CODE = /^([A-Za-z][\w.-]{1,15}):\s+(.+)$/

/**
 * A session's short tag and the rest of its title: "CASEY" and "Execute TASK_CASEY.md" for a
 * title led by a one-word code, else the title's first words, else the project, else "omp".
 */
function ompTag(full: string, project: string) {
  const title = unadorned(full)
  const code = title.match(CODE)
  if (code) {
    return { tag: code[1] ?? "", rest: code[2] ?? "" }
  }
  if (title) {
    const words = title.split(" ")
    let tag = ""
    for (const word of words) {
      if (tag && tag.length + word.length + 1 > 14) {
        break
      }
      tag = tag ? `${tag} ${word}` : word
    }
    return { tag: truncateTag(tag), rest: title }
  }
  const last = project.split(/[/·]/).pop()?.trim() ?? ""
  return { tag: truncateTag(last || "omp"), rest: "" }
}

/**
 * A title without the emoji or symbols omp may put before it, "🕵️ CASEY: …" being "CASEY: …":
 * they hide the code and take a width terminals disagree on.
 */
function unadorned(title: string) {
  let at = 0
  for (const char of title) {
    const point = char.codePointAt(0) ?? 0
    const letter =
      (point >= 0x30 && point <= 0x39) ||
      (point >= 0x41 && point <= 0x5a) ||
      (point >= 0x61 && point <= 0x7a) ||
      (point >= 0xc0 && point < 0x2000)
    if (letter) {
      break
    }
    at += char.length
  }
  return title.slice(at).trim()
}

function truncateTag(tag: string) {
  return tag.length > 14 ? `${tag.slice(0, 13)}…` : tag
}

/** The folder omp keeps a working folder's sessions in: ~/code/app is "-code-app". */
function sessionsOf(cwd: string) {
  const home = mac.home
  if (!home || !cwd.startsWith(`${home}/`)) {
    return ""
  }
  return `${OMP_SESSIONS}/${cwd.slice(home.length).replaceAll("/", "-")}`
}

/** An omp session's name for the models panel: its title, else its project, else omp. */
function ompName(pid: number) {
  return ompNames.get(pid)?.name ?? "omp"
}

export { askOmp, ompName, ompNames, ompTag, ompTitle, sessionsOf }
