import { exampleFile, exampleUrl, pickExamples } from "./examples"
import { measures } from "./measures"

type CleanMarkdownState =
  | { kind: "prose" }
  | { kind: "fence"; marker: "`" | "~"; length: number }
  | { kind: "jsx"; depth: number }
  | { kind: "component"; lines: string[]; end: string }

// The docs' own components, which the Markdown says in words, by the tag that closes each.
const COMPONENTS: Record<string, string> = {
  "<LiveExample": "/>",
  "<Gallery": "/>",
  "<Measures": "/>",
  "<Cards>": "</Cards>",
}

function attribute(source: string, name: string) {
  return source.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null
}

function liveExample(source: string) {
  const name = attribute(source, "name") ?? ""
  const url = exampleUrl(name)
  // A snippet's code is already on the page, above it.
  if (!url) {
    return []
  }
  return [`The HTML page runs [\`${exampleFile(name)}\`](${url}) here, in a terminal in the page.`]
}

function gallery(source: string) {
  const names = source.match(/names=\{\[([^\]]*)\]\}/)?.[1]
  const picked = pickExamples(names?.match(/"([^"]+)"/g)?.map((name) => name.slice(1, -1)))
  return [
    "The HTML page runs these examples here, in a terminal in the page:",
    "",
    ...picked.map(
      (example) =>
        `- [${example.label}: \`${exampleFile(example.name)}\`](${exampleUrl(example.name)})`,
    ),
  ]
}

function measuresTable() {
  return [
    "| | Native, with scriptc | Node.js 24 |",
    "| --- | --- | --- |",
    ...measures.map(
      (measure) =>
        `| ${measure.name} | ${measure.native} ${measure.unit} | ${measure.node} ${measure.unit} |`,
    ),
  ]
}

function cards(source: string) {
  const out: string[] = []
  for (const match of source.matchAll(
    /<Card\s+href="([^"]*)"\s+title="([^"]*)"\s*>([\s\S]*?)<\/Card>/g,
  )) {
    const body = match[3].replace(/\s+/g, " ").trim()
    out.push(`- [${match[2]}](${match[1]})${body ? `: ${body}` : ""}`)
  }
  return out
}

function component(source: string) {
  const trimmed = source.trim()
  if (trimmed.startsWith("<LiveExample")) {
    return liveExample(trimmed)
  }
  if (trimmed.startsWith("<Gallery")) {
    return gallery(trimmed)
  }
  if (trimmed.startsWith("<Measures")) {
    return measuresTable()
  }
  return cards(trimmed)
}

function parseOpeningFence(line: string): { marker: "`" | "~"; length: number } | null {
  const match = line.replace(/\r$/, "").match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
  if (!match) {
    return null
  }
  const fence = match[1]
  const rest = match[2]
  const marker = fence[0] as "`" | "~"
  if (marker === "`" && rest.includes("`")) {
    return null
  }
  return { marker, length: fence.length }
}

function isClosingFence(line: string, marker: "`" | "~", length: number): boolean {
  const match = line.replace(/\r$/, "").match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
  if (!match) {
    return false
  }
  return match[1][0] === marker && match[1].length >= length
}

/**
 * Converts raw MDX content to clean Markdown suitable for indexing.
 *
 * Strips top-level export/import statements and standalone JSX divs with
 * className attributes outside fenced code blocks, passing everything else
 * through unchanged.
 */
export function mdxToCleanMarkdown(raw: string): string {
  const lines = raw.split("\n")
  const out: string[] = []
  let state: CleanMarkdownState = { kind: "prose" }

  for (const line of lines) {
    if (state.kind === "component") {
      state.lines.push(line)
      if (line.includes(state.end)) {
        out.push(...component(state.lines.join("\n")))
        state = { kind: "prose" }
      }
      continue
    }

    if (state.kind === "fence") {
      out.push(line)
      if (isClosingFence(line, state.marker, state.length)) {
        state = { kind: "prose" }
      }
      continue
    }

    if (state.kind === "jsx") {
      const opens = (line.match(/<div[\s>]/g) || []).length
      const closes = (line.match(/<\/div>/g) || []).length
      const nextDepth: number = state.depth + opens - closes
      state = nextDepth <= 0 ? { kind: "prose" } : { kind: "jsx", depth: nextDepth }
      continue
    }

    const opening = parseOpeningFence(line)
    if (opening) {
      out.push(line)
      state = { kind: "fence", marker: opening.marker, length: opening.length }
      continue
    }

    const trimmed = line.trim()

    const tag = Object.keys(COMPONENTS).find((name) => trimmed.startsWith(name))
    if (tag) {
      const end = COMPONENTS[tag]
      if (line.includes(end)) {
        out.push(...component(line))
      } else {
        state = { kind: "component", lines: [line], end }
      }
      continue
    }

    if (trimmed.startsWith("export ") || trimmed.startsWith("import ")) {
      continue
    }

    if (trimmed.startsWith("<div ") && trimmed.includes("className=")) {
      const opens = (line.match(/<div[\s>]/g) || []).length
      const closes = (line.match(/<\/div>/g) || []).length
      const depth = opens - closes
      if (depth > 0) {
        state = { kind: "jsx", depth }
      }
      continue
    }

    out.push(line)
  }

  let result = out.join("\n")
  result = result.replace(/^\n+/, "\n").trim()
  return result
}
