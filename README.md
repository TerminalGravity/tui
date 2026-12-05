# tui

<p>
  <a href="https://vercel.com/labs#active-experiments"><img alt="Vercel Labs Experiment" src="https://img.shields.io/badge/LABS-EXPERIMENT-0a0a0a.svg?style=for-the-badge&amp;logo=Vercel&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/tui"><img alt="npm version: tui" src="https://img.shields.io/npm/v/tui.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://github.com/vercel-labs/tui/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/vercel-labs/tui.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/tui"><img alt="npm downloads per month: tui" src="https://img.shields.io/npm/dm/tui.svg?style=for-the-badge&amp;labelColor=000000&amp;label=npm%20downloads" height="28"></a>
</p>

Fast terminal apps in TypeScript, compiled to native.

tui is a TypeScript library for terminal apps. `runApp` runs an app from a `view` function that draws the whole screen from your state, and tui handles keys, paste, the mouse, Unicode widths, and screen diffing. The same file runs on Node.js 24 or later and compiles to one native executable with [scriptc](https://www.npmjs.com/package/scriptc). tui is experimental, and its API will change before 1.0.

<p align="center">
  <img src="https://raw.githubusercontent.com/vercel-labs/tui/main/.github/media/showcase.gif" alt="Six example apps, one after another: fireworks over a city skyline, koi swimming in a pond, a ridgeline of request latency, a chat streaming a Markdown answer, a first-person shooter in a stone vault, and a globe of deploy regions" width="800">
</p>

## Installation

Install with Node.js 24 or later and npm:

```console
$ npm install tui
$ npm install -D scriptc
```

Add `"type": "module"` to `package.json`, so `app.ts` runs as an ES module. Building a native executable needs clang and a linker. See the [Quick Start](https://tui-sdk.dev/docs/quick-start) for prerequisites.

## Build an app

Create `app.ts`:

```ts
import { Listbox, runApp, split, text } from "tui"

const fruits = ["Apple", "Banana", "Cherry", "Grape"].map((value) => ({ value, label: value }))
let picked = "nothing yet"

runApp({
  view: (frame) => {
    const [list, footer] = split(frame.rect, "rows", [-1, 1])
    Listbox.Root(frame, { items: fruits, onValueChange: (value) => (picked = value) }, (root) =>
      Listbox.Content(root, list),
    )
    text(frame, 0, footer.y, `Picked: ${picked}`, frame.theme.muted)
  },
})
```

`node` runs the file without compiling it, and `scriptc build` writes an executable:

```console
$ node app.ts
$ npx scriptc build app.ts -o app
$ ./app
```

The arrow keys move through the list, Enter picks a fruit, and Ctrl+C quits.

## What's in it

- `Listbox`, `CheckboxGroup`, `Tabs`, `Table`, `Input`, `Textarea`, `Dialog`, and `ScrollArea`: components drawn every frame from your state.
- `definePrimitive`: build a component on the same state, focus, and change contract as the built-in components.
- `tui/prompt`: text, select, multiselect, confirm, spinner, and progress prompts below the cursor.
- `createMarkdown` and `drawLines`: paragraphs, headings, lists, code, tables, and inline styles laid out to a width.
- `createCanvas`, `drawShader`, `createChart`, and `createImage`: pixels, braille dots, shaders, charts, and images.
- `createSpring`, `createTransition`, and the easings: numbers that move toward a target over the next frames.
- `createFilter`, `findMatch`, and `drawMatches`: matching lines in a long list; `drawMeter` and `drawSparkline` draw one value and its history.
- `widthOf`, `wrap`, and `truncate`: Unicode 17 widths; `split`, `inset`, `center`, `text`, and `paint` are rect helpers and one-line drawing.

## Built for agents

`tui/agent` is an MCP server that lets an agent read and act on a running app with `snapshot` and `act`. `createTestApp` runs an app with no terminal, so a test presses keys, types, clicks, and reads the screen back. See [Agents](https://tui-sdk.dev/docs/guides/agents) and [Testing](https://tui-sdk.dev/docs/guides/testing).

## Examples

Run an example from a clone of the repository:

```console
$ node examples/fluid.ts
```

- `hello.ts`: a chat with an input at the bottom and a log that stays at its newest line.
- `table.ts`: a table of runs, with a row picked and a value copied.
- `logs.ts`: a million-line log that filters as you type.
- `motion.ts`: springs, transitions, a chart, a meter, and a sparkline.
- `shader.ts`: a ray marched torus, a tunnel, and a plasma.
- `fluid.ts`: a fluid simulation stirred by the pointer.

See every example and its source at [tui-sdk.dev/docs/examples](https://tui-sdk.dev/docs/examples).

## Performance

Native executables start in about 2 ms, up to 80x faster to the first frame than Node.js. The binary is about 50x smaller than the Node.js runtime (2.2 MB stripped) and uses about 20x less memory (about 4 MB vs 93 MB). See [Performance](https://tui-sdk.dev/docs/guides/performance) for how these are measured; the benchmark runs with `pnpm bench:node-vs-native`.

## Documentation

- [Quick Start](https://tui-sdk.dev/docs/quick-start): install tui and build your first app.
- [Components](https://tui-sdk.dev/docs/concepts/components): the component model, parts, and state.
- [Agents](https://tui-sdk.dev/docs/guides/agents): let an agent use a running app over MCP.
- [Performance](https://tui-sdk.dev/docs/guides/performance): start time, frame times, memory, and size.
- [Examples](https://tui-sdk.dev/docs/examples): complete programs, running in the browser.
- [API reference](https://tui-sdk.dev/docs/reference/components): every component's props, parts, and callbacks.

## License

Apache-2.0
