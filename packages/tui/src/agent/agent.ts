import type { Frame } from "../app/frame.ts"
import {
  type AgentChange,
  type AgentEntry,
  type AgentValue,
  runAsAgent,
} from "../primitive/primitive.ts"

/**
 * An app an agent drives: `runApp`'s or `createTestApp`'s.
 * @experimental
 */
interface AgentApp {
  frame: Frame
  press: (shortcut: string) => void
  type: (text: string) => void
  screen: () => string[]
  settle: () => void
}

/**
 * One component as an agent sees it.
 * @experimental
 */
interface AgentComponent {
  /** What a step's `ref` takes: its id. Stable while it's drawn every frame. */
  ref: string
  /** The component, like `"listbox"`. */
  component: string
  /** Its `label` prop, or "". */
  label: string
  /** Its values, like `value` and `open`, and more it reports, like `placeholder`. */
  state: Record<string, AgentValue>
  /** The items it takes, like a listbox's. */
  items: readonly { value: string; label: string }[]
  /** The actions a step can run on it, besides `focus`, `press` and `type`. */
  actions: string[]
  /** Whether it has the keys. */
  focused: boolean
}

/**
 * The app as an agent sees it: its components, and the screen as text.
 * @experimental
 */
interface AgentSnapshot {
  components: AgentComponent[]
  /** The screen, line by line, without trailing spaces. */
  screen: string[]
}

/**
 * One step for `act`: a component's ref or label, and an action with its arguments. Every
 * component takes `focus`, `press` with shortcuts like `"enter"`, and `type` with text; a step
 * with no ref presses or types into whatever has the keys.
 * @experimental
 */
interface AgentStep {
  ref: string
  action: string
  args: readonly string[]
}

/**
 * A step resolved to its component, for `allow` to decide.
 * @experimental
 */
interface AgentAction {
  ref: string
  component: string
  label: string
  action: string
  args: readonly string[]
}

/**
 * What `act` did: whether every step ran, the changes they made, and the app after.
 * @experimental
 */
interface AgentResult {
  ok: boolean
  /** Why the step that failed didn't run, or "". Steps after it don't run. */
  error: string
  /** The changes the steps made, as the components' change callbacks heard them. */
  changes: AgentChange[]
  snapshot: AgentSnapshot
}

const REDACTED = "[redacted]"
const BUILT_IN = ["focus", "press", "type"]

function redact(state: Record<string, AgentValue>) {
  const out: Record<string, AgentValue> = {}
  for (const name of Object.keys(state)) {
    out[name] = REDACTED
  }
  return out
}

function describe(entry: AgentEntry, focused: string): AgentComponent {
  const description = entry.describe()
  return {
    ref: entry.ref,
    component: entry.component,
    label: entry.label,
    state: entry.secret ? redact(description.state) : description.state,
    items: entry.secret ? [] : description.items,
    actions: Object.keys(description.actions),
    focused: entry.ref === focused,
  }
}

/**
 * The app's components for an AI agent, as two methods that are also its tools, with the same
 * names, input and output as `agentTools`: `snapshot` lists what's drawn with its state, and
 * `act` runs steps through each component's own actions or its keys. Every change reports the
 * source `"agent"` to the component's change callback, so the app can tell, and `allow` can
 * refuse a step before it runs. Components drawn with `agent: "hidden"` aren't listed, and the
 * values of ones with `agent: "secret"` read `"[redacted]"`.
 *
 * @example
 * const agent = createAgent(app)
 * agent.snapshot().components // [{ ref: "files", component: "listbox", state: { value: "" }, ... }]
 * agent.act({ steps: [{ ref: "files", action: "select", args: ["README.md"] }] })
 * @experimental
 */
function createAgent(app: AgentApp, options: { allow?: (action: AgentAction) => boolean } = {}) {
  function entries() {
    app.settle()
    return app.frame.agents
  }

  function focusedRef() {
    const focused = app.frame.focused
    const slash = focused.lastIndexOf("/")
    return slash < 0 ? "" : focused.slice(0, slash)
  }

  function snapshot(): AgentSnapshot {
    const list = entries()
    const focused = focusedRef()
    return {
      components: list.map((entry) => describe(entry, focused)),
      screen: app.screen(),
    }
  }

  function find(ref: string) {
    const list = entries()
    return (
      list.find((entry) => entry.ref === ref) ?? list.find((entry) => entry.label === ref) ?? null
    )
  }

  function focus(entry: AgentEntry) {
    const target = app.frame.focusables.find((item) => item.id.startsWith(`${entry.ref}/`))
    if (!target) {
      return `${entry.ref} takes no keys`
    }
    app.frame.focused = target.id
    app.frame.redraw()
    app.settle()
    return ""
  }

  function keys(step: AgentStep) {
    if (step.action === "press") {
      for (const shortcut of step.args) {
        app.press(shortcut)
      }
      return ""
    }
    if (step.action === "type") {
      app.type(step.args.join(""))
      return ""
    }
    return `"${step.action}" needs a ref`
  }

  function run(step: AgentStep) {
    if (!step.ref) {
      const allowed =
        options.allow?.({
          ref: "",
          component: "",
          label: "",
          action: step.action,
          args: step.args,
        }) ?? true
      return allowed ? keys(step) : "refused"
    }
    const entry = find(step.ref)
    if (!entry) {
      return `no component "${step.ref}"`
    }
    const action: AgentAction = {
      ref: entry.ref,
      component: entry.component,
      label: entry.label,
      action: step.action,
      args: step.args,
    }
    if (options.allow && !options.allow(action)) {
      return "refused"
    }
    if (BUILT_IN.includes(step.action)) {
      const focused = focus(entry)
      return focused || step.action === "focus" ? focused : keys(step)
    }
    const actions = entry.describe().actions
    const call = actions[step.action]
    if (!call) {
      return `${entry.component} has no action "${step.action}"; it has ${[...Object.keys(actions), ...BUILT_IN].join(", ")}`
    }
    const error = call(step.args)
    app.settle()
    return error
  }

  function act(input: { steps: readonly AgentStep[] }): AgentResult {
    const changes: AgentChange[] = []
    let error = ""
    for (const step of input.steps) {
      const result = runAsAgent(() => run(step))
      for (const change of result.changes) {
        const entry = find(change.ref)
        changes.push(entry?.secret ? { ref: change.ref, key: change.key, value: REDACTED } : change)
      }
      if (result.error) {
        error = `${step.ref || "keys"} ${step.action}: ${result.error}`
        break
      }
    }
    return { ok: error === "", error, changes, snapshot: snapshot() }
  }

  return { act, snapshot }
}

/**
 * `snapshot` and `act` as tools for a model: names, descriptions and input schemas. Run a call
 * with the agent's method of the same name.
 * @experimental
 */
const agentTools = [
  {
    name: "snapshot",
    description:
      "Lists the terminal app's components with their state, items and actions, and the screen as text.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "act",
    description:
      "Runs steps in order, each on a component by its ref or label: one of its actions, or focus, press (shortcuts like enter, down, ctrl+k) or type (text). A step with no ref presses or types into whatever has the keys. Stops at the first step that fails, and returns the changes and a new snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              ref: { type: "string" },
              action: { type: "string" },
              args: { type: "array", items: { type: "string" } },
            },
            required: ["ref", "action", "args"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
]

export {
  type AgentAction,
  type AgentApp,
  type AgentChange,
  type AgentComponent,
  type AgentResult,
  type AgentSnapshot,
  type AgentStep,
  agentTools,
  createAgent,
}
