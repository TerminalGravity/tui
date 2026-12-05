import {
  center,
  defaultTheme,
  Dialog,
  type Frame,
  Input,
  Listbox,
  runApp,
  split,
  Table,
  Tabs,
  text,
  type Theme,
} from "../packages/tui/src/index.ts"

// Five components on one screen, each changing what the others show: a Listbox picks a project,
// Tabs pick an environment, an Input filters, a Table lists what's left, and a Dialog acts on a
// row. A script presses the keys until you do.

const BLUE = "#3291ff"
const GREEN = "#3ecf8e"
const AMBER = "#f5a623"
const RED = "#ff6166"
const TINT = "#1f1f1f"

const theme: Theme = {
  ...defaultTheme,
  primary: { fg: BLUE, bold: true },
  highlight: { fg: "#ffffff", bg: TINT, bold: true },
  border: { fg: "#6b6b6b" },
}

interface Deployment {
  id: string
  project: string
  environment: string
  branch: string
  status: string
  age: string
}
// Each project's branches; `main` is what production runs.
const branches: Record<string, string[]> = {
  storefront: ["fix/cart-total", "feat/search", "fix/locale", "feat/wishlist", "fix/images"],
  docs: ["fix/typos", "feat/guides", "fix/sidebar", "feat/versions"],
  checkout: ["fix/tax-rounding", "feat/wallets", "fix/retries", "feat/coupons", "fix/address"],
  search: ["feat/synonyms", "fix/ranking", "feat/filters"],
  billing: ["fix/invoices", "feat/receipts", "fix/proration", "feat/usage"],
  dashboard: ["feat/charts", "fix/date-range", "feat/export"],
  auth: ["fix/session-expiry", "feat/passkeys", "fix/redirect"],
  images: ["feat/avif", "fix/cache-headers", "feat/blur"],
  status: ["feat/incidents", "fix/uptime-graph"],
}
// Branches every project has open, after its own.
const shared = ["chore/deps", "feat/dark-mode", "fix/flaky-test", "feat/api-keys", "fix/timeouts"]
const statuses = ["Ready", "Ready", "Ready", "Error", "Ready"]
const ages = ["8s", "2m", "14m", "40m", "1h", "3h", "6h", "1d", "2d"]
let seed = 41

/** The same deployments every run. */
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed
}

const deployments: Deployment[] = []
for (const [project, own] of Object.entries(branches)) {
  const names = [...own, ...shared]
  for (const environment of ["production", "preview"]) {
    const count = environment === "production" ? 10 : names.length
    for (let index = 0; index < count; index++) {
      const building = index === 0 && environment === "preview"
      deployments.push({
        id: random().toString(16).padStart(8, "0").slice(0, 7),
        project,
        environment,
        branch: environment === "production" ? "main" : (names[index] ?? "main"),
        status: building ? "Building" : (statuses[random() % statuses.length] ?? "Ready"),
        age: ages[Math.min(ages.length - 1, index + (building ? 0 : 1) + (random() % 2))] ?? "1d",
      })
    }
  }
}
const projects = Object.keys(branches).map((value) => ({
  value,
  label: value,
}))
const environments = [
  { value: "production", label: "Production" },
  { value: "preview", label: "Preview" },
]
const actions = [
  { value: "Promoted", label: "Promote to production" },
  { value: "Redeployed", label: "Redeploy" },
  { value: "Rolled back to", label: "Roll back to this" },
]
const colors: Record<string, `#${string}`> = { Ready: GREEN, Building: AMBER, Error: RED }

const state = {
  project: "storefront",
  environment: "production",
  query: "",
  row: "",
  open: "",
  action: "Promoted",
  done: "",
  doneAt: 0,
  /** Which part has the focus, as the last frame drew it. */
  focus: "",
  /** When someone last pressed a key or clicked, on the frame's clock. */
  touched: -1e9,
}
// True while the script presses a key, so its changes aren't taken for someone's.
let scripted = false

function touch() {
  if (!scripted) {
    // The wall clock: the frame's stands still while nothing draws.
    state.touched = performance.now()
  }
}

function shown() {
  const query = state.query.toLowerCase()
  return deployments.filter(
    (one) =>
      one.project === state.project &&
      one.environment === state.environment &&
      (one.branch.includes(query) || one.status.toLowerCase().includes(query)),
  )
}

function view(frame: Frame) {
  const muted = frame.styles.style(frame.theme.muted)
  const narrow = frame.rect.columns < 46
  const [body, footer] = split(frame.rect, "rows", [-1, 1])
  const [left, right] = split(body, "columns", [narrow ? 12 : 14, -1], narrow ? 1 : 2)
  if (!left || !right) {
    return
  }

  // The projects: the table follows the highlight.
  text(frame, left.x + 1, left.y, "Projects", muted)
  text(frame, left.x, left.y + 1, "─".repeat(left.columns), muted)
  Listbox.Root(
    frame,
    {
      id: "projects",
      label: "Projects",
      items: projects,
      value: state.project,
      activation: "automatic",
      onValueChange: (value) => {
        state.project = value
        state.row = ""
        touch()
      },
    },
    (root) => {
      Listbox.Content(root, { ...left, y: left.y + 2, rows: left.rows - 2 })
      if (root.focusWithin) {
        state.focus = "projects"
      }
    },
  )

  const [tabs, rule, filter, , list] = split(right, "rows", [1, 1, 1, 1, -1])
  Tabs.Root(
    frame,
    {
      id: "environments",
      label: "Environment",
      items: environments,
      value: state.environment,
      onValueChange: (value) => {
        state.environment = value
        state.row = ""
        touch()
      },
    },
    (root) => {
      Tabs.List(root, tabs)
      if (root.focusWithin) {
        state.focus = "environments"
      }
    },
  )
  text(frame, right.x, rule.y, "─".repeat(right.columns), muted)

  text(frame, right.x + 1, filter.y, "/", muted)
  Input.Root(
    frame,
    {
      id: "filter",
      label: "Filter",
      value: state.query,
      placeholder: narrow ? "Filter" : "Filter by branch or status",
      onValueChange: (value) => {
        state.query = value
        state.row = ""
        touch()
      },
    },
    (root) => {
      Input.Field(root, { ...filter, x: right.x + 3, columns: right.columns - 3 })
      if (root.focusWithin) {
        state.focus = "filter"
      }
    },
  )

  const rows = shown()
  const wide = right.columns >= 34
  let focused = false
  Table.Root(
    frame,
    {
      id: "deployments",
      label: "Deployments",
      columns: wide
        ? [
            { label: "Build", width: 7 },
            { label: "Branch" },
            { label: "Status", width: 10 },
            { label: "Age", width: 3, align: "right" },
          ]
        : [{ label: "Branch" }, { label: "Status", width: 10 }],
      rows: rows.map((one) => ({
        value: one.id,
        cells: wide
          ? [one.id, one.branch, `● ${one.status}`, one.age]
          : [one.branch, `● ${one.status}`],
      })),
      highlighted: state.row,
      onHighlight: (value) => {
        state.row = value
        touch()
      },
      onValueChange: (value) => {
        state.open = value
        state.action = "Promoted"
        touch()
      },
    },
    (root) => {
      Table.Content(root, { ...list, x: right.x + 1, columns: right.columns - 1 })
      focused = root.focusWithin
      if (focused) {
        state.focus = "deployments"
      }
    },
  )
  // Each status in its color, over what the table drew, while every row is in view.
  if (rows.length < list.rows) {
    const x = right.x + right.columns - (wide ? 14 : 10)
    const at = state.row || rows[0]?.id
    rows.forEach((one, index) => {
      const lit = focused && one.id === at
      text(frame, x, list.y + 1 + index, "●", {
        fg: colors[one.status],
        bg: lit ? TINT : undefined,
      })
    })
  }
  if (rows.length === 0) {
    text(frame, right.x + 1, list.y + 1, "No deployments match.", muted, right)
  }

  // What the dialog last did, for a moment, and then the keys.
  if (state.done && frame.time - state.doneAt < 4000) {
    const x = text(frame, 1, footer.y, "✓ ", { fg: GREEN })
    text(frame, x, footer.y, state.done, 0, footer)
    frame.animate()
  } else {
    const keys = narrow ? "tab moves · enter opens" : "tab moves · ←→ ↑↓ choose · enter opens"
    text(frame, 1, footer.y, keys, muted, footer)
  }

  const opened = deployments.find((one) => one.id === state.open)
  Dialog.Root(
    frame,
    {
      id: "deployment",
      open: opened !== undefined,
      title: opened ? ` ${opened.id} ` : "",
      onOpenChange: (open) => {
        if (!open) {
          state.open = ""
        }
        touch()
      },
    },
    (root) =>
      Dialog.Content(
        root,
        center(frame.rect, Math.min(36, frame.rect.columns - 2), 8),
        (content) => {
          if (!opened) {
            return
          }
          const { x, y, columns } = content.rect
          const inside = { ...content.rect, x: x + 1, columns: columns - 2 }
          let at = text(frame, inside.x, y, "● ", { fg: colors[opened.status] })
          at = text(frame, at, y, opened.status, 0, inside)
          text(frame, at, y, ` · ${opened.branch} · ${opened.age} ago`, muted, inside)
          Listbox.Root(
            frame,
            {
              id: "actions",
              label: "Actions",
              items: actions,
              highlighted: state.action,
              onHighlight: (value) => {
                state.action = value
                touch()
              },
              onValueChange: (value) => {
                state.done = `${value} ${opened.id}`
                state.doneAt = frame.time
                state.open = ""
                touch()
              },
            },
            (menu) => Listbox.Content(menu, { ...content.rect, y: y + 2, rows: 3 }),
          )
          text(frame, inside.x, y + 5, "enter runs · esc closes", muted, inside)
        },
      ),
  )
}

const app = runApp({
  view,
  theme,
  mouse: true,
  keys: () => {
    touch()
    return false
  },
})

// The demo: each step is a wait and the keys pressed after it.
const DEMO: [number, string, string[]][] = [
  [1400, "projects", ["down"]],
  [900, "projects", ["down"]],
  [1100, "environments", ["right"]],
  [1100, "filter", ["f"]],
  [140, "filter", ["i"]],
  [140, "filter", ["x"]],
  [1300, "deployments", ["down"]],
  [800, "deployments", ["enter"]],
  [1300, "", ["down"]],
  [900, "", ["enter"]],
  [1800, "filter", ["backspace", "backspace", "backspace"]],
  [900, "environments", ["left"]],
  [900, "projects", ["up", "up"]],
]
// How long after someone's last key the demo starts again.
const IDLE = 8000
let next = 0

/** Moves the focus to a part with Tab, as someone would. */
function focus(part: string) {
  if (!part) {
    return
  }
  for (let tries = 0; state.focus !== part && tries < 4; tries++) {
    app.press("tab")
  }
}

function step() {
  const [, part, keys] = DEMO[next] ?? [0, "", []]
  if (performance.now() - state.touched < IDLE) {
    // Someone's using it: wait, then start over from a clean screen.
    next = -1
    setTimeout(step, 500)
    return
  }
  scripted = true
  if (next < 0) {
    state.project = "storefront"
    state.environment = "production"
    state.query = ""
    state.row = ""
    state.open = ""
    app.redraw()
    app.settle()
  } else {
    focus(part)
    for (const key of keys) {
      app.press(key)
    }
  }
  scripted = false
  next = (next + 1) % DEMO.length
  setTimeout(step, DEMO[next]?.[0] ?? 1000)
}

setTimeout(step, DEMO[0]?.[0] ?? 1000)
