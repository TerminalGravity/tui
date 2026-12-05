import Link from "next/link"
import type { ReactNode } from "react"
import { Code } from "@/components/home/code"
import { Command } from "@/components/home/command"
import { Gallery } from "@/components/home/gallery"
import { LiveTerminal } from "@/components/live-example/live-terminal"
import { Window } from "@/components/window"

const h2 = "text-balance text-[40px] leading-none font-[450] tracking-[-0.06em] sm:text-[56px]"
const statement = "text-balance text-2xl leading-8 font-[450] tracking-[-0.04em] text-gray-900"
const pill =
  "flex h-10 items-center rounded-full border border-gray-alpha-400 px-5 text-base font-medium transition-colors hover:bg-gray-alpha-200"
// A soft light behind each window, as if it were lit from above.
const lit = "bg-[radial-gradient(45%_50%_at_50%_50%,var(--color-gray-alpha-200),transparent)]"

// What an agent that writes an app has to go on.
const writes = [
  [
    "It reads the screen",
    "createTestApp runs the app with no terminal. The screen comes back as lines of text, and each cell as its character and style.",
  ],
  [
    "It reads the docs",
    "Every page is also Markdown: add .md to its address, or start from llms.txt.",
  ],
  [
    "It knows what compiles",
    "scriptc coverage names each line that won't compile to native code, and why.",
  ],
] as const

// What a terminal can show, each running in the page.
const shown = [
  [
    "layout",
    "Layout",
    "Split a rectangle into rows and columns that follow the terminal's size.",
    "/docs/concepts/layout",
  ],
  [
    "scenes",
    "Shaders and images",
    "A color for every pixel, and images in kitty and Ghostty.",
    "/docs/guides/graphics",
  ],
  [
    "glide",
    "Motion",
    "Springs, transitions, and easings over the next frames.",
    "/docs/guides/motion",
  ],
  [
    "ridgeline",
    "Canvas and charts",
    "Pixels, braille dots, line charts, and sparklines.",
    "/docs/reference/drawing",
  ],
  [
    "logs",
    "Long lists",
    "A million lines filtered in a few milliseconds a frame.",
    "/docs/guides/long-lists",
  ],
  [
    "ember",
    "Games",
    "Sprites, tilemaps, collision, a camera, and a fixed step.",
    "/docs/guides/games",
  ],
  [
    "components",
    "Components",
    "Listbox, Tabs, Table, Input, Dialog, and your own on the same contract.",
    "/docs/concepts/components",
  ],
  [
    "markdown",
    "Markdown",
    "Headings, lists, code, tables, and inline styles, laid out to a width.",
    "/docs/reference/drawing",
  ],
  [
    "prompts",
    "Prompts",
    "Text, select, confirm, spinner, and progress below the cursor.",
    "/docs/guides/prompts",
  ],
  [
    "events",
    "Keys and mouse",
    "Modifiers, the kitty keyboard protocol, whole pastes, clicks, and the wheel.",
    "/docs/concepts/input",
  ],
  [
    "unicode",
    "Unicode",
    "Unicode 17 widths for wide characters, emoji sequences, and combining marks.",
    "/docs/reference/text",
  ],
  [
    "rendering",
    "Rendering",
    "Each frame is compared with the last, and only the cells that changed are sent.",
    "/docs/concepts/rendering-model",
  ],
] as const

/** A section's heading, with what it claims and where to read more beside it, as the hero has. */
function Head({
  title,
  lead,
  children,
  href,
  link,
}: {
  title: ReactNode
  lead: string
  children: string
  href: string
  link: string
}) {
  return (
    <div className="grid items-start gap-x-16 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <h2 className={h2}>{title}</h2>
      <div className="max-w-[460px] xl:pt-2">
        <p className={statement}>
          <span className="text-gray-1000">{lead}</span> {children}
        </p>
        <Link
          className="mt-5 inline-block text-sm font-medium underline-offset-4 hover:underline"
          href={href}
          prefetch={true}
        >
          {link}
        </Link>
      </div>
    </div>
  )
}

// The native executable against Node.js: the bar is to scale.
const numbers = [
  {
    name: "Start",
    value: "~2",
    unit: "ms",
    share: 1 / 80,
    versus: "Up to 80× faster than Node",
  },
  { name: "Memory", value: "4", unit: "MB", share: 1 / 20, versus: "20× less than Node" },
  { name: "Native binary", value: "2", unit: "MB", share: 1 / 50, versus: "50× smaller than Node" },
]

export function generateStaticParams() {
  return [{ lang: "en" }]
}

export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-[1440px] px-6">
      <section className={`pt-16 pb-24 sm:pt-24 ${lit}`}>
        <div className="grid items-end gap-8 lg:grid-cols-[minmax(0,1fr)_400px]">
          <h1 className="text-[44px]! leading-none! font-normal! tracking-[-0.06em]! sm:text-[64px]!">
            Terminal apps.
            <br />
            Written in TypeScript.
            <br />
            Compiled to native.
          </h1>
          <div>
            <p className={statement}>
              <span className="text-gray-1000">Starts in ~2 ms. Agent-native.</span> Up to 80×
              faster, 50× smaller, 20× less memory than Node.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Command>npm install tui</Command>
              <Link className={pill} href="/docs" prefetch={true}>
                Read the docs
              </Link>
            </div>
          </div>
        </div>
        <div className="mt-12 sm:mt-16">
          <Gallery />
        </div>
      </section>

      <section className="py-24 sm:py-32">
        <Head
          title={
            <>
              One executable.
              <br />
              Starts in ~2 ms.
            </>
          }
          lead="scriptc compiles your app to a 2 MB native binary."
          href="/docs/guides/performance"
          link="See how it's measured"
        >
          Up to 80× faster, 50× smaller, and 20× less memory than Node, and the same code runs on
          Node.js.
        </Head>
        <div className="mt-12 grid gap-5 sm:mt-16 md:grid-cols-2 xl:grid-cols-4">
          <Window title="Terminal">
            <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-7">
              <span className="text-gray-900">$ </span>node app.ts
              {"\n"}
              <span className="text-gray-900">$ </span>npx scriptc build app.ts -o app
              {"\n"}
              <span className="text-gray-900">$ </span>./app
            </pre>
          </Window>
          {numbers.map((number) => (
            <div
              className="flex flex-col rounded-xl border border-gray-alpha-400 bg-background-100 p-5"
              key={number.name}
            >
              <h3 className="text-sm text-gray-900">{number.name}</h3>
              <p className="mt-8 text-[64px] leading-none font-[450] tracking-[-0.06em]">
                {number.value}
                <span className="ml-1.5 text-2xl tracking-[-0.04em] text-gray-900">
                  {number.unit}
                </span>
              </p>
              <div className="mt-8 space-y-2">
                <span
                  className="block h-1.5 min-w-1 rounded-full bg-gray-1000"
                  style={{ width: `${number.share * 100}%` }}
                />
                <span className="block h-1.5 rounded-full bg-gray-alpha-400" />
              </div>
              <p className="mt-3 font-mono text-xs text-gray-900">{number.versus}</p>
            </div>
          ))}
        </div>
      </section>

      <section className={`py-24 sm:py-32 ${lit}`}>
        <Head
          title={
            <>
              Used by agents,
              <br />
              not only people
            </>
          }
          lead="One line makes your app an MCP server."
          href="/docs/guides/agents"
          link="Read about agents"
        >
          An agent lists what's on screen and acts on it by name, with no screenshots to read.
        </Head>
        <div className="mt-12 sm:mt-16">
          <Window title="files">
            <div className="bg-black p-2">
              <LiveTerminal name="driven" rows={20} />
            </div>
          </Window>
          <p className="mt-3 text-sm text-gray-900">
            Running in your browser. A script makes the calls an agent would, and the list still
            takes your keys: click it and type.
          </p>
        </div>
        <div className="mt-10 grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Window title="files.ts">
            <Code className="overflow-x-auto p-5" path="snippets/guide-agents.ts" />
          </Window>
          <Window title="Terminal">
            <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-6">
              <span className="text-gray-900">$ </span>fx mcp add files -- files mcp
            </pre>
          </Window>
        </div>
      </section>

      <section className="py-24 sm:py-32">
        <Head
          title={
            <>
              Written and checked
              <br />
              by your agent
            </>
          }
          lead="An agent can't look at a terminal."
          href="/docs/guides/testing"
          link="Read about testing"
        >
          So a tui app runs without one: it presses keys, clicks, and reads the screen back as text.
        </Head>
        <div className="mt-12 grid items-start gap-x-16 gap-y-10 sm:mt-16 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Window title="fruits.test.ts">
            <Code className="overflow-x-auto p-5" path="snippets/test-app.ts" />
          </Window>
          <ul className="space-y-10 xl:pt-4">
            {writes.map(([name, about]) => (
              <li key={name}>
                <h3 className="text-xl font-[450] tracking-[-0.03em]">{name}</h3>
                <p className="mt-2 text-pretty text-base leading-6 text-gray-900">{about}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className={`py-24 sm:py-32 ${lit}`}>
        <h2 className={h2}>
          Everything a terminal
          <br />
          can show
        </h2>
        <ul className="mt-12 grid gap-x-5 gap-y-10 sm:mt-16 md:grid-cols-2 xl:grid-cols-3">
          {shown.map(([name, title, about, href]) => (
            <li key={name}>
              <div className="flex aspect-square flex-col justify-center overflow-hidden rounded-xl border border-gray-alpha-400 bg-black p-2">
                <LiveTerminal
                  name={name}
                  rows={14}
                  square
                  renderer={name === "unicode" ? "dom" : "webgl"}
                />
              </div>
              <Link className="group mt-4 block" href={href} prefetch={true}>
                <h3 className="text-base font-medium underline-offset-4 group-hover:underline">
                  {title}
                </h3>
                <p className="mt-1 text-pretty text-sm leading-5 text-gray-900">{about}</p>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col items-center py-24 text-center sm:py-40">
        <h2 className={h2}>Build your first app</h2>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Command>npm install tui</Command>
          <Link className={pill} href="/docs/quick-start" prefetch={true}>
            Quick start
          </Link>
        </div>
      </section>
    </div>
  )
}
