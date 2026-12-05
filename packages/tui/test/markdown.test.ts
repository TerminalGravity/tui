import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createMarkdown,
  createStyles,
  createTestApp,
  drawLines,
  type Line,
  ScrollArea,
} from "../src/index.ts"

const styles = createStyles()
const markdown = createMarkdown(styles)
const rows = (lines: Line[]) => lines.map((line) => line.map((span) => span.text).join(""))
const render = (source: string, columns = 40) => rows(markdown.lines(source, columns))
const styleOf = (lines: Line[], text: string) =>
  lines.flat().find((span) => span.text === text)?.style ?? -1

test("paragraphs wrap and join their lines; blocks are a row apart", () => {
  assert.deepEqual(render("One two three four five six\nseven.\n\nNext  \nline", 12), [
    "One two",
    "three four",
    "five six",
    "seven.",
    "",
    "Next",
    "line",
  ])
  assert.deepEqual(render("# Title\nText\n\n---"), ["Title", "", "Text", "", "─".repeat(40)])
})

test("inline code, strong, emphasis, strikethrough, links, and escapes", () => {
  const lines = markdown.lines(
    "Run `pnpm test` **now**, _please_, ~~not~~ [docs](https://example.com) \\*a\\* snake_case_name",
    80,
  )
  assert.deepEqual(rows(lines), [
    "Run pnpm test now, please, not docs (https://example.com) *a* snake_case_name",
  ])
  assert.equal(styleOf(lines, "pnpm test"), styles.style({ fg: 3 }))
  assert.equal(styleOf(lines, "now"), styles.style({ bold: true }))
  assert.equal(styleOf(lines, "please"), styles.style({ italic: true }))
  assert.equal(styleOf(lines, "not"), styles.style({ strikethrough: true }))
  // A link's text links to it, where the terminal can.
  assert.equal(
    styleOf(lines, "docs"),
    styles.style({ underline: true, fg: 4, link: "https://example.com" }),
  )
  assert.equal(styles.links[styleOf(lines, "docs")], "https://example.com")
  assert.equal(styleOf(lines, " (https://example.com)"), styles.style({ dim: true }))
  assert.deepEqual(render("a * b and `open"), ["a * b and `open"])
})

test("lists nest and hang their lines; tasks show their state; quotes have a bar", () => {
  assert.deepEqual(
    render(
      "- one that wraps here\n  - inner\n- two\n\n1. first\n2. [x] done\n\n> quoted\n> text",
      14,
    ),
    [
      "• one that",
      "  wraps here",
      "  ◦ inner",
      "• two",
      "",
      "1. first",
      "☑ done",
      "",
      "│ quoted text",
    ],
  )
})

test("code blocks keep their spaces and break anywhere; tables fit their width", () => {
  assert.deepEqual(render("```ts\nif (a) {\n    b()\n}\n```", 12), [
    "  if (a) {",
    "      b()",
    "  }",
  ])
  assert.deepEqual(render("| A | B |\n|---|:-:|\n| x | a long cell |", 14), [
    "A │ B",
    "──┼───────────",
    "x │ a long",
    "  │ cell",
  ])
})

test("deeply nested quotes and lists lay their words out instead of overflowing", () => {
  for (const marker of ["> ", "- "]) {
    const lines = markdown.lines(marker.repeat(5000) + "hello", 80)
    assert.ok(rows(lines).join(" ").includes("hello"), JSON.stringify(marker))
  }
})

test("a source is laid out once for each width", () => {
  const source = "Some **text**"
  assert.equal(markdown.lines(source, 30), markdown.lines(source, 30))
  assert.notEqual(markdown.lines(source, 30), markdown.lines(source, 31))
})

test("a following scroll area keeps the end in view until it's scrolled up", () => {
  const state = { lines: ["1", "2", "3"] }
  const app = createTestApp({
    columns: 10,
    rows: 2,
    view: (frame) =>
      ScrollArea.Root(frame, { id: "log", total: state.lines.length, stickToEnd: true }, (root) =>
        ScrollArea.Viewport(root, frame.rect, (viewport) =>
          drawLines(
            frame,
            viewport.rect,
            state.lines.map((line) => [{ text: line, style: 0 }]),
            viewport.api.offset(),
          ),
        ),
      ),
  })
  assert.deepEqual(
    app.screen().map((line) => line[0]),
    ["2", "3"],
  )
  state.lines.push("4")
  app.frame.redraw()
  assert.deepEqual(
    app.screen().map((line) => line[0]),
    ["3", "4"],
    "it follows",
  )
  app.press("up")
  state.lines.push("5")
  app.frame.redraw()
  assert.deepEqual(
    app.screen().map((line) => line[0]),
    ["2", "3"],
    "scrolled up, it stays",
  )
  app.press("end")
  state.lines.push("6")
  app.frame.redraw()
  assert.deepEqual(
    app.screen().map((line) => line[0]),
    ["5", "6"],
    "back at the end, it follows",
  )
})
