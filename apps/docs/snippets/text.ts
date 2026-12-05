import { clusterAt, clusterEnd, clusterWidth, truncate, unicodeVersion, widthOf, wrap } from "tui"

const text = "👩‍💻 tiếng Việt"
console.log(unicodeVersion, widthOf(text))
console.log(wrap("Build terminal interfaces in TypeScript", 12))
console.log(truncate("Build terminal interfaces", 12))
const packed = clusterAt(text, 0)
console.log(clusterWidth(packed), clusterEnd(packed))
