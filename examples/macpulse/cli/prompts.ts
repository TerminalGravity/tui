import {
  type AppOptions,
  CheckboxGroup,
  createTestApp,
  defaultTheme,
  type Frame,
  type Key,
  Listbox,
  type ListboxItem,
  matchesShortcut,
  runApp,
  type StyleInput,
  text,
  type Theme,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { AMBER, GREEN, MUTED, RED, TEAL } from "../core/theme.ts"

// The questions mp asks, drawn under the cursor one at a time, each leaving its answer behind:
// the prompts of examples/deploy.ts, in macpulse's colors. Main text keeps the terminal's own
// foreground, and nothing paints a background, so they read on a light terminal or a dark one.

const PLAIN: StyleInput = {}
const STRONG: StyleInput = { bold: true }
const accent: StyleInput = { fg: TEAL }
const quiet: StyleInput = { fg: MUTED }
const good: StyleInput = { fg: GREEN }
const warn: StyleInput = { fg: AMBER }
const bad: StyleInput = { fg: RED }

const theme: Theme = {
  ...defaultTheme,
  primary: accent,
  success: good,
  destructive: bad,
  muted: quiet,
  highlight: STRONG,
  selected: PLAIN,
  link: accent,
}

// The grid: labels start at INDENT, answers at VALUE, and nothing goes past RIGHT.
const INDENT = 2
const VALUE = 14
const RIGHT = 76
const MARK = VALUE - 2

/** Keys to press instead of reading the terminal, for tests: MP_PRESS="down enter y". */
const scripted =
  process.env.MP_PRESS === undefined ? null : process.env.MP_PRESS.split(" ").filter(Boolean)

/** Ctrl+C and Escape: what cancels a question. */
function cancels(key: Key) {
  return matchesShortcut(key, "ctrl+c") || key.name === "escape"
}

/** A question's label, and its answer once it has one: the line a question leaves behind. */
function line(frame: Frame, y: number, label: string, answer: string | null) {
  text(frame, INDENT, y, label, answer === null ? STRONG : quiet)
  if (answer !== null) {
    text(frame, VALUE, y, truncate(answer, RIGHT - VALUE))
  }
}

/** An item, with a note after its label drawn quieter: "" for none. */
interface Choice {
  value: string
  label: string
  note: string
}

/** The items as the list components take them, apart from the notes. */
function listItems(items: readonly Choice[]) {
  const out: ListboxItem[] = []
  for (const item of items) {
    out.push({ value: item.value, label: item.label })
  }
  return out
}

/** Where the notes start: two cells after the widest label, so they line up. */
function noteColumn(items: readonly Choice[]) {
  let widest = 0
  for (const item of items) {
    widest = Math.max(widest, widthOf(item.label))
  }
  return Math.min(RIGHT - 12, VALUE + widest + 2)
}

function drawChoice(frame: Frame, y: number, item: Choice, on: boolean, noteAt: number) {
  const x = text(frame, VALUE, y, truncate(item.label, noteAt - VALUE - 1), on ? STRONG : PLAIN)
  if (item.note && x < RIGHT) {
    text(frame, Math.max(x + 1, noteAt), y, truncate(item.note, RIGHT - noteAt), quiet)
  }
}

/** Asks for one item. */
function selectPrompt(
  label: string,
  items: readonly Choice[],
  done: (value: string | null) => void,
) {
  let answer: string | null = null
  const noteAt = noteColumn(items)
  const listed = listItems(items)
  const app: AppOptions = {
    rows: items.length + 1,
    theme,
    view: (frame) => {
      line(frame, 0, label, answer)
      if (answer !== null) {
        return
      }
      Listbox.Root(
        frame,
        {
          id: "choices",
          label,
          items: listed,
          onValueChange: (value) => {
            const item = items.find((candidate) => candidate.value === value)
            answer = item?.label || value
            done(value)
          },
        },
        (root) =>
          Listbox.Content(
            root,
            { x: MARK, y: 0, columns: RIGHT - MARK, rows: items.length },
            (content) => {
              const at = content.api.current()
              for (let index = 0; index < items.length; index++) {
                const item = items[index]
                if (!item) {
                  continue
                }
                const on = item.value === at
                if (on) {
                  text(frame, MARK, index, "▏", accent)
                }
                drawChoice(frame, index, item, on, noteAt)
              }
            },
          ),
      )
      text(frame, VALUE, items.length, "↑↓ move   enter select   esc cancel", quiet)
    },
    keys: (key) => {
      if (!cancels(key)) {
        return false
      }
      answer = "cancelled"
      done(null)
      return true
    },
  }
  return app
}

/** Asks for some items of a list, one at least. */
function multiselectPrompt(
  label: string,
  items: readonly Choice[],
  checked: readonly string[],
  done: (values: readonly string[] | null) => void,
) {
  let answer: string | null = null
  const noteAt = noteColumn(items)
  const listed = listItems(items)
  let problem = false
  const app: AppOptions = {
    rows: items.length + 1,
    theme,
    view: (frame) => {
      line(frame, 0, label, answer)
      if (answer !== null) {
        return
      }
      CheckboxGroup.Root(
        frame,
        {
          id: "choices",
          label,
          items: listed,
          defaultValue: checked,
          onValueChange: () => {
            problem = false
          },
          onSubmit: (values) => {
            if (values.length === 0) {
              problem = true
              return
            }
            answer = items
              .filter((item) => values.includes(item.value))
              .map((item) => item.label)
              .join(", ")
            done(values)
          },
        },
        (root) =>
          CheckboxGroup.Content(
            root,
            { x: MARK, y: 0, columns: RIGHT - MARK, rows: items.length },
            (content) => {
              const at = content.api.current()
              for (let index = 0; index < items.length; index++) {
                const item = items[index]
                if (!item) {
                  continue
                }
                const on = content.api.checked(item.value)
                text(frame, MARK, index, on ? "●" : "○", on ? accent : quiet)
                drawChoice(frame, index, item, item.value === at, noteAt)
              }
            },
          ),
      )
      text(
        frame,
        VALUE,
        items.length,
        problem ? "Check one at least" : "space toggle   enter confirm   esc cancel",
        problem ? bad : quiet,
      )
    },
    keys: (key) => {
      if (!cancels(key)) {
        return false
      }
      answer = "cancelled"
      done(null)
      return true
    },
  }
  return app
}

/** Asks yes or no: y, n, or Enter for `fallback`. */
function confirmPrompt(
  label: string,
  question: string,
  fallback: boolean,
  done: (value: boolean | null) => void,
) {
  let answer: string | null = null
  const app: AppOptions = {
    rows: 1,
    theme,
    view: (frame) => {
      line(frame, 0, label, answer)
      if (answer === null) {
        text(frame, MARK, 0, "▏", accent)
        const x = text(frame, VALUE, 0, `${question}?`, STRONG)
        text(frame, x + 2, 0, fallback ? "Y/n" : "y/N", quiet)
      }
    },
    keys: (key) => {
      if (cancels(key)) {
        answer = "cancelled"
        done(null)
        return true
      }
      // A key inside a paste or a burst of input never answers.
      const alone = key.alone && !key.ctrl && !key.alt
      const letter = key.name === "char" && alone
      const enter = key.name === "enter" && alone
      const yes = (letter && key.text.toLowerCase() === "y") || (enter && fallback)
      const no = (letter && key.text.toLowerCase() === "n") || (enter && !fallback)
      if (!yes && !no) {
        return false
      }
      answer = yes ? question : "No"
      done(yes)
      return true
    },
  }
  return app
}

/**
 * Runs a question below the cursor until it's answered, and leaves its answer there. With
 * MP_PRESS it presses those keys instead, prints what the question left, and answers null when
 * the keys run out first.
 */
function ask<T>(build: (done: (value: T | null) => void) => AppOptions) {
  return new Promise<T | null>((resolve) => {
    if (scripted) {
      const answer: { given: boolean; value: T | null } = { given: false, value: null }
      const app = createTestApp({
        ...build((value) => {
          answer.given = true
          answer.value = value
        }),
        columns: RIGHT + 2,
      })
      while (!answer.given && scripted.length) {
        app.press(scripted.shift() ?? "")
      }
      app.advance(16)
      console.log(app.screen().join("\n").trimEnd())
      resolve(answer.value)
      return
    }
    const app = runApp(
      build((value) => {
        app.stop()
        resolve(value)
      }),
    )
  })
}

/** A line of output: pieces of text, each in its style. */
type Line = [string, StyleInput][]

/** Prints lines under the cursor in their colors, or as plain text when that's not a terminal. */
function say(lines: readonly Line[]) {
  return new Promise<void>((resolve) => {
    if (scripted || !process.stdout.isTTY) {
      for (const pieces of lines) {
        console.log(
          pieces
            .map((piece) => piece[0])
            .join("")
            .trimEnd(),
        )
      }
      resolve()
      return
    }
    const app = runApp({
      rows: Math.max(1, lines.length),
      theme,
      view: (frame) => {
        for (let y = 0; y < lines.length; y++) {
          let x = 0
          for (const [value, style] of lines[y] ?? []) {
            x = text(frame, x, y, value, style)
          }
        }
      },
    })
    setTimeout(() => {
      app.stop()
      resolve()
    }, 20)
  })
}

export {
  accent,
  ask,
  bad,
  type Choice,
  confirmPrompt,
  good,
  INDENT,
  type Line,
  multiselectPrompt,
  PLAIN,
  quiet,
  say,
  scripted,
  selectPrompt,
  STRONG,
  VALUE,
  warn,
}
