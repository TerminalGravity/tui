import {
  createMarkdown,
  defaultTheme,
  drawLines,
  type Frame,
  matchesShortcut,
  runApp,
  ScrollArea,
  split,
  text,
  type Theme,
} from "../packages/tui/src/index.ts"

// A message arriving a few characters at a time, laid out as Markdown at every step: a heading,
// a paragraph with inline styles, a list, a code block, and a table. Nothing writes it: the text
// below streams in, rests, and starts again.

const MESSAGE = `## Why deploys got slower

The **image step** runs on every deploy now. It used to run only when \`assets/\` changed.

1. Key the step's cache on a hash of \`assets/\`
2. Skip it when the hash is already cached

\`\`\`ts
const key = hash(assets)
if (cache.has(key)) return
\`\`\`

| Step   | Before | After |
| ------ | ------ | ----- |
| Images | 41 s   | 2 s   |
| Bundle | 18 s   | 18 s  |
| Total  | 59 s   | 20 s  |

- [x] Cache keyed on the hash
- [ ] Remove the old flag

> A deploy that changes no image is about *3× faster*.
`

const BLUE = "#3291ff"
const GREEN = "#3ecf8e"

const theme: Theme = {
  ...defaultTheme,
  primary: { fg: BLUE, bold: true },
  heading: { fg: "#ffffff", bold: true },
  code: { fg: "#ededed", bg: "#1f1f1f" },
  link: { fg: BLUE, underline: true },
}

// Characters a second, and how long a finished message rests before it starts again.
const RATE = 70
const REST = 5000

const state = { startedAt: 0, paused: false, shown: 0 }
let markdown: ReturnType<typeof createMarkdown> | null = null

/** How much of the message is in once `count` characters are: whole words, and whole table rows. */
function arrived(count: number) {
  let end = Math.max(0, MESSAGE.lastIndexOf(" ", count))
  let line = MESSAGE.lastIndexOf("\n", end - 1) + 1
  if (MESSAGE[line] === "|") {
    // A table's heading waits for the rule under it, which makes it one.
    if (MESSAGE.startsWith("| -", line)) {
      line = MESSAGE.lastIndexOf("\n", line - 2) + 1
    }
    end = line
  }
  return end
}

function view(frame: Frame) {
  markdown ??= createMarkdown(frame.styles, frame.theme)
  const muted = frame.styles.style(frame.theme.muted)
  const [header, , body, , footer] = split(frame.rect, "rows", [1, 1, -1, 1, 1])
  const room = { ...body, x: 2, columns: Math.min(72, frame.rect.columns - 3) }

  if (!state.paused) {
    state.shown = Math.floor(((frame.time - state.startedAt) / 1000) * RATE)
    if (state.shown > MESSAGE.length + (REST / 1000) * RATE) {
      state.startedAt = frame.time
      state.shown = 0
    }
  } else {
    // The clock stops with it: it goes on from the same character.
    state.startedAt = frame.time - (state.shown / RATE) * 1000
  }
  const streaming = state.shown < MESSAGE.length
  const end = streaming ? arrived(state.shown) : MESSAGE.length
  const source = MESSAGE.slice(0, end) + (streaming ? "▍" : "")
  // Two columns stay free for the scrollbar.
  const lines = markdown.lines(source, room.columns - 2)

  text(frame, 2, header.y, "◆", { fg: streaming ? BLUE : GREEN })
  text(frame, 4, header.y, "assistant", { bold: true })
  const status = state.paused
    ? "paused"
    : streaming
      ? `${end} characters`
      : `${lines.length} lines · done`
  text(frame, frame.rect.columns - status.length - 2, header.y, status, muted)

  ScrollArea.Root(
    frame,
    { id: "message", label: "Message", total: lines.length, stickToEnd: true },
    (root) =>
      ScrollArea.Viewport(root, room, (viewport) => {
        drawLines(frame, viewport.rect, lines, viewport.api.offset())
      }),
  )
  text(frame, 2, footer.y, "↑↓ scroll · space pauses · r again", muted, footer)
}

runApp({
  fps: 30,
  mouse: true,
  theme,
  view,
  keys: (key, frame) => {
    if (matchesShortcut(key, "space")) {
      state.paused = !state.paused
    } else if (matchesShortcut(key, "r")) {
      state.paused = false
      state.startedAt = frame.time
    } else if (matchesShortcut(key, "q")) {
      process.exit(0)
    } else {
      return false
    }
    return true
  },
})
