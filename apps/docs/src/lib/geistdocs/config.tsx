import { defineConfig } from "@vercel/geistdocs/config"
import { siteUrl } from "@/lib/site"

export const config = defineConfig({
  title: "tui",
  siteUrl,
  defaultLanguage: "en",
  logo: (
    <span
      className="font-sans text-[24.4px] font-semibold leading-none tracking-[-0.05em] text-black dark:text-white"
      style={{ transform: "translateY(-0.5px)" }}
    >
      tui
    </span>
  ),
  navbarActiveProduct: "tui",
  navbarBrand: "labs",
  github: {
    owner: "vercel-labs",
    repo: "tui",
    branch: "main",
    editPath: "apps/docs/content/docs",
  },
  content: [{ id: "docs", label: "Documentation", dir: "content/docs", route: "/docs" }],
  nav: [
    { label: "Docs", href: "/docs" },
    { label: "Examples", href: "/docs/examples" },
    { label: "npm", href: "https://www.npmjs.com/package/tui", external: true },
    { label: "GitHub", href: "https://github.com/vercel-labs/tui", external: true },
  ],
  ai: { enabled: false },
  feedback: { enabled: false },
  language: { enabled: false },
  pageActions: { askAI: false, copyPage: true, openInChat: false },
  webmcp: { enabled: true },
})
