import { type Page, pages } from "./page.ts"

// The pages beyond work, who, machine and aura, registered in the order of their keys.

/** Adds the pages, each once, sorted by key. */
function register(...list: Page[]) {
  for (const page of list) {
    if (!pages.some((one) => one.name === page.name)) {
      pages.push(page)
    }
  }
  pages.sort((a, b) => a.key.localeCompare(b.key))
}

register()

export { register }
