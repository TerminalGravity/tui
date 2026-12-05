import {
  createMarkdown,
  easeOut,
  fill,
  type Frame,
  type Line,
  matchesShortcut,
  runApp,
  ScrollArea,
  type Span,
  Textarea,
  type Theme,
  text,
} from "../packages/tui/src/index.ts"

const BG = "#0a0a0a"
const RAISED = "#141414"
const PANEL = "#111111"
const CHIP = "#1c1c1c"
const FG = "#ededed"
const SECOND = "#a1a1a1"
const TERT = "#6b6b6b"
const THUMB = "#2a2a2a"
const ACCENT = "#3291ff"

// Every role paints the app's background, so it looks the same in a light terminal theme.
const theme: Theme = {
  primary: { fg: "#ffffff", bg: BG, bold: true },
  success: { fg: "#3ecf8e", bg: BG },
  destructive: { fg: "#ff6166", bg: BG },
  muted: { fg: TERT, bg: BG },
  highlight: { fg: BG, bg: FG },
  selected: { fg: FG, bg: BG, bold: true },
  code: { fg: "#d6d6d6", bg: CHIP },
  link: { fg: FG, bg: BG, underline: true },
  heading: { fg: "#ffffff", bg: BG, bold: true },
  border: { fg: THUMB, bg: BG },
  match: { fg: BG, bg: FG },
}

interface Message {
  from: "you" | "assistant"
  body: string
  /** When it was sent, for its fade in. */
  at: number
}

const messages: Message[] = [
  { from: "you", body: "Where do we set the cache headers?", at: -10000 },
  {
    from: "assistant",
    body: "In `vercel.json`, under **headers**: a year for `/static/*`, none for `/api/*`.",
    at: -10000,
  },
]

const QUESTION = "How do I follow a build log?"
// When the question is asked, if nothing has been typed by then.
const START = 900

const ANSWER = [
  "## Follow the log",
  "",
  "Use **ScrollArea** with `stickToEnd: true`. It keeps the newest line in view while the log grows, and lets go as soon as you scroll up.",
  "",
  "Three props do the work:",
  "",
  "- `lines` is the log, a row for each line",
  "- `stickToEnd` keeps the newest row in view",
  "- `label` names the region for screen readers",
  "",
  "The arrows, the page keys and `End` scroll it. Press `End` to follow again.",
  "",
  "## A whole viewer",
  "",
  "This one reads a build's output from **stdin** and follows it:",
  "",
  "```ts",
  'import { type AppOptions, type Frame, matchesShortcut } from "tui"',
  'import { runApp, ScrollArea, text } from "tui"',
  "",
  "const log: string[] = []",
  "",
  "function view(frame: Frame) {",
  "  const { columns, rows } = frame.rect",
  "  text(frame, 1, 0, `build · ${log.length} lines`)",
  "  const pane = { x: 1, y: 2, columns: columns - 2, rows: rows - 3 }",
  "  ScrollArea.Root(",
  "    frame,",
  '    { id: "log", label: "Build log", lines: log, stickToEnd: true },',
  "    (area) => ScrollArea.Viewport(area, pane),",
  "  )",
  "}",
  "",
  "runApp({",
  "  view,",
  "  keys: (key) => {",
  '    if (matchesShortcut(key, "q")) {',
  "      process.exit(0)",
  "    }",
  "    return false",
  "  },",
  "}",
  "",
  'process.stdin.on("data", (chunk) => {',
  '  log.push(...String(chunk).split("\\n"))',
  "})",
  "runApp(options)",
  "```",
  "",
  "Run it with `pnpm build | ./viewer`. Only the rows that change are sent to the terminal, so it stays at **60 fps** however long the log gets.",
].join("\n")

function isWord(char: string) {
  return (
    (char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || (char >= "0" && char <= "9")
  )
}

function isSpace(char: string) {
  return char === " " || char === "\n"
}

/**
 * The answer as the pieces it arrives in: a few letters of a word, or a mark, each with the
 * space before it. Markdown's own marks stay whole.
 */
function pieces(source: string) {
  const out: string[] = []
  let at = 0
  while (at < source.length) {
    const from = at
    while (at < source.length && isSpace(source[at] ?? "")) {
      at++
    }
    if (at >= source.length) {
      if (out.length > 0) {
        out[out.length - 1] += source.slice(from)
      }
      break
    }
    const char = source[at] ?? ""
    if (source.startsWith("```", at)) {
      at += 3
      while (at < source.length && isWord(source[at] ?? "")) {
        at++
      }
    } else if (source.startsWith("**", at)) {
      at += 2
    } else if (char === "#") {
      while (at < source.length && (source[at] === "#" || source[at] === " ")) {
        at++
      }
    } else if (isWord(char)) {
      // Pieces of one and two letters, in turn.
      const stop = at + 1 + (out.length % 2)
      while (at < source.length && at < stop && isWord(source[at] ?? "")) {
        at++
      }
    } else {
      at++
    }
    out.push(source.slice(from, at))
  }
  return out
}

const TOKENS = pieces(ANSWER)

/** How many times `mark` is in `source`. */
function count(source: string, mark: string) {
  let found = 0
  let at = source.indexOf(mark)
  while (at >= 0) {
    found++
    at = source.indexOf(mark, at + mark.length)
  }
  return found
}

/** Part of the answer with the mark it stops inside closed, so it reads as it will when whole. */
function settle(partial: string) {
  let out = partial
  const last = out.slice(out.lastIndexOf("\n") + 1)
  if (count(partial, "```") % 2 === 1 || last.startsWith("```")) {
    return partial
  }
  if (count(last, "`") % 2 === 1) {
    out = out.endsWith("`") ? out.slice(0, -1) : `${out}\``
  }
  if (count(last, "**") % 2 === 1) {
    out = out.endsWith("**") ? out.slice(0, -2) : `${out}**`
  }
  return out
}

// How long the assistant thinks, then how long its answer takes to arrive.
const THINK = 200
const STREAM = 1500
const FADE = 180
const BLINK = 1100
const KEYWORDS = new Set([
  "import",
  "from",
  "const",
  "let",
  "return",
  "true",
  "false",
  "function",
  "type",
  "if",
])

const state = {
  draft: "",
  // The frame's time now, when the last question was sent (-1 before one is), and the last edit.
  now: 0,
  asked: -1,
  edited: 0,
}

function send(value: string) {
  const body = value.trim()
  if (!body || (state.asked >= 0 && state.now < state.asked + THINK + STREAM)) {
    return
  }
  if (state.asked >= 0) {
    // The answer before this one joins the transcript.
    messages.push({ from: "assistant", body: ANSWER, at: state.asked })
  }
  messages.push({ from: "you", body, at: state.now })
  state.draft = ""
  state.asked = state.now
  state.edited = state.now
}

function channel(color: string, at: number) {
  return Number.parseInt(color.slice(at, at + 2), 16)
}

function hex(value: number) {
  const out = Math.round(value).toString(16)
  return out.length < 2 ? `0${out}` : out
}

/** A color between two, in 16 steps so a fade makes few styles. */
function mix(from: string, to: string, amount: number): `#${string}` {
  const t = Math.round(Math.max(0, Math.min(1, amount)) * 16) / 16
  const r = channel(from, 1) + (channel(to, 1) - channel(from, 1)) * t
  const g = channel(from, 3) + (channel(to, 3) - channel(from, 3)) * t
  const b = channel(from, 5) + (channel(to, 5) - channel(from, 5)) * t
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** One row of the transcript: its spans, and whether it's in a code block. */
interface Row {
  line: Line
  code: boolean
}

let markdown: ReturnType<typeof createMarkdown> | null = null

/** A row of code as spans: its keywords, strings and punctuation each in a style. */
function highlight(frame: Frame, source: string) {
  const styles = frame.styles
  const plain = styles.style({ fg: FG, bg: PANEL })
  const keyword = styles.style({ fg: SECOND, bg: PANEL })
  const string = styles.style({ fg: "#ffffff", bg: PANEL })
  const mark = styles.style({ fg: TERT, bg: PANEL })
  const spans: Span[] = []
  let at = 0
  while (at < source.length) {
    const char = source[at] ?? ""
    let end = at + 1
    let style = mark
    if (char === '"') {
      const close = source.indexOf('"', at + 1)
      end = close < 0 ? source.length : close + 1
      style = string
    } else if (/[A-Za-z_]/.test(char)) {
      while (end < source.length && /[\w-]/.test(source[end] ?? "")) {
        end++
      }
      style = KEYWORDS.has(source.slice(at, end)) ? keyword : plain
    } else if (char === " ") {
      style = plain
    }
    spans.push({ text: source.slice(at, end), style })
    at = end
  }
  return spans
}

/** A message's rows: its Markdown laid out, with each code block marked and padded. */
function rowsOf(frame: Frame, body: string, columns: number) {
  const md = markdown ?? createMarkdown(frame.styles, theme)
  markdown = md
  const code = frame.styles.style(theme.code)
  const lines = md.lines(body, columns)
  // A code block's rows are indented two cells and all in the code style.
  const inCode = lines.map((line) => {
    const [indent, only] = line
    return line.length === 2 && indent?.style === 0 && indent.text === "  " && only?.style === code
  })
  const rows: Row[] = []
  lines.forEach((line, index) => {
    // A blank line inside a block belongs to it.
    const blank =
      line.length === 1 &&
      line[0]?.style === 0 &&
      line[0].text === "  " &&
      rows[rows.length - 1]?.code === true
    const here = inCode[index] === true || blank
    const before = index > 0 && (inCode[index - 1] === true || rows[rows.length - 1]?.code === true)
    if (here && !before) {
      rows.push({ line: [], code: true })
    }
    if (!here && before && rows[rows.length - 1]?.code === true) {
      rows.push({ line: [], code: true })
    }
    rows.push({
      line: inCode[index] === true ? highlight(frame, line[1]?.text ?? "") : here ? [] : line,
      code: here,
    })
  })
  if (rows[rows.length - 1]?.code === true) {
    rows.push({ line: [], code: true })
  }
  return rows
}

function view(frame: Frame) {
  frame.animate()
  // Left alone, it asks the question itself.
  if (state.asked < 0 && state.draft === "" && frame.time > START) {
    send(QUESTION)
  }
  state.now = frame.time
  const styles = frame.styles
  const columns = frame.rect.columns
  const rows = frame.rect.rows
  const base = styles.style({ fg: FG, bg: BG })
  const strong = styles.style({ fg: "#ffffff", bg: BG, bold: true })
  const faint = styles.style({ fg: TERT, bg: BG })
  const hint = styles.style({ fg: "#4a4a4a", bg: BG })
  const raised = styles.style({ fg: FG, bg: RAISED })
  const raisedFaint = styles.style({ fg: TERT, bg: RAISED })
  const panel = styles.style({ fg: FG, bg: PANEL })
  fill(frame.cells, frame.rect, base)

  // A margin of two columns and a row; everything starts on the same column.
  const left = 2
  const width = columns - left * 2
  text(frame, left, 1, "tui chat", strong)
  const where = "tui-web · main"
  text(frame, columns - left - where.length, 1, where, faint)

  // The answer so far: nothing while the assistant thinks, then more of it each frame.
  const since = state.asked < 0 ? -1 : frame.time - state.asked
  const elapsed = Math.max(0, Math.min(STREAM, since - THINK))
  const streaming = since >= THINK && elapsed < STREAM
  const arrived = since < THINK ? 0 : Math.floor((elapsed / STREAM) * TOKENS.length)
  const answer = settle(TOKENS.slice(0, arrived).join(""))

  const footer = rows - 1
  text(frame, left, footer, "enter", faint)
  text(frame, left + 6, footer, "send", hint)
  text(frame, left + 13, footer, "ctrl+c", faint)
  text(frame, left + 20, footer, "quit", hint)
  if (since >= THINK) {
    // The rate while the answer arrives, then how long all of it took.
    const rate = Math.round((arrived * 1000) / Math.max(40, elapsed))
    const took = streaming ? "" : ` · ${(STREAM / 1000).toFixed(1)}s`
    text(
      frame,
      left + 30,
      footer,
      `${arrived >= 1000 ? `${Math.floor(arrived / 1000)},${String(arrived % 1000).padStart(3, "0")}` : arrived} tokens · ${rate} tok/s${took}`,
      faint,
    )
  }

  let strip = { x: left, y: 0, columns: width, rows: 0 }
  let caret: { x: number; y: number } | null = null
  Textarea.Root(
    frame,
    {
      id: "message",
      label: "Message",
      value: state.draft,
      onValueChange: (value) => {
        state.draft = value
        state.edited = state.now
      },
      onSubmit: send,
    },
    (root) => {
      // A raised strip with a row of padding. It grows with its text, up to 5 rows, and the
      // transcript gives it the room.
      const fieldColumns = width - 8
      const fieldRows = Math.min(5, root.api.rows(fieldColumns))
      strip = { x: left, y: footer - 3 - fieldRows, columns: width, rows: fieldRows + 2 }
      fill(frame.cells, strip, raised)
      text(frame, left + 2, strip.y + 1, "›", styles.style({ fg: ACCENT, bg: RAISED, bold: true }))
      Textarea.Field(root, { x: left + 4, y: strip.y + 1, columns: fieldColumns, rows: fieldRows })
      if (state.draft === "") {
        // The placeholder starts a cell in, clear of the caret.
        text(frame, left + 5, strip.y + 1, "Ask about this codebase", raisedFaint)
      }
      // The app draws its own caret where the terminal's would be.
      caret = frame.cursor
      frame.cursor = null

      const transcript = { x: left, y: 3, columns: width, rows: strip.y - 4 }
      // The thumb takes a column, and a blank one keeps the text off it.
      const room = transcript.columns - 2
      const lines: Row[] = []
      const label = (from: string) => {
        const line: Line = [{ text: from, style: faint }]
        lines.push({ line, code: false })
      }
      for (const message of messages) {
        label(message.from)
        const body = rowsOf(frame, message.body, room)
        if (message.from === "you") {
          // A question is plain text, and one just sent fades in.
          const shown = easeOut(Math.max(0, Math.min(1, (frame.time - message.at) / FADE)))
          const style = styles.style({ fg: mix(TERT, FG, shown), bg: BG })
          for (const row of body) {
            for (const span of row.line) {
              span.style = style
            }
          }
        }
        lines.push(...body, { line: [], code: false })
      }
      if (since >= 0) {
        label("assistant")
        if (since < THINK) {
          // Before the first token: the word, with a light crossing it.
          const word = "Thinking"
          const at = ((since / 900) % 1) * (word.length + 8) - 4
          const line: Line = []
          for (let index = 0; index < word.length; index++) {
            const near = Math.max(0, 1 - Math.abs(index - at) / 4)
            line.push({
              text: word.charAt(index),
              style: styles.style({ fg: mix(TERT, FG, near * near * (3 - 2 * near)), bg: BG }),
            })
          }
          lines.push({ line, code: false })
        }
        lines.push(...rowsOf(frame, answer, room))
      }

      ScrollArea.Root(
        frame,
        { id: "transcript", label: "Transcript", total: lines.length, stickToEnd: true },
        (area) =>
          ScrollArea.Viewport(area, transcript, (viewport) => {
            const offset = viewport.api.offset()
            const rect = viewport.rect
            for (let row = 0; row < rect.rows && offset + row < lines.length; row++) {
              const line = lines[offset + row]
              if (!line) {
                continue
              }
              const y = rect.y + row
              let x = rect.x
              if (line.code) {
                fill(frame.cells, { x, y, columns: rect.columns, rows: 1 }, panel)
                x += 2
              }
              for (const span of line.line) {
                x = text(frame, x, y, span.text, span.style, rect)
              }
            }
          }),
      )
    },
  )

  // Components draw plain text, strong text and emphasis in the terminal's own colors: those
  // cells take the app's. The scroll bar loses its track and keeps a thin thumb.
  const cells = frame.cells
  const bold = styles.style({ bold: true })
  const italic = styles.style({ italic: true })
  const emphasis = styles.style({ fg: FG, bg: BG, italic: true })
  const thumb = styles.style({ fg: THUMB, bg: BG })
  const bar = columns - left - 1
  for (let at = 0; at < cells.styles.length; at++) {
    const style = cells.styles[at]
    const char = cells.chars[at]
    const y = Math.floor(at / columns)
    const inStrip = y >= strip.y && y < strip.y + strip.rows
    if (at % columns === bar && !inStrip && (char === 0x2502 || char === 0x2503)) {
      cells.chars[at] = char === 0x2503 ? 0x2502 : 0x20
      cells.styles[at] = char === 0x2503 ? thumb : base
    } else if (style === 0) {
      cells.styles[at] = inStrip ? raised : base
    } else if (style === bold) {
      cells.styles[at] = strong
    } else if (style === italic) {
      cells.styles[at] = emphasis
    }
  }

  if (caret !== null) {
    // A thin caret that fades between the accent and the strip, full again after each key.
    const spot: { x: number; y: number } = caret
    const glow = 0.5 + 0.5 * Math.cos(((frame.time - state.edited) / BLINK) * Math.PI * 2)
    const color = mix("#2a2a2a", ACCENT, glow)
    const at = spot.y * columns + spot.x
    if (cells.chars[at] === 0x20 || cells.chars[at] === 0) {
      text(frame, spot.x, spot.y, "▏", styles.style({ fg: color, bg: RAISED }))
    } else {
      cells.styles[at] = styles.style({ fg: FG, bg: mix(RAISED, ACCENT, glow * 0.5) })
    }
  }

  if (frame.time > 1000) {
    const rate = `${Math.min(60, frame.fps)} fps`
    text(frame, columns - rate.length - 1, rows - 1, rate, faint)
  }
}

runApp({
  fps: 60,
  theme,
  view,
  keys: (key) => {
    if (matchesShortcut(key, "ctrl+c")) {
      process.exit(0)
    }
    return false
  },
})
