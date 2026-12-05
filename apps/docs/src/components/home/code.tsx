import { geistShikiTheme } from "@vercel/geistdocs/shiki-theme"
import { getHighlighter, highlight } from "fumadocs-core/highlight"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

/** A file's text as a reader would write it: the examples import tui by its package name. */
export async function readSource(path: string) {
  const fullPath = join(/* turbopackIgnore: true */ process.cwd(), path)
  const code = await readFile(/* turbopackIgnore: true */ fullPath, "utf-8")
  return code.trimEnd().replace(/"\.\.\/packages\/tui\/src\/index\.ts"/g, '"tui"')
}

/** A type-checked file from the repository, highlighted to HTML like the docs' code blocks. */
export async function highlightSourceHtml(path: string) {
  const code = await readSource(path)
  const highlighter = await getHighlighter("js", {
    langs: ["ts"],
    themes: [geistShikiTheme as never],
  })
  return highlighter.codeToHtml(code, {
    lang: "ts",
    theme: geistShikiTheme as never,
    transformers: [
      {
        pre(node) {
          delete node.properties.style
          node.properties.class = "font-mono text-[13px] leading-6"
        },
      },
    ],
  })
}

/** A type-checked file from the repository, highlighted like the docs' code blocks. */
export async function Code({ path, className }: { path: string; className?: string }) {
  const rendered = await highlight(await readSource(path), {
    lang: "ts",
    theme: geistShikiTheme as never,
    components: {
      pre: (props) => (
        <pre {...props} style={undefined} className="font-mono text-[13px] leading-6" />
      ),
    },
  })
  return <div className={className}>{rendered}</div>
}
