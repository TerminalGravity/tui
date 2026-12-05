const repository = "https://github.com/vercel-labs/tui/blob/main"

// The examples a page can run that are files in the repository's `examples` directory, by name.
// The others are the docs' own snippets, whose code the page already shows.
const files: Record<string, string> = {
  "agent-chat": "agent-chat",
  assistant: "assistant",
  components: "components",
  dashboard: "dashboard",
  deploy: "deploy",
  desktop: "desktop",
  driven: "driven",
  earth: "earth",
  ember: "ember",
  events: "events",
  finder: "finder",
  fireworks: "fireworks",
  fluid: "fluid",
  glide: "glide",
  globe: "globe",
  graph: "graph",
  hello: "hello",
  ink: "ink",
  keys: "keys",
  koi: "koi",
  layout: "layout",
  logs: "logs",
  markdown: "markdown",
  maze: "maze",
  million: "million",
  prompt: "prompt",
  prompts: "prompts",
  radar: "radar",
  regions: "regions",
  rendering: "rendering",
  ridgeline: "ridgeline",
  rollout: "rollout",
  runner: "runner",
  scenes: "shader",
  unicode: "unicode",
  shooter: "shooter",
  trace: "trace",
}

/** An example's file in the repository, like `examples/shader.ts`, or null for a snippet. */
export function exampleFile(name: string) {
  const file = files[name]
  return file ? `examples/${file}.ts` : null
}

/** Where an example's file is on GitHub, or null for a snippet. */
export function exampleUrl(name: string) {
  const file = exampleFile(name)
  return file ? `${repository}/${file}` : null
}

/** The examples the gallery can show, in its order. Without `names`, it shows the first six. */
export const galleryExamples: { name: string; label: string; hint: string }[] = [
  {
    name: "dashboard",
    label: "Dashboard",
    hint: "Every pixel is drawn again 60 times a second. Move the pointer over the chart.",
  },
  {
    name: "earth",
    label: "Earth",
    hint: "A color for every pixel. Click it, then turn it with the arrow keys.",
  },
  { name: "maze", label: "3D", hint: "Click it, then walk with the arrow keys." },
  { name: "fluid", label: "Fluid", hint: "Move the pointer through it." },
  {
    name: "assistant",
    label: "Chat",
    hint: "It asks a question and streams the answer. Click it and type a message of your own.",
  },
  {
    name: "logs",
    label: "Logs",
    hint: "A live request log. Click it and type to filter it, for example status:500.",
  },
  {
    name: "ember",
    label: "Game",
    hint: "Click it, then fly with the arrow keys and fire with Space.",
  },
  { name: "scenes", label: "Shader", hint: "Click it, then press Tab for the next scene." },
  {
    name: "finder",
    label: "Palette",
    hint: "It opens by itself. Click it and type to search 12,480 files and commands.",
  },
  {
    name: "deploy",
    label: "Deploy",
    hint: "Click it, then answer with the arrow keys, Space, and Enter.",
  },
]

/** The examples a gallery shows: `names` in the order given, or the first six. */
export function pickExamples(names?: readonly string[]) {
  return names
    ? names.flatMap((name) => galleryExamples.filter((example) => example.name === name))
    : galleryExamples.slice(0, 6)
}
