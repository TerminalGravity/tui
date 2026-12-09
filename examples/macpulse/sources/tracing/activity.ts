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

/** Whether a caller is the app that runs the model's server, which keeps watch on it. */
function isWatching(model: LocalModel, name: string) {
  return name === `${model.owner} app`
}

/** How many callers a model has, not counting its server's own app unless that's all there is. */
function callerCount(model: LocalModel) {
  let count = 0
  for (const name of model.clients.keys()) {
    if (!isWatching(model, name)) {
      count++
    }
  }
  return count || model.clients.size
}

/** Who a model works for: a job first, else the most connections, the server's own app last. */
function whoOf(model: LocalModel) {
  let best = ""
  let most = 0
  let job = false
  let watching = ""
  for (const [name, count] of model.clients) {
    if (isWatching(model, name)) {
      watching = name
      continue
    }
    const isOne = isJob(name)
    if (!best || (isOne && !job) || (isOne === job && count > most)) {
      best = name
      most = count
      job = isOne
    }
  }
  return (best || watching).replace(/ via .*$/, "")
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

export { type Activity, activity, callerCount, noteActivity, recent as finished, whoOf }
