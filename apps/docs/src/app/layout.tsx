import type { Metadata, Viewport } from "next"
import { Footer } from "@vercel/geistdocs/footer"
import { Navbar } from "@vercel/geistdocs/navbar"
import { GeistSans } from "geist/font/sans"
import { GeistMono } from "geist/font/mono"
import { DocsProvider } from "@/components/geistdocs-provider"
import { config } from "@/lib/geistdocs/config"
import { versionedOgImage } from "@/lib/og-version"
import { HOME_META_TITLE, HOME_OG_TITLE } from "@/lib/page-titles"
import { siteDescription, siteUrl } from "@/lib/site"
import "./globals.css"

export const viewport: Viewport = { viewportFit: "cover" }

const ogImage = versionedOgImage("/og", HOME_OG_TITLE)

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: HOME_META_TITLE,
    template: "%s | tui",
  },
  description: siteDescription,
  alternates: {
    canonical: "/",
    types: { "text/markdown": "/index.md" },
  },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: siteUrl,
    siteName: "tui",
    title: HOME_META_TITLE,
    description: siteDescription,
    images: [{ url: ogImage, width: 1200, height: 630, alt: `${HOME_OG_TITLE} - tui` }],
  },
  twitter: {
    card: "summary_large_image",
    title: HOME_META_TITLE,
    description: siteDescription,
    images: [ogImage],
  },
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "tui",
    url: siteUrl,
    description: siteDescription,
  }

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} antialiased`}
    >
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
        />
      </head>
      <body>
        <DocsProvider>
          <Navbar config={config} />
          {children}
          <Footer />
        </DocsProvider>
      </body>
    </html>
  )
}
