"use client"

import { useState } from "react"

/** A command to copy, as a pill: click it to copy the command. Its icon is a check for a moment after. */
export function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false)

  return (
    <button
      className="flex h-10 items-center gap-3 rounded-full border border-gray-alpha-400 bg-background-100 pr-4 pl-5 font-mono text-sm transition-colors hover:bg-gray-alpha-100"
      onClick={() => {
        navigator.clipboard
          .writeText(children)
          .then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
          .catch(() => undefined)
      }}
      aria-label="Copy command"
      title={copied ? "Copied" : "Copy command"}
      type="button"
    >
      <span className="text-gray-900">$</span>
      {children}
      <svg
        aria-hidden="true"
        className={copied ? "text-green-900" : "text-gray-900"}
        fill="none"
        height="14"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width="14"
      >
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect height="14" rx="2" ry="2" width="14" x="8" y="8" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </>
        )}
      </svg>
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </button>
  )
}
