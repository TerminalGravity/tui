import { measures } from "@/lib/measures"

/** The native executable against Node.js, as bars to scale. */
export function Measures({ className }: { className?: string }) {
  return (
    <div
      className={`not-prose rounded-xl border border-gray-alpha-400 bg-background-100 p-5 sm:p-6 ${className ?? ""}`}
    >
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-900">
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-gray-1000" />
          Native, with scriptc
        </span>
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-gray-alpha-500" />
          Node.js 24
        </span>
      </div>
      <dl className="mt-5 space-y-5">
        {measures.map((measure) => (
          <div key={measure.name}>
            <dt className="text-sm text-gray-1000">{measure.name}</dt>
            <dd className="mt-2 space-y-1.5 font-mono text-xs text-gray-1000">
              <span className="flex items-center gap-3">
                <span
                  className="h-2 min-w-1 rounded-full bg-gray-1000"
                  style={{ width: `${(measure.native / measure.node) * 70}%` }}
                />
                {measure.native} {measure.unit}
              </span>
              <span className="flex items-center gap-3 text-gray-900">
                <span className="h-2 w-[70%] rounded-full bg-gray-alpha-500" />
                {measure.node} {measure.unit}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
