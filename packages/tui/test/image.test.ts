import assert from "node:assert/strict"
import { test } from "node:test"
import { graphicsOf } from "../src/app/app.ts"
import { createImage, createKeyReader, createTestApp, drawImage } from "../src/index.ts"

// Red and green over blue and nothing.
const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0])

test("without the graphics protocol, an image is drawn in half blocks, fit and centered", () => {
  const image = createImage(pixels, 2, 2)
  let styles: number[] = []
  const app = createTestApp({
    columns: 4,
    rows: 1,
    view: (frame) => {
      drawImage(frame, frame.rect, image)
      styles = [frame.styles.colors(0xff0000, 0x0000ff), frame.styles.colors(0x00ff00, -1)]
    },
  })
  // A 4 by 2 pixel canvas holds the 2 by 2 image in its middle.
  assert.deepEqual(app.screen(), [" ▀▀"])
  assert.equal(app.frame.cells.styles[1], styles[0])
  assert.equal(app.frame.cells.styles[2], styles[1])
})

test("with the graphics protocol, an image is sent once and placed again only at a new size", () => {
  const image = createImage(pixels, 2, 2)
  let columns = 3
  const app = createTestApp({
    graphics: true,
    columns: 4,
    rows: 2,
    view: (frame) => drawImage(frame, { x: 1, y: 0, columns, rows: 2 }, image),
  })
  const sent = app.graphics()
  assert.ok(
    sent.includes(
      `a=t,f=32,s=2,v=2,i=${image.id},q=2,m=0;${Buffer.from(pixels).toString("base64")}`,
    ),
  )
  assert.ok(sent.endsWith(`\x1b_Ga=p,U=1,i=${image.id},p=1,c=3,r=2,q=2\x1b\\`))
  // Its cells are placeholders: the row's and column's diacritics after U+10EEEE.
  const [first, second] = app.screen()
  assert.equal(first, ` \u{10eeee}̅̅\u{10eeee}̅̍\u{10eeee}̅̎`)
  assert.ok(second?.startsWith(` \u{10eeee}̍̅`))
  assert.equal(app.frame.cells.styles[1], app.frame.styles.colors(image.id, -1))
  app.frame.redraw()
  app.settle()
  assert.equal(app.graphics(), "")
  columns = 2
  app.frame.redraw()
  app.settle()
  assert.equal(app.graphics(), `\x1b_Ga=p,U=1,i=${image.id},p=1,c=2,r=2,q=2\x1b\\`)
})

test("a large image is sent in pieces of 4096, and an empty one draws nothing", () => {
  const image = createImage(new Uint8Array(64 * 64 * 4).fill(200), 64, 64)
  const app = createTestApp({
    graphics: true,
    columns: 10,
    rows: 5,
    view: (frame) => {
      drawImage(frame, frame.rect, image)
      drawImage(frame, frame.rect, createImage(new Uint8Array(0), 0, 0))
      drawImage(frame, { ...frame.rect, columns: 0 }, image)
    },
  })
  const sent = app.graphics()
  const pieces = sent.split("\x1b_G").slice(1)
  // 16384 bytes are 21848 in base64: six pieces, the last of them saying it's the last.
  assert.equal(pieces.filter((piece) => piece.includes("m=1;")).length, 5)
  assert.equal(pieces.filter((piece) => piece.includes("m=0;")).length, 1)
  const fallback = createTestApp({
    columns: 3,
    rows: 1,
    view: (frame) => drawImage(frame, frame.rect, createImage(new Uint8Array(0), 0, 0)),
  })
  assert.deepEqual(fallback.screen(), [""])
})

test("the graphics protocol's replies never become keys", () => {
  const reader = createKeyReader()
  const keys = reader.read("\x1b_Gi=1;OK\x1b\\a\x1b_Gi=2;ENOENT")
  assert.deepEqual(
    keys.map((key) => `${key.name}:${key.text}`),
    ["reply:Gi=1;OK", "char:a"],
  )
  assert.deepEqual(
    reader.read(":no such\x1b\\").map((key) => key.name),
    ["reply"],
  )
})

test("images use the graphics protocol in kitty and Ghostty, and not inside tmux or another terminal", () => {
  assert.ok(graphicsOf({ TERM: "xterm-kitty" }))
  assert.ok(graphicsOf({ TERM: "xterm-ghostty" }))
  assert.ok(!graphicsOf({ TERM: "xterm-kitty", TMUX: "/tmp/tmux-1/default,1,0" }))
  assert.ok(!graphicsOf({ TERM: "screen-256color" }))
  // A terminal started from Ghostty keeps its TERM_PROGRAM.
  assert.ok(!graphicsOf({ TERM: "xterm-256color", TERM_PROGRAM: "ghostty" }))
})
