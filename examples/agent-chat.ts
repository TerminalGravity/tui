import {
  createMarkdown,
  drawLines,
  type Frame,
  type Line,
  runApp,
  ScrollArea,
  split,
  Textarea,
  text,
} from "../packages/tui/src/index.ts"

// A coding agent's chat: tools that run, and an answer that streams in as Markdown. No model is
// behind it: a script plays until you type, and what you send gets a canned answer.
interface Tool {
  name: string
  target: string
  result: string
}
interface Turn {
  ask: string
  tools: Tool[]
  reply: string
  /** When it was sent, on the frame's clock. */
  sent: number
}

const SCRIPT: Omit<Turn, "sent">[] = [
  {
    ask: "Why is the checkout test flaky?",
    tools: [
      { name: "Search", target: '"checkout" in test/', result: "14 matches" },
      { name: "Read", target: "test/checkout.test.ts", result: "212 lines" },
      { name: "Run", target: "pnpm test checkout", result: "1 failed" },
    ],
    reply: [
      "The test depends on the clock.",
      "",
      "`formatDelivery` reads `new Date()`, and the assertion expects **Friday**. When CI runs after 23:00 UTC, the date rolls over and the test fails.",
      "",
      "- `src/delivery.ts:41` reads the clock directly",
      "- `test/checkout.test.ts:88` hardcodes the weekday",
      "",
      "I can pin the clock in the test, or pass the date in. Passing it in is the smaller change.",
    ].join("\n"),
  },
  {
    ask: "Pass the date in.",
    tools: [
      { name: "Edit", target: "src/delivery.ts", result: "+4 −2" },
      { name: "Edit", target: "test/checkout.test.ts", result: "+2 −1" },
      { name: "Run", target: "pnpm test", result: "214 passed" },
    ],
    reply: [
      "Done. `formatDelivery` now takes the date:",
      "",
      "```ts",
      "export function formatDelivery(order: Order, now = new Date()) {",
      "  const day = addDays(now, order.shippingDays)",
      "  return weekday.format(day)",
      "}",
      "```",
      "",
      "| Check | Result |",
      "| --- | --- |",
      "| Unit tests | 214 passed |",
      "| Types | No errors |",
      "",
      "Want me to open a pull request?",
    ].join("\n"),
  },
  {
    ask: "Yes, open it.",
    tools: [
      { name: "Run", target: "git push -u origin fix-delivery-date", result: "pushed" },
      { name: "Open", target: "pull request", result: "#482" },
    ],
    reply:
      "Opened **#482**, *Pass the date to formatDelivery*. CI is running, and I'll tell you when it's green.",
  },
]

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
// How long a tool runs, how long the answer takes to start, and how fast it streams and types.
const TOOL = 650
const THINK = 500
const STREAM = 110
const TYPE = 28
const REST = 2600

const state = { draft: "", turns: [] as Turn[], next: 0, idle: 0, manual: false, tokens: 1840 }
let markdown: ReturnType<typeof createMarkdown> | null = null

function send(turn: Omit<Turn, "sent">, now: number) {
  state.turns.push({ ...turn, sent: now })
  state.draft = ""
}

/** How much of a turn's answer has streamed in, in characters, or -1 before it starts. */
function streamed(turn: Turn, now: number) {
  const since = now - turn.sent - turn.tools.length * TOOL - THINK
  return since < 0 ? -1 : Math.min(turn.reply.length, Math.floor((since * STREAM) / 1000))
}

function busy(now: number) {
  const last = state.turns[state.turns.length - 1]
  return last !== undefined && streamed(last, now) < last.reply.length
}

/** Plays the script while nobody types: types the next question, sends it, and waits. */
function play(now: number) {
  if (busy(now)) {
    state.idle = now
    return
  }
  const waited = now - state.idle
  if (state.manual) {
    // Back to the script once the box has been empty for a while.
    if (state.draft === "" && waited > REST * 3) {
      state.manual = false
      state.idle = now
    }
    return
  }
  if (waited < REST && state.turns.length > 0) {
    return
  }
  if (state.next >= SCRIPT.length) {
    state.turns.length = 0
    state.next = 0
    state.tokens = 1840
    state.idle = now - REST
    return
  }
  const turn = SCRIPT[state.next]
  if (!turn) {
    return
  }
  const typed = Math.floor(((waited - (state.turns.length > 0 ? REST : 0)) * TYPE) / 1000)
  state.draft = turn.ask.slice(0, Math.max(0, typed))
  if (typed > turn.ask.length + 10) {
    send(turn, now)
    state.next++
    state.idle = now
  }
}

function view(frame: Frame) {
  markdown ??= createMarkdown(frame.styles, frame.theme)
  const md = markdown
  const now = frame.time
  play(now)

  const theme = frame.theme
  const muted = frame.styles.style(theme.muted)
  const accent = frame.styles.style({ fg: "#7aa2ff", bold: true })
  const good = frame.styles.style({ fg: "#5fd787" })
  const bold = frame.styles.style({ bold: true })
  const columns = frame.rect.columns - 4
  const working = busy(now)

  Textarea.Root(
    frame,
    {
      id: "message",
      label: "Message",
      value: state.draft,
      placeholder: "Ask for a change, or a reason",
      onValueChange: (value) => {
        state.draft = value
        state.manual = true
        state.idle = frame.time
      },
      onSubmit: (value) => {
        const ask = value.trim()
        if (!ask || busy(frame.time)) {
          return
        }
        send(
          {
            ask,
            tools: [{ name: "Search", target: `"${ask.slice(0, 24)}"`, result: "3 matches" }],
            reply:
              "No model is behind this demo, so that's all I can do with it.\n\nWhat you see is drawn by **tui**: the transcript is a `ScrollArea`, this answer is Markdown laid out to the width, and the box you typed in is a `Textarea`.",
          },
          frame.time,
        )
        state.idle = frame.time
      },
    },
    (root) => {
      const rows = Math.min(5, root.api.rows(columns))
      const [header, transcript, rule, input, footer] = split(frame.rect, "rows", [
        2,
        -1,
        1,
        rows,
        1,
      ])

      text(frame, 2, header.y, "◆ assistant", accent)
      text(frame, 15, header.y, "tui/storefront · main", muted)
      const tokens = `${(state.tokens / 1000).toFixed(1)}k tokens`
      text(frame, frame.rect.columns - tokens.length - 2, header.y, tokens, muted)

      // Every turn's rows: the question, its tools, and as much of the answer as has streamed.
      const lines: Line[] = []
      for (const turn of state.turns) {
        const elapsed = now - turn.sent
        lines.push([
          { text: "❯ ", style: accent },
          { text: turn.ask, style: bold },
        ])
        lines.push([])
        turn.tools.forEach((tool, index) => {
          if (elapsed < index * TOOL) {
            return
          }
          const done = elapsed >= (index + 1) * TOOL
          const spin = SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋"
          lines.push([
            { text: done ? "✓ " : `${spin} `, style: done ? good : accent },
            { text: tool.name.padEnd(7), style: bold },
            { text: tool.target, style: muted },
            { text: done ? `  ${tool.result}` : "", style: done ? good : muted },
          ])
        })
        const shown = streamed(turn, now)
        if (shown >= 0) {
          const streaming = shown < turn.reply.length
          lines.push([])
          lines.push(...md.lines(turn.reply.slice(0, shown) + (streaming ? "▍" : ""), columns))
          if (streaming) {
            state.tokens += 3
          }
        }
        lines.push([])
      }
      ScrollArea.Root(
        frame,
        { id: "transcript", label: "Transcript", total: lines.length, stickToEnd: true },
        (area) =>
          ScrollArea.Viewport(area, { ...transcript, x: 2, columns: columns + 1 }, (viewport) =>
            drawLines(frame, viewport.rect, lines, viewport.api.offset()),
          ),
      )

      text(frame, 0, rule.y, "─".repeat(frame.rect.columns), muted)
      text(frame, 2, input.y, "❯", accent)
      Textarea.Field(root, { x: 4, y: input.y, columns: columns - 2, rows })
      if (working) {
        const spin = SPINNER[Math.floor(now / 80) % SPINNER.length] ?? "⠋"
        text(frame, 2, footer.y, `${spin} Working`, accent)
        text(frame, 13, footer.y, "ctrl+c quits", muted)
      } else {
        text(frame, 2, footer.y, "enter sends · shift+enter starts a line · ctrl+c quits", muted)
      }
    },
  )
}

runApp({ fps: 30, mouse: true, view })
