import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const src = fileURLToPath(new URL("../src", import.meta.url))
const dist = fileURLToPath(new URL("../dist", import.meta.url))
const scriptc = fileURLToPath(new URL("../scriptc", import.meta.url))
const contracts = join(scriptc, "contracts.ts")

/** Rewrites the declarations: local contracts, and relative `.ts` specifiers to `.js`. */
function rewriteDeclaration(source) {
  return source
    .replace(/^import type \{ NoThrow \} from "@scriptc\/types";\n/m, "type NoThrow<T> = T;\n")
    .replace(/(from\s+["'])(\.\.?\/[^"']+)\.ts(["'])/g, "$1$2.js$3")
    .replace(/(import\s*\(\s*["'])(\.\.?\/[^"']+)\.ts(["'])/g, "$1$2.js$3")
}

async function* declarationFiles(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      yield* declarationFiles(path)
    } else if (entry.name.endsWith(".d.ts")) {
      yield path
    }
  }
}

async function* sources(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      yield* sources(path)
    } else if (entry.name.endsWith(".ts")) {
      yield path
    }
  }
}

let declarations = 0
for await (const path of declarationFiles(dist)) {
  const before = await readFile(path, "utf8")
  const after = rewriteDeclaration(before)
  if (after !== before) {
    await writeFile(path, after)
    declarations++
  }
  if (
    /@scriptc\/types|(from\s+["']\.\.?\/[^"']+|import\s*\(\s*["']\.\.?\/[^"']+)\.ts["']/.test(after)
  ) {
    throw new Error(`${path} still has a bare or relative .ts import`)
  }
}

// scriptc compiles this copy of the sources; Node.js loads `dist`.
// The contracts are local so the published package has no dependencies.
await rm(scriptc, { recursive: true, force: true })
await mkdir(scriptc, { recursive: true })
await writeFile(contracts, "export type NoThrow<T> = T\n")

let sourceFiles = 0
for await (const path of sources(src)) {
  const to = join(scriptc, relative(src, path))
  await mkdir(dirname(to), { recursive: true })
  let specifier = relative(dirname(to), contracts).split(sep).join("/")
  if (!specifier.startsWith(".")) {
    specifier = `./${specifier}`
  }
  const text = (await readFile(path, "utf8")).replace(
    /(["'])@scriptc\/types\1/g,
    (_, quote) => `${quote}${specifier}${quote}`,
  )
  if (text.includes("@scriptc/types")) {
    throw new Error(`${path} still imports @scriptc/types`)
  }
  await writeFile(to, text)
  sourceFiles++
}

console.log(`prepared ${declarations} declaration files and ${sourceFiles} scriptc sources`)
