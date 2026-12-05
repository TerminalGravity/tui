import { defaultTheme, type TerminalInput, type Theme } from "../packages/tui/src/index.ts"
import { confirm, progress, select, spinner, text } from "../packages/tui/src/prompt/prompt.ts"

// A command that asks three questions and then works, all below the cursor: what the terminal
// already shows stays above, and each answer stays where it was given. Answer them yourself, or
// wait: after a pause a script types the answers, through the same input your keys come from.

const theme: Theme = {
  ...defaultTheme,
  primary: { fg: "#3291ff", bold: true },
  success: { fg: "#3ecf8e", bold: true },
  destructive: { fg: "#ff6166", bold: true },
}

// Standard input, passed on to whichever prompt is asking, with room for the script's keys.
const listeners = new Set<(chunk: Uint8Array) => void>()
const encoder = new TextEncoder()
let attached = false
// When someone last pressed a key, and whether anyone has.
let touched = -1e9
let answered = false

const input: TerminalInput = {
  isTTY: process.stdin.isTTY,
  setRawMode: (mode) => process.stdin.setRawMode(mode),
  on: (_event, listener) => {
    listeners.add(listener)
    if (!attached) {
      attached = true
      process.stdin.on("data", (chunk: Uint8Array) => {
        touched = performance.now()
        answered = true
        for (const each of listeners) {
          each(chunk)
        }
      })
    }
  },
  off: (_event, listener) => listeners.delete(listener),
  resume: () => process.stdin.resume(),
  pause: () => process.stdin.pause(),
}

// How long the script waits for someone to answer, and between its own keys.
const IDLE = 6000
const PACE = 110

/** Types `keys` into the prompt that's asking, while nobody else does. Returns how to stop it. */
function type(keys: readonly string[], wait = 900, pace = PACE) {
  let at = 0
  let timer = setTimeout(press, wait)
  function press() {
    const idle = performance.now() - touched
    if (idle < IDLE) {
      // Someone's answering: when they stop, the answer is typed from its start.
      at = 0
      timer = setTimeout(press, IDLE - idle)
      return
    }
    const bytes = encoder.encode(keys[at] ?? "")
    for (const each of listeners) {
      each(bytes)
    }
    at++
    if (at < keys.length) {
      timer = setTimeout(press, pace)
    }
  }
  return () => clearTimeout(timer)
}

function sleep(time: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, time))
}

const options = { theme, input }
const templates = [
  { value: "app", label: "App" },
  { value: "api", label: "API" },
  { value: "library", label: "Library" },
]
const regions = [
  { value: "na", label: "North America" },
  { value: "eu", label: "Europe" },
  { value: "ap", label: "Asia Pacific" },
]
const packages = 24
const files = 36

async function main() {
  const interactive = process.stdin.isTTY === true
  if (interactive) {
    process.stdout.write("\x1b[2mAnswer, or wait and a script does.\x1b[0m\n\n")
  }

  // Ctrl+U first: whatever someone left in the line goes before the script's answer.
  let stop = interactive ? type(["\x15", ..."storefront", "\r"]) : () => {}
  const name = await text({
    ...options,
    message: "Project name",
    placeholder: "my-app",
    validate: (value) =>
      /^[a-z0-9-]*$/.test(value) ? null : "Use lowercase letters, digits, and -",
  })
  stop()
  if (name === null) {
    process.exit(130)
  }

  stop = interactive ? type(["\x1b[B", "\r"], 700, 500) : () => {}
  const template = await select({ ...options, message: "Template", items: templates })
  stop()
  if (template === null) {
    process.exit(130)
  }

  stop = interactive ? type(["y"], 1100) : () => {}
  const install = await confirm({ ...options, message: "Install dependencies?" })
  stop()
  if (install === null) {
    process.exit(130)
  }

  const copying = spinner({ ...options, message: `Creating ${name || "my-app"}` })
  await sleep(1600)
  const label = templates.find((item) => item.value === template)?.label ?? template
  copying.stop(`Created ${name || "my-app"} (${label} template)`)

  if (install) {
    const bar = progress({ ...options, message: "Installing", max: packages })
    for (let done = 1; done <= packages; done++) {
      // oxlint-disable-next-line no-await-in-loop -- each package installs after the last
      await sleep(80)
      bar.update(done, `${done} of ${packages}`)
    }
    bar.stop(`Installed ${packages} packages`)
  }

  // The same again, for where it runs.
  process.stdout.write("\n")
  stop = interactive ? type(["y"], 1100) : () => {}
  const typed = await confirm({ ...options, message: "Use TypeScript?" })
  stop()
  if (typed === null) {
    process.exit(130)
  }

  stop = interactive ? type(["\x1b[B", "\x1b[B", "\r"], 700, 500) : () => {}
  const region = await select({ ...options, message: "Region", items: regions })
  stop()
  if (region === null) {
    process.exit(130)
  }

  stop = interactive ? type(["y"], 1100) : () => {}
  const database = await confirm({ ...options, message: "Add a database?" })
  stop()
  if (database === null) {
    process.exit(130)
  }

  if (database) {
    stop = interactive ? type(["\x15", ..."orders", "\r"]) : () => {}
    const table = await text({ ...options, message: "Database name", placeholder: "main" })
    stop()
    if (table === null) {
      process.exit(130)
    }
    const creating = spinner({ ...options, message: `Creating ${table || "main"}` })
    await sleep(1400)
    creating.stop(`Created database ${table || "main"}`)
  }

  stop = interactive ? type(["y"], 1100) : () => {}
  const deploy = await confirm({ ...options, message: "Deploy now?" })
  stop()
  if (deploy === null) {
    process.exit(130)
  }

  if (deploy) {
    const building = spinner({ ...options, message: "Building" })
    await sleep(1600)
    building.stop("Built in 1.6 s")
    const bar = progress({ ...options, message: "Uploading", max: files })
    for (let done = 1; done <= files; done++) {
      // oxlint-disable-next-line no-await-in-loop -- each file uploads after the last
      await sleep(60)
      bar.update(done, `${done} of ${files}`)
    }
    const place = regions.find((item) => item.value === region)?.label ?? region
    bar.stop(`Uploaded ${files} files to ${place}`)
  }
  process.stdout.write(`\nDone. Next: cd ${name || "my-app"}\n`)

  // After the script's own answers, the result stays a moment for whoever is watching.
  if (interactive && !answered) {
    await sleep(5000)
  }
  process.exit(0)
}

main()
