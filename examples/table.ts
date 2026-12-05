import { type Frame, runApp, split, Table, text } from "../packages/tui/src/index.ts"

const runs = [
  { value: "1", cells: ["lint", "passed", "3s"] },
  { value: "2", cells: ["unit tests", "failed", "41s"] },
  { value: "3", cells: ["native build", "running", "1m 12s"] },
  { value: "4", cells: ["coverage", "queued", ""] },
]
let picked = ""

function view(frame: Frame) {
  const [body, footer] = split(frame.rect, "rows", [-1, 1])
  Table.Root(
    frame,
    {
      id: "runs",
      label: "Runs",
      columns: [
        { label: "Step" },
        { label: "Status", width: 8 },
        { label: "Took", width: 7, align: "right" },
      ],
      rows: runs,
      onValueChange: (value) => (picked = value),
    },
    (root) => Table.Content(root, body),
  )
  const run = runs.find((candidate) => candidate.value === picked)
  const x = text(
    frame,
    0,
    footer.y,
    run ? `Opened ${run.cells[0] ?? ""} · y copies its name · ` : "enter opens a run · ",
    frame.theme.muted,
  )
  text(frame, x, footer.y, "docs", {
    ...frame.theme.link,
    link: "https://github.com/vercel-labs/tui",
  })
}

runApp({
  view,
  keys: (key, frame) => {
    const run = runs.find((candidate) => candidate.value === picked)
    if (run && key.name === "char" && key.text === "y" && key.alone) {
      frame.copy(run.cells[0] ?? "")
      return true
    }
    return false
  },
})
