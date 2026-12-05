import { type Frame, runApp, split, Table, text } from "tui"

const runs = [
  { value: "1", cells: ["lint", "passed", "3s"] },
  { value: "2", cells: ["unit tests", "failed", "41s"] },
  { value: "3", cells: ["native build", "running", "1m 12s"] },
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
      onValueChange: (value) => {
        picked = value
      },
    },
    (root) => Table.Content(root, body),
  )
  const run = runs.find((candidate) => candidate.value === picked)
  text(
    frame,
    0,
    footer.y,
    run ? `Opened ${run.cells[0] ?? ""}` : "Enter opens a run",
    frame.theme.muted,
  )
}

runApp({ view })
