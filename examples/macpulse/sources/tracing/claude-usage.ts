import { runSecret } from "../../core/io.ts"

// What a Claude Code session has cost in tokens, from its transcript. Each assistant record names
// its model and message id at the head of the line, before anything said, and carries the API's
// usage after the content; Claude Code writes one record per content block, all with the same
// message id and usage, so a message is counted once. Only those numbers, the model's name and the
// names of tools asked for are read, never the text, tool inputs or results.

/** One Claude Code transcript's token usage, summed over the messages read, and its last tools. */
interface ClaudeUsage {
  /** The model of the newest message, like "claude-opus-4-5"; "" until one is read. */
  model: string
  /** Prompt tokens read anew, written to the cache, and read from it. */
  input: number
  created: number
  cached: number
  output: number
  messages: number
  /** The last tools asked for, oldest first: a name and when. */
  tools: { name: string; at: number }[]
}

/** Each transcript's usage, by its path. */
const claudeUsage = new Map<string, ClaudeUsage>()

// The message ids and tool ids already counted for each transcript, so overlapping tails add once.
const seen = new Map<string, { messages: Set<string>; tools: Set<string> }>()

const TOOLS_KEPT = 12

const HEAD =
  /^\{"parentUuid":(?:null|"[^"]*"),"isSidechain":(?:true|false),"message":\{"model":"([\w.:@-]{1,80})","id":"([\w-]{1,80})"/
const USAGE_AT = '"usage":{"input_tokens":'
const USAGE =
  /^"usage":\{"input_tokens":(\d{1,12}),"cache_creation_input_tokens":(\d{1,12}),"cache_read_input_tokens":(\d{1,12}),"output_tokens":(\d{1,12})/
const STAMP = /"type":"assistant","uuid":"[\w-]+","timestamp":"([^"]+)"/
const TOOL_USE = /\{"type":"tool_use","id":"([\w-]{1,80})","name":"([\w.:-]{1,80})"/g

// The same two shapes for grep -o over the whole file: a head, then its usage on the next line.
const SCAN =
  '"message":\\{"model":"[A-Za-z0-9_.:@-]{1,80}","id":"[A-Za-z0-9_-]{1,80}"|"usage":\\{"input_tokens":[0-9]+,"cache_creation_input_tokens":[0-9]+,"cache_read_input_tokens":[0-9]+,"output_tokens":[0-9]+'
const SCAN_HEAD = /^"message":\{"model":"([\w.:@-]{1,80})","id":"([\w-]{1,80})"$/
const SCAN_USAGE =
  /^"usage":\{"input_tokens":(\d{1,12}),"cache_creation_input_tokens":(\d{1,12}),"cache_read_input_tokens":(\d{1,12}),"output_tokens":(\d{1,12})$/

function blankUsage() {
  const usage: ClaudeUsage = {
    model: "",
    input: 0,
    created: 0,
    cached: 0,
    output: 0,
    messages: 0,
    tools: [],
  }
  return usage
}

function entryOf(path: string) {
  const usage = claudeUsage.get(path) ?? blankUsage()
  claudeUsage.set(path, usage)
  const ids = seen.get(path) ?? { messages: new Set<string>(), tools: new Set<string>() }
  seen.set(path, ids)
  return { usage, ids }
}

function add(usage: ClaudeUsage, numbers: (string | undefined)[]) {
  usage.input += Number(numbers[0] ?? 0)
  usage.created += Number(numbers[1] ?? 0)
  usage.cached += Number(numbers[2] ?? 0)
  usage.output += Number(numbers[3] ?? 0)
  usage.messages++
}

/**
 * Adds the messages in some transcript lines that weren't counted yet to `path`'s usage, and
 * notes the tools they asked for. Returns how many of the lines' messages were new and how many
 * were already counted.
 */
function readUsage(path: string, lines: string) {
  const { usage, ids } = entryOf(path)
  let fresh = 0
  let known = 0
  for (const line of lines.split("\n")) {
    const head = line.match(HEAD)
    if (!head) {
      continue
    }
    const id = head[2] ?? ""
    // The usage follows the content: its last unescaped key is the message's own.
    const at = line.lastIndexOf(USAGE_AT)
    const numbers = at >= 0 ? line.slice(at).match(USAGE) : null
    if (numbers && !ids.messages.has(id)) {
      ids.messages.add(id)
      add(usage, numbers.slice(1))
      fresh++
    } else if (numbers) {
      known++
    }
    usage.model = head[1] ?? usage.model
    const when = Date.parse(line.match(STAMP)?.[1] ?? "") || 0
    for (const use of line.matchAll(TOOL_USE)) {
      const tool = use[1] ?? ""
      if (tool && !ids.tools.has(tool)) {
        ids.tools.add(tool)
        usage.tools.push({ name: use[2] ?? "", at: when })
      }
    }
  }
  if (usage.tools.length > TOOLS_KEPT) {
    usage.tools = usage.tools.slice(-TOOLS_KEPT)
  }
  return { fresh, known }
}

/** Adds up a whole transcript's usage from grep's matches: each head, then its usage. */
function readScan(path: string, matches: string) {
  const { usage, ids } = entryOf(path)
  let id = ""
  let model = ""
  for (const line of matches.split("\n")) {
    const head = line.match(SCAN_HEAD)
    if (head) {
      model = head[1] ?? ""
      id = head[2] ?? ""
      continue
    }
    const numbers = line.match(SCAN_USAGE)
    if (numbers && id) {
      if (!ids.messages.has(id)) {
        ids.messages.add(id)
        add(usage, numbers.slice(1))
      }
      usage.model = model || usage.model
      id = ""
    }
  }
}

/**
 * Counts a transcript's usage after its end was read: the whole file once, the first time it's
 * seen or when the end read shares nothing with what was counted, and then only the new end.
 */
async function noteUsage(path: string, tail: string) {
  if (!path) {
    return
  }
  const first = !claudeUsage.has(path)
  const { fresh, known } = readUsage(path, tail)
  if (first || (fresh && !known && (seen.get(path)?.messages.size ?? 0) > fresh)) {
    readScan(path, await runSecret("grep", ["-oE", SCAN, path]))
  }
}

/** Forgets the transcripts no session reads any more. */
function pruneUsage(paths: Set<string>) {
  for (const path of claudeUsage.keys()) {
    if (!paths.has(path)) {
      claudeUsage.delete(path)
      seen.delete(path)
    }
  }
}

/** The share of a usage's prompt tokens that came from the cache, 0 to 1. */
function cachedShare(usage: ClaudeUsage) {
  const prompt = usage.input + usage.created + usage.cached
  return prompt ? usage.cached / prompt : 0
}

export {
  cachedShare,
  type ClaudeUsage,
  claudeUsage,
  noteUsage,
  pruneUsage,
  readScan,
  readUsage,
  SCAN,
}
