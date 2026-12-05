import { confirm, select, spinner, text } from "tui/prompt"

const name = await text({ message: "Project name", placeholder: "my-app" })
const template = await select({
  message: "Template",
  items: [
    { value: "app", label: "App" },
    { value: "api", label: "API" },
  ],
})
const install = await confirm({ message: "Install dependencies?" })
if (name === null || template === null || install === null) {
  process.exit(130)
}
if (install) {
  const installing = spinner({ message: "Installing" })
  await new Promise((resolve) => setTimeout(resolve, 100))
  installing.stop("Installed")
}
console.log(name, template, install)
