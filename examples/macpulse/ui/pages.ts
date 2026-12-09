import { type Page, pages } from "./page.ts"
import { agentsPage } from "./page-agents.ts"
import { eventsPage, eventsView } from "./page-events.ts"
import { modelsPage, modelsTyping } from "./page-models.ts"
import { serving, servingPage } from "./page-serving.ts"
import { timePage } from "./page-time.ts"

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

modelsPage.typing = modelsTyping
eventsPage.typing = () => eventsView.typing
servingPage.typing = () => serving.typing
register(timePage, agentsPage, modelsPage, servingPage, eventsPage)

export { register }
