import type { ReactNode } from "react"

/** A window, as a terminal app or an editor shows one: three dots and a title over its body. */
export function Window({
  title,
  className,
  children,
}: {
  title: string
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={`overflow-hidden rounded-xl border border-gray-alpha-400 bg-background-100 ${className ?? ""}`}
    >
      <div className="flex h-10 items-center gap-3 border-b border-gray-alpha-400 px-4">
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-gray-alpha-400" />
          <span className="size-2.5 rounded-full bg-gray-alpha-400" />
          <span className="size-2.5 rounded-full bg-gray-alpha-400" />
        </span>
        <span className="truncate font-mono text-xs text-gray-900">{title}</span>
      </div>
      {children}
    </div>
  )
}
