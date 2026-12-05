import {
  bindTerminal,
  clear,
  colorDepthOf,
  createCells,
  createRenderer,
  createStyles,
  drawBox,
  type Key,
  matchesShortcut,
  truncate,
  widthOf,
  wrap,
  write,
} from "../packages/tui/src/index.ts"

const styles = createStyles()
const border = styles.style({ fg: "#6b6b6b" })
const title = styles.style({ bold: true })
const muted = styles.style({ fg: "#8f8f8f" })
const accent = styles.style({ fg: "#3291ff", bold: true })

const renderer = createRenderer(styles, { colors: colorDepthOf(process.env) })
const state = { draft: "", keys: [] as string[] }
let screen = createCells(0, 0)

function describe(key: Key) {
  const modifiers = `${key.ctrl ? "ctrl+" : ""}${key.alt ? "alt+" : ""}${key.shift ? "shift+" : ""}`
  if (key.name === "char") {
    return `${modifiers}${key.text}`
  }
  if (key.name === "paste") {
    return `paste (${key.text.length} characters)`
  }
  return `${modifiers}${key.name}`
}

function draw(columns: number, rows: number) {
  if (screen.columns !== columns || screen.rows !== rows) {
    screen = createCells(columns, rows)
  }
  const cells = screen
  clear(cells)
  const inside = drawBox(
    cells,
    { x: 0, y: 0, columns, rows },
    {
      title: "tui",
      style: border,
      titleStyle: title,
    },
  )
  const right = inside.x + inside.columns
  write(cells, inside.x + 1, inside.y, "Type anything. Every key shows below.", muted, right)
  const recent = state.keys.slice(-Math.max(0, inside.rows - 4))
  for (let index = 0; index < recent.length; index++) {
    const name = recent[index] ?? ""
    write(cells, inside.x + 1, inside.y + 2 + index, truncate(name, inside.columns - 2), 0, right)
  }
  const lines = wrap(state.draft, Math.max(1, inside.columns - 4))
  const last = lines[lines.length - 1] ?? ""
  const row = inside.y + inside.rows - 1
  write(cells, inside.x + 1, row, "❯", accent, right)
  write(cells, inside.x + 3, row, last, 0, right)
  write(cells, Math.max(inside.x + 1, right - 14), inside.y, "ctrl+c quits", muted, right)
  return { cells, cursor: { x: inside.x + 3 + widthOf(last), y: row } }
}

if (process.env.TUI_SDK_FIRST_FRAME) {
  const { cells } = draw(Number(process.env.COLUMNS) || 120, Number(process.env.LINES) || 40)
  process.stdout.write(renderer.render(cells))
  process.exit(0)
}

const terminal = bindTerminal({
  onKey: (key) => {
    if (matchesShortcut(key, "ctrl+c")) {
      terminal.restore()
      process.exit(0)
    }
    state.keys.push(describe(key))
    if (key.name === "char" && !key.ctrl && !key.alt) {
      state.draft += key.text
    } else if (key.name === "paste") {
      state.draft += key.text.replace(/\s+/g, " ")
    } else if (key.name === "backspace") {
      state.draft = state.draft.slice(0, -1)
    } else if (key.name === "enter") {
      state.draft = ""
    }
    render()
  },
  onResize: () => {
    renderer.invalidate()
    render()
  },
})

function render() {
  const { cells, cursor } = draw(terminal.columns, terminal.rows)
  terminal.write(renderer.render(cells, cursor))
}

render()
