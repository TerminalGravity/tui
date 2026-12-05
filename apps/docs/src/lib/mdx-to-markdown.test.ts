import { describe, expect, test } from "vitest"
import { mdxToCleanMarkdown } from "./mdx-to-markdown"

describe("the docs' components in Markdown", () => {
  test("a live example of a repository file links to it", () => {
    const markdown = mdxToCleanMarkdown(
      ["<LiveExample", '  name="logs"', "  rows={20}", '  caption="A million lines."', "/>"].join(
        "\n",
      ),
    )
    expect(markdown).toBe(
      "The HTML page runs [`examples/logs.ts`](https://github.com/vercel-labs/tui/blob/main/examples/logs.ts) here, in a terminal in the page.",
    )
  })

  test("a live example of a snippet leaves nothing", () => {
    expect(mdxToCleanMarkdown('Text\n\n<LiveExample name="counter" rows={4} />')).toBe("Text")
  })

  test("a gallery lists its examples in order", () => {
    const markdown = mdxToCleanMarkdown('<Gallery names={["fluid", "scenes"]} rows={30} />')
    expect(markdown).toContain("- [Fluid: `examples/fluid.ts`]")
    expect(markdown).toContain("- [Shader: `examples/shader.ts`]")
    expect(markdown.indexOf("Fluid")).toBeLessThan(markdown.indexOf("Shader"))
  })

  test("cards become links", () => {
    const markdown = mdxToCleanMarkdown(
      [
        "<Cards>",
        '  <Card href="/docs/installation" title="Install tui">',
        "    One package, no runtime",
        "    dependencies.",
        "  </Card>",
        "</Cards>",
      ].join("\n"),
    )
    expect(markdown).toBe(
      "- [Install tui](/docs/installation): One package, no runtime dependencies.",
    )
  })

  test("the measures become a table", () => {
    expect(mdxToCleanMarkdown("<Measures />")).toContain(
      "| Start to first frame | 1.7 ms | 94 ms |",
    )
  })

  test("components in code fences are left alone", () => {
    const source = "```mdx\n<Measures />\n```"
    expect(mdxToCleanMarkdown(source)).toBe(source)
  })
})
