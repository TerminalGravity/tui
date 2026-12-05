import assert from "node:assert/strict"
import { test } from "node:test"
import { codePointWidth, truncate, widthOf, wrap } from "../src/index.ts"

test("widths follow Unicode: narrow, wide, zero, and ambiguous at one unless asked", () => {
  assert.equal(widthOf("hello"), 5)
  assert.equal(widthOf("漢字"), 4)
  assert.equal(widthOf("é"), 1, "a combining mark joins its letter")
  assert.equal(widthOf("⏳"), 2)
  assert.equal(codePointWidth(0x00b1), 1, "± is ambiguous")
  assert.equal(codePointWidth(0x00b1, 2), 2)
  assert.equal(widthOf("\x1b"), 1, "a control character is drawn as one symbol")
})

test("emoji sequences are one cluster", () => {
  assert.equal(widthOf("👨‍👩‍👧"), 2, "a family joined with ZWJ")
  assert.equal(widthOf("👍🏽"), 2, "a skin tone")
  assert.equal(widthOf("🇯🇵"), 2, "a flag")
  assert.equal(widthOf("❤️"), 2, "VS16 makes a text symbol an emoji")
  assert.equal(widthOf("1️⃣"), 2, "a keycap")
})

test("wrap breaks at spaces, inside words only when it must, and always moves on", () => {
  assert.deepEqual(wrap("fix the flaky test", 10), ["fix the", "flaky test"])
  assert.deepEqual(wrap("abcdefghij", 4), ["abcd", "efgh", "ij"])
  assert.deepEqual(wrap("one\n\ntwo", 10), ["one", "", "two"])
  assert.deepEqual(wrap("", 10), [], "empty text has no lines")
  assert.deepEqual(wrap("\n", 10), ["", ""], "text made of a line break keeps both lines")
  // A character wider than the line goes alone instead of looping.
  assert.deepEqual(wrap("漢漢", 1), ["漢", "漢"])
  const started = Date.now()
  assert.equal(wrap("x".repeat(200_000), 80).length, 2500)
  assert.ok(Date.now() - started < 1000)
})

test("truncate cuts to the width and says so", () => {
  assert.equal(truncate("hello world", 8), "hello w…")
  assert.equal(truncate("漢字漢字", 5), "漢字…")
  assert.equal(truncate("short", 8), "short")
})

test("characters past ASCII keep what follows them: marks, selectors, joiners and skin tones", () => {
  assert.equal(widthOf("漢字かな"), 8)
  assert.equal(widthOf("╭──╮"), 4)
  assert.equal(widthOf("한국어"), 6)
  assert.equal(widthOf("ﾊﾝｶｸ"), 4, "halfwidth katakana stays narrow")
  assert.equal(widthOf("ñ"), 1, "a precomposed letter is one column")
  assert.equal(widthOf("ä́"), 1, "a combining mark joins a letter past ASCII")
  assert.equal(widthOf("漢́"), 2, "and joins a wide character without widening it")
  assert.equal(widthOf("☺️"), 2, "an emoji selector widens a pictograph")
  assert.equal(widthOf("☺︎"), 1, "a text selector keeps it narrow")
  assert.equal(widthOf("☝🏽"), 2, "a skin tone joins a pictograph")
  assert.equal(widthOf("\u2764\ufe0f\u200d\u{1f525}"), 2, "a joiner makes one emoji")
  assert.equal(widthOf("·", 2), 2, "ambiguous characters take the width asked for")
  assert.equal(wrap("漢字漢字", 4).join("|"), "漢字|漢字")
})
