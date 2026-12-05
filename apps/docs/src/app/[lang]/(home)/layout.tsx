import { GeistdocsHomeLayout } from "@vercel/geistdocs/home-layout"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { config } from "@/lib/geistdocs/config"
import { geistdocsSource } from "@/lib/geistdocs/source"

export default async function HomeLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ lang: string }>
}) {
  const { lang } = await params
  if (lang !== "en") {
    notFound()
  }
  return (
    <GeistdocsHomeLayout config={config} tree={geistdocsSource.source.getPageTree(lang)}>
      {children}
    </GeistdocsHomeLayout>
  )
}
