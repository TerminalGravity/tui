import { etimeSeconds, json } from "../../core/format.ts"
import { run } from "../../core/io.ts"
import { processArgs } from "../processes.ts"
import { footprints } from "../system/footprints.ts"
import { openLlama, pollLlama } from "./llama.ts"
import { LMS, sampleLmStudio } from "./lmstudio.ts"
import { openMlx } from "./mlx.ts"
import { flagOf, installed, models } from "./model.ts"
import { OLLAMA, sampleOllama } from "./ollama.ts"
import { omlx, sampleOmlx } from "./omlx.ts"
import { isStudioWorker, placeStudioModel, sampleUnsloth, unsloth, workers } from "./unsloth.ts"

let modelTick = 0

async function sampleInstalled() {
  const [tags, lms] = await Promise.all([
    run("curl", ["-s", "-m", "1", `${OLLAMA}/api/tags`]),
    run(LMS, ["ls", "--json"]),
  ])
  const ollama = json<{ models?: unknown[] }>(tags)?.models
  if (ollama) {
    installed.set("Ollama", ollama.length)
  }
  const studio = json<unknown[]>(lms)
  if (Array.isArray(studio)) {
    installed.set("LM Studio", studio.length)
  }
}

async function sampleModels() {
  const out = await run("ps", ["-Ao", "pid=,etime=,pcpu=,rss=,args="])
  for (const model of models.values()) {
    model.seen = false
  }
  processArgs.clear()
  let ollama = false
  let studio = false
  omlx.pid = 0
  unsloth.seen = false
  workers.clear()
  const opening: Promise<void>[] = []
  for (const line of out.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.*)$/)
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    const command = match[5] ?? ""
    processArgs.set(pid, command)
    const args = command.split(/\s+/)
    const exe = args[0] ?? ""
    ollama ||= exe.endsWith("/ollama") && args[1] === "serve"
    ollama ||= exe.endsWith("Ollama.app/Contents/MacOS/Ollama")
    studio ||= command.includes("LM Studio.app/Contents/MacOS/LM Studio")
    if (/unsloth studio/.test(command)) {
      unsloth.port = Number(flagOf(args, "-p", "--port")) || 8888
      unsloth.host = flagOf(args, "-H", "--host") || "127.0.0.1"
      unsloth.seen = true
      unsloth.pid = pid
    } else if (isStudioWorker(command)) {
      workers.set(pid, {
        uptime: etimeSeconds(match[2] ?? "0"),
        cpu: Number(match[3]),
        rss: Math.max(Number(match[4]) * 1024, footprints.get(pid)?.memory ?? 0),
      })
    }
    let id = ""
    if (exe === "omlx-server" || exe.endsWith("/omlx-server")) {
      omlx.pid = pid
      omlx.uptime = etimeSeconds(match[2] ?? "0")
      omlx.cpu = Number(match[3])
      omlx.rss = Math.max(Number(match[4]) * 1024, footprints.get(pid)?.memory ?? 0)
      continue
    }
    if (
      (exe.endsWith("llama-server") || exe.endsWith("llamafile")) &&
      args.some((arg) => arg === "--model" || arg === "-m")
    ) {
      id = `llama:${pid}`
      if (!models.has(id)) {
        opening.push(openLlama(id, pid, args))
      }
    } else if (
      /mlx_(lm|vlm)[. ]server/.test(command) ||
      (/python/i.test(exe) &&
        /mlx/i.test(command) &&
        Math.max(Number(match[4]) * 1024, footprints.get(pid)?.memory ?? 0) > 512 * 1024 ** 2)
    ) {
      id = `mlx:${pid}`
      if (!models.has(id)) {
        openMlx(id, pid, args, command)
      }
    }
    const model = models.get(id)
    if (model) {
      model.seen = true
      model.uptime = etimeSeconds(match[2] ?? "0")
      model.cpu = Number(match[3])
      model.rss = Number(match[4]) * 1024
      if (model.engine === "MLX") {
        model.status = model.cpu > 15 ? "busy" : "idle"
      }
    }
  }
  await Promise.all(opening)
  const asks: Promise<void>[] = []
  if (ollama) {
    asks.push(sampleOllama())
  }
  if (omlx.pid) {
    asks.push(sampleOmlx())
  }
  // LM Studio's CLI costs a tenth of a second of CPU to ask, so it's asked every five seconds.
  if (studio && modelTick % 5 === 0) {
    asks.push(sampleLmStudio())
  } else if (studio) {
    for (const model of models.values()) {
      model.seen ||= model.owner === "LM Studio"
    }
  }
  if (modelTick % 30 === 0) {
    asks.push(sampleInstalled())
  }
  if (unsloth.port && modelTick % 5 === 0) {
    asks.push(sampleUnsloth())
  } else if (unsloth.port) {
    for (const model of models.values()) {
      model.seen ||= model.id.startsWith("unsloth:")
    }
  }
  modelTick++
  await Promise.all(asks)
  await placeStudioModel()
  if (!unsloth.seen) {
    unsloth.port = 0
  }
  for (const [id, model] of models) {
    if (!model.seen) {
      models.delete(id)
    }
  }
  await Promise.all(
    [...models.values()]
      .filter((model) => model.engine === "llama.cpp" && model.pid)
      .map(pollLlama),
  )
}

export { sampleModels }
