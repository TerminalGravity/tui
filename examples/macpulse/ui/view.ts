import { type Frame, type Rect, split } from "../../../packages/tui/src/index.ts"
import { shown, state } from "../core/state.ts"
import { NO_RECT, ui } from "../core/ui.ts"
import { SHOW_CLOUD } from "../sources/cloud.ts"
import { showTrouble } from "../sources/trouble.ts"
import { drawProcesses } from "./apps.ts"
import { drawAura } from "./aura.ts"
import { drawCloud } from "./cloud.ts"
import { drawCpu } from "./cpu.ts"
import { drawFooter } from "./footer.ts"
import { drawGpu } from "./gpu.ts"
import { drawHeader } from "./header.ts"
import { drawMemory } from "./memory.ts"
import { drawModels } from "./models.ts"
import { drawNetwork } from "./network.ts"
import { drawOverlay } from "./overlay.ts"
import { drawPower } from "./power.ts"
import { drawRail, drawVitals } from "./rail.ts"
import { drawThermals } from "./thermals.ts"
import { drawTrouble } from "./trouble.ts"
import { drawNow, storyOf } from "./turns.ts"

// Two views. The overview is laid out by the questions it answers: under the header, what is
// happening now; then who is using what, on the left; the models and their replies in the
// middle; and the machine's vitals on the right, or in a strip when the window is narrower. The
// machine view is the hardware at full size, for when the machine itself is the question.

/** The overview's breakpoints: three columns from this wide, two from the next, else one. */
const WIDE = 200
const MEDIUM = 100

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

function overview(frame: Frame, body: Rect) {
  const { columns, rows } = frame.rect
  const strip = columns < WIDE && columns >= MEDIUM ? (rows >= 45 ? 2 : 1) : 0
  const [panels, vitals] = split(body, "rows", [-1, strip])
  if (!panels) {
    return
  }
  ui.rects.who = NO_RECT
  ui.rects.models = NO_RECT
  if (columns >= WIDE) {
    const [who, middle, rail] = split(panels, "columns", [78, -1, 46])
    if (who && middle && rail) {
      drawProcesses(frame, who)
      drawModels(frame, middle)
      drawRail(frame, rail)
    }
  } else if (columns >= MEDIUM) {
    const [who, middle] = split(panels, "columns", [-5, -6])
    if (who && middle) {
      drawProcesses(frame, who)
      drawModels(frame, middle)
    }
  } else if (ui.focus === "who") {
    drawProcesses(frame, panels)
  } else {
    drawModels(frame, panels)
  }
  if (vitals && strip) {
    drawVitals(frame, vitals)
  }
}

/** The hardware at full size: the CPU and GPU charts, the four small panels, apps and the aura. */
function machine(frame: Frame, body: Rect) {
  const [top, middle, bottom] = split(body, "rows", [-3, 8, -6])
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
  if (bottom) {
    const [procs, modelArea, aura] = split(bottom, "columns", [-4, -4, -2])
    if (procs && modelArea && aura) {
      drawProcesses(frame, procs)
      drawModels(frame, modelArea)
      // The cloud panel is off for now, so the aura keeps the whole column.
      if (SHOW_CLOUD && aura.rows >= 16) {
        const [cloud, rest] = split(aura, "rows", [-3, -2])
        if (cloud && rest) {
          drawCloud(frame, cloud)
          drawAura(frame, rest)
        }
      } else {
        drawAura(frame, aura)
      }
    }
  }
}

function view(frame: Frame) {
  glide(frame)
  const warning = showTrouble()
  const rows = frame.rect.rows
  // Three rows for a story, two for a fact when nothing is being done.
  const now = ui.view === "overview" ? (rows >= 40 && storyOf() ? 3 : rows >= 26 ? 2 : 1) : 0
  const [header, banner, band, body, footer] = split(frame.rect, "rows", [
    1,
    warning ? 2 : 0,
    now,
    -1,
    1,
  ])
  if (header) {
    drawHeader(frame, header)
  }
  if (banner && warning) {
    drawTrouble(frame, banner)
  }
  if (band && now) {
    drawNow(frame, band)
  }
  if (body) {
    if (ui.view === "machine") {
      machine(frame, body)
    } else {
      overview(frame, body)
    }
  }
  if (footer) {
    drawFooter(frame, footer)
  }
  drawOverlay(frame)
}

export { view }
