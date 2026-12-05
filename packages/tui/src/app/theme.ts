import type { StyleInput } from "../cells/style.ts"

/**
 * The styles components, prompts and Markdown draw with, by what they mean. Each is a style, so
 * a role can be a color, bold, or both.
 * @experimental
 */
interface Theme {
  /** What asks or acts now: a prompt's mark, a spinner, a progress bar, a top heading. */
  primary: StyleInput
  /** What's done: an answered prompt, a finished spinner. */
  success: StyleInput
  /** What failed or is wrong: a canceled prompt, an answer that doesn't check out. */
  destructive: StyleInput
  /** What's secondary: placeholders, hints, scroll tracks, rules, list markers. */
  muted: StyleInput
  /** The item the keys are on, in a focused list. */
  highlight: StyleInput
  /** The item that's chosen. */
  selected: StyleInput
  /** Inline code and code blocks. */
  code: StyleInput
  /** Links. */
  link: StyleInput
  /** Headings. */
  heading: StyleInput
  /** A dialog's border. */
  border: StyleInput
  /** Text that matches a search. */
  match: StyleInput
}

/**
 * The theme an app draws with unless it's given one. Its colors are the terminal's own palette,
 * so they follow the terminal's light or dark theme. Spread it to change a role:
 * `{ ...defaultTheme, primary: { fg: "#ff5f00", bold: true } }`.
 * @experimental
 */
const defaultTheme: Theme = {
  primary: { fg: 6, bold: true },
  success: { fg: 2, bold: true },
  destructive: { fg: 1, bold: true },
  muted: { dim: true },
  highlight: { inverse: true },
  selected: { bold: true },
  code: { fg: 3 },
  link: { fg: 4, underline: true },
  heading: { bold: true },
  border: {},
  match: { fg: 0, bg: 3 },
}

/**
 * One style over another: each of `over`'s settings takes the place of `under`'s.
 * @experimental
 */
function mergeStyles(under: StyleInput, over: StyleInput) {
  return {
    fg: over.fg ?? under.fg,
    bg: over.bg ?? under.bg,
    bold: over.bold ?? under.bold,
    dim: over.dim ?? under.dim,
    italic: over.italic ?? under.italic,
    underline: over.underline ?? under.underline,
    inverse: over.inverse ?? under.inverse,
    strikethrough: over.strikethrough ?? under.strikethrough,
    link: over.link ?? under.link,
  }
}

export { defaultTheme, mergeStyles, type Theme }
