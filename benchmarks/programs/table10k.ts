import { type Frame, runApp, split, Table, text } from "../../packages/tui/src/index.ts"

const rows = Array.from({ length: 10000 }, (_, index) => ({
  value: String(index),
  cells: [`run ${index}`, index % 2 ? "passed" : "failed", `${index % 997}ms`],
}))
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
        { label: "Took", width: 8, align: "right" },
      ],
      rows,
      onValueChange: (value) => (picked = value),
    },
    (root) => Table.Content(root, body),
  )
  text(frame, 0, footer.y, picked ? `Opened ${picked}` : "10,000 rows", frame.theme.muted)
}

runApp({ view })
