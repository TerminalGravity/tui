import { Window } from "../window"
import { LiveTerminal } from "./live-terminal"

interface LiveExampleProps {
  /** Which example runs: a key of `examples`. */
  name: string
  /** How many rows the terminal has. */
  rows?: number
  /** What the reader can do, under the terminal. */
  caption?: string
  /** The window's title: by default, the command that runs it. */
  title?: string
}

/** One of the docs' examples, running in a window in the page, with what the reader can do under it. */
export function LiveExample({ name, rows = 12, caption, title }: LiveExampleProps) {
  return (
    <figure className="not-prose my-8 bg-[radial-gradient(50%_55%_at_50%_50%,var(--color-gray-alpha-200),transparent)]">
      <Window title={title ?? `node ${name}.ts`}>
        <div className="bg-black p-2">
          <LiveTerminal name={name} rows={rows} />
        </div>
      </Window>
      <figcaption className="mt-3 text-sm text-gray-900">
        {caption ?? "Running in your browser. Click it to type."}
      </figcaption>
    </figure>
  )
}
