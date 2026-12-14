import { now } from "../core/clock.ts"
import { json, pad } from "../core/format.ts"
import { readFrom, request, run } from "../core/io.ts"
import { mac } from "../core/state.ts"
import { omlxStatus } from "./models/omlx.ts"

// The paper-trading agents on this Mac, read only: their launchd jobs, today's journals, the model
// servers they ask and the newest fine-tune. Nothing here places an order or talks to a broker.

interface Position {
  strike: number
  right: string
  fill: number
}

interface Agent {
  label: string
  name: string
  journalDir: string
  prefix: string
  loaded: boolean
  pid: number
  file: string
  offset: number
  partial: string
  journal: boolean
  started: boolean
  enabled: boolean
  blocked: string
  ended: string
  decisionAt: string
  action: string
  reason: string
  entries: number
  exits: number
  open: Position[]
  closed: number
  pnl: number
  errors: number
  lastError: string
  latency: number
}

function newAgent(label: string, name: string, journalDir: string, prefix: string) {
  const agent: Agent = {
    label,
    name,
    journalDir,
    prefix,
    loaded: false,
    pid: 0,
    file: "",
    offset: 0,
    partial: "",
    journal: false,
    started: false,
    enabled: false,
    blocked: "",
    ended: "",
    decisionAt: "",
    action: "",
    reason: "",
    entries: 0,
    exits: 0,
    open: [],
    closed: 0,
    pnl: 0,
    errors: 0,
    lastError: "",
    latency: 0,
  }
  return agent
}

/** Forgets a day's journal, for a new day or a file that shrank. */
function resetDay(agent: Agent, file: string) {
  agent.file = file
  agent.offset = 0
  agent.partial = ""
  agent.journal = false
  agent.started = false
  agent.enabled = false
  agent.blocked = ""
  agent.ended = ""
  agent.decisionAt = ""
  agent.action = ""
  agent.reason = ""
  agent.entries = 0
  agent.exits = 0
  agent.open = []
  agent.closed = 0
  agent.pnl = 0
  agent.errors = 0
  agent.lastError = ""
  agent.latency = 0
}

const agents: Agent[] = [
  newAgent(
    "com.tgv.paper-trader.agent-orders",
    "v1 LoRA",
    `${mac.home}/Trading/paper-trader-agent/journal`,
    "agent_orders_",
  ),
  newAgent(
    "com.tgv.paper-trader.agent-orders-v2",
    "v2 8-bit",
    `${mac.home}/Trading/paper-trader-agent-v2/journal`,
    "agent_orders_v2_",
  ),
]

const CASEY_LABEL = "com.tgv.qwen-casey-lora"
const CASEY_URL = "http://127.0.0.1:8091/v1/models"

// The IBKR paper gateway on Omarchy. Port 4001 there is the live account's socket: never probe it.
const GATEWAY_HOST = "omarchy"
const GATEWAY_PORT = 4002

const servers = {
  casey: { loaded: false, up: false, model: "" },
  omlx: { up: false, memory: 0, ceiling: 0, models: [] as string[] },
  gateway: { checked: false, up: false },
}

const training = {
  log: "",
  run: "",
  mtime: 0,
  size: 0,
  done: 0,
  total: 0,
  pace: 0,
  eta: "",
  loss: Number.NaN,
  valLoss: Number.NaN,
  finished: false,
  running: false,
}

const trade = { hidden: false }

interface JournalEvent {
  kind?: string | null
  identity?: { trading_enabled?: boolean | null; blocked_reason?: string | null } | null
  ok?: boolean | null
  reason?: string | null
  action?: string | null
  time_et?: string | null
  ts_et?: string | null
  latency_ms?: number | null
  order_kind?: string | null
  strike?: number | null
  right?: string | null
  fill_price?: number | null
  pnl_usd?: number | null
  failure?: string | null
}

/** Folds one journal line into what the panel shows. */
function applyEvent(agent: Agent, line: string) {
  const event = json<JournalEvent>(line)
  if (!event?.kind) {
    return
  }
  switch (event.kind) {
    case "agent_session_start":
      agent.started = true
      agent.enabled = event.identity?.trading_enabled === true
      agent.blocked = agent.enabled ? "" : event.identity?.blocked_reason || "trading_disabled"
      agent.ended = ""
      break
    case "reconcile_mismatch":
      agent.enabled = false
      agent.blocked = "reconcile_failed"
      break
    case "agent_reconcile_retry":
      if (event.ok) {
        agent.enabled = true
        agent.blocked = ""
      }
      break
    case "session_end":
      agent.ended = event.reason || "ended"
      break
    case "agent_decision":
      agent.decisionAt = event.time_et || (event.ts_et ?? "").slice(11, 19)
      agent.action = event.action ?? ""
      agent.reason = (event.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
      break
    case "agent_cycle":
      agent.latency = event.latency_ms ?? 0
      break
    case "order_filled":
      if (event.order_kind === "entry") {
        agent.entries++
        agent.open.push({
          strike: event.strike ?? 0,
          right: event.right ?? "",
          fill: event.fill_price ?? 0,
        })
      } else if (event.order_kind === "exit") {
        agent.exits++
        agent.open.shift()
      }
      break
    case "trade_closed":
      agent.closed++
      agent.pnl += event.pnl_usd ?? 0
      break
    case "agent_model_error":
      agent.errors++
      agent.lastError = (event.failure ?? "").replace(/\s+/g, " ").slice(0, 80)
      break
    default:
      break
  }
}

/** Folds what was written since the last read, keeping a line not yet finished for next time. */
function applyText(agent: Agent, content: string) {
  const lines = `${agent.partial}${content}`.split("\n")
  agent.partial = lines.pop() ?? ""
  for (const line of lines) {
    if (line.trim()) {
      applyEvent(agent, line)
    }
  }
}

/** The first Sunday on or after a day of the month, in UTC. */
function sundayFrom(year: number, month: number, day: number) {
  const weekday = new Date(Date.UTC(year, month, day)).getUTCDay()
  return day + ((7 - weekday) % 7)
}

/** New York's date as YYYYMMDD, which names the journals: daylight time from the second Sunday of March to the first of November. */
function easternDay(ms: number) {
  const year = new Date(ms).getUTCFullYear()
  const start = Date.UTC(year, 2, sundayFrom(year, 2, 8), 7)
  const end = Date.UTC(year, 10, sundayFrom(year, 10, 1), 6)
  const offset = ms >= start && ms < end ? -4 : -5
  const date = new Date(ms + offset * 3600000)
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
}

function readJournal(agent: Agent) {
  const file = `${agent.journalDir}/${agent.prefix}${easternDay(now())}.jsonl`
  if (file !== agent.file) {
    resetDay(agent, file)
  }
  let read = readFrom(file, agent.offset)
  if (read.size >= 0 && read.size < agent.offset) {
    resetDay(agent, file)
    read = readFrom(file, 0)
  }
  agent.journal = read.size >= 0
  if (read.size > agent.offset) {
    agent.offset = read.size
    applyText(agent, read.text)
  }
}

/** launchctl list's pid and label columns: the pid, or 0 when the job is loaded but not running. */
function launchJobs(listing: string) {
  const jobs = new Map<string, number>()
  for (const line of listing.split("\n")) {
    const [pid, , label] = line.trim().split(/\s+/)
    if (label) {
      jobs.set(label, Number(pid) || 0)
    }
  }
  return jobs
}

async function sampleServers() {
  const casey = await request(CASEY_URL, { timeout: 1000 })
  const listed = json<{ data?: { id?: string }[] }>(casey.body)
  servers.casey.up = casey.status === 200
  servers.casey.model = (listed?.data?.[0]?.id ?? "").split("/").pop() ?? ""
  const { status } = await omlxStatus()
  servers.omlx.up = Boolean(status?.models)
  servers.omlx.memory = status?.current_model_memory ?? 0
  servers.omlx.ceiling = status?.final_ceiling ?? 0
  servers.omlx.models = (status?.models ?? [])
    .filter((model) => model.loaded || model.is_loading)
    .map((model) => model.id)
}

async function sampleTrading() {
  const jobs = launchJobs(await run("launchctl", ["list"]))
  for (const agent of agents) {
    agent.loaded = jobs.has(agent.label)
    agent.pid = jobs.get(agent.label) ?? 0
    readJournal(agent)
  }
  servers.casey.loaded = jobs.has(CASEY_LABEL)
  await sampleServers()
  if (!servers.gateway.checked) {
    void sampleGateway()
  }
}

/** Reads a tqdm progress line, the losses and whether the run says it finished. */
function parseTrainLog(log: string) {
  const lines = log.split(/[\r\n]+/)
  const out = {
    done: 0,
    total: 0,
    pace: 0,
    eta: "",
    loss: Number.NaN,
    valLoss: Number.NaN,
    finished: false,
  }
  for (const line of lines) {
    const bar = line.match(/(\d+)\/(\d+) \[[^<\]]*<([^,\]]+),\s*([\d.]+)(s\/it|it\/s)/)
    if (bar) {
      out.done = Number(bar[1])
      out.total = Number(bar[2])
      out.eta = bar[3]?.trim() ?? ""
      const rate = Number(bar[4])
      out.pace = bar[5] === "it/s" && rate > 0 ? 1 / rate : rate
    }
    const loss = line.match(/(?:^|[\s,])(?:train_)?loss[=:]\s*([\d.]+)/)
    if (loss) {
      out.loss = Number(loss[1])
    }
    const valLoss = line.match(/val_loss[=:]\s*([\d.]+)/)
    if (valLoss) {
      out.valLoss = Number(valLoss[1])
    }
    if (/Saved final|train \[\w+\] done/.test(line)) {
      out.finished = true
    }
  }
  return out
}

async function sampleTraining() {
  const listing = await run("find", [
    `${mac.home}/ops/ft`,
    "-maxdepth",
    "2",
    "-name",
    "train.log",
    "-exec",
    "stat",
    "-f",
    "%m:%z:%N",
    "{}",
    "+",
  ])
  let newest = { mtime: 0, size: 0, path: "" }
  for (const line of listing.split("\n")) {
    const match = line.match(/^(\d+):(\d+):(.+)$/)
    if (match && Number(match[1]) >= newest.mtime) {
      newest = { mtime: Number(match[1]), size: Number(match[2]), path: match[3] ?? "" }
    }
  }
  training.running = Boolean((await run("pgrep", ["-f", "mlx_vlm_train_launch.py"])).trim())
  if (!newest.path) {
    training.log = ""
    return
  }
  if (
    newest.path !== training.log ||
    newest.mtime !== training.mtime ||
    newest.size !== training.size
  ) {
    const parsed = parseTrainLog(await run("tail", ["-c", "65536", newest.path]))
    training.done = parsed.done
    training.total = parsed.total
    training.pace = parsed.pace
    training.eta = parsed.eta
    training.loss = parsed.loss
    training.valLoss = parsed.valLoss
    training.finished = parsed.finished
    training.log = newest.path
    training.run = newest.path.split("/").at(-2) ?? ""
    training.mtime = newest.mtime
    training.size = newest.size
  }
}

/** A TCP connect to the paper gateway, nothing sent; only while an agent is around to use it. */
async function sampleGateway() {
  if (!tradingActive()) {
    return
  }
  const reply = await run("/bin/sh", [
    "-c",
    `nc -z -G 2 ${GATEWAY_HOST} ${GATEWAY_PORT} >/dev/null 2>&1 && echo open`,
  ])
  servers.gateway.checked = true
  servers.gateway.up = reply.trim() === "open"
}

function tradingActive() {
  return agents.some((agent) => agent.loaded || agent.journal) || servers.casey.loaded
}

export {
  type Agent,
  agents,
  applyText,
  easternDay,
  GATEWAY_HOST,
  GATEWAY_PORT,
  launchJobs,
  newAgent,
  parseTrainLog,
  sampleGateway,
  sampleTraining,
  sampleTrading,
  servers,
  trade,
  tradingActive,
  training,
}
