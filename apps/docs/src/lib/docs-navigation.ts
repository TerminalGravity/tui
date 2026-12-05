export type NavItem = {
  name: string
  href: string
}

// A docs page's address, from its slug ("" is the introduction).
export function docsHref(slug: string) {
  return slug ? `/docs/${slug}` : "/docs"
}

export const allDocsPages: NavItem[] = [
  { name: "Introduction", href: "/docs" },
  { name: "Installation", href: "/docs/installation" },
  { name: "Quick Start", href: "/docs/quick-start" },
  { name: "Rendering Model", href: "/docs/concepts/rendering-model" },
  { name: "Layout", href: "/docs/concepts/layout" },
  { name: "Input", href: "/docs/concepts/input" },
  { name: "Components", href: "/docs/concepts/components" },
  { name: "Motion and Animation", href: "/docs/guides/motion" },
  { name: "Shaders and Images", href: "/docs/guides/graphics" },
  { name: "Long Lists", href: "/docs/guides/long-lists" },
  { name: "Games", href: "/docs/guides/games" },
  { name: "Testing", href: "/docs/guides/testing" },
  { name: "Prompts", href: "/docs/guides/prompts" },
  { name: "Agents", href: "/docs/guides/agents" },
  { name: "Performance", href: "/docs/guides/performance" },
  { name: "App and Frame", href: "/docs/reference/app" },
  { name: "Cells and Styles", href: "/docs/reference/cells" },
  { name: "Text and Width", href: "/docs/reference/text" },
  { name: "Component APIs", href: "/docs/reference/components" },
  { name: "Drawing", href: "/docs/reference/drawing" },
  { name: "Utilities", href: "/docs/reference/utilities" },
  { name: "Examples", href: "/docs/examples" },
]
