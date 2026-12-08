import { type LocalModel, models } from "../models/model.ts"
import { statusOf } from "../models/status.ts"
import { isJob } from "./jobs.ts"

/** A stretch of a model generating, and who it was for. */
interface Activity {
  model: string
  /** Its busiest client, "" when nobody was seen connected. */
  who: string
  start: number
  end: number
  /** Still generating. */
  live: boolean
}

// Kept in memory only: what happened while this macpulse was watching.
const KEEP = 12

const recent: Activity[] = []
const open = new Map<string, Activity>()

/** Who a model works for, as the generating card says it: a job first, else the most connections. */
function whoOf(model: LocalModel) {
  let best = ""
  let most = 0
  let job = false
  for (const [name, count] of model.clients) {
    const isOne = isJob(name)
    if (!best || (isOne && !job) || (isOne === job && count > most)) {
      best = name
      most = count
      job = isOne
    }
  }
  return best.replace(/ via .*$/, "")
}

/** Opens a stretch for each model that started generating and closes those that stopped. */
function noteActivity(at: number) {
  for (const model of models.values()) {
    const [status] = statusOf(model)
    const busy = status === "generating" || status === "reading prompt" || status === "busy"
    const run = open.get(model.id)
    if (busy && !run) {
      open.set(model.id, { model: model.name, who: whoOf(model), start: at, end: at, live: true })
    } else if (busy && run) {
      run.end = at
      run.who = whoOf(model) || run.who
    } else if (run) {
      open.delete(model.id)
      run.live = false
      recent.unshift(run)
      recent.length = Math.min(recent.length, KEEP)
    }
  }
  for (const id of open.keys()) {
    if (!models.has(id)) {
      open.delete(id)
    }
  }
}

/** The stretches still going, then the finished ones, newest first. */
function activity() {
  return [...open.values(), ...recent]
}

export { type Activity, activity, noteActivity, recent as finished }
