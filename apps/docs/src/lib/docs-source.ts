import { readFile } from "fs/promises"
import { join } from "path"
import { allDocsPages } from "./docs-navigation"
import { mdxToCleanMarkdown } from "./mdx-to-markdown"
import { canonicalUrlFor, siteDescription } from "./site"

export type DocsSource = {
  title: string
  href: string
  markdownHref: string
  canonicalUrl: string
  description: string
  markdown: string
}

const sourcePromises = new Map<string, Promise<DocsSource>>()
const pagesByHref = new Map(allDocsPages.map((page) => [page.href, page]))

export function isSafePathSegments(segments: readonly string[]): boolean {
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes("/") &&
      !segment.includes("\\"),
  )
}

export function normalizeDocsHref(pathname: string): string {
  // The site's root has no Markdown of its own: it reads as the docs' introduction.
  if (!pathname || pathname === "/" || pathname === "/index") {
    return "/docs"
  }
  return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
}

function sourcePath(href: string): string {
  const docsRoot = join(process.cwd(), "content", "docs")
  const slug = href.slice("/docs".length + 1)
  return join(docsRoot, `${slug || "index"}.mdx`)
}

export async function loadDocsSource(href: string): Promise<DocsSource | null> {
  const normalized = normalizeDocsHref(href)
  const page = pagesByHref.get(normalized)
  if (!page) {
    return null
  }

  let pending = sourcePromises.get(normalized)
  if (!pending) {
    pending = readFile(sourcePath(normalized), "utf-8").then((raw) => ({
      title: page.name,
      href: normalized,
      markdownHref: `${normalized}.md`,
      canonicalUrl: canonicalUrlFor(normalized),
      description: siteDescription,
      markdown: mdxToCleanMarkdown(
        `# ${page.name}\n${raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")}`,
      ),
    }))
    sourcePromises.set(normalized, pending)
    pending.catch(() => {
      if (sourcePromises.get(normalized) === pending) {
        sourcePromises.delete(normalized)
      }
    })
  }

  return pending
}

export async function loadAllDocsSources(): Promise<DocsSource[]> {
  const sources = await Promise.all(allDocsPages.map((page) => loadDocsSource(page.href)))
  return sources.filter((source): source is DocsSource => source !== null)
}
