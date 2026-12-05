"use client"

import { useEffect, useRef, useState } from "react"
import { LiveTerminal } from "./live-example/live-terminal"
import { Window } from "./window"

interface ShowpieceProps {
  /** Which example runs: a key of `examples`, and its file's name in `examples`. */
  name: string
  /** Three words at most. */
  title: string
  /** What it is, and what the reader can do with it. */
  line: string
  /** How large its type is: `fine` for an app that is all pixels, `text` for one that is read. */
  size?: "text" | "mid" | "fine"
  /** How many rows the terminal has. */
  rows?: number
}

// A row's height in pixels for each size, on a wide screen and on a phone, as globals.css sets it.
const HEIGHTS = { text: [15, 11], mid: [12, 9], fine: [10, 8] }

/**
 * One app of the examples page: its name, a line about it, the app running in a window, and the
 * commands that run and build it. The terminal exists only while the app is near the screen, so
 * a page of them holds a few at a time.
 */
export function Showpiece({ name, title, line, size = "text", rows = 30 }: ShowpieceProps) {
  const frame = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [narrow, setNarrow] = useState(false)

  useEffect(() => {
    const node = frame.current
    if (!node) {
      return
    }
    const nearby = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting === true), {
      rootMargin: "400px",
    })
    nearby.observe(node)
    const query = window.matchMedia("(max-width: 640px)")
    const measure = () => setNarrow(query.matches)
    measure()
    query.addEventListener("change", measure)
    return () => {
      nearby.disconnect()
      query.removeEventListener("change", measure)
    }
  }, [])

  const row = HEIGHTS[size][narrow ? 1 : 0] ?? 15
  return (
    <section className="not-prose my-24 first:mt-12" id={name}>
      <h2
        className="text-gray-1000"
        style={{
          fontSize: "clamp(2.25rem, 6vw, 3.25rem)",
          fontWeight: 600,
          letterSpacing: "-0.045em",
          lineHeight: 1.05,
          margin: 0,
        }}
      >
        {title}
      </h2>
      <p className="mt-3 text-base text-gray-900 sm:text-lg">{line}</p>
      <div
        className="mt-6 bg-[radial-gradient(50%_55%_at_50%_50%,var(--color-gray-alpha-200),transparent)]"
        ref={frame}
      >
        <Window title={`examples/${name}.ts`}>
          <div className={`showpiece-${size} bg-black p-2`} style={{ minHeight: rows * row + 16 }}>
            {near ? <LiveTerminal key={row} name={name} rows={rows} rowHeight={row} /> : null}
          </div>
        </Window>
      </div>
      <pre className="mt-4 overflow-x-auto font-mono text-xs leading-6 text-gray-900">
        <span className="text-gray-700">$ </span>
        {`node examples/${name}.ts\n`}
        <span className="text-gray-700">$ </span>
        {`npx scriptc build examples/${name}.ts -o ${name}`}
      </pre>
    </section>
  )
}
