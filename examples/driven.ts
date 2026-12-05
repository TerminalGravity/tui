import { type AgentStep, createAgent } from "../packages/tui/src/agent/agent.ts"
import {
  drawBox,
  drawLines,
  type Frame,
  Input,
  type Line,
  Listbox,
  runApp,
  split,
  text,
} from "../packages/tui/src/index.ts"

// An app, and an agent using it: the left side is a file picker, and the right side is every
// call the agent makes to it. No model is behind it: a script makes the calls, through the same
// `snapshot` and `act` a model gets, and the picker also takes your keys.
const FILES = [
  "README.md",
  "package.json",
  "src/cart.ts",
  "src/checkout.ts",
  "src/delivery.ts",
  "src/format.ts",
  "test/cart.test.ts",
  "test/checkout.test.ts",
  "test/delivery.test.ts",
].map((value) => ({ value, label: value }))

const SCRIPT: AgentStep[][] = [
  [],
  [{ ref: "Search", action: "type", args: ["delivery"] }],
  [{ ref: "Files", action: "highlight", args: ["test/delivery.test.ts"] }],
  [{ ref: "Files", action: "select", args: ["test/delivery.test.ts"] }],
  [{ ref: "Search", action: "setValue", args: [""] }],
  [{ ref: "Files", action: "select", args: ["src/delivery.ts"] }],
]
// How long the agent waits between calls, and before it starts over.
const PACE = 1500
const REST = 4000

const state = { query: "", file: "", by: "", calls: 0, next: 0 }
const log: Line[] = []

function view(frame: Frame) {
  const muted = frame.styles.style(frame.theme.muted)
  const accent = frame.styles.style({ fg: "#7aa2ff", bold: true })
  const wide = frame.rect.columns >= 72
  // Side by side with room for both, and the agent's calls below the app without.
  const [left, right] = wide
    ? split(frame.rect, "columns", [Math.min(48, frame.rect.columns >> 1), -1], 1)
    : split(frame.rect, "rows", [-1, frame.rect.rows >= 16 ? frame.rect.rows >> 1 : 0])
  if (!left) {
    return
  }

  const inside = drawBox(frame.cells, left, { title: "files", style: muted })
  const [search, rule, list, status] = split(inside, "rows", [1, 1, -1, 1])
  text(frame, inside.x + 1, search.y, "/", muted)
  Input.Root(
    frame,
    {
      id: "search",
      label: "Search",
      value: state.query,
      placeholder: "Search files",
      onValueChange: (value, details) => {
        state.query = value
        state.by = details.source
      },
    },
    (root) => Input.Field(root, { ...search, x: inside.x + 3, columns: inside.columns - 4 }),
  )
  text(frame, inside.x, rule.y, "─".repeat(inside.columns), muted)
  Listbox.Root(
    frame,
    {
      id: "files",
      label: "Files",
      items: FILES.filter((file) => file.label.includes(state.query)),
      value: state.file,
      onValueChange: (value, details) => {
        state.file = value
        state.by = details.source
      },
    },
    (root) => Listbox.Content(root, { ...list, x: inside.x + 1, columns: inside.columns - 2 }),
  )
  if (state.file) {
    text(frame, inside.x + 1, status.y, "Opened ", muted, inside)
    text(frame, inside.x + 8, status.y, state.file, { bold: true }, inside)
    const by = state.by === "agent" ? "by the agent" : "by you"
    text(frame, inside.x + inside.columns - by.length - 1, status.y, by, accent, inside)
  }

  if (right && right.rows > 2) {
    const calls = drawBox(frame.cells, right, {
      title: `agent · ${state.calls} calls`,
      style: muted,
    })
    const room = { ...calls, x: calls.x + 1, columns: calls.columns - 2 }
    drawLines(frame, room, log, Math.max(0, log.length - room.rows))
  }
}

const app = runApp({ fps: 30, mouse: true, view })
const agent = createAgent(app)

function call(name: string, input: string) {
  const styles = app.frame.styles
  state.calls++
  log.push([
    { text: "▸ ", style: styles.style({ fg: "#7aa2ff" }) },
    { text: name, style: styles.style({ bold: true }) },
    { text: input ? `  ${input}` : "", style: styles.style(app.frame.theme.muted) },
  ])
}

function note(mark: string, body: string, color: `#${string}`) {
  const styles = app.frame.styles
  log.push([
    { text: `  ${mark} `, style: styles.style({ fg: color }) },
    { text: body, style: styles.style(app.frame.theme.muted) },
  ])
}

function step() {
  if (state.next >= SCRIPT.length) {
    state.next = 0
    state.query = ""
    state.file = ""
    state.calls = 0
    log.length = 0
  }
  const steps = SCRIPT[state.next] ?? []
  state.next++
  if (steps.length === 0) {
    call("snapshot", "")
    for (const component of agent.snapshot().components) {
      const about = component.items.length
        ? `${component.items.length} items`
        : `value "${String(component.state.value ?? "")}"`
      note("·", `${component.component} "${component.label}"  ${about}`, "#878787")
      note(
        " ",
        `actions: ${["focus", "press", "type", ...component.actions].join(", ")}`,
        "#878787",
      )
    }
  } else {
    for (const one of steps) {
      call("act", `${one.ref}  ${one.action}  ${one.args.map((arg) => `"${arg}"`).join(", ")}`)
    }
    const result = agent.act({ steps })
    if (!result.ok) {
      note("✕", result.error, "#ff7a90")
    }
    // Typing changes a value once a character: only where each value ended up is told.
    result.changes.forEach((change, index) => {
      const later = result.changes.findIndex(
        (other, at) => at > index && other.ref === change.ref && other.key === change.key,
      )
      if (later < 0) {
        note("✓", `${change.ref}.${change.key} = "${String(change.value)}"`, "#5fd787")
      }
    })
  }
  log.push([])
  app.frame.redraw()
  setTimeout(step, state.next >= SCRIPT.length ? REST : PACE)
}

setTimeout(step, 600)
