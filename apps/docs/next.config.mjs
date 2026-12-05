import { createGeistdocs } from "@vercel/geistdocs/next"

const withMDX = createGeistdocs()

/** @type {import('next').NextConfig} */
const nextConfig = {
  pageExtensions: ["ts", "tsx", "md", "mdx"],
  // tui ships its TypeScript source; the live examples run it in the browser.
  transpilePackages: ["tui"],
  // The live examples run in a Web Worker, which bundles the terminal's source; it never calls
  // the file-system write used for paste framing on a real terminal, so the browser gets a stub.
  turbopack: {
    resolveAlias: {
      "node:fs": { browser: "./src/lib/browser-fs.ts" },
    },
  },
  outputFileTracingIncludes: {
    // Pages read the examples and snippets they show from disk when they render.
    "/**": ["./content/docs/**/*.mdx", "./snippets/**/*.ts", "../../examples/**/*.ts"],
    "/og": ["./src/app/og/*.ttf", "./src/app/og/labs-logo.svg"],
    "/og/*": ["./src/app/og/*.ttf", "./src/app/og/labs-logo.svg"],
  },
  async headers() {
    return process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production"
      ? [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }]
      : []
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/index.md", destination: "/api/docs-md" },
        { source: "/:path*.md", destination: "/api/docs-md/:path*" },
      ],
    }
  },
}

export default withMDX(nextConfig)
