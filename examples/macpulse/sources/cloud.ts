import { closeSync, openSync, readSync, statSync } from "node:fs"
import { dayStart, localTime, now } from "../core/clock.ts"
import { FIXTURE } from "../core/fixture.ts"
import { json } from "../core/format.ts"
import { filePath, listFolder } from "../core/io.ts"
import { mac, pushHistory } from "../core/state.ts"
import { models } from "./models/model.ts"

// Cloud models: the agent sessions on this Mac that talk to models in the cloud, read from
// the logs Claude Code and Codex already keep. Nothing is sent anywhere: the logs are read where
// they lie, and only what was added since the last look.
interface CloudSession {
  path: string
  app: "Claude Code" | "Codex"
  title: string
  project: string
  model: string
  agent: boolean
  /** The latest tool call: what it's doing right now. */
  activity: string
  updated: number
  /** Today's tokens: fresh input, read from cache, written to cache, and output. */
  input: number
  cached: number
  written: number
  output: number
  cost: number
  /** The context the latest turn used, and the window it has. */
  context: number
  window: number
}

/** Price per million tokens: input, output, cache read, 5-minute write, 1-hour write. */
const PRICES: [RegExp, number[]][] = [
  [/fable|mythos/, [8, 40, 0.2, 10, 16]],
  [/opus/, [4, 20, 0.2, 5, 8]],
  [/sonnet/, [2, 10, 0.1, 2.5, 4]],
  [/haiku/, [0.1, 0.5, 0.01, 0.125, 0.2]],
]

function priceOf(model: string) {
  return PRICES.find(([pattern]) => pattern.test(model))?.[1]
}

const CLAUDE_PROJECTS = `${mac.home}/.claude/projects`

const CODEX_SESSIONS = `${mac.home}/.codex/sessions`

const sessions = new Map<string, CloudSession>()

const readers = new Map<string, { offset: number; rest: string; messages: Map<string, number[]> }>()

const codexLimit = { used: 0, window: 0, resets: 0, plan: "", seen: false }

// Off for now: the cloud panel took half of the aura's column.
const SHOW_CLOUD = false

const cloudFlow: number[] = []

let cloudOutput = -1

let cloudSampledAt = 0

function midnight() {
  const today = localTime(now())
  return dayStart(today.year, today.month, today.day)
}

/** The lines added to a file since the last read; the first read takes at most its last 24 MB. */
function newLines(path: string) {
  const reader = readers.get(path) ?? {
    offset: -1,
    rest: "",
    messages: new Map<string, number[]>(),
  }
  readers.set(path, reader)
  let size = 0
  try {
    size = statSync(filePath(path)).size
  } catch {
    return []
  }
  if (reader.offset < 0 || size < reader.offset) {
    reader.offset = Math.max(0, size - 24 * 1024 * 1024)
    reader.rest = ""
  }
  if (size === reader.offset) {
    return []
  }
  const length = Math.min(size - reader.offset, 8 * 1024 * 1024)
  const buffer = Buffer.alloc(length)
  const file = openSync(filePath(path), "r")
  const read = readSync(file, buffer, 0, length, reader.offset)
  closeSync(file)
  reader.offset += read
  const lines = (reader.rest + buffer.toString("utf8", 0, read)).split("\n")
  reader.rest = lines.pop() ?? ""
  return lines
}

function listDir(dir: string) {
  try {
    return listFolder(dir)
  } catch {
    return []
  }
}

// A fixture's files were all changed just now.
function modified(path: string) {
  try {
    return FIXTURE ? (filePath(path) ? now() : 0) : statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** A tool call in a few words: `Bash npx`, `Edit macpulse.ts`, `WebSearch mac llm`. */
function describe(name: string, input: Record<string, unknown> | string | undefined) {
  if (typeof input === "string") {
    const first = input.trim().split("\n")[0] ?? ""
    return `${name} ${first}`.trim()
  }
  const file =
    typeof input?.file_path === "string"
      ? input.file_path
      : typeof input?.path === "string"
        ? input.path
        : ""
  if (file) {
    return `${name} ${file.split("/").pop()}`
  }
  const command =
    typeof input?.command === "string"
      ? input.command
      : typeof input?.cmd === "string"
        ? input.cmd
        : ""
  if (command) {
    // The program that does the work: past the cd, the exports and the env assignments.
    const words = command
      .split(/&&|;|\|/)
      .map((part) =>
        part
          .trim()
          .split(/\s+/)
          .filter((word) => word && !word.includes("=")),
      )
      .find(
        (part) => part[0] && !["cd", "export", "source", "set", "sudo", "time"].includes(part[0]),
      )
    return `${name} ${words?.[0] ?? ""}`.trim()
  }
  const query = input?.query ?? input?.description ?? input?.pattern ?? input?.skill
  return typeof query === "string" ? `${name} ${query}` : name
}

function readClaude(path: string, agent: boolean) {
  const session =
    sessions.get(path) ??
    ({
      path,
      app: "Claude Code",
      title: "",
      project: "",
      model: "",
      agent,
      activity: "",
      updated: 0,
      input: 0,
      cached: 0,
      written: 0,
      output: 0,
      cost: 0,
      context: 0,
      window: 0,
    } satisfies CloudSession)
  sessions.set(path, session)
  if (agent && !session.title) {
    const meta = json<{ description?: string }>(
      (() => {
        try {
          const file = openSync(filePath(path.replace(/\.jsonl$/, ".meta.json")), "r")
          const buffer = Buffer.alloc(4096)
          const read = readSync(file, buffer, 0, 4096, 0)
          closeSync(file)
          return buffer.toString("utf8", 0, read)
        } catch {
          return ""
        }
      })(),
    )
    session.title = meta?.description ?? "subagent"
  }
  const today = midnight()
  const lines = newLines(path)
  const messages = readers.get(path)?.messages ?? new Map<string, number[]>()
  for (const line of lines) {
    if (
      !line.includes('"type":"assistant"') &&
      !line.includes('"ai-title"') &&
      !line.includes('"cwd"')
    ) {
      continue
    }
    const entry = json<{
      type?: string
      aiTitle?: string
      cwd?: string
      timestamp?: string
      message?: {
        id?: string
        model?: string
        usage?: {
          input_tokens?: number
          output_tokens?: number
          cache_read_input_tokens?: number
          cache_creation_input_tokens?: number
          cache_creation?: {
            ephemeral_5m_input_tokens?: number
            ephemeral_1h_input_tokens?: number
          }
        }
        content?: { type?: string; name?: string; input?: Record<string, unknown> }[]
      }
    }>(line)
    if (!entry) {
      continue
    }
    if (entry.type === "ai-title" && entry.aiTitle && !agent) {
      session.title = entry.aiTitle
    }
    if (entry.cwd) {
      session.project = entry.cwd.split("/").pop() || "~"
    }
    const message = entry.message
    if (entry.type !== "assistant" || !message) {
      continue
    }
    const at = entry.timestamp ? Date.parse(entry.timestamp) : 0
    session.updated = Math.max(session.updated, at)
    if (message.model && !message.model.startsWith("<")) {
      session.model = message.model
    }
    for (const block of message.content ?? []) {
      if (block.type === "tool_use" && block.name) {
        session.activity = describe(block.name, block.input)
      }
    }
    const usage = message.usage
    if (usage && message.id) {
      const fresh = usage.input_tokens ?? 0
      const read = usage.cache_read_input_tokens ?? 0
      const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
      const written = usage.cache_creation_input_tokens ?? 0
      session.context = fresh + read + written
      session.window = 1_000_000
      // A streamed message is logged once a block, each with the usage so far: the last one counts.
      if (at >= today) {
        messages.set(message.id, [fresh, read, written - hour, hour, usage.output_tokens ?? 0, at])
      }
    }
  }
  const prices = priceOf(session.model)
  let input = 0
  let cached = 0
  let written = 0
  let output = 0
  let cost = 0
  for (const [fresh = 0, read = 0, minutes = 0, hour = 0, out = 0] of messages.values()) {
    input += fresh
    cached += read
    written += minutes + hour
    output += out
    if (prices) {
      cost +=
        (fresh * (prices[0] ?? 0) +
          out * (prices[1] ?? 0) +
          read * (prices[2] ?? 0) +
          minutes * (prices[3] ?? 0) +
          hour * (prices[4] ?? 0)) /
        1e6
    }
  }
  Object.assign(session, { input, cached, written, output, cost })
}

function readCodex(path: string) {
  const session =
    sessions.get(path) ??
    ({
      path,
      app: "Codex",
      title: "",
      project: "",
      model: "",
      agent: false,
      activity: "",
      updated: 0,
      input: 0,
      cached: 0,
      written: 0,
      output: 0,
      cost: 0,
      context: 0,
      window: 0,
    } satisfies CloudSession)
  sessions.set(path, session)
  // Codex logs running totals: today's share is the latest less the last one before midnight.
  const lines = newLines(path)
  const totals = readers.get(path)?.messages ?? new Map<string, number[]>()
  const today = midnight()
  for (const line of lines) {
    const entry = json<{
      timestamp?: string
      type?: string
      payload?: {
        type?: string
        cwd?: string
        model?: string
        name?: string
        arguments?: string
        input?: string
        role?: string
        content?: { type?: string; text?: string }[]
        info?: {
          total_token_usage?: {
            input_tokens?: number
            cached_input_tokens?: number
            output_tokens?: number
          }
          last_token_usage?: { input_tokens?: number }
          model_context_window?: number
        } | null
        rate_limits?: {
          primary?: { used_percent?: number; window_minutes?: number; resets_at?: number }
          plan_type?: string
        } | null
      }
    }>(line)
    const payload = entry?.payload
    if (!entry || !payload) {
      continue
    }
    const at = entry.timestamp ? Date.parse(entry.timestamp) : 0
    if (payload.cwd) {
      session.project = payload.cwd.split("/").pop() || "~"
    }
    if (entry.type === "turn_context" && payload.model) {
      session.model = payload.model
    }
    if (payload.type === "message" && payload.role === "user" && !session.title) {
      const said = (payload.content ?? [])
        .map((part) => part.text ?? "")
        .join(" ")
        .trim()
      if (said && !said.startsWith("#") && !said.startsWith("<")) {
        session.title = said.split("\n")[0] ?? said
      }
    }
    if ((payload.type === "function_call" || payload.type === "custom_tool_call") && payload.name) {
      const input = payload.input ?? payload.arguments ?? ""
      const parsed = json<Record<string, unknown>>(input)
      session.activity = describe(payload.name, parsed ?? input)
      session.updated = Math.max(session.updated, at)
    }
    if (payload.type === "token_count" && payload.info?.total_token_usage) {
      const total = payload.info.total_token_usage
      const values = [
        total.input_tokens ?? 0,
        total.cached_input_tokens ?? 0,
        total.output_tokens ?? 0,
      ]
      totals.set(at < today ? "before" : "latest", values)
      session.context = payload.info.last_token_usage?.input_tokens ?? session.context
      session.window = payload.info.model_context_window ?? session.window
      session.updated = Math.max(session.updated, at)
      const limit = payload.rate_limits
      if (limit?.primary) {
        codexLimit.used = limit.primary.used_percent ?? 0
        codexLimit.window = limit.primary.window_minutes ?? 0
        codexLimit.resets = (limit.primary.resets_at ?? 0) * 1000
        codexLimit.plan = limit.plan_type ?? codexLimit.plan
        codexLimit.seen = true
      }
    }
  }
  const before = totals.get("before") ?? [0, 0, 0]
  const latest = totals.get("latest") ?? before
  const input = Math.max(0, (latest[0] ?? 0) - (before[0] ?? 0))
  const cached = Math.max(0, (latest[1] ?? 0) - (before[1] ?? 0))
  Object.assign(session, {
    // Codex counts cached tokens inside its input; here input is only the fresh part.
    input: Math.max(0, input - cached),
    cached,
    output: Math.max(0, (latest[2] ?? 0) - (before[2] ?? 0)),
  })
}

function sampleCloud() {
  const today = midnight()
  for (const project of listDir(CLAUDE_PROJECTS)) {
    const dir = `${CLAUDE_PROJECTS}/${project}`
    for (const name of listDir(dir)) {
      if (name.endsWith(".jsonl")) {
        const path = `${dir}/${name}`
        if (modified(path) >= today) {
          readClaude(path, false)
        }
      } else if (!name.includes(".")) {
        const agents = `${dir}/${name}/subagents`
        for (const agent of listDir(agents)) {
          const path = `${agents}/${agent}`
          if (agent.endsWith(".jsonl") && modified(path) >= today) {
            readClaude(path, true)
          }
        }
      }
    }
  }
  // Codex files by the day they started: today's and yesterday's can still be running.
  for (const offset of [0, 1]) {
    const day = localTime(today - offset * 86400000)
    const dir = `${CODEX_SESSIONS}/${day.year}/${String(day.month + 1).padStart(2, "0")}/${String(day.day).padStart(2, "0")}`
    for (const name of listDir(dir)) {
      const path = `${dir}/${name}`
      if (name.endsWith(".jsonl") && modified(path) >= today) {
        readCodex(path)
      }
    }
  }
  // Yesterday's sessions leave the list at midnight.
  for (const [path, session] of sessions) {
    if (modified(path) < today && session.updated < today) {
      sessions.delete(path)
      readers.delete(path)
    }
  }
  const output = [...sessions.values()].reduce((sum, session) => sum + session.output, 0)
  const at = now()
  if (cloudOutput >= 0 && cloudSampledAt) {
    pushHistory(
      cloudFlow,
      (Math.max(0, output - cloudOutput) / Math.max(0.001, (at - cloudSampledAt) / 1000)) * 60,
    )
  }
  cloudOutput = output
  cloudSampledAt = at
}

/** What the local models wrote, priced as if Claude Sonnet 5.5 had: what running them saved. */
function localSavings() {
  let out = 0
  let fresh = 0
  let reused = 0
  for (const model of models.values()) {
    out += model.metrics.get("tokens_predicted_total") ?? 0
    fresh += model.metrics.get("prompt_tokens_total") ?? 0
    reused += model.metrics.get("prompt_tokens_cached_total") ?? 0
  }
  return { out, cost: (fresh * 2 + reused * 0.1 + out * 10) / 1e6 }
}

export { cloudFlow, codexLimit, localSavings, priceOf, sampleCloud, sessions, SHOW_CLOUD }
