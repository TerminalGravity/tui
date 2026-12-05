import type { Rect } from "../cells/cells.ts"
import type { StyleInput } from "../cells/style.ts"
import type { Frame } from "../app/frame.ts"
import type { Key } from "../terminal/keys.ts"

/**
 * How a change was caused: a key, a paste, the program, or an agent through `tui/agent`.
 * @experimental
 */
type ChangeSource = "keyboard" | "mouse" | "paste" | "programmatic" | "agent"

/** A value an agent reads. @experimental */
type AgentValue = string | number | boolean | readonly string[]

/**
 * A change an agent's step made, as the component's change callback heard it.
 * @experimental
 */
interface AgentChange {
  /** The component's ref: its id. */
  ref: string
  /** Which of its values: `value`, `open`, `highlighted`... */
  key: string
  value: AgentValue
}

/**
 * What a component tells an agent: its state, its items, and the actions it takes. An action
 * returns "" when it ran, or why it didn't.
 * @experimental
 */
interface AgentDescription {
  state: Record<string, AgentValue>
  items: readonly { value: string; label: string }[]
  actions: Record<string, (args: readonly string[]) => string>
}

/** @internal A component drawn this frame, for `tui/agent`. */
interface AgentEntry {
  ref: string
  component: string
  label: string
  secret: boolean
  describe: () => AgentDescription
}

// The changes the agent's current step makes, while it runs one.
let agentChanges: AgentChange[] | null = null

/** @internal Runs `step` as the agent: its changes report the source `"agent"` and are listed. */
function runAsAgent(step: () => string) {
  const changes: AgentChange[] = []
  agentChanges = changes
  try {
    return { error: step(), changes }
  } finally {
    agentChanges = null
  }
}

/**
 * What every change callback hears after the new value: why, how, and a way to stop it.
 * @experimental
 */
interface ChangeDetails {
  /** Why it changed: `list-navigation`, `item-press`, `escape-key`, `typing`, `paste`... */
  reason: string
  /** How the user caused it. */
  source: ChangeSource
  /** The key behind it, or null. */
  key: Key | null
  /** Stops the change. A controlled value never changes without its owner anyway. */
  cancel: () => void
  /** Whether `cancel()` was called. */
  readonly canceled: boolean
}

function createChangeDetails(reason: string, key: Key | null): ChangeDetails {
  const source: ChangeSource =
    agentChanges !== null
      ? "agent"
      : key === null
        ? "programmatic"
        : key.name === "paste"
          ? "paste"
          : key.name === "mouse"
            ? "mouse"
            : "keyboard"
  const details = {
    reason,
    source,
    key,
    canceled: false,
    cancel: () => {
      details.canceled = true
    },
  }
  return details
}

/**
 * What a component's state and behaviors are given: its id, its props for this frame, and the
 * items drawn in its last frame.
 * @experimental
 */
interface PrimitiveContext<Props> {
  /** Its `id` prop, or its name. */
  id: string
  /** The props it was drawn with last. */
  props: () => Props
  /** The values of the items drawn in its last frame, in order. */
  items: () => readonly string[]
  /** An item's label, for typeahead; its value when it has none. */
  labelOf: (value: string) => string
  /** Runs the `press` of the item drawn with `value`. False when there's none. */
  press: (value: string, key: Key | null) => boolean
  /** Draws again. */
  redraw: () => void
}

/**
 * One piece of public state: the prop's value when the prop is given, and what's stored when it
 * isn't. `set` calls the change callback first, and stores the value unless the prop controls it
 * or the callback cancels.
 * @experimental
 */
interface Controllable<T> {
  get: () => T
  /** True when it changed. */
  set: (value: T, reason: string, key: Key | null) => boolean
}

/**
 * The `value`, `defaultValue` and `onValueChange` contract, for one value of a component.
 * @experimental
 */
function controllable<Props, T extends AgentValue>(
  context: PrimitiveContext<Props>,
  name: string,
  read: (props: Props) => T | undefined,
  initial: T,
  notify: (props: Props, value: T, details: ChangeDetails) => void,
): Controllable<T> {
  let stored = initial
  function get() {
    const given = read(context.props())
    return given === undefined ? stored : given
  }
  function set(value: T, reason: string, key: Key | null) {
    const details = createChangeDetails(reason, key)
    notify(context.props(), value, details)
    if (details.canceled) {
      return false
    }
    if (read(context.props()) === undefined) {
      stored = value
    }
    agentChanges?.push({ ref: context.id, key: name, value })
    context.redraw()
    return true
  }
  return { get, set }
}

/**
 * A component as it's drawn, or one of its parts: where, in what style, and what it knows.
 * @experimental
 */
interface Part<State, Api, Props> {
  frame: Frame
  rect: Rect
  state: State
  api: Api
  props: Props
  /** The style its part gives it now, as an id for `text`. */
  style: number
  /** Whether it has the focus. */
  focused: boolean
  /** Whether a part of the same component has it: an item of the list that has the focus. */
  focusWithin: boolean
  /** An item's value, or "". */
  value: string
  /** An item's label, or its value. */
  label: string
  /** @internal */
  core: Core<Props>
  /** @internal */
  trapped: boolean
}

/** @experimental */
interface PartOptions<State, Api, Props> {
  /** Takes keys while focused; Tab moves the focus between such parts. */
  focusable?: boolean
  /** Its keys: while it's focused, or while it's an open dialog. True when it handled one. */
  keys?: (key: Key, part: Part<State, Api, Props>) => boolean
  /** Its style. */
  style?: (part: Part<State, Api, Props>) => StyleInput
  /** Whether it's drawn. */
  present?: (part: Part<State, Api, Props>) => boolean
  /** An item's action: Enter on it, or a click in an app with `mouse`. */
  press?: (part: Part<State, Api, Props>, key: Key | null) => void
  /**
   * Its own mouse handling, in an app with `mouse`: a `mouse` key over it, after a click has given
   * it the focus. True when it took it.
   */
  mouse?: (key: Key, part: Part<State, Api, Props>) => boolean
  /** While it's drawn, only parts inside it take keys: a dialog. */
  trap?: boolean
  /** What it draws around its body, first: a border. Returns the rect left inside it. */
  decorate?: (part: Part<State, Api, Props>) => Rect
  /** What it draws when it's given no body. */
  draw?: (part: Part<State, Api, Props>) => void
}

/** @internal What a component keeps between frames, besides its state. */
interface Core<Props> {
  id: string
  props: Props
  frame: Frame
  generation: number
  drawn: string[]
  last: string[]
  labels: Map<string, string>
  presses: Map<string, (key: Key | null) => void>
}

/** @experimental */
interface RootProps {
  /** Tells two of the same component apart, and keeps each one's state. Agents call it by it. */
  id?: string
  /** What it's called, for agents: `"Search"`, `"Files"`. */
  label?: string
  /** What agents see of it: `"secret"` reads its values as `"[redacted]"`, `"hidden"` leaves it out. */
  agent?: "secret" | "hidden"
}

/** @experimental */
interface PartProps {
  /** An item's value. */
  value: string
  /** An item's label, for typeahead; its value when empty. */
  label: string
}

const NO_ITEM: PartProps = { value: "", label: "" }

/**
 * A part, as a function to draw it with: inside its component, in a rect, with a body that draws
 * inside it instead of its own drawing, and as an item when given `item`.
 * @experimental
 */
type PartFunction<State, Api, Props> = (
  parent: Part<State, Api, Props>,
  rect: Rect,
  body?: ((part: Part<State, Api, Props>) => void) | null,
  item?: PartProps,
) => void

/**
 * Draws a component and keeps its state while it's drawn every frame. A component left out of
 * one frame starts over the next time it's drawn.
 * @experimental
 */
type RootFunction<State, Api, Props> = (
  frame: Frame,
  props: Props,
  body: (root: Part<State, Api, Props>) => void,
) => void

interface Instance<State, Api, Props> {
  core: Core<Props>
  state: State
  api: Api
}

/**
 * Puts one component's state, behaviors and slots together, with no styles of its own. It
 * returns the component: `Root` and the parts the `slots` name, each a function to draw it with.
 * @experimental
 */
function definePrimitive<State, Api, Props extends RootProps, Parts>(definition: {
  name: string
  state: (context: PrimitiveContext<Props>) => State
  api: (context: PrimitiveContext<Props>, state: State) => Api
  /** Keys for the whole component, after its focused part's. */
  keys?: (key: Key, part: Part<State, Api, Props>) => boolean
  /** What it tells an agent, read from it as it was last drawn. */
  agent?: (root: Part<State, Api, Props>) => AgentDescription
  slots: (
    slot: (
      name: string,
      options: PartOptions<State, Api, Props>,
    ) => PartFunction<State, Api, Props>,
    Root: RootFunction<State, Api, Props>,
  ) => Parts
}) {
  const instances = new Map<string, Instance<State, Api, Props>>()

  function create(id: string, frame: Frame, props: Props) {
    const core: Core<Props> = {
      id,
      props,
      frame,
      generation: frame.generation,
      drawn: [],
      last: [],
      labels: new Map(),
      presses: new Map(),
    }
    const context: PrimitiveContext<Props> = {
      id,
      props: () => core.props,
      items: () => core.last,
      labelOf: (value) => core.labels.get(value) ?? value,
      press: (value, key) => {
        const press = core.presses.get(value)
        if (!press) {
          return false
        }
        press(key)
        return true
      },
      redraw: () => core.frame.redraw(),
    }
    const state = definition.state(context)
    const api = definition.api(context, state)
    const instance: Instance<State, Api, Props> = { core, state, api }
    return instance
  }

  function Root(frame: Frame, props: Props, body: (root: Part<State, Api, Props>) => void) {
    const base = props.id ?? definition.name
    let id = base
    for (let count = 2; frame.seen.has(id); count++) {
      id = `${base}#${count}`
    }
    frame.seen.add(id)
    const key = `${frame.serial}/${id}`
    let instance = instances.get(key)
    // Not drawn in the last frame: it starts over.
    if (!instance || instance.core.generation < frame.generation - 1) {
      instance = create(id, frame, props)
      instances.set(key, instance)
    }
    const { core } = instance
    core.props = props
    core.frame = frame
    core.generation = frame.generation
    core.last = core.drawn
    core.drawn = []
    core.presses.clear()
    const root: Part<State, Api, Props> = {
      frame,
      rect: frame.rect,
      state: instance.state,
      api: instance.api,
      props,
      style: 0,
      focused: false,
      focusWithin: frame.focused.startsWith(`${id}/`),
      value: "",
      label: "",
      core,
      trapped: frame.trapDepth > 0,
    }
    const agent = definition.agent
    if (agent && props.agent !== "hidden") {
      frame.agents.push({
        ref: id,
        component: definition.name,
        label: props.label ?? "",
        secret: props.agent === "secret",
        describe: () => agent(root),
      })
    }
    body(root)
  }

  function part(name: string, options: PartOptions<State, Api, Props>) {
    const draw: PartFunction<State, Api, Props> = (parent, rect, body = null, item = NO_ITEM) => {
      const { frame, core } = parent
      const focusId = `${core.id}/${name}`
      const trapped = parent.trapped || options.trap === true
      const current: Part<State, Api, Props> = {
        frame,
        rect,
        state: parent.state,
        api: parent.api,
        props: parent.props,
        style: 0,
        focused: options.focusable === true && frame.focused === focusId,
        focusWithin: parent.focusWithin,
        value: item.value,
        label: item.label || item.value,
        core,
        trapped,
      }
      if (options.present && !options.present(current)) {
        return
      }
      if (options.style) {
        current.style = frame.styles.style(options.style(current))
      }
      if (item.value) {
        core.drawn.push(item.value)
        core.labels.set(item.value, current.label)
        const press = options.press
        if (press) {
          core.presses.set(item.value, (key) => press(current, key))
        }
      }
      const own = options.keys
      const root = definition.keys
      const keys = (key: Key) =>
        (own ? own(key, current) : false) || (root ? root(key, current) : false)
      if (options.focusable) {
        frame.focusables.push({ id: focusId, trapped, keys })
      }
      if (options.trap) {
        frame.trapDepth++
        frame.traps.push(keys)
      }
      const owner = frame.owner
      if (frame.mouse) {
        const press = item.value ? options.press : undefined
        const mouse = options.mouse
        const region = options.focusable ? focusId : owner
        if (region || press || mouse) {
          frame.regions.push({
            rect,
            owner: region,
            trapped,
            press: press ? (key) => press(current, key) : null,
            mouse: mouse ? (key) => mouse(key, current) : null,
          })
        }
      }
      if (options.focusable) {
        frame.owner = focusId
      }
      if (options.decorate) {
        current.rect = options.decorate(current)
      }
      if (body) {
        body(current)
      } else if (options.draw) {
        options.draw(current)
      }
      frame.owner = owner
      if (options.trap) {
        frame.trapDepth--
      }
    }
    return draw
  }

  return definition.slots(part, Root)
}

export {
  type AgentChange,
  type AgentDescription,
  type AgentEntry,
  type AgentValue,
  runAsAgent,
  type ChangeDetails,
  type ChangeSource,
  type Controllable,
  controllable,
  definePrimitive,
  type Part,
  type PartFunction,
  type PartOptions,
  type PartProps,
  type PrimitiveContext,
  type RootFunction,
  type RootProps,
}
