import type { Rect } from "../../../packages/tui/src/index.ts"

// What the person is looking at and pointing to: the view, which panel has the focus, what is
// selected in each, and a question waiting for an answer. The view draws from it, keys.ts
// changes it, and each panel records where it was drawn so a click can find it.

const NO_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 }

/** The time spans the replies timeline zooms through, in minutes. */
const SPANS = [2, 5, 10, 30, 60, 180]

const ui = {
  /** The page: "work", "who", "machine" or "aura". */
  view: "work",
  /** The focused panel, on its page: "models" or "timeline" on work, "who" on who. */
  focus: "models",
  help: false,
  who: {
    /** The selected row, counted over every row the panel lists, scrolled or not. */
    index: 0,
    /** Whether the selected row's details are open. */
    open: false,
    /** The first row drawn, so the selected one stays in sight. */
    scroll: 0,
    /** How many rows the panel listed last frame, for moving the selection. */
    count: 0,
    /** Groups shown unfolded, by app name. */
    unfolded: new Set<string>(),
  },
  timeline: {
    /** Index into SPANS. */
    span: 2,
    /**
     * The selected reply or compaction, counted back from the newest row of the replies table;
     * -1 for none. The table, the lanes and the chart share it.
     */
    cursor: -1,
    /** When the selected one happened, so it stays selected as new replies come in. */
    at: 0,
    /** Whether the selected one's details are open. */
    open: false,
    /** The replies table's first row drawn, so the selected one stays in sight. */
    scroll: 0,
  },
  /** A question asked before doing something: Enter or y does it, Esc or n doesn't. */
  confirm: null as null | { title: string; lines: string[]; act: string; run: () => void },
  /** What the last action did, shown in the footer for a while. */
  notice: "",
  noticeAt: 0,
  /** Where each panel was drawn this frame, for the mouse. */
  rects: { who: NO_RECT, models: NO_RECT, timeline: NO_RECT, replies: NO_RECT },
}

/** The timeline's span in milliseconds. */
function spanMs() {
  return (SPANS[ui.timeline.span] ?? 10) * 60 * 1000
}

function inside(rect: Rect, x: number, y: number) {
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows
}

export { inside, NO_RECT, SPANS, spanMs, ui }
