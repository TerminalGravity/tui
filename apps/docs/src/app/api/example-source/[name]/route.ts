import { highlightSourceHtml } from "@/components/home/code"
import { exampleFile, galleryExamples } from "@/lib/examples"

export const dynamic = "force-static"

export function generateStaticParams() {
  return galleryExamples.map(({ name }) => ({ name }))
}

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const file = exampleFile(name)
  if (!file) {
    return new Response("Not Found", { status: 404 })
  }
  const html = await highlightSourceHtml(`../../${file}`)
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
    },
  })
}
