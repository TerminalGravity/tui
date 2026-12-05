import { type Cells, fill, type Rect, write } from "../cells/cells.ts"
import type { StyleInput, Styles } from "../cells/style.ts"
import type { AgentEntry } from "../primitive/primitive.ts"
import type { Key } from "../terminal/keys.ts"
import { defaultTheme, type Theme } from "./theme.ts"

/** A part that takes keys while it has the focus, registered as a frame is drawn. */
interface Focusable {
  id: string
  /** Handles a key; true when it did. */
  keys: (key: Key) => boolean
  /** Inside a dialog: while one is open, only its parts take keys. */
  trapped: boolean
}

/** @internal Where a part was drawn, for the mouse: the last one drawn at a cell is on top. */
interface Region {
  rect: Rect
  /** The part that takes the focus when it's clicked: this one, or the part it's drawn in. */
  owner: string
  trapped: boolean
  /** An item's action, as Enter on it. */
  press: ((key: Key) => void) | null
  /** The part's own mouse handling; true when it took the event. */
  mouse: ((key: Key) => boolean) | null
}

/**
 * What a view draws into: the screen, its styles, and where the terminal's cursor goes.
 * @experimental
 */
interface Frame {
  cells: Cells
  styles: Styles
  /** What components draw with: the app's `theme`. */
  theme: Theme
  /** The whole screen. */
  rect: Rect
  /** Where the cursor shows, or null to hide it. A text input sets it while focused. */
  cursor: { x: number; y: number } | null
  /** Milliseconds from the app's start to this frame: what an animation is drawn at. */
  time: number
  /** Milliseconds since the frame before, 0 for the first: how far a game moves things. */
  delta: number
  /**
   * The frames the terminal got in the last second, measured: what an app at `fps` really shows.
   * Always 0 in a test app.
   */
  fps: number
  /**
   * Whether a key is down now, by its `base`: `"w"`, `"space"`, `"up"`, `"shift"`. Only an app
   * with `heldKeys` knows; see it for how sure this is.
   */
  held: (key: string) => boolean
  /**
   * Puts text on the system clipboard, through the terminal: it works over SSH too. Some terminals
   * ask first, or need it turned on.
   */
  copy: (text: string) => void
  /**
   * Asks for another frame, a sixtieth of a second from now, for something in motion. An app
   * without `fps` draws only when something changes: while a view calls this each frame, it keeps
   * drawing, and it stops once none does. `createSpring` and `createTransition` call it for you.
   */
  animate: () => void
  /** @internal Whether this frame asked for another. */
  animating: boolean
  /** The cell the mouse was last at, in an app with `mouse`; -1 for both until it moves. */
  pointer: { x: number; y: number }
  /** @internal Whether images are drawn with the kitty graphics protocol. */
  graphics: boolean
  /** @internal What images send the terminal before the frame: their data and placements. */
  graphicsOut: string[]
  /** @internal Whether parts keep their regions, for the mouse. */
  mouse: boolean
  /** @internal The parts drawn this frame, for the mouse. */
  regions: Region[]
  /** @internal The focusable part being drawn, which an item inside it gives the focus to. */
  owner: string
  /** @internal */
  focusables: Focusable[]
  /** @internal */
  focused: string
  /** @internal Tells frames apart, for the components drawn in each. */
  serial: number
  /** @internal Counts the frames drawn. */
  generation: number
  /** @internal The components drawn this frame, by id. */
  seen: Set<string>
  /** @internal */
  trapDepth: number
  /** @internal The components drawn this frame that agents can see. */
  agents: AgentEntry[]
  /** @internal The keys of each open dialog, outermost first. */
  traps: ((key: Key) => boolean)[]
  /** @internal */
  redraw: () => void
}

let serials = 0

function createFrame(
  cells: Cells,
  styles: Styles,
  redraw: () => void,
  theme: Theme = defaultTheme,
): Frame {
  return {
    cells,
    styles,
    theme,
    rect: { x: 0, y: 0, columns: cells.columns, rows: cells.rows },
    cursor: null,
    time: 0,
    delta: 0,
    fps: 0,
    held: () => false,
    copy: () => {},
    animate: () => {},
    animating: false,
    pointer: { x: -1, y: -1 },
    graphics: false,
    graphicsOut: [],
    mouse: false,
    regions: [],
    owner: "",
    focusables: [],
    focused: "",
    serial: serials++,
    generation: 0,
    seen: new Set(),
    trapDepth: 0,
    traps: [],
    agents: [],
    redraw,
  }
}

/**
 * Writes one line of text at a point of the frame, clipped to `rect`'s right edge when given.
 * @experimental
 */
function text(
  frame: Frame,
  x: number,
  y: number,
  value: string,
  style: number | StyleInput = 0,
  clip: Rect = frame.rect,
) {
  if (y < clip.y || y >= clip.y + clip.rows) {
    return x
  }
  const id = typeof style === "number" ? style : frame.styles.style(style)
  return write(frame.cells, Math.max(x, clip.x), y, value, id, clip.x + clip.columns)
}

/**
 * Fills a rect of the frame with spaces in `style`: a background.
 * @experimental
 */
function paint(frame: Frame, rect: Rect, style: number | StyleInput = 0) {
  fill(frame.cells, rect, typeof style === "number" ? style : frame.styles.style(style))
}

/**
 * Splits a rect into rows or columns. A positive size is that many cells, a negative one a share
 * of what's left: `[3, -1, -2]` is three cells, then a third and two thirds of the rest.
 * @experimental
 */
function split(rect: Rect, direction: "rows" | "columns", sizes: readonly number[], gap = 0) {
  const total = direction === "rows" ? rect.rows : rect.columns
  let fixed = gap * Math.max(0, sizes.length - 1)
  let shares = 0
  for (const size of sizes) {
    if (size >= 0) {
      fixed += size
    } else {
      shares -= size
    }
  }
  const left = Math.max(0, total - fixed)
  const out: Rect[] = []
  let at = 0
  let given = 0
  sizes.forEach((size, index) => {
    let length = size >= 0 ? size : Math.floor((left * -size) / Math.max(1, shares))
    if (size < 0) {
      given += length
      // The last share takes what rounding left over.
      if (sizes.slice(index + 1).every((later) => later >= 0)) {
        length += left - given
      }
    }
    length = Math.max(0, Math.min(length, total - at))
    out.push(
      direction === "rows"
        ? { x: rect.x, y: rect.y + at, columns: rect.columns, rows: length }
        : { x: rect.x + at, y: rect.y, columns: length, rows: rect.rows },
    )
    at += length + gap
  })
  return out
}

/**
 * The rect inside another, by `padding` cells on every side, or `[vertical, horizontal]`.
 * @experimental
 */
function inset(rect: Rect, padding: number | readonly [number, number]) {
  const vertical = typeof padding === "number" ? padding : padding[0]
  const horizontal = typeof padding === "number" ? padding : padding[1]
  return {
    x: rect.x + horizontal,
    y: rect.y + vertical,
    columns: Math.max(0, rect.columns - horizontal * 2),
    rows: Math.max(0, rect.rows - vertical * 2),
  }
}

/**
 * A rect of `columns` by `rows` centered in another: where a dialog goes.
 * @experimental
 */
function center(rect: Rect, columns: number, rows: number) {
  const width = Math.min(columns, rect.columns)
  const height = Math.min(rows, rect.rows)
  return {
    x: rect.x + Math.floor((rect.columns - width) / 2),
    y: rect.y + Math.floor((rect.rows - height) / 2),
    columns: width,
    rows: height,
  }
}

export { center, createFrame, type Focusable, type Frame, inset, paint, type Region, split, text }
