import type { NoThrow } from "@scriptc/types"
import { ambiguous, pictographic, wide, zeroWidth } from "./width-data.ts"

const ZERO = 0
const NARROW = 1
const WIDE = 2
const AMBIGUOUS = 3
const PICTOGRAPHIC = 4

// The Basic Multilingual Plane is one lookup; the rest is a binary search over ranges.
const plane = new Uint8Array(0x10000).fill(NARROW)
const astralStarts: number[] = []
const astralEnds: number[] = []
const astralKinds: number[] = []

function mark(
  table: readonly number[],
  kind: number,
  astral: { start: number; end: number; kind: number }[],
) {
  for (let index = 0; index < table.length; index += 2) {
    const start = table[index] | 0
    const end = table[index + 1] | 0
    for (let point = start; point <= Math.min(end, 0xffff); point++) {
      plane[point] = kind === PICTOGRAPHIC ? plane[point] | PICTOGRAPHIC : kind
    }
    if (end > 0xffff) {
      astral.push({ start: Math.max(start, 0x10000), end, kind })
    }
  }
}

function build() {
  const astral: { start: number; end: number; kind: number }[] = []
  mark(ambiguous, AMBIGUOUS, astral)
  mark(wide, WIDE, astral)
  mark(zeroWidth, ZERO, astral)
  const flags: { start: number; end: number; kind: number }[] = []
  mark(pictographic, PICTOGRAPHIC, flags)
  // Split every range at every boundary so each astral span has one width and one flag.
  const bounds = new Set<number>()
  for (const range of [...astral, ...flags]) {
    bounds.add(range.start)
    bounds.add(range.end + 1)
  }
  const points = [...bounds].toSorted((a, b) => a - b)
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index] | 0
    const end = (points[index + 1] - 1) | 0
    let kind = NARROW
    for (const range of astral) {
      if (range.start <= start && end <= range.end) {
        kind = range.kind
      }
    }
    for (const range of flags) {
      if (range.start <= start && end <= range.end) {
        kind |= PICTOGRAPHIC
      }
    }
    if (kind !== NARROW) {
      astralStarts.push(start)
      astralEnds.push(end)
      astralKinds.push(kind)
    }
  }
}

build()

function kindOf(codePoint: number): NoThrow<number> {
  if (codePoint < 0x10000) {
    return plane[codePoint] | 0
  }
  let low = 0
  let high = astralStarts.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (codePoint < astralStarts[middle]) {
      high = middle - 1
    } else if (codePoint > astralEnds[middle]) {
      low = middle + 1
    } else {
      return astralKinds[middle] | 0
    }
  }
  return NARROW
}

/**
 * Columns a code point takes on its own: 0, 1 or 2. Control characters take 1, because they're
 * drawn as visible symbols. `ambiguousWidth` is how wide East Asian Ambiguous characters are
 * (1, like most terminals and libraries, unless the terminal is set for CJK).
 * @experimental
 */
function codePointWidth(codePoint: number, ambiguousWidth: number = 1): NoThrow<number> {
  return pointWidth(codePoint, ambiguousWidth)
}

function pointWidth(codePoint: number, ambiguousWidth: number): NoThrow<number> {
  const kind = kindOf(codePoint) & 3
  if (kind === AMBIGUOUS) {
    return ambiguousWidth
  }
  return kind
}

/**
 * Whether a code point is an Extended_Pictographic, which a variation selector or a joiner can
 * turn into an emoji.
 * @experimental
 */
function isPictographic(codePoint: number): NoThrow<boolean> {
  return (kindOf(codePoint) & PICTOGRAPHIC) !== 0
}

/** @experimental */
function isRegionalIndicator(codePoint: number): NoThrow<boolean> {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff
}

export { codePointWidth, isPictographic, isRegionalIndicator, NARROW, pointWidth, WIDE, ZERO }
