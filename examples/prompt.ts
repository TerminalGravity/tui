import {
  confirm,
  multiselect,
  progress,
  select,
  spinner,
  text,
} from "../packages/tui/src/prompt/prompt.ts"

async function main() {
  const name = await text({
    message: "Project name",
    placeholder: "my-app",
    validate: (value) =>
      /^[a-z0-9-]*$/.test(value) ? null : "Use lowercase letters, digits, and -",
  })
  if (name === null) {
    process.exit(130)
  }
  const template = await select({
    message: "Template",
    items: [
      { value: "app", label: "App" },
      { value: "api", label: "API" },
      { value: "library", label: "Library" },
    ],
  })
  if (template === null) {
    process.exit(130)
  }
  const checks = await multiselect({
    message: "Checks",
    items: [
      { value: "lint", label: "Lint" },
      { value: "test", label: "Test" },
      { value: "types", label: "Types" },
    ],
    defaultValues: ["test"],
  })
  if (checks === null) {
    process.exit(130)
  }
  const install = await confirm({ message: "Install dependencies?" })
  if (install === null) {
    process.exit(130)
  }
  const copying = spinner({ message: "Copying the template" })
  await new Promise<void>((resolve) => setTimeout(resolve, 600))
  copying.stop(
    `Created ${name || "my-app"} from the ${template} template, with ${checks.length} checks`,
  )
  if (install) {
    const bar = progress({ message: "Installing", max: 20 })
    for (let done = 1; done <= 20; done++) {
      // oxlint-disable-next-line no-await-in-loop -- each package installs after the last
      await new Promise<void>((resolve) => setTimeout(resolve, 40))
      bar.update(done, `Installing package ${done} of 20`)
    }
    bar.stop("Installed 20 packages")
  }
  process.stdout.write("Done.\n")
}

main()
