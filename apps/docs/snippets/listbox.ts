import { type Frame, Listbox, runApp, split, text } from "tui"

const fruits = ["Apple", "Apricot", "Banana", "Blueberry"].map((value) => ({ value, label: value }))
let picked = ""

function view(frame: Frame) {
  const [list, footer] = split(frame.rect, "rows", [-1, 1])
  Listbox.Root(
    frame,
    {
      id: "fruits",
      label: "Fruit",
      items: fruits,
      onValueChange: (value) => {
        picked = value
      },
    },
    (root) => Listbox.Content(root, list),
  )
  text(
    frame,
    0,
    footer.y,
    picked ? `Picked ${picked}` : "Up and Down move, Enter picks",
    frame.theme.muted,
  )
}

runApp({ view })
