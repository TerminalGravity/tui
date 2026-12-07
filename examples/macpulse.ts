import { dashboard } from "./macpulse/app.ts"
import { free } from "./macpulse/cli/free.ts"
import { menu } from "./macpulse/cli/menu.ts"
import { manageModels } from "./macpulse/cli/models.ts"
import { status } from "./macpulse/cli/status.ts"
import { effects } from "./macpulse/core/io.ts"

// mp, macpulse: a live system monitor for Macs running local models, and a few commands around
// it. The code is in macpulse/, and macpulse/README.md maps it.

const USAGE = `mp: a live look at this Mac and the models running on it

  mp                 asks what you'd like to do
  mp top             the live dashboard, full screen
  mp status          one look at CPU, GPU, memory, power, models and apps
  mp status --json   the same, as JSON
  mp free            pick apps to quit and free their memory
  mp models          a loaded model's details, or unload it

  --dry-run          free and models say what they'd do and do nothing
`

/** Runs a command; resolves to its exit code, or null while the dashboard runs. */
async function main(args: readonly string[]) {
  const [command = "", ...rest] = args
  const flags = new Set(rest)
  if (flags.has("--dry-run") || command === "--dry-run") {
    effects.dryRun = true
  }
  // A snapshot of the dashboard, as before mp asked first.
  if (command === "" && process.env.MACPULSE_SNAPSHOT) {
    dashboard()
    return null
  }
  switch (command) {
    case "":
    case "--dry-run":
      return menu()
    case "top":
    case "dashboard":
      dashboard()
      return null
    case "status":
      await status(flags.has("--json"))
      return 0
    case "free":
      return free()
    case "models":
      return manageModels()
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(USAGE)
      return 0
    default:
      process.stderr.write(`mp: no command "${command}"\n\n${USAGE}`)
      return 2
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    // The dashboard runs until it's quit; every other command exits once its output is out.
    if (code !== null) {
      process.stdout.write("", () => {
        process.exit(code)
      })
    }
  },
  (error: unknown) => {
    process.stderr.write(`mp: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  },
)
