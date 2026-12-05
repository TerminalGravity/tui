import assert from "node:assert/strict"
import { test } from "node:test"
import {
  colorDepthOf,
  createCamera,
  createCells,
  createRenderer,
  createSprite,
  createStyles,
  createTilemap,
  drawSprite,
  drawTilemap,
  type Frame,
  rowText,
  setCell,
  setCluster,
  write,
} from "../src/index.ts"

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8")

test("the first frame draws everything; the next only what changed", () => {
  const styles = createStyles()
  const renderer = createRenderer(styles)
  const cells = createCells(20, 3)
  write(cells, 0, 0, "hello")
  const first = text(renderer.render(cells))
  assert.match(first, /\x1b\[2J/)
  assert.match(first, /hello/)
  write(cells, 0, 0, "jello")
  const second = text(renderer.render(cells))
  assert.doesNotMatch(second, /\x1b\[2J/)
  assert.match(second, /\x1b\[1;1H/)
  assert.ok(second.includes("j") && !second.includes("ello"), second)
  assert.equal(text(renderer.render(cells)), "\x1b[?2026h\x1b[?25l\x1b[?2026l", "nothing changed")
})

test("styles are written where they change, in the depth the terminal has", () => {
  const styles = createStyles()
  const accent = styles.style({ fg: "#ff0000", bold: true })
  assert.equal(styles.style({ fg: "#ff0000", bold: true }), accent, "a style is kept once")
  const cells = createCells(6, 1)
  write(cells, 0, 0, "ab", accent)
  write(cells, 2, 0, "cd")
  assert.match(text(createRenderer(styles).render(cells)), /\x1b\[0;1;38;2;255;0;0mab\x1b\[0mcd/)
  assert.match(
    text(createRenderer(styles, { colors: "256" }).render(cells)),
    /\x1b\[0;1;38;5;196mab/,
  )
  assert.match(text(createRenderer(styles, { colors: "16" }).render(cells)), /\x1b\[0;1;91mab/)
  assert.match(text(createRenderer(styles, { colors: "none" }).render(cells)), /\x1b\[0;1mab/)
  assert.equal(colorDepthOf({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none")
  assert.equal(colorDepthOf({ TERM: "xterm-256color" }), "256")
})

test("a changed wide character is drawn whole, and the cursor goes where asked", () => {
  const renderer = createRenderer(createStyles())
  const cells = createCells(6, 2)
  write(cells, 0, 0, "漢字")
  renderer.render(cells)
  // Over the second half of 漢 and the first of 字: both are broken, and the row is redrawn.
  write(cells, 1, 0, "字")
  const output = text(renderer.render(cells, { x: 3, y: 1 }))
  assert.match(output, /\x1b\[1;1H 字 /)
  assert.match(output, /\x1b\[2;4H\x1b\[\?25h/)
})

test("inline, a frame moves only relative to where it starts, and leaves its lines when it ends", () => {
  const styles = createStyles()
  const renderer = createRenderer(styles, { inline: true })
  const cells = createCells(10, 3)
  write(cells, 0, 0, "one")
  write(cells, 0, 1, "two")
  const first = text(renderer.render(cells))
  assert.doesNotMatch(first, /\x1b\[2J|\x1b\[\d+;\d+H/, "no screen clear or absolute moves")
  assert.ok(first.includes("\x1b[1G\x1b[0m\x1b[J\n\n\x1b[2A"), "makes room for its rows")
  // A cleared screen's blank cells are left as they are, so the cursor is after "two".
  write(cells, 0, 0, "ONE")
  assert.match(text(renderer.render(cells)), /\x1b\[1A\x1b\[1GONE/)
  write(cells, 0, 2, "six")
  assert.match(text(renderer.render(cells)), /\x1b\[2B\x1b\[1Gsix/)
  write(cells, 0, 2, "   ")
  // The last row is blank again: the cursor ends under "two", and below it is cleared.
  renderer.render(cells)
  const end = text(renderer.leave())
  assert.match(end, /\x1b\[1A\x1b\[1G\x1b\[0m\r\n\x1b\[0m\x1b\[J\x1b\[\?25h$/)
})

test("characters of several code points are drawn as text, and redrawn when they change", () => {
  const styles = createStyles()
  const renderer = createRenderer(styles)
  const cells = createCells(10, 1)
  const draw = (line: string) => {
    cells.clusters.length = 0
    cells.chars.fill(0x20)
    cells.widths.fill(1)
    write(cells, 0, 0, line)
    return text(renderer.render(cells))
  }
  const first = draw("👍🏽 é")
  assert.ok(first.includes("👍🏽") && first.includes("e\u0301"), JSON.stringify(first))
  // The same cluster indexes, holding each other's text now.
  const swapped = draw("é 👍🏽")
  assert.ok(swapped.includes("é") && swapped.includes("👍🏽"), JSON.stringify(swapped))
  assert.doesNotMatch(swapped, /[\x00-\x08]/)
})

test("inline, a narrower terminal's rewrapped lines are counted to find where the frame starts", () => {
  const renderer = createRenderer(createStyles(), { inline: true })
  const cells = createCells(10, 3)
  write(cells, 0, 0, "0123456789")
  write(cells, 0, 1, "abc")
  write(cells, 0, 2, "xyz")
  renderer.render(cells)
  // The cursor is after "xyz", two rows under the first. At 4 columns, the first row takes
  // three rows, so the frame starts four rows up.
  renderer.resize(4)
  const next = createCells(4, 3)
  write(next, 0, 0, "new")
  assert.match(
    text(renderer.render(next)),
    /^\x1b\[\?2026h\x1b\[\?25l\x1b\[4A\x1b\[1G\x1b\[0m\x1b\[J/,
  )
})

test("a link opens where its style starts and ends where it stops, and at the frame's end", () => {
  const styles = createStyles()
  const renderer = createRenderer(styles)
  const cells = createCells(12, 2)
  const linked = styles.style({ underline: true, link: "https://example.com/\x1b]bad\x07" })
  write(cells, 0, 0, "see ")
  write(cells, 4, 0, "docs", linked)
  write(cells, 8, 0, " ok")
  write(cells, 0, 1, "more", linked)
  const output = new TextDecoder().decode(renderer.render(cells))
  // Control characters in the URL are left out, so they can't end its sequence early.
  assert.ok(output.includes("\x1b]8;;https://example.com/]bad\x1b\\docs"))
  assert.ok(output.includes("docs\x1b[1;10H\x1b[0m\x1b]8;;\x1b\\ok"))
  assert.ok(output.endsWith("more\x1b]8;;\x1b\\\x1b[?2026l"))
  // The next frame opens it again where it's drawn.
  write(cells, 0, 1, "MORE", linked)
  assert.ok(
    new TextDecoder()
      .decode(renderer.render(cells))
      .includes("\x1b]8;;https://example.com/]bad\x1b\\"),
  )
})

test("control codes in cells, sprites, and tilemaps never reach the terminal", () => {
  const styles = createStyles()
  const cells = createCells(12, 3)
  // What a terminal reads as a clipboard write (OSC 52), from untrusted art and map data.
  const attack = "\x1b]52;c;aGk=\x07"
  for (const [x, char] of Array.from(attack).entries()) {
    setCell(cells, x, 0, char.codePointAt(0) ?? 0)
  }
  setCluster(cells, 0, 1, "a\x1b")
  const sprite = createSprite([attack.slice(0, 6)])
  const map = createTilemap([attack.slice(0, 6)], {})
  const frame = { cells, styles, rect: { x: 0, y: 0, columns: 12, rows: 3 } } as unknown as Frame
  drawSprite(frame, sprite, 6, 1)
  drawTilemap(frame, map, { x: 0, y: 2, columns: 6, rows: 1 }, createCamera())
  const drawn = text(createRenderer(styles).render(cells))
  // The renderer's own sequences are all CSI (ESC [); no other ESC, and no BEL or C1 code, is left.
  assert.doesNotMatch(drawn.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
  assert.equal(rowText(cells, 0).slice(0, 2), "␛]")
  assert.equal(rowText(cells, 1)[0], "�")
})
