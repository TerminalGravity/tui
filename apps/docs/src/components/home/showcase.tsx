"use client"

import { useEffect, useState } from "react"
import { LiveTerminal } from "@/components/live-example/live-terminal"

interface ShowcaseItem {
  /** The example it runs: a key of `examples`. */
  name: string
  label: string
  /** Its file in the repository. */
  file: string
  lines: number
  /** What the reader can do with it. */
  hint: string
}

const sourceCache = new Map<string, string>()
const sourceRequests = new Map<string, Promise<string>>()

function loadSource(name: string) {
  const cached = sourceCache.get(name)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }
  const pending = sourceRequests.get(name)
  if (pending) {
    return pending
  }
  const request = fetch(`/api/example-source/${encodeURIComponent(name)}`)
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Failed to load source (${response.status})`)
      }
      const html = await response.text()
      sourceCache.set(name, html)
      return html
    })
    .finally(() => {
      sourceRequests.delete(name)
    })
  sourceRequests.set(name, request)
  return request
}

/**
 * The repository's examples in one window: a tab for each, running live, with its source a click
 * away.
 */
export function Showcase({
  items,
  rows = 40,
}: {
  items: ShowcaseItem[]
  /** How many rows each terminal has. */
  rows?: number
}) {
  const [picked, setPicked] = useState(items[0]?.name ?? "")
  const [source, setSource] = useState(false)
  const [sourceHtml, setSourceHtml] = useState<string | null>(null)
  const item = items.find((entry) => entry.name === picked) ?? items[0]
  const activeName = item?.name

  useEffect(() => {
    if (!source || !activeName) {
      return
    }
    const cached = sourceCache.get(activeName)
    if (cached !== undefined) {
      setSourceHtml(cached)
      return
    }
    let current = true
    setSourceHtml(null)
    loadSource(activeName)
      .then((html) => {
        if (current) {
          setSourceHtml(html)
        }
      })
      .catch((error: unknown) => console.error(error))
    return () => {
      current = false
    }
  }, [source, activeName])

  if (!item) {
    return null
  }

  const prefetchSource = () => {
    loadSource(item.name).catch(() => undefined)
  }

  return (
    <div className="not-prose @container">
      <div className="overflow-hidden rounded-xl border border-gray-alpha-400 bg-background-100">
        <div className="flex items-center gap-4 border-b border-gray-alpha-400 px-4 py-2">
          <span className="flex gap-1.5 max-sm:hidden">
            <span className="size-2.5 rounded-full bg-gray-alpha-400" />
            <span className="size-2.5 rounded-full bg-gray-alpha-400" />
            <span className="size-2.5 rounded-full bg-gray-alpha-400" />
          </span>
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto" role="tablist">
            {items.map((entry) => (
              <button
                aria-selected={entry.name === item.name}
                className={`shrink-0 rounded-full px-3 py-1 text-[13px] font-medium transition-colors ${
                  entry.name === item.name
                    ? "bg-gray-1000 text-background-100"
                    : "text-gray-900 hover:text-gray-1000"
                }`}
                key={entry.name}
                onClick={() => setPicked(entry.name)}
                role="tab"
                type="button"
              >
                {entry.label}
              </button>
            ))}
          </div>
          <span className="shrink-0 font-mono text-xs text-gray-900 @max-4xl:hidden">
            {item.file} · {item.lines} lines
          </span>
          <button
            aria-pressed={source}
            className={`shrink-0 rounded-full border border-gray-alpha-400 px-3 py-1 text-[13px] font-medium transition-colors ${
              source ? "bg-gray-alpha-300" : "hover:bg-gray-alpha-200"
            }`}
            onClick={() => setSource((shown) => !shown)}
            onFocus={prefetchSource}
            onPointerEnter={prefetchSource}
            type="button"
          >
            Source
          </button>
        </div>
        <div className="relative bg-black">
          <div className="showcase-terminal p-2">
            <LiveTerminal name={item.name} rowHeight={15} rows={rows} />
          </div>
          {source && (
            <div className="absolute inset-0 overflow-auto bg-background-100 p-5">
              {sourceHtml === null ? (
                <p className="font-mono text-[13px] text-gray-900">Loading source…</p>
              ) : (
                // Highlighted HTML comes from the static build-time Shiki route for repo examples.
                <div dangerouslySetInnerHTML={{ __html: sourceHtml }} />
              )}
            </div>
          )}
        </div>
      </div>
      <p className="mt-3 text-sm text-gray-900">
        Running in your browser, from the same file that compiles to a native executable.{" "}
        {item.hint}
      </p>
    </div>
  )
}
