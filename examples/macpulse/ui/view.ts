import { type Frame, split } from "../../../packages/tui/src/index.ts"
import { shown, state } from "../core/state.ts"
import { SHOW_CLOUD } from "../sources/cloud.ts"
import { trade, tradingActive } from "../sources/trading.ts"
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
import { drawPower } from "./power.ts"
import { drawThermals } from "./thermals.ts"
import { drawTrading, TRADING_ROWS } from "./trading.ts"
import { drawTradingPage } from "./trading-page.ts"
import { drawTrouble } from "./trouble.ts"

function view(frame: Frame) {
  const glide = Math.min(1, frame.delta / 250)
  shown.cpu += (state.cpu - shown.cpu) * glide
  shown.gpu += (state.gpu.device - shown.gpu) * glide
  shown.renderer += (state.gpu.renderer - shown.renderer) * glide
  shown.tiler += (state.gpu.tiler - shown.tiler) * glide
  for (let core = 0; core < shown.cores.length; core++) {
    const target = state.cores[core] ?? 0
    shown.cores[core] = (shown.cores[core] ?? 0) + (target - (shown.cores[core] ?? 0)) * glide
  }

  if (trade.page) {
    const [header, page, footer] = split(frame.rect, "rows", [1, -1, 1])
    if (header) {
      drawHeader(frame, header)
    }
    if (page) {
      drawTradingPage(frame, page)
    }
    if (footer) {
      drawFooter(frame, footer)
    }
    return
  }

  const warning = showTrouble()
  const [header, banner, top, middle, bottom, footer] = split(frame.rect, "rows", [
    1,
    warning ? 2 : 0,
    -3,
    8,
    -6,
    1,
  ])
  if (header) {
    drawHeader(frame, header)
  }
  if (banner && warning) {
    drawTrouble(frame, banner)
  }
  if (top) {
    const [cpu, gpu] = split(top, "columns", [-1, -1])
    if (cpu && gpu) {
      drawCpu(frame, cpu)
      drawGpu(frame, gpu)
    }
  }
  if (middle) {
    // Fans & Temps shares the middle row, so the bottom row and the aura keep their room.
    const [mem, power, thermals, net] = split(middle, "columns", [-1, -1, -1, -1])
    if (mem && power && thermals && net) {
      drawMemory(frame, mem)
      drawPower(frame, power)
      drawThermals(frame, thermals)
      drawNetwork(frame, net)
    }
  }
  if (bottom) {
    const [procs, modelArea, aura] = split(bottom, "columns", [-3, -4, -3])
    if (procs && modelArea && aura) {
      drawProcesses(frame, procs)
      drawModels(frame, modelArea)
      // The cloud panel is off for now, so the aura keeps the whole column, or what trading leaves.
      if (tradingActive()) {
        const [trading, rest] = split(aura, "rows", [Math.min(TRADING_ROWS, aura.rows), -1])
        if (trading) {
          drawTrading(frame, trading)
        }
        if (rest && rest.rows >= 6) {
          drawAura(frame, rest)
        }
      } else if (SHOW_CLOUD && aura.rows >= 16) {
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
  if (footer) {
    drawFooter(frame, footer)
  }
}

export { view }
