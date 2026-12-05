import Link from "next/link"
import type { ReactNode } from "react"

/** Links to other pages, in a grid of hairlines. */
export function Cards({ children }: { children: ReactNode }) {
  return (
    <div className="not-prose my-8 grid border-t border-l border-gray-alpha-400 sm:grid-cols-2">
      {children}
    </div>
  )
}

export function Card({
  href,
  title,
  children,
}: {
  href: string
  title: string
  children?: ReactNode
}) {
  return (
    <Link
      className="group block border-r border-b border-gray-alpha-400 p-5 transition-colors hover:bg-gray-alpha-100"
      href={href}
      prefetch={true}
    >
      <span className="flex items-center justify-between gap-3 text-base font-medium text-gray-1000">
        {title}
        <span
          aria-hidden="true"
          className="text-gray-900 transition-transform group-hover:translate-x-0.5"
        >
          →
        </span>
      </span>
      {children ? (
        <span className="mt-1 block text-pretty text-sm leading-5 text-gray-900">{children}</span>
      ) : null}
    </Link>
  )
}
