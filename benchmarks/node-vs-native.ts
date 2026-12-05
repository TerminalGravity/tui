import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Compare the same tui programs compiled with scriptc and run with Node.js.
 *
 * Run with `pnpm bench:node-vs-native` (or `node benchmarks/node-vs-native.ts
 * --quick`). It builds the native binaries with the pinned scriptc, then runs
 * Node and native interleaved in a real pty and prints markdown tables. Needs
 * python3 for the pty helper, as the prompt tests do.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const buildDir = join(root, "build", "node-vs-native")
const helper = join(root, "benchmarks", "pty-measure.py")
const scriptc = join(root, "node_modules", ".bin", "scriptc")
const execPath = process.execPath

const args = process.argv.slice(2)
const quick = args.includes("--quick")
const runs = numberArg("--runs", quick ? 3 : 30)
const samples = numberArg("--samples", quick ? 2 : 5)

function numberArg(name: string, fallback: number) {
  const at = args.indexOf(name)
  const given = at >= 0 ? Number(args[at + 1]) : NaN
  return Number.isFinite(given) && given > 0 ? Math.floor(given) : fallback
}

interface Program {
  name: string
  file: string
}

const apps: Program[] = [
  { name: "hello", file: "examples/hello.ts" },
  { name: "chat", file: "examples/chat.ts" },
  { name: "table-10k", file: "benchmarks/programs/table10k.ts" },
]
const workloads: Program[] = [
  { name: "animation", file: "benchmarks/programs/anim.ts" },
  { name: "stream-10k", file: "benchmarks/programs/stream10k.ts" },
]
const frameProgram: Program = { name: "scroll-10k", file: "benchmarks/programs/frames.ts" }

function run(command: string, argv: string[], options: { env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(command, argv, {
    cwd: root,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    timeout: 120000,
  })
  if (result.status !== 0) {
    throw new Error(
      `${command} ${argv.join(" ")} failed (${result.status}): ${String(result.stderr).slice(0, 400)}`,
    )
  }
  return String(result.stdout)
}

function build(program: Program, strip = false) {
  const out = join(buildDir, strip ? `${program.name}-strip` : program.name)
  run(scriptc, ["build", program.file, ...(strip ? ["--strip"] : []), "-o", out])
  return out
}

function pty(
  mode: string,
  command: string[],
  options: {
    env?: NodeJS.ProcessEnv
    cols?: number
    rows?: number
    warm?: number
    duration?: number
  } = {},
) {
  const argv = [
    helper,
    "--mode",
    mode,
    "--cols",
    String(options.cols ?? 120),
    "--rows",
    String(options.rows ?? 40),
    "--warm",
    String(options.warm ?? 0.5),
    "--duration",
    String(options.duration ?? 2),
    "--",
    ...command,
  ]
  return JSON.parse(run("python3", argv, { env: options.env })) as Record<string, number | string>
}

interface Stats {
  runs: number
  median: number
  min: number
  max: number
}

function stats(values: number[]): Stats {
  const sorted = values.toSorted((a, b) => a - b)
  return {
    runs: sorted.length,
    median: sorted[Math.floor(sorted.length / 2)] ?? 0,
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  }
}

function interleaved(
  count: number,
  native: () => number,
  node: () => number,
): { native: Stats; node: Stats } {
  const nativeValues: number[] = []
  const nodeValues: number[] = []
  for (let index = 0; index < count; index++) {
    const order = index % 2 === 0 ? [native, node] : [node, native]
    for (const measure of order) {
      const value = measure()
      if (measure === native) {
        nativeValues.push(value)
      } else {
        nodeValues.push(value)
      }
    }
  }
  return { native: stats(nativeValues), node: stats(nodeValues) }
}

function cell(statsValue: Stats, digits: number, unit: string, bold = false) {
  const value = `${statsValue.median.toFixed(digits)} ${unit} (${statsValue.min.toFixed(digits)}–${statsValue.max.toFixed(digits)})`
  return bold ? `**${value}**` : value
}

function ratio(nodeValue: number, nativeValue: number) {
  return `${(nodeValue / nativeValue).toFixed(1)}×`
}

function faster(nativeValue: number, nodeValue: number) {
  return nodeValue >= nativeValue
    ? `**${ratio(nodeValue, nativeValue)} faster**`
    : `**${ratio(nativeValue, nodeValue)} slower**`
}

function lessCpu(nativeValue: number, nodeValue: number) {
  if (nativeValue === 0 || nodeValue === 0) {
    if (nativeValue === 0 && nodeValue === 0) {
      return "**same**"
    }
    return nativeValue === 0
      ? `**Node used ${nodeValue.toFixed(1)}% more**`
      : `**native used ${nativeValue.toFixed(1)}% more**`
  }
  return nodeValue >= nativeValue
    ? `**${ratio(nodeValue, nativeValue)} less**`
    : `**${ratio(nativeValue, nodeValue)} more**`
}

function smaller(nodeValue: number, nativeValue: number) {
  return `**${ratio(nodeValue, nativeValue)} smaller**`
}

function firstFrameTable(nativeFiles: Map<string, string>) {
  console.log("## Time to first frame (120×40 pty)")
  console.log("")
  console.log("| Program | native median (min–max) | Node median (min–max) | native advantage |")
  console.log("| --- | --- | --- | --- |")
  for (const program of apps) {
    const nativeFile = nativeFiles.get(program.name) ?? ""
    const result = interleaved(
      runs,
      () => Number(pty("first", [nativeFile]).first_frame_ms),
      () => Number(pty("first", [execPath, program.file]).first_frame_ms),
    )
    console.log(
      `| ${program.name} | **${cell(result.native, 2, "ms")}** | ${cell(result.node, 2, "ms")} | ${faster(result.native.median, result.node.median)} |`,
    )
  }
  console.log("")
}

function exitTable(helloNative: string) {
  console.log("## Process start to exit (hello, TUI_SDK_FIRST_FRAME, 200×60 pty)")
  console.log("")
  const env = { TUI_SDK_FIRST_FRAME: "1", COLUMNS: "200", LINES: "60" }
  const result = interleaved(
    runs,
    () => Number(pty("exit", [helloNative], { env, cols: 200, rows: 60 }).exit_ms),
    () =>
      Number(pty("exit", [execPath, "examples/hello.ts"], { env, cols: 200, rows: 60 }).exit_ms),
  )
  console.log("| | native | Node | native advantage |")
  console.log("| --- | --- | --- | --- |")
  console.log(
    `| start to exit | **${cell(result.native, 2, "ms")}** | ${cell(result.node, 2, "ms")} | ${faster(result.native.median, result.node.median)} |`,
  )
  console.log("")
}

function memoryTable(nativeFiles: Map<string, string>) {
  console.log("## Peak RSS and idle CPU")
  console.log("")
  console.log(
    "| Program | native RSS median (min–max) | Node RSS median (min–max) | native advantage |",
  )
  console.log("| --- | --- | --- | --- |")
  const idle: { name: string; native: Stats; node: Stats }[] = []
  for (const program of apps) {
    const nativeFile = nativeFiles.get(program.name) ?? ""
    const nativeRss: number[] = []
    const nodeRss: number[] = []
    const nativeCpu: number[] = []
    const nodeCpu: number[] = []
    for (let index = 0; index < samples; index++) {
      const order = index % 2 === 0 ? ["native", "node"] : ["node", "native"]
      for (const which of order) {
        const command = which === "native" ? [nativeFile] : [execPath, program.file]
        const measured = pty("sample", command, { warm: 0.5 })
        ;(which === "native" ? nativeRss : nodeRss).push(Number(measured.rss_kb))
        ;(which === "native" ? nativeCpu : nodeCpu).push(Number(measured.cpu_percent))
      }
    }
    const result = { native: stats(nativeRss), node: stats(nodeRss) }
    console.log(
      `| ${program.name} | **${cell(result.native, 0, "KB")}** | ${cell(result.node, 0, "KB")} | ${smaller(result.node.median, result.native.median)} |`,
    )
    idle.push({ name: program.name, native: stats(nativeCpu), node: stats(nodeCpu) })
  }
  console.log("")
  console.log("| Idle CPU | native median (min–max) | Node median (min–max) | native advantage |")
  console.log("| --- | --- | --- | --- |")
  for (const row of idle) {
    console.log(
      `| ${row.name} | **${cell(row.native, 1, "%")}** | ${cell(row.node, 1, "%")} | ${lessCpu(row.native.median, row.node.median)} |`,
    )
  }
  console.log("")
}

function cpuTable(nativeFiles: Map<string, string>) {
  console.log("## CPU while animating / streaming (2 s window)")
  console.log("")
  console.log(
    "| Program | native CPU median (min–max) | Node CPU median (min–max) | native advantage |",
  )
  console.log("| --- | --- | --- | --- |")
  for (const program of workloads) {
    const nativeFile = nativeFiles.get(program.name) ?? ""
    const result = interleaved(
      samples,
      () => Number(pty("sample", [nativeFile], { warm: 1 }).cpu_percent),
      () => Number(pty("sample", [execPath, program.file], { warm: 1 }).cpu_percent),
    )
    console.log(
      `| ${program.name} | **${cell(result.native, 1, "%")}** | ${cell(result.node, 1, "%")} | ${lessCpu(result.native.median, result.node.median)} |`,
    )
  }
  console.log("")
}

function frameTable(nativeFile: string) {
  console.log("## Frame time while scrolling 10k rows (draw + diff, 120×40, 2000 frames)")
  console.log("")
  const nativeP50: number[] = []
  const nativeP95: number[] = []
  const nodeP50: number[] = []
  const nodeP95: number[] = []
  for (let index = 0; index < samples; index++) {
    const order = index % 2 === 0 ? ["native", "node"] : ["node", "native"]
    for (const which of order) {
      const command = which === "native" ? [nativeFile] : [execPath, frameProgram.file]
      const output = JSON.parse(String(pty("run", command).stdout))
      if (which === "native") {
        nativeP50.push(Number(output.p50))
        nativeP95.push(Number(output.p95))
      } else {
        nodeP50.push(Number(output.p50))
        nodeP95.push(Number(output.p95))
      }
    }
  }
  const native = stats(nativeP50)
  const node = stats(nodeP50)
  const nativeHigh = stats(nativeP95)
  const nodeHigh = stats(nodeP95)
  console.log("| | native | Node | native advantage |")
  console.log("| --- | --- | --- | --- |")
  console.log(
    `| p50 | **${cell(native, 3, "ms")}** | ${cell(node, 3, "ms")} | ${faster(native.median, node.median)} |`,
  )
  console.log(
    `| p95 | **${cell(nativeHigh, 3, "ms")}** | ${cell(nodeHigh, 3, "ms")} | ${faster(nativeHigh.median, nodeHigh.median)} |`,
  )
  console.log("")
}

function directoryBytes(path: string): number {
  let total = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "dist") {
        total += directoryBytes(child)
      }
      continue
    }
    if (entry.isFile()) {
      total += statSync(child).size
    }
  }
  return total
}

function megabytes(bytes: number) {
  return `${(bytes / 1000 / 1000).toFixed(2)} MB`
}

function sizeTable(nativeFiles: Map<string, string>) {
  console.log("## On-disk size")
  console.log("")
  console.log("| Artifact | Size |")
  console.log("| --- | --- |")
  for (const program of apps) {
    const unstripped = statSync(nativeFiles.get(program.name) ?? "").size
    const stripped = statSync(nativeFiles.get(`${program.name}-strip`) ?? "").size
    console.log(`| native ${program.name}, unstripped | **${megabytes(unstripped)}** |`)
    console.log(`| native ${program.name}, --strip | **${megabytes(stripped)}** |`)
  }
  const node = statSync(execPath).size
  const tui = directoryBytes(join(root, "packages", "tui"))
  console.log(`| Node.js binary (${execPath}) | ${megabytes(node)} |`)
  console.log(`| tui package source | ${megabytes(tui)} |`)
  console.log(`| Node runtime total | **${megabytes(node + tui)}** |`)
  console.log("")
  console.log(
    "| Program | native unstripped | vs Node runtime | native stripped | vs Node runtime |",
  )
  console.log("| --- | --- | --- | --- | --- |")
  for (const program of apps) {
    const unstripped = statSync(nativeFiles.get(program.name) ?? "").size
    const stripped = statSync(nativeFiles.get(`${program.name}-strip`) ?? "").size
    console.log(
      `| ${program.name} | ${megabytes(unstripped)} | ${smaller(node + tui, unstripped)} | ${megabytes(stripped)} | ${smaller(node + tui, stripped)} |`,
    )
  }
  console.log("")
}

mkdirSync(buildDir, { recursive: true })
console.log("# tui native vs Node.js")
console.log("")
console.log(`- Node.js: ${process.version} (${execPath})`)
console.log("- scriptc: the pinned devDependency")
console.log(
  `- Runs: ${runs} for startup, ${samples} for RSS/CPU/frame time; interleaved, medians with min–max.`,
)
console.log("")

const nativeFiles = new Map<string, string>()
for (const program of [...apps, ...workloads]) {
  nativeFiles.set(program.name, build(program))
}
for (const program of apps) {
  nativeFiles.set(`${program.name}-strip`, build(program, true))
}
const framesNative = build(frameProgram)

firstFrameTable(nativeFiles)
exitTable(nativeFiles.get("hello") ?? "")
memoryTable(nativeFiles)
cpuTable(nativeFiles)
frameTable(framesNative)
sizeTable(nativeFiles)
