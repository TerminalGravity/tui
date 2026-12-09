import type { Frame, Key, Rect } from "../../../packages/tui/src/index.ts"

// A page of its own, opened by its number key. The view draws it into the body under the header
// (and the Now band and vitals strip when it asks for them); while it's open it gets the keys
// the dashboard doesn't take for itself, and the mouse, and says which of its keys the footer
// and the help should show. pages.ts lists them.

/** A page: how it's opened, what it shows around itself, and how it draws and listens. */
interface Page {
  /** Its number key, "4" to "8". */
  key: string
  /** Its name in the footer and in `ui.view`, one short lowercase word. */
  name: string
  /** Whether the Now band, the story of the work being done, heads it. */
  now: boolean
  /** Whether the machine's vitals strip runs along its bottom. */
  vitals: boolean
  draw: (frame: Frame, body: Rect) => void
  /** A key while the page is open; true when it used it. */
  keys: (key: Key) => boolean
  /** The mouse while the page is open: a press, a release, a move or a scroll at a cell. */
  point: (x: number, y: number, action: string) => boolean
  /** The page's keys for the right of the footer, like ["↑↓", "select"]. */
  footer: () => [string, string][]
  /** The page's keys for the help, like ["↑↓", "pick a session"]. */
  help: [string, string][]
  /** Whether it's taking typed text, like a filter: then every key is its, even q and 1 to 9. */
  typing?: () => boolean
}

/** Every page beyond work, who, machine and aura, in the order of their keys. */
const pages: Page[] = []

function pageOf(name: string) {
  return pages.find((page) => page.name === name)
}

export { type Page, pageOf, pages }
