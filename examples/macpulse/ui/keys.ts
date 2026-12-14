import { type Key, matchesShortcut } from "../../../packages/tui/src/index.ts"
import { state } from "../core/state.ts"
import { models, pick } from "../sources/models/model.ts"
import { trade, tradingActive } from "../sources/trading.ts"
import { showTrouble, trouble, troubleSignature } from "../sources/trouble.ts"
import { fact } from "./facts.ts"

const keys = (key: Key) => {
  if (matchesShortcut(key, "q")) {
    process.exit(0)
  }
  if (matchesShortcut(key, "p")) {
    state.paused = !state.paused
    return true
  }
  if (matchesShortcut(key, "m")) {
    const ids = [...models.keys()].toSorted((a, b) => a.localeCompare(b))
    const at = Math.max(0, ids.indexOf(pick.id))
    pick.id = ids[(at + 1) % Math.max(1, ids.length)] ?? ""
    pick.manual = true
    return true
  }
  if (matchesShortcut(key, "s")) {
    state.sortBy = state.sortBy === "memory" ? "gpu" : state.sortBy === "gpu" ? "cpu" : "memory"
    return true
  }
  if (matchesShortcut(key, "f")) {
    fact.skip = true
    return true
  }
  if (matchesShortcut(key, "t") && (tradingActive() || trade.page)) {
    trade.page = !trade.page
    return true
  }
  if (matchesShortcut(key, "escape") && trade.page) {
    trade.page = false
    return true
  }
  if (matchesShortcut(key, "x") && showTrouble()) {
    // Hidden until something new goes wrong, or it gets worse.
    trouble.dismissed = troubleSignature()
    return true
  }
  return false
}

export { keys }
