import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createMarkdown,
  createStyles,
  createTestApp,
  defaultTheme,
  Listbox,
  mergeStyles,
  type Theme,
} from "../src/index.ts"
import { confirmPrompt } from "../src/prompt/prompt.ts"

const theme: Theme = {
  ...defaultTheme,
  primary: { fg: "#ff5f00", bold: true },
  highlight: { bg: 8 },
  code: { fg: "#00ff00" },
}

test("components and prompts draw with the app's theme", () => {
  const items = [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ]
  const app = createTestApp({
    columns: 10,
    rows: 2,
    theme,
    view: (frame) =>
      Listbox.Root(frame, { id: "list", items, value: "b" }, (root) =>
        Listbox.Content(root, frame.rect),
      ),
  })
  const { cells, styles } = app.frame
  // The highlighted item takes the theme's highlight; the chosen one, its selected style.
  assert.equal(cells.styles[1], styles.style({ bg: 8 }))
  assert.equal(cells.styles[10 + 1], styles.style({ bold: true }))
  app.press("down")
  assert.equal(cells.styles[10 + 1], styles.style({ bold: true, bg: 8 }))

  const prompt = createTestApp({ ...confirmPrompt({ message: "Go?", theme }, () => {}) })
  assert.equal(prompt.frame.cells.styles[0], prompt.frame.styles.style(theme.primary))
})

test("Markdown draws with the theme it's given", () => {
  const styles = createStyles()
  const line = createMarkdown(styles, theme).lines("Run `it`", 20)[0]
  assert.equal(line?.find((span) => span.text === "it")?.style, styles.style({ fg: "#00ff00" }))
})

test("a merged style takes each setting from the style over it", () => {
  assert.deepEqual(mergeStyles({ fg: 1, bold: true }, { fg: 2, italic: true }), {
    fg: 2,
    bg: undefined,
    bold: true,
    dim: undefined,
    italic: true,
    underline: undefined,
    inverse: undefined,
    strikethrough: undefined,
    link: undefined,
  })
})

test("a style is the same id however it's asked for, and a malformed color is the default", () => {
  const styles = createStyles()
  const blue = styles.style({ fg: "#3291ff", bold: true })
  assert.equal(styles.style({ fg: "#3291FF", bold: true }), blue)
  assert.notEqual(styles.style({ fg: "#3291ff" }), blue)
  assert.equal(styles.style({ fg: "#12xx56" }), 0)
  assert.equal(styles.style({ fg: "#fff" }), 0)
  assert.equal(styles.style({}), 0)
  const length = styles.foregrounds.length
  for (let index = 0; index < 100; index++) {
    styles.style({ fg: "#3291ff", bold: true })
  }
  assert.equal(styles.foregrounds.length, length)
})
