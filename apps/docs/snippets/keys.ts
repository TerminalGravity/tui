import { createKeyReader, matchesShortcut } from "tui"

const reader = createKeyReader()
const keys = reader.read("\x1b[A")

for (const key of keys) {
  console.log(key.name, matchesShortcut(key, "up"))
}
