import { clear, createCells, createStyles, rowText, setCell, write } from "tui"

const cells = createCells(12, 2)
const styles = createStyles()
clear(cells)
write(cells, 0, 0, "tui", styles.style({ bold: true }))
setCell(cells, 4, 0, 0x2588, styles.style({ fg: "#3291ff" }))
console.log(rowText(cells, 0))
