// The homepage title leads with the brand, then the tagline.
export const HOME_META_TITLE = "tui | Terminal Apps in TypeScript, Compiled to Native"
// The headline drawn on the home OG card, on two lines.
export const HOME_OG_TITLE = "Terminal Apps in TypeScript, Compiled to Native"
export const HOME_OG_LINES = ["Terminal Apps in TypeScript,", "Compiled to Native"]

export const PAGE_TITLES: Record<string, string> = {
  "": "Introduction",
  introduction: "Introduction",
  installation: "Installation",
  "quick-start": "Quick Start",
  "concepts/rendering-model": "Rendering Model",
  "concepts/layout": "Layout",
  "concepts/input": "Input",
  "concepts/components": "Components",
  "guides/motion": "Motion and Animation",
  "guides/graphics": "Shaders and Images",
  "guides/long-lists": "Long Lists",
  "guides/games": "Games",
  "guides/testing": "Testing",
  "guides/prompts": "Prompts",
  "guides/agents": "Agents",
  "guides/performance": "Performance",
  "reference/app": "App and Frame",
  "reference/cells": "Cells and Styles",
  "reference/text": "Text and Width",
  "reference/components": "Component APIs",
  "reference/drawing": "Drawing",
  "reference/utilities": "Utilities",
  examples: "Examples",
}

export function getPageTitle(slug: string): string | null {
  return slug in PAGE_TITLES ? PAGE_TITLES[slug]! : null
}
