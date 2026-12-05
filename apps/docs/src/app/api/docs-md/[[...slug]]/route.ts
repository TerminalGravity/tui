import { isSafePathSegments } from "@/lib/docs-source"
import { applyDocsResponseHeaders } from "@/lib/docs-response-headers"
import { markdownForPathname } from "@/lib/page-markdown"

type RouteContext = {
  params: Promise<{ slug?: string[] }>
}

export async function GET(_request: Request, { params }: RouteContext) {
  const { slug = [] } = await params
  const safe = isSafePathSegments(slug)
  const pathname = safe && slug.length > 0 ? `/${slug.join("/")}` : "/"
  const page = await markdownForPathname(pathname)
  const headers = new Headers({ "Content-Type": "text/markdown; charset=utf-8" })
  headers.set("Link", `<${page.canonicalUrl}>; rel="canonical"`)
  applyDocsResponseHeaders(headers)

  return new Response(page.body, { status: page.found ? 200 : 404, headers })
}
