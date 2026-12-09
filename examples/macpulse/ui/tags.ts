import type { Color } from "../../../packages/tui/src/index.ts"
import type { AgentWork } from "../sources/tracing/turns.ts"

// Each agent session's colour, so its row in the band, its lane in the trace and its replies in
// the table read as one. A session keeps its colour for as long as macpulse runs; the colours stay
// clear of green, amber, red and violet, which say live, waiting, failing and context.
const PALETTE: Color[] = ["#52a8ff", "#ff9e7a", "#5fd7ff", "#c3e88d", "#d7afff", "#ff87d7"]

const given = new Map<string, Color>()

/** A session's colour, by its session file: the next of the palette the first time it's seen. */
function tagColor(work: AgentWork) {
  let color = given.get(work.path)
  if (!color) {
    color = PALETTE[given.size % PALETTE.length] ?? "#52a8ff"
    given.set(work.path, color)
  }
  return color
}

/** A session's short label: its tag, else its name. */
function tagOf(work: AgentWork) {
  return work.tag || work.name
}

export { tagColor, tagOf }
