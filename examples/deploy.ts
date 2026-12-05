import {
  type AppOptions,
  CheckboxGroup,
  type Color,
  defaultTheme,
  easeInOut,
  easeOut,
  type Frame,
  Input,
  type Key,
  Listbox,
  type ListboxItem,
  matchesShortcut,
  runApp,
  type StyleInput,
  text,
  type Theme,
  truncate,
} from "../packages/tui/src/index.ts"

// Colors for a light terminal. Main text keeps the terminal's own foreground, and nothing
// paints a background.
const ACCENT = "#0068d6"
const GREEN = "#16803c"
const SECONDARY = "#6b6b6b"
const LABEL = "#8f8f8f"
const HAIRLINE = "#d9d9d9"
// What a row fades in from and to; the terminal's own foreground takes over once it's there.
const FAINT = "#cfcfcf"
const INK = "#171717"

const PLAIN: StyleInput = {}
const STRONG: StyleInput = { bold: true }
const accent: StyleInput = { fg: ACCENT }
const secondary: StyleInput = { fg: SECONDARY }
const quiet: StyleInput = { fg: LABEL }

const theme: Theme = {
  ...defaultTheme,
  primary: accent,
  success: { fg: GREEN },
  destructive: { fg: "#c62a2f" },
  muted: quiet,
  highlight: STRONG,
  selected: PLAIN,
  link: accent,
}

// The grid: labels start at INDENT, answers at VALUE, and nothing goes past RIGHT.
const INDENT = 2
const VALUE = 18
const RIGHT = 50
// The column of the mark before an answer being chosen.
const MARK = VALUE - 2

const PROJECTS: ListboxItem[] = [
  { value: "tui-web", label: "tui-web" },
  { value: "tui-api", label: "tui-api" },
  { value: "tui-docs", label: "tui-docs" },
]

const ENVIRONMENTS: ListboxItem[] = [
  { value: "production", label: "Production" },
  { value: "preview", label: "Preview" },
  { value: "development", label: "Development" },
]

/** Ctrl+C and Escape: what cancels a question. */
function cancels(key: Key) {
  return matchesShortcut(key, "ctrl+c") || key.name === "escape"
}

/** A question's label, and its answer once it has one: the line a question leaves behind. */
function line(frame: Frame, y: number, label: string, answer: string | null) {
  text(frame, INDENT, y, label, answer === null ? PLAIN : quiet)
  if (answer !== null) {
    text(frame, VALUE, y, truncate(answer, RIGHT - VALUE))
  }
}

/** Asks for one item. `lead` rows stay blank above it. */
function selectPrompt(
  label: string,
  items: readonly ListboxItem[],
  lead: number,
  done: (value: string | null) => void,
) {
  let answer: string | null = null
  const app: AppOptions = {
    rows: lead + items.length + 1,
    theme,
    view: (frame) => {
      line(frame, lead, label, answer)
      if (answer !== null) {
        return
      }
      Listbox.Root(
        frame,
        {
          id: "choices",
          label,
          items,
          onValueChange: (value) => {
            const item = items.find((candidate) => candidate.value === value)
            answer = item?.label || value
            done(value)
          },
        },
        (root) =>
          Listbox.Content(
            root,
            { x: MARK, y: lead, columns: RIGHT - MARK, rows: items.length },
            (content) => {
              const at = content.api.current()
              for (let index = 0; index < items.length; index++) {
                const item = items[index]
                if (!item) {
                  continue
                }
                const on = item.value === at
                if (on) {
                  text(frame, MARK, lead + index, "▏", accent)
                }
                text(frame, VALUE, lead + index, item.label, on ? STRONG : secondary)
              }
            },
          ),
      )
      text(frame, VALUE, lead + items.length, "↑↓ move   enter select", quiet)
    },
    keys: (key) => {
      if (!cancels(key)) {
        return false
      }
      done(null)
      return true
    },
  }
  return app
}

/** Asks for one item at least of a list. */
function multiselectPrompt(
  label: string,
  items: readonly ListboxItem[],
  done: (values: readonly string[] | null) => void,
) {
  let answer: string | null = null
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
          items,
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
                const checked = content.api.checked(item.value)
                text(frame, MARK, index, checked ? "●" : "○", checked ? accent : quiet)
                text(frame, VALUE, index, item.label, item.value === at ? STRONG : secondary)
              }
            },
          ),
      )
      text(
        frame,
        VALUE,
        items.length,
        problem ? "Check one at least" : "space toggle   enter confirm",
        problem ? frame.theme.destructive : quiet,
      )
    },
    keys: (key) => {
      if (!cancels(key)) {
        return false
      }
      done(null)
      return true
    },
  }
  return app
}

/** Asks for a line of text; Enter on nothing answers `fallback`. */
function textPrompt(
  label: string,
  fallback: string,
  validate: (value: string) => string,
  done: (value: string | null) => void,
) {
  let answer: string | null = null
  let problem = ""
  const app: AppOptions = {
    rows: 2,
    theme,
    view: (frame) => {
      line(frame, 0, label, answer)
      if (answer !== null) {
        return
      }
      Input.Root(
        frame,
        {
          id: "answer",
          label,
          placeholder: fallback,
          onValueChange: () => {
            problem = ""
          },
          onSubmit: (typed) => {
            const value = typed || fallback
            problem = validate(value)
            if (!problem) {
              answer = value
              done(value)
            }
          },
        },
        (root) => Input.Field(root, { x: VALUE, y: 0, columns: RIGHT - VALUE, rows: 1 }),
      )
      if (problem) {
        text(frame, VALUE, 1, problem, frame.theme.destructive)
      }
    },
    keys: (key) => {
      if (!cancels(key)) {
        return false
      }
      done(null)
      return true
    },
  }
  return app
}

/** Asks yes or no: y, n, or Enter for yes. */
function confirmPrompt(label: string, question: string, done: (value: boolean | null) => void) {
  let answer: string | null = null
  const app: AppOptions = {
    rows: 1,
    theme,
    view: (frame) => {
      line(frame, 0, label, answer)
      if (answer === null) {
        text(frame, MARK, 0, "▏", accent)
        const x = text(frame, VALUE, 0, `${question}?`, STRONG)
        text(frame, x + 2, 0, "Y/n", quiet)
      }
    },
    keys: (key) => {
      if (cancels(key)) {
        done(null)
        return true
      }
      // A key inside a paste or a burst of input never answers.
      const alone = key.alone && !key.ctrl && !key.alt
      const letter = key.name === "char" && alone
      const yes = (letter && key.text.toLowerCase() === "y") || (key.name === "enter" && alone)
      const no = letter && key.text.toLowerCase() === "n"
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

function projectPrompt(done: (value: string | null) => void) {
  return selectPrompt("Project", PROJECTS, 1, done)
}

function environmentsPrompt(done: (values: readonly string[] | null) => void) {
  return multiselectPrompt("Environments", ENVIRONMENTS, done)
}

function namePrompt(done: (value: string | null) => void) {
  return textPrompt(
    "Name",
    "main",
    (value) => (/^[a-z0-9-]+$/.test(value) ? "" : "Lowercase letters, digits, and -"),
    done,
  )
}

function deployPrompt(environments: readonly string[], done: (value: boolean | null) => void) {
  const count = environments.length
  return confirmPrompt("Confirm", `Deploy to ${count} environment${count === 1 ? "" : "s"}`, done)
}

/** What the answers add up to. */
interface Plan {
  project: string
  environments: readonly string[]
  name: string
}

// Each step of a deploy and how long it takes, in milliseconds.
const STEPS = [
  { label: "Build", time: 310 },
  { label: "Upload 128 files", time: 240 },
  { label: "Assign domains", time: 120 },
]
// The step that shows a bar while it runs.
const UPLOAD = 1
const BAR = 24
const BAR_COLUMNS = 16
const TOTAL = STEPS.reduce((sum, step) => sum + step.time, 0)
// The summary's rows arrive one after another, each over FADE milliseconds.
const STAGGER = 50
const FADE = 160
// A running step's name, and the light that crosses it.
const SHIMMER_FROM = "#8f8f8f"
const SHIMMER_TO = "#171717"

function seconds(ms: number) {
  return `${(ms / 1000).toFixed(2)}s`
}

function channel(color: string, at: number) {
  return Number.parseInt(color.slice(at, at + 2), 16)
}

/** A color between two `#rrggbb` ones. */
function mix(from: string, to: string, share: number): Color {
  let out = ""
  for (let at = 1; at < 7; at += 2) {
    const value = Math.round(channel(from, at) + (channel(to, at) - channel(from, at)) * share)
    out += value.toString(16).padStart(2, "0")
  }
  return `#${out}`
}

/** A row's style as it arrives: from faint to `color`, or to the terminal's own when null. */
function arriving(share: number, color: string | null, bold: boolean): StyleInput {
  if (share >= 1 && color === null) {
    return bold ? STRONG : PLAIN
  }
  return { fg: mix(FAINT, color ?? INK, easeOut(Math.min(1, share))), bold }
}

/** Where production answers, and the name of any other environment's deployment. */
function urlOf(plan: Plan, environment: string) {
  if (environment === "production") {
    return "https://tui-sdk.dev"
  }
  const suffix = environment === "development" ? "-dev" : ""
  return `${plan.project}-${plan.name}${suffix}`
}

/** How long the progress app runs: the steps, then the summary settling. */
function durationOf(plan: Plan) {
  return TOTAL + (plan.environments.length + 1) * STAGGER + FADE
}

/** The deploy's progress and, once it's done, its summary: all from the time since it started. */
function progressApp(plan: Plan): AppOptions {
  const chosen = ENVIRONMENTS.filter((item) => plan.environments.includes(item.value))
  return {
    rows: STEPS.length + chosen.length + 4,
    theme,
    fps: 60,
    view: (frame) => {
      let started = 0
      for (let index = 0; index < STEPS.length; index++) {
        const step = STEPS[index]
        if (!step) {
          continue
        }
        const y = 1 + index
        const elapsed = frame.time - started
        started += step.time
        if (elapsed < 0) {
          text(frame, INDENT + 2, y, step.label, quiet)
          continue
        }
        const running = elapsed < step.time
        if (running) {
          // No mark while it runs: a light crosses the step's name.
          const at = ((elapsed / 420) % 1) * (step.label.length + 8) - 4
          for (let letter = 0; letter < step.label.length; letter++) {
            const near = Math.max(0, 1 - Math.abs(letter - at) / 4)
            text(frame, INDENT + 2 + letter, y, step.label.charAt(letter), {
              fg: mix(SHIMMER_FROM, SHIMMER_TO, near * near * (3 - 2 * near)),
            })
          }
        } else {
          text(frame, INDENT, y, "✓", frame.theme.success)
          text(frame, INDENT + 2, y, step.label)
        }
        if (running && index === UPLOAD) {
          const filled = Math.round(easeInOut(elapsed / step.time) * BAR_COLUMNS)
          text(frame, BAR, y, "━".repeat(filled), accent)
          text(frame, BAR + filled, y, "━".repeat(BAR_COLUMNS - filled), { fg: HAIRLINE })
        }
        const timing = seconds(Math.min(step.time, elapsed))
        text(frame, RIGHT - timing.length, y, timing, running ? PLAIN : secondary)
      }
      const since = frame.time - TOTAL
      if (since < 0) {
        return
      }
      let y = STEPS.length + 2
      for (let index = 0; index < chosen.length; index++) {
        const item = chosen[index]
        const share = (since - index * STAGGER) / FADE
        if (item && share > 0) {
          const url = truncate(urlOf(plan, item.value), RIGHT - VALUE)
          text(frame, INDENT, y, item.label, arriving(share, LABEL, false))
          text(frame, VALUE, y, url, arriving(share, index === 0 ? null : SECONDARY, index === 0))
        }
        y++
      }
      const share = (since - chosen.length * STAGGER) / FADE
      if (share > 0) {
        const x = text(frame, INDENT, y + 1, "Ready", arriving(share, null, true))
        text(
          frame,
          x + 1,
          y + 1,
          `in ${(TOTAL / 1000).toFixed(1)}s`,
          arriving(share, SECONDARY, false),
        )
      }
    },
  }
}

/** Runs a question below the cursor until it's answered, and leaves its answer there. */
function ask<T>(build: (done: (value: T) => void) => AppOptions) {
  return new Promise<T>((resolve) => {
    const app = runApp(
      build((value) => {
        app.stop()
        resolve(value)
      }),
    )
  })
}

/** Shows the deploy going on below the cursor, and leaves its summary there. */
function run(plan: Plan) {
  return new Promise<void>((resolve) => {
    const app = runApp({
      ...progressApp(plan),
      keys: (key) => {
        if (matchesShortcut(key, "ctrl+c")) {
          app.exit(130)
        }
        return true
      },
    })
    setTimeout(
      () => {
        app.stop()
        resolve()
      },
      durationOf(plan) + 40,
    )
  })
}

/** Asks what to deploy and where, then deploys it. */
async function deploy() {
  const project = await ask<string | null>(projectPrompt)
  if (project === null) {
    process.exit(130)
  }
  const environments = await ask<readonly string[] | null>(environmentsPrompt)
  if (environments === null) {
    process.exit(130)
  }
  const name = await ask<string | null>(namePrompt)
  if (name === null) {
    process.exit(130)
  }
  const go = await ask<boolean | null>((done) => deployPrompt(environments, done))
  if (!go) {
    process.exit(go === null ? 130 : 0)
  }
  await run({ project, environments, name })
}

deploy()
