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
  quantity: number
  /** When it filled, HH:MM:SS in New York. */
  at: string
  reason: string
  confidence: number
  fee: number
  /** The code-enforced exit plan: fractions of the fill, and a clock time. 0 and "" until journaled. */
  stopPct: number
  targetPct: number
  timeExit: string
  /** The newest bid the journal gives for this contract, and where it came from. NaN until one. */
  mark: number
  markAsk: number
  markAt: string
  markFrom: string
  spy: number
}

interface Trade {
  entryAt: string
  exitAt: string
  strike: number
  right: string
  entry: number
  exit: number
  why: string
  fees: number
  pnl: number
}

interface WorkingOrder {
  id: number
  side: string
  tag: string
  limit: number
  why: string
  status: string
}

interface Decision {
  at: string
  action: string
  confidence: number
}

/** How many decisions an agent keeps for the page's strip. */
const DECISIONS_KEPT = 96

interface Agent {
  label: string
  name: string
  journalDir: string
  prefix: string
  config: string
  maxEntries: number
  lossStop: number
  model: string
  gitSha: string
  prompt: string
  windowStart: string
  windowEnd: string
  entryCutoff: string
  flatten: string
  cycleSeconds: number
  pdh: number
  pdl: number
  anchor: number
  cycle: number
  cycleAt: string
  confidence: number
  decisions: Decision[]
  trades: Trade[]
  working: WorkingOrder | null
  fees: number
  rejects: number
  lastReject: string
  foreign: number
  strayFills: number
  stranded: boolean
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
  errorAt: string
  latency: number
}

function newAgent(label: string, name: string, journalDir: string, prefix: string, config = "") {
  const agent: Agent = {
    label,
    name,
    journalDir,
    prefix,
    config,
    maxEntries: 0,
    lossStop: 0,
    model: "",
    gitSha: "",
    prompt: "",
    windowStart: "",
    windowEnd: "",
    entryCutoff: "",
    flatten: "",
    cycleSeconds: 0,
    pdh: Number.NaN,
    pdl: Number.NaN,
    anchor: Number.NaN,
    cycle: 0,
    cycleAt: "",
    confidence: Number.NaN,
    decisions: [],
    trades: [],
    working: null,
    fees: 0,
    rejects: 0,
    lastReject: "",
    foreign: 0,
    strayFills: 0,
    stranded: false,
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
    errorAt: "",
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
  agent.errorAt = ""
  agent.latency = 0
  agent.model = ""
  agent.gitSha = ""
  agent.prompt = ""
  agent.windowStart = ""
  agent.windowEnd = ""
  agent.entryCutoff = ""
  agent.flatten = ""
  agent.cycleSeconds = 0
  agent.pdh = Number.NaN
  agent.pdl = Number.NaN
  agent.anchor = Number.NaN
  agent.cycle = 0
  agent.cycleAt = ""
  agent.confidence = Number.NaN
  agent.decisions = []
  agent.trades = []
  agent.working = null
  agent.fees = 0
  agent.rejects = 0
  agent.lastReject = ""
  agent.foreign = 0
  agent.strayFills = 0
  agent.stranded = false
  readLimits(agent)
}

/** The day's entry cap and loss stop from the agent's config, read with each new journal. */
function readLimits(agent: Agent) {
  agent.maxEntries = 0
  agent.lossStop = 0
  if (!agent.config) {
    return
  }
  const read = readFrom(agent.config, 0)
  if (read.size < 0) {
    return
  }
  const entries = read.text.match(/^\s*max_entries_per_session:\s*(\d+)/m)
  const loss = read.text.match(/^\s*max_daily_realized_loss_usd:\s*([\d.]+)/m)
  agent.maxEntries = Number(entries?.[1] ?? 0)
  agent.lossStop = Number(loss?.[1] ?? 0)
}

const agents: Agent[] = [
  newAgent(
    "com.tgv.paper-trader.agent-orders",
    "v1 LoRA",
    `${mac.home}/Trading/paper-trader-agent/journal`,
    "agent_orders_",
    `${mac.home}/Trading/paper-trader-agent/config.agent-orders.yaml`,
  ),
  newAgent(
    "com.tgv.paper-trader.agent-orders-v2",
    "v2 8-bit",
    `${mac.home}/Trading/paper-trader-agent-v2/journal`,
    "agent_orders_v2_",
    `${mac.home}/Trading/paper-trader-agent-v2/config.agent-orders-v2.yaml`,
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

/** Which page is up: the overview with the trading panel, or the trading page. */
const trade = { page: false }

interface JournalEvent {
  kind?: string | null
  identity?: {
    trading_enabled?: boolean | null
    blocked_reason?: string | null
    model?: string | null
    git_sha?: string | null
    prompt_version?: string | null
  } | null
  window_start?: string | null
  window_end?: string | null
  entry_cutoff?: string | null
  flatten_time?: string | null
  cycle_interval_sec?: number | null
  pdh?: number | null
  pdl?: number | null
  anchor?: number | null
  cycle?: number | null
  confidence?: number | null
  quantity?: number | null
  commission?: number | null
  order_id?: number | null
  tag?: string | null
  limit?: number | null
  status?: string | null
  exit_reason?: string | null
  stop_pct?: number | null
  target_pct?: number | null
  time_exit?: string | null
  bid?: number | null
  ask?: number | null
  spy_last?: number | null
  trigger?: string | null
  foreign?: unknown[] | null
  entry_time?: string | null
  exit_time?: string | null
  entry_fill_price?: number | null
  exit_fill_price?: number | null
  entry_commission?: number | null
  exit_commission?: number | null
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

/** HH:MM:SS from an event's own time, or the time part of its ISO stamp. */
function clockOf(event: JournalEvent, iso?: string | null) {
  return event.time_et || (iso ?? event.ts_et ?? "").slice(11, 19)
}

/** The open position a strike and right name, or the newest when the event names none. */
function positionFor(agent: Agent, strike?: number | null, right?: string | null) {
  for (let at = agent.open.length - 1; at >= 0; at--) {
    const position = agent.open[at]
    if (
      position &&
      (strike == null || position.strike === strike) &&
      (!right || position.right === right)
    ) {
      return position
    }
  }
  return undefined
}

function clean(value: string | null | undefined, room: number) {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, room)
}

/** Folds one journal line into what the panel and the page show. */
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
      agent.model = (event.identity?.model ?? agent.model).split("/").pop() ?? ""
      agent.gitSha = (event.identity?.git_sha ?? agent.gitSha).slice(0, 7)
      agent.prompt = event.identity?.prompt_version ?? agent.prompt
      agent.working = null
      break
    case "agent_plan":
      agent.windowStart = event.window_start ?? ""
      agent.windowEnd = event.window_end ?? ""
      agent.entryCutoff = event.entry_cutoff ?? ""
      agent.flatten = event.flatten_time ?? ""
      agent.cycleSeconds = event.cycle_interval_sec ?? 0
      break
    case "agent_data_gate":
      agent.pdh = event.pdh ?? Number.NaN
      agent.pdl = event.pdl ?? Number.NaN
      break
    case "agent_pool":
      agent.anchor = event.anchor ?? Number.NaN
      break
    case "reconcile":
      agent.foreign = event.foreign?.length ?? 0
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
    case "agent_position_stranded":
      agent.stranded = true
      break
    case "agent_decision":
      agent.decisionAt = clockOf(event)
      agent.action = event.action ?? ""
      agent.reason = clean(event.reason, 400)
      agent.confidence = event.confidence ?? Number.NaN
      agent.decisions.push({
        at: agent.decisionAt,
        action: agent.action,
        confidence: agent.confidence,
      })
      if (agent.decisions.length > DECISIONS_KEPT) {
        agent.decisions.shift()
      }
      break
    case "agent_cycle":
      agent.latency = event.latency_ms ?? 0
      agent.cycle = event.cycle ?? agent.cycle + 1
      agent.cycleAt = clockOf(event)
      break
    case "agent_guard_reject":
      agent.rejects++
      agent.lastReject = clean(event.reason, 60)
      break
    case "fill_unexpected":
      agent.strayFills++
      break
    case "order_submitted":
      agent.working = {
        id: event.order_id ?? 0,
        side: event.action ?? "",
        tag: event.tag ?? "",
        limit: event.limit ?? Number.NaN,
        why: event.exit_reason ?? "",
        status: "submitted",
      }
      break
    case "order_state":
      if (agent.working && agent.working.id === event.order_id) {
        agent.working.status = event.status ?? agent.working.status
        if (/^(Cancelled|ApiCancelled|Inactive)$/.test(agent.working.status)) {
          agent.working = null
        }
      }
      break
    case "order_filled":
      agent.fees += event.commission ?? 0
      if (agent.working && agent.working.id === event.order_id) {
        agent.working = null
      }
      if (event.order_kind === "entry") {
        agent.entries++
        agent.open.push({
          strike: event.strike ?? 0,
          right: event.right ?? "",
          fill: event.fill_price ?? 0,
          quantity: event.quantity ?? 1,
          at: clockOf(event),
          reason: clean(event.reason, 400),
          confidence: event.confidence ?? Number.NaN,
          fee: event.commission ?? 0,
          stopPct: 0,
          targetPct: 0,
          timeExit: "",
          mark: Number.NaN,
          markAsk: Number.NaN,
          markAt: "",
          markFrom: "",
          spy: Number.NaN,
        })
      } else if (event.order_kind === "exit") {
        agent.exits++
        agent.open.shift()
      }
      break
    case "agent_exit_plan": {
      const position = positionFor(agent, event.strike, event.right)
      if (position) {
        position.stopPct = event.stop_pct ?? 0
        position.targetPct = event.target_pct ?? 0
        position.timeExit = event.time_exit ?? ""
      }
      break
    }
    case "agent_exit_plan_trigger":
    case "agent_position_mark": {
      const position = positionFor(agent, event.strike, event.right)
      if (position && event.bid != null) {
        position.mark = event.bid
        position.markAsk = event.ask ?? Number.NaN
        position.markAt = clockOf(event)
        position.markFrom = event.kind === "agent_position_mark" ? "" : event.trigger || "exit"
        position.spy = event.spy_last ?? position.spy
      }
      break
    }
    case "trade_closed":
      agent.closed++
      agent.pnl += event.pnl_usd ?? 0
      agent.trades.push({
        entryAt: (event.entry_time ?? "").slice(11, 19),
        exitAt: (event.exit_time ?? event.ts_et ?? "").slice(11, 19),
        strike: event.strike ?? 0,
        right: event.right ?? "",
        entry: event.entry_fill_price ?? Number.NaN,
        exit: event.exit_fill_price ?? Number.NaN,
        why: event.exit_reason ?? "",
        fees: (event.entry_commission ?? 0) + (event.exit_commission ?? 0),
        pnl: event.pnl_usd ?? 0,
      })
      break
    case "agent_model_error":
      agent.errors++
      agent.lastError = clean((event.failure ?? "").replace(/b?'?\{"error":\{"message":"/, ""), 160)
      agent.errorAt = clockOf(event)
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

/** New York's wall clock as a UTC date: daylight time from the second Sunday of March to the first of November. */
function eastern(ms: number) {
  const year = new Date(ms).getUTCFullYear()
  const start = Date.UTC(year, 2, sundayFrom(year, 2, 8), 7)
  const end = Date.UTC(year, 10, sundayFrom(year, 10, 1), 6)
  const offset = ms >= start && ms < end ? -4 : -5
  return new Date(ms + offset * 3600000)
}

/** New York's date as YYYYMMDD, which names the journals. */
function easternDay(ms: number) {
  const date = eastern(ms)
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
}

/** Seconds since midnight in New York. */
function easternSeconds(ms: number) {
  const date = eastern(ms)
  return date.getUTCHours() * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds()
}

/** "HH:MM" or "HH:MM:SS" as seconds since midnight; NaN for anything else. */
function clockSeconds(value: string) {
  const match = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  if (!match) {
    return Number.NaN
  }
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)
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
  clockSeconds,
  easternDay,
  easternSeconds,
  GATEWAY_HOST,
  GATEWAY_PORT,
  launchJobs,
  newAgent,
  parseTrainLog,
  type Position,
  sampleGateway,
  sampleTraining,
  sampleTrading,
  servers,
  type Trade,
  trade,
  tradingActive,
  training,
}
