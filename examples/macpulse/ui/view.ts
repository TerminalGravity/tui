import { type Frame, type Rect, split } from "../../../packages/tui/src/index.ts"
import { shown, state } from "../core/state.ts"
import { NO_RECT, ui } from "../core/ui.ts"
import { SHOW_CLOUD } from "../sources/cloud.ts"
import { showTrouble } from "../sources/trouble.ts"
import { drawProcesses, drawWhoDetails, whoLayout } from "./apps.ts"
import { attentionRows, drawAttention } from "./attention.ts"
import { drawCloud } from "./cloud.ts"
import { drawCpu } from "./cpu.ts"
import { drawFooter } from "./footer.ts"
import { drawGpu } from "./gpu.ts"
import { drawHeader } from "./header.ts"
import { drawLounge } from "./lounge.ts"
import { pageOf } from "./page.ts"
import "./pages.ts"
import { drawMemory } from "./memory.ts"
import { drawModels } from "./models.ts"
import { drawNetwork } from "./network.ts"
import { drawOverlay } from "./overlay.ts"
import { drawPower } from "./power.ts"
import { drawVitals } from "./rail.ts"
import { drawThermals } from "./thermals.ts"
import { drawTrouble } from "./trouble.ts"
import { drawSessions, sessionCount } from "./sessions.ts"
import { drawNow, storyOf } from "./turns.ts"

// Four pages, each about one thing, on 1, 2, 3 and 9: the work the models are doing and for
// whom; who is using what; the machine at full size; and the aura, with what the models wrote
// lately and the fun facts. The pages about work keep the machine's vitals in a strip at the
// bottom, so it's never out of sight.

/** From this wide, the pages about work keep the machine's vitals in a strip at the bottom. */
const MEDIUM = 80

function glide(frame: Frame) {
  const step = Math.min(1, frame.delta / 250)
  shown.cpu += (state.cpu - shown.cpu) * step
  shown.gpu += (state.gpu.device - shown.gpu) * step
  shown.renderer += (state.gpu.renderer - shown.renderer) * step
  shown.tiler += (state.gpu.tiler - shown.tiler) * step
  for (let core = 0; core < shown.cores.length; core++) {
    const target = state.cores[core] ?? 0
    shown.cores[core] = (shown.cores[core] ?? 0) + (target - (shown.cores[core] ?? 0)) * step
  }
}

/** The body with the vitals strip under it, when the window is wide enough to read one. */
function withVitals(frame: Frame, body: Rect) {
  const strip = frame.rect.columns >= MEDIUM ? (frame.rect.rows >= 45 ? 2 : 1) : 0
  const [main, vitals] = split(body, "rows", [-1, strip])
  if (vitals && strip) {
    drawVitals(frame, vitals)
  }
  return main
}

/** Work, on 1: the models and what they're doing for whom, the whole width given to it. */
function work(frame: Frame, body: Rect) {
  const main = withVitals(frame, body)
  if (main) {
    drawModels(frame, main)
  }
}

/** Who, on 2: every agent, container and app, and beside them the details of the one picked. */
function who(frame: Frame, body: Rect) {
  const main = withVitals(frame, body)
  if (!main) {
    return
  }
  whoLayout.beside = main.columns >= 150
  if (!whoLayout.beside) {
    drawProcesses(frame, main)
    return
  }
  const [list, details] = split(main, "columns", [
    Math.min(118, Math.floor(main.columns * 0.6)),
    -1,
  ])
  if (list && details) {
    drawProcesses(frame, list)
    drawWhoDetails(frame, details)
  }
}

/** The machine, on 3: the hardware at full size, the charts above and the four panels below. */
function machine(frame: Frame, body: Rect) {
  const [top, middle] = split(body, "rows", [-3, -2])
  if (top) {
    const [cpu, gpu] = split(top, "columns", [-1, -1])
    if (cpu && gpu) {
      drawCpu(frame, cpu)
      drawGpu(frame, gpu)
    }
  }
  if (middle) {
    const [mem, power, thermals, net] = split(middle, "columns", [-1, -1, -1, -1])
    if (mem && power && thermals && net) {
      drawMemory(frame, mem)
      drawPower(frame, power)
      drawThermals(frame, thermals)
      drawNetwork(frame, net)
    }
  }
  if (SHOW_CLOUD && body.rows >= 40) {
    drawCloud(frame, { ...body, y: body.y + body.rows - 12, rows: 12 })
  }
}

function view(frame: Frame) {
  glide(frame)
  ui.rects.who = NO_RECT
  ui.rects.models = NO_RECT
  ui.rects.timeline = NO_RECT
  const warning = showTrouble()
  const rows = frame.rect.rows
  // The story of the work being done heads the pages about it: three rows for a story, two
  // for what happened last when there's none.
  const page = pageOf(ui.view)
  const told = ui.view === "work" || ui.view === "who" || Boolean(page?.now)
  // Two or more agent sessions get a row each and one for the model they share.
  const sessions = told ? sessionCount() : 0
  const many = sessions >= 2
  const now = !told
    ? 0
    : many
      ? Math.min(sessions + 1, rows >= 40 ? 6 : rows >= 26 ? 3 : 2)
      : rows >= 40 && storyOf()
        ? 3
        : rows >= 26
          ? 2
          : 1
  // What needs a look, on one line under the story, on every page about work.
  const alert = told ? attentionRows() : 0
  const [header, banner, band, notice, , body, footer] = split(frame.rect, "rows", [
    1,
    warning ? 2 : 0,
    now,
    alert,
    now && rows >= 30 ? 1 : 0,
    -1,
    1,
  ])
  if (header) {
    drawHeader(frame, header)
  }
  if (banner && warning) {
    drawTrouble(frame, banner)
  }
  if (band && now && many) {
    drawSessions(frame, band)
  } else if (band && now) {
    drawNow(frame, band)
  }
  if (notice && alert) {
    drawAttention(frame, { ...notice, x: notice.x + 2, columns: notice.columns - 2 })
  }
  if (body) {
    if (page) {
      const main = page.vitals ? withVitals(frame, body) : body
      if (main) {
        page.draw(frame, main)
      }
    } else if (ui.view === "machine") {
      machine(frame, body)
    } else if (ui.view === "aura") {
      drawLounge(frame, body)
    } else if (ui.view === "who") {
      who(frame, body)
    } else {
      work(frame, body)
    }
  }
  if (footer) {
    drawFooter(frame, footer)
  }
  drawOverlay(frame)
}

export { view }
