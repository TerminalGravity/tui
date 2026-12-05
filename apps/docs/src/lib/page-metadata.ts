import type { Metadata } from "next"
import { docsHref } from "./docs-navigation"
import { versionedOgImage } from "./og-version"
import { PAGE_TITLES } from "./page-titles"
import { siteDescription, siteUrl } from "./site"

export function pageMetadata(slug: string): Metadata {
  const title = PAGE_TITLES[slug]
  if (!title) {
    return {}
  }

  const displayTitle = title.replace(/\n/g, " ")
  const fullTitle = `${displayTitle} | tui`
  const href = docsHref(slug)
  // The introduction's address is /docs, but its card is /og/introduction:
  // /og is the homepage's card.
  const ogSlug = slug || "introduction"
  const ogImageUrl = versionedOgImage(`/og/${ogSlug}`, title)

  return {
    title: displayTitle,
    description: siteDescription,
    ...(process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production"
      ? { robots: { index: false, follow: false } }
      : {}),
    alternates: {
      canonical: href,
      types: { "text/markdown": `${href}.md` },
    },
    openGraph: {
      url: `${siteUrl}${href}`,
      type: "website",
      locale: "en_US",
      siteName: "tui",
      title: fullTitle,
      description: siteDescription,
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: `${displayTitle} - tui` }],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description: siteDescription,
      images: [ogImageUrl],
    },
  }
}
