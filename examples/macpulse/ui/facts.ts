import { truncate } from "../../../packages/tui/src/index.ts"
import { now } from "../core/clock.ts"
import { big, bytes, compactDuration, short, shortModel, tokens } from "../core/format.ts"
import { type AppUsage, info, state } from "../core/state.ts"
import { localSavings, priceOf, sessions } from "../sources/cloud.ts"
import { models } from "../sources/models/model.ts"
import { browsers } from "../sources/tracing/browsers.ts"

// Facts, worked out from what's sampled.

/** Which fact is up, since when, and whether f asked for the next. */
const fact = { index: 0, changed: 0, skip: false }

/** The bits each weight is stored at, from its quant's name: oQ8e and 8bit are 8, Q4_K_M 4, bf16 16. 0 when it doesn't say. */
function quantBits(quant: string) {
  if (/^(bf|fp|f)16$/i.test(quant)) {
    return 16
  }
  const bits = Number(
    quant.match(/^[oi]?q(\d+)/i)?.[1] ?? quant.match(/^(\d+)[-_]?bits?$/i)?.[1] ?? 0,
  )
  return bits >= 1 && bits <= 16 ? bits : 0
}

/** A size like `35B`, `7.6B` or `500M` as a count; 0 when it isn't one. */
function countOf(value: string) {
  const match = value.match(/^(\d+(?:\.\d+)?)([BM])$/i)
  if (!match) {
    return 0
  }
  return Number(match[1]) * ((match[2] ?? "").toUpperCase() === "B" ? 1e9 : 1e6)
}

/**
 * How a model's weights are stored, from its quant and its parameters; a mixture of experts like
 * `35B-A3B` has 35B in all and 3B at work on each token. The bits each weight takes in memory,
 * scales and all, only when the size bears the quant out: a loaded size can hold more than weights.
 */
function weightsFact(name: string, quant: string, params: string, size: number) {
  const bits = quantBits(quant)
  const [total = "", active = ""] = params.split(/-A/i)
  const count = countOf(total)
  if (!bits || !count) {
    return ""
  }
  const working = active && countOf(active) ? `, and only ${active} of them work on each token` : ""
  if (bits === 16) {
    return `${name} keeps its ${total} parameters at the full 16 bits each${working}.`
  }
  const each = size ? (size * 8) / count : 0
  const measured =
    each >= bits && each <= bits + 1.5
      ? ` (${each.toFixed(1)} bits with the scales that go with them)`
      : ""
  return `${name} stores its ${total} parameters at ${bits} bits each${measured}, not the original 16${working}.`
}

/** The app using the most CPU now, or none when nothing is busy. */
function busiestOnCpu() {
  let top: AppUsage | null = null
  for (const app of state.procs) {
    if (app.cpu >= 1 && (!top || app.cpu > top.cpu)) {
      top = app
    }
  }
  return top
}

function facts() {
  const uptime = now() / 1000 - info.boot
  const list: string[] = []
  list.push(
    `Light has traveled ${((uptime * 299792.458) / 149597870.7).toFixed(0)} AU since you last rebooted.`,
  )
  list.push(
    `The Earth has spun ${((uptime / 86164.1) * 360).toFixed(0)}° under this Mac since it booted.`,
  )
  list.push(
    `${bytes(info.memory, 0)} of RAM is ${big(info.memory / 4096)} Apollo Guidance Computers' worth of erasable memory.`,
  )
  if (state.disk.free) {
    list.push(
      `Free disk: ${bytes(state.disk.free)} — that's ${big(state.disk.free / 1474560)} 3.5" floppies.`,
    )
  }
  if (state.net.rxTotal) {
    list.push(
      `Downloaded since boot: ${bytes(state.net.rxTotal)}, or ${big(state.net.rxTotal / 1_276_201)} copies of Moby-Dick.`,
    )
  }
  if (state.battery.present && state.battery.health) {
    const health = state.battery.health * 100
    list.push(
      `Battery holds ${health.toFixed(1)}% of its design capacity after ${state.battery.cycles} cycles${health > 100 ? " — better than new!" : "."}`,
    )
  }
  if (info.pixels) {
    list.push(
      `Your ${info.display} display has ${big(info.pixels)} pixels for the GPU to keep painted.`,
    )
  }
  if (info.gpuCores) {
    list.push(
      `The GPU's ${info.gpuCores} cores have ${bytes(state.gpu.memory)} of unified memory in use right now.`,
    )
  }
  // The loaded models: what they're doing, put in terms a person can picture. A token is about
  // three quarters of a word, a paperback page about 250 words, a fast typist about 1.3 tokens a second.
  const system = list.splice(0)
  const loaded = [...models.values()]
  if (loaded.length > 1) {
    const weights = loaded.reduce((sum, model) => sum + model.size, 0)
    list.push(
      `${loaded.length} models are loaded at once: ${bytes(weights)} of weights sitting in unified memory, ${((weights / info.memory) * 100).toFixed(0)}% of all your RAM.`,
    )
  }
  for (const model of loaded) {
    const name = model.name
    const metric = (key: string) => model.metrics.get(key) ?? 0
    const out = metric("tokens_predicted_total")
    if (out) {
      list.push(
        `${name} has written ${short(out)} tokens this session — roughly ${short(out * 0.75)} words, or ${((out * 0.75) / 250).toFixed(0)} paperback pages.`,
      )
    }
    for (const slot of model.slots) {
      if (!slot.busy) {
        continue
      }
      const used = slot.prompt + slot.decoded
      const pages = (used * 0.75) / 250
      list.push(
        slot.decoded > 0
          ? `Right now ${name} is ${short(slot.decoded)} tokens into a reply, with ${short(slot.prompt)} tokens of conversation behind it — about ${pages.toFixed(0)} pages it's keeping in mind.`
          : `Right now ${name} is reading a ${short(slot.prompt)}-token prompt (about ${pages.toFixed(0)} pages), ${short(slot.cached)} of it already cached from last time.`,
      )
      if (slot.ctx) {
        list.push(
          `That conversation fills ${((used / slot.ctx) * 100).toFixed(1)}% of ${name}'s ${tokens(slot.ctx)} window: room for about ${short(((slot.ctx - used) * 0.75) / 250)} more pages before it has to forget.`,
        )
      }
    }
    const speed = model.rate || model.lastRate
    if (speed) {
      list.push(
        `At ${speed.toFixed(0)} tok/s, ${name} writes about ${(speed / 1.3).toFixed(0)}× faster than a fast typist, a paperback page every ${(250 / 0.75 / speed).toFixed(1)}s.`,
      )
    }
    const seconds = metric("prompt_seconds_total")
    const prefill = seconds > 0 ? metric("prompt_tokens_total") / seconds : 0
    if (prefill > 1) {
      list.push(
        `${name} reads at ${short(prefill)} tok/s: a 300-page novel (~100K tokens) in ${(100_000 / prefill).toFixed(0)} seconds.`,
      )
    }
    const reused = metric("prompt_tokens_cached_total")
    if (reused && prefill > 1) {
      list.push(
        `${name}'s prompt cache has reused ${short(reused)} tokens, saving about ${compactDuration(reused / prefill)} of rereading.`,
      )
    }
    const accepted = metric("spec_decode_num_accepted_tokens_total")
    const drafted = metric("spec_decode_num_draft_tokens_total")
    if (accepted && drafted) {
      list.push(
        `${name}'s ${model.spec || "draft"} drafter guessed ${short(accepted)} of ${short(drafted)} tokens right (${((accepted / drafted) * 100).toFixed(0)}%): that's ${out ? ((accepted / out) * 100).toFixed(0) : "?"}% of everything it wrote, nearly free.`,
      )
    }
    const weights = weightsFact(model.name, model.quant, model.params, model.size)
    if (weights) {
      list.push(weights)
    } else if (model.size && !model.params) {
      list.push(
        `${name} weighs ${bytes(model.size)}: ${big(model.size / 1474560)} floppies of pure weights.`,
      )
    }
    if (model.maxCtx > model.ctx && model.ctx) {
      list.push(
        `${name} could hold ${tokens(model.maxCtx)} tokens of context (~${short((model.maxCtx * 0.75) / 250)} pages) but is loaded with ${tokens(model.ctx)}.`,
      )
    }
    const unloads = model.notes.find((note) => note.startsWith("unloads in"))
    if (unloads) {
      list.push(
        `${name} ${unloads.replace("unloads", "goes back to disk")} unless someone talks to it.`,
      )
    }
  }

  const cloud = [...sessions.values()]
  const cloudOut = cloud.reduce((sum, session) => sum + session.output, 0)
  const cloudCost = cloud.reduce((sum, session) => sum + session.cost, 0)
  if (cloudOut) {
    list.push(
      `Cloud agents wrote ${short(cloudOut)} tokens today${cloudCost >= 0.01 ? `, about $${cloudCost.toFixed(2)} at API list prices` : ""}: roughly ${((cloudOut * 0.75) / 250).toFixed(0)} pages.`,
    )
  }
  // What the cache saved: every cached token billed at the cache price instead of full input.
  let cacheSaved = 0
  for (const session of cloud) {
    const prices = priceOf(session.model)
    if (prices) {
      cacheSaved += (session.cached * ((prices[0] ?? 0) - (prices[2] ?? 0))) / 1e6
    }
  }
  if (cacheSaved >= 0.01) {
    list.push(`Prompt caching saved your cloud sessions about $${cacheSaved.toFixed(2)} today.`)
  }
  const busiest = cloud.toSorted((a, b) => b.output - a.output)[0]
  if (busiest?.output) {
    list.push(
      `The chattiest cloud session today is "${truncate(busiest.title || busiest.project, 40)}" (${shortModel(busiest.model)}), ${short(busiest.output)} tokens out.`,
    )
  }
  const saved = localSavings()
  if (saved.out && saved.cost >= 0.01) {
    list.push(
      `Your local models wrote ${short(saved.out)} tokens that would have cost about $${saved.cost.toFixed(2)} on Claude Sonnet 5.5.`,
    )
  }
  if (browsers.sessions) {
    const count = browsers.sessions
    const agents = [
      ...new Set(browsers.groups.map((group) => group.agent.replace(/ \(bg\)$/, ""))),
    ].filter((agent) => agent !== "unknown")
    const who =
      agents.length > 1 ? `${agents.slice(0, -1).join(", ")} and ${agents.at(-1)}` : agents[0]
    list.push(
      `${count} headless Chrome${count === 1 ? " is" : "s are"} browsing${who ? ` for ${who}` : ""} right now (${bytes(browsers.memory)}).`,
    )
  }
  const onCpu = busiestOnCpu()
  if (state.processCount && onCpu) {
    list.push(
      `${state.processCount} processes are alive. The busiest on the CPU is ${onCpu.model || onCpu.name}, at ${onCpu.cpu.toFixed(0)}%.`,
    )
  }
  const about = list.splice(0)

  if (state.mem.swapUsed > 1024 ** 3) {
    list.push(`${bytes(state.mem.swapUsed)} is swapped out: your SSD is moonlighting as RAM.`)
  }
  about.push(...list)
  // Three live facts to each bit of trivia, so what the models are doing comes round often; each
  // fact shows once before the list starts again.
  const mixed: string[] = []
  let trivia = 0
  for (let at = 0; at < about.length; at++) {
    mixed.push(about[at] ?? "")
    if (at % 3 === 2 && trivia < system.length) {
      mixed.push(system[trivia++] ?? "")
    }
  }
  mixed.push(...system.slice(trivia))
  return mixed
}

export { busiestOnCpu, fact, facts, quantBits, weightsFact }
