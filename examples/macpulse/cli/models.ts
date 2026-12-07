import { sampleOnce } from "../app.ts"
import { actMode } from "../core/io.ts"
import { bytes, compactDuration } from "../core/format.ts"
import { unload, unloadingOf } from "../sources/models/access.ts"
import { sampleModels } from "../sources/models/discover.ts"
import { type LocalModel } from "../sources/models/model.ts"
import { statusOf } from "../sources/models/status.ts"
import { speedStats } from "../sources/speed.ts"
import { clientsOf } from "../sources/tracing/clients.ts"
import {
  ask,
  bad,
  type Choice,
  confirmPrompt,
  good,
  INDENT,
  type Line,
  PLAIN,
  quiet,
  say,
  selectPrompt,
  STRONG,
  VALUE,
} from "./prompts.ts"
import { loaded, memoryOf } from "./status.ts"

function details(model: LocalModel) {
  const [label, color] = statusOf(model)
  const letGo = unloadingOf(model)
  const facts: [string, string][] = [
    [
      "engine",
      [model.engine, model.owner === model.engine ? "" : `in ${model.owner}`]
        .filter(Boolean)
        .join(" "),
    ],
    [
      "model",
      [model.params, model.quant, model.vision ? "vision" : "", model.kind]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      "memory",
      `${bytes(memoryOf(model))}${model.size && model.rss ? ` · ${bytes(model.size)} on disk` : ""}`,
    ],
    [
      "context",
      model.ctx
        ? `${model.ctx.toLocaleString("en-US")} tokens${model.maxCtx ? ` of ${model.maxCtx.toLocaleString("en-US")}` : ""}`
        : "",
    ],
    [
      "cache",
      [
        model.kv && `KV ${model.kv}`,
        model.flash ? "flash-attn" : "",
        model.spec && `spec ${model.spec}`,
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      "serving",
      [
        model.endpoint,
        model.pid ? `pid ${model.pid}` : "",
        model.uptime ? `up ${compactDuration(model.uptime)}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    ["connected", clientsOf(model)],
    ["unload", letGo.reason ? "not supported" : `${letGo.label.toLowerCase()}: ${letGo.note}`],
  ]
  const speed = speedStats(model)
  if (speed) {
    facts.push([
      "speed",
      `${speed.typical.toFixed(1)} tok/s typical · best ${speed.best.rate.toFixed(1)} · ${speed.runs.length} runs`,
    ])
  } else if (model.lastRate) {
    facts.push(["speed", `${model.lastRate.toFixed(1)} tok/s last run`])
  }
  for (const note of model.notes) {
    facts.push(["", note])
  }
  const pad = " ".repeat(INDENT)
  const lines: Line[] = [
    [
      [pad, PLAIN],
      ["● ", { fg: color }],
      [model.name, STRONG],
      ["  ", PLAIN],
      [label, { fg: color }],
    ],
  ]
  for (const [name, value] of facts) {
    if (value) {
      lines.push([
        [pad, PLAIN],
        [name.padEnd(VALUE - INDENT), quiet],
        [value, PLAIN],
      ])
    }
  }
  return lines
}

/** Picks a loaded model, then shows it or lets it go. */
async function manageModels() {
  await sampleOnce()
  const list = loaded()
  const pad = " ".repeat(INDENT)
  if (!list.length) {
    await say([
      [
        [pad, PLAIN],
        ["No local models loaded: Ollama, LM Studio, oMLX, llama.cpp and MLX are quiet.", quiet],
      ],
    ])
    return 0
  }
  const items: Choice[] = list.map((model) => ({
    value: model.id,
    label: model.name,
    note: `${model.owner} · ${bytes(memoryOf(model))} · ${statusOf(model)[0]}`,
  }))
  const id = await ask<string>((done) => selectPrompt("Model", items, done))
  const model = list.find((candidate) => candidate.id === id)
  if (!model) {
    return 130
  }
  const letGo = unloadingOf(model)
  const mode = actMode()
  const actions: Choice[] = [
    { value: "details", label: "Show details", note: "" },
    {
      value: "unload",
      label: letGo.label,
      note: letGo.reason
        ? "not supported"
        : `${letGo.note}${mode === "dry-run" ? " (dry run)" : mode === "fixture" ? " (fixture: recorded)" : ""}`,
    },
  ]
  const action = await ask<string>((done) => selectPrompt("Action", actions, done))
  if (action === null) {
    return 130
  }
  if (action === "details") {
    await say(details(model))
    return 0
  }
  if (letGo.reason) {
    await say([
      [
        [pad, PLAIN],
        ["✗ ", bad],
        [letGo.reason, PLAIN],
      ],
    ])
    return 1
  }
  const go = await ask<boolean>((done) =>
    confirmPrompt("Confirm", `${letGo.label} ${model.name}`, false, done),
  )
  if (!go) {
    return go === null ? 130 : 0
  }
  const result = await unload(model)
  if (result.mode === "real") {
    await sampleModels()
  }
  await say([
    [
      [pad, PLAIN],
      [result.ok ? "✓ " : "✗ ", result.ok ? good : bad],
      [result.text, PLAIN],
    ],
  ])
  return result.ok ? 0 : 1
}

export { manageModels }
