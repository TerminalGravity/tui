"use client"

import { GhosttyCore } from "@wterm/ghostty"
import { Terminal, useTerminal } from "@wterm/react"
import { type CSSProperties, useEffect, useRef, useState } from "react"

// The keys a page scrolls or moves its focus with.
const PAGE_KEYS = new Set([
  " ",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
])

// The room a terminal keeps around its rows, top and bottom together, in pixels.
const PADDING = 24

interface LiveTerminalProps {
  /** Which example runs: a key of `examples`. */
  name: string
  /** How many rows the terminal has. */
  rows?: number
  /** How tall a row is, in pixels, for the room it takes while it loads. */
  rowHeight?: number
  /** Takes as many rows as make it as tall as it is wide, instead of `rows`. */
  square?: boolean
  /**
   * What paints it: WebGL unless set. The DOM draws flags and keycaps, which the WebGL painter
   * shows as blocks.
   */
  renderer?: "dom" | "webgl"
  className?: string
  style?: CSSProperties
}

/**
 * One of the examples, running in a terminal in the page: its code runs in a worker, and draws in
 * a terminal on Ghostty's engine that the reader can click into and type in. It runs only while
 * it's on screen, and starts again when it quits.
 */
export function LiveTerminal({
  name,
  rows = 12,
  rowHeight = 17,
  square = false,
  renderer = "webgl",
  className,
  style,
}: LiveTerminalProps) {
  const { ref, write, focus } = useTerminal()
  const frame = useRef<HTMLDivElement>(null)
  const worker = useRef<Worker | null>(null)
  const grid = useRef({ columns: 80, rows })
  const [run, setRun] = useState(0)
  const [ready, setReady] = useState(false)
  const [visible, setVisible] = useState(false)
  const [near, setNear] = useState(false)
  // The rows that fill a square, once its width is known.
  const [fit, setFit] = useState(0)
  // Whether its input has the focus, and whether someone gave it: a terminal takes the focus as
  // it starts, which one of many on a page gives back.
  const [focused, setFocused] = useState(false)
  const asked = useRef(false)
  // Each terminal has an engine of its own, loaded once it's near the viewport.
  const [core, setCore] = useState<GhosttyCore | null>(null)

  useEffect(() => {
    if (!near) {
      return
    }
    let current = true
    GhosttyCore.load()
      .then((loaded) => {
        if (current) {
          setCore(loaded)
        }
      })
      .catch((error: unknown) => console.error(error))
    return () => {
      current = false
    }
  }, [near])

  useEffect(() => {
    const node = frame.current
    if (!node) {
      return
    }
    const seen = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting === true))
    const nearby = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setNear(true)
          nearby.disconnect()
        }
      },
      { rootMargin: "300px" },
    )
    seen.observe(node)
    nearby.observe(node)
    // A square one has the rows its width has room for, less the terminal's own padding.
    const sized = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      if (square && width > 0) {
        setFit(Math.max(6, Math.floor((width - PADDING) / rowHeight)))
      }
    })
    sized.observe(node)
    return () => {
      seen.disconnect()
      nearby.disconnect()
      sized.disconnect()
    }
  }, [square, rowHeight])

  useEffect(() => {
    if (!ready || !visible) {
      return
    }
    const started = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
    worker.current = started
    // A clear screen for each run, so a run that quit leaves nothing behind.
    write("\x1b[0m\x1b[2J\x1b[H")
    started.addEventListener("message", (event: MessageEvent<{ type: string; data?: string }>) => {
      if (event.data.type === "write" && event.data.data) {
        write(event.data.data)
      } else if (event.data.type === "exit") {
        setTimeout(() => setRun((count) => count + 1), 400)
      }
    })
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    started.postMessage({ type: "start", name, ...grid.current })
    return () => {
      started.terminate()
      worker.current = null
    }
  }, [name, ready, visible, run, write])

  const shown = square && fit ? fit : rows

  /** Gives the terminal's input the focus: through the terminal, or straight to it. */
  function take() {
    focus()
    const input = frame.current?.querySelector("textarea")
    if (input && document.activeElement !== input) {
      input.focus({ preventScroll: true })
    }
  }

  return (
    <div
      className={className}
      ref={frame}
      style={{
        borderRadius: 8,
        outline: focused ? "2px solid var(--ds-blue-700, #0070f3)" : "2px solid transparent",
        outlineOffset: 2,
        ...style,
      }}
      // A click anywhere on it gives its input the focus, whatever is selected on the page.
      onPointerDown={() => {
        asked.current = true
      }}
      // A drag that selects its text ends without a click: the pointer coming up is enough.
      onPointerUp={take}
      onClick={take}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      // The keys that scroll a page go to the app while it has the focus, never to the page.
      onKeyDown={(event) => {
        if (PAGE_KEYS.has(event.key) && !event.metaKey && !event.defaultPrevented) {
          event.preventDefault()
        }
      }}
    >
      {core ? (
        <Terminal
          ref={ref}
          core={core}
          rows={shown}
          autoResize
          cursorBlink={false}
          // Painted with WebGL, with no history to keep: an app draws on the whole screen.
          renderer={renderer}
          renderingPaused={!visible}
          scrollbackLines={0}
          style={{ borderRadius: 8, overflow: "hidden" }}
          onReady={(terminal) => {
            grid.current = { columns: terminal.cols, rows: terminal.rows }
            setReady(true)
            // The focus it took as it started goes back, unless a click asked for it.
            const active = document.activeElement
            if (
              !asked.current &&
              active instanceof HTMLElement &&
              frame.current?.contains(active)
            ) {
              active.blur()
            }
          }}
          onResize={(columns, rowsNow) => {
            grid.current = { columns, rows: rowsNow }
            worker.current?.postMessage({ type: "resize", columns, rows: rowsNow })
          }}
          onData={(data) => worker.current?.postMessage({ type: "data", data })}
        />
      ) : (
        // The room the terminal takes, while its engine loads.
        <div style={{ height: `calc(${shown} * ${rowHeight}px + ${PADDING}px)` }} />
      )}
    </div>
  )
}
