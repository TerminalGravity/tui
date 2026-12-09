import {
  drawSparkline,
  type Key,
  matchesShortcut,
  type Frame,
  type Rect,
  rgb,
  text,
  truncate,
  widthOf,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { bytes, compactDuration, monthDay, pad, short, tokens } from "../core/format.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, TEAL, TEXT, VIOLET } from "../core/theme.ts"
import { ui } from "../core/ui.ts"
import { installed, models, pick, shortOwner } from "../sources/models/model.ts"
import { unload, unloadingOf } from "../sources/models/access.ts"
import { gpuOf, openOf, statusOf } from "../sources/models/status.ts"
import { slowdowns, speedStats } from "../sources/speed.ts"
import { activity } from "../sources/tracing/activity.ts"
import { clientsOf, servers } from "../sources/tracing/clients.ts"
import { jobLeft, jobSilent, jobsOf, jobStalled } from "../sources/tracing/jobs.ts"
import { drawReplies, drawTurns } from "./turns.ts"
import { label, meterRow, panel } from "./widgets.ts"

/** What's serving outside any app, wrapped over `rows` lines: "serving  :8797 python · webhook · …". */
function drawServers(frame: Frame, inner: Rect, y: number, rows: number) {
  if (!servers.length || rows < 1) {
    return
  }
  const start = text(frame, inner.x, y, "serving  ", { fg: FAINT }, inner)
  const end = inner.x + inner.columns
  let x = start
  let row = 0
  for (const server of servers) {
    const part = `:${server.port} ${server.name}`
    const sep = x > start ? " · " : ""
    if (x + widthOf(sep + part) > end) {
      if (++row >= rows) {
        break
      }
      x = start
      text(frame, x, y + row, part, { fg: MUTED }, inner)
      x += widthOf(part)
      continue
    }
    x = text(frame, x, y + row, sep + part, { fg: MUTED }, inner)
  }
}

/** What the models did while macpulse watched: "12:41  coder-14b for eval-batch  2m 10s". */
function drawActivity(frame: Frame, inner: Rect, y: number, rows: number) {
  const list = activity()
  if (rows < 3 || !list.length) {
    return
  }
  text(frame, inner.x, y, "recent", { fg: FAINT }, inner)
  for (let index = 0; index < Math.min(list.length, rows - 1); index++) {
    const run = list[index]
    if (!run) {
      break
    }
    const start = localTime(run.start)
    const time = `${pad(start.hours)}:${pad(start.minutes)}`
    const took = compactDuration(Math.max(1, (run.end - run.start) / 1000))
    const row = y + 1 + index
    let x = text(frame, inner.x, row, `${time}  `, { fg: FAINT }, inner)
    x = text(frame, x, row, run.model, { fg: TEXT }, inner)
    if (run.who) {
      x = text(frame, x, row, ` for ${run.who}`, { fg: MUTED }, inner)
    }
    text(
      frame,
      x,
      row,
      `  ${took}${run.live ? " so far" : ""}`,
      { fg: run.live ? GREEN : FAINT },
      inner,
    )
  }
}

function drawModels(frame: Frame, rect: Rect) {
  const list = [...models.values()].toSorted((a, b) => a.id.localeCompare(b.id))
  ui.rects.models = rect
  const inner = panel(
    frame,
    rect,
    list.length ? `Models · ${list.length} loaded` : "Models",
    PINK,
    ui.focus === "models",
  )
  const bottom = inner.y + inner.rows
  const shelf = [...installed].map(([app, count]) => `${app} ${count}`).join(" · ")
  if (!list.length) {
    text(frame, inner.x, inner.y, "Nothing loaded right now.", { fg: MUTED }, inner)
    text(
      frame,
      inner.x,
      inner.y + 1,
      "llama.cpp, Ollama, LM Studio, oMLX and MLX show up here.",
      { fg: FAINT },
      inner,
    )
    if (shelf) {
      text(frame, inner.x, inner.y + 3, `installed · ${shelf}`, { fg: FAINT }, inner)
    }
    drawServers(frame, inner, inner.y + 5, Math.min(2, inner.rows - 5))
    return
  }
  // Unless one was picked with m, follow whichever is generating.
  const busy = list.find((model) => statusOf(model)[0] === "generating")
  if (!pick.manual && busy) {
    pick.id = busy.id
  }
  const model = list.find((candidate) => candidate.id === pick.id) ?? list[0]
  if (!model) {
    return
  }
  pick.id = model.id
  const pulse = 0.5 + 0.5 * Math.sin(frame.time / 180)
  let y = inner.y

  // With more than one loaded, a line each, and the chosen one in full below.
  const lines = list.length > 1 ? Math.min(list.length, Math.max(1, Math.floor(inner.rows / 4))) : 0
  // The chosen model stays in sight: the list starts as late as it has to.
  const chosenAt = list.findIndex((candidate) => candidate.id === model.id)
  const first = Math.max(0, Math.min(list.length - lines, chosenAt - lines + 1))
  const sizeWidth = 9
  for (let at = 0; at < lines; at++) {
    const item = list[first + at]
    if (!item) {
      break
    }
    const [status, color] = statusOf(item)
    const chosen = item.id === model.id
    const live = status === "generating" || status === "reading prompt" || status === "busy"
    text(frame, inner.x, y, chosen ? "▸" : " ", { fg: TEXT, bold: true }, inner)
    text(
      frame,
      inner.x + 1,
      y,
      "●",
      { fg: live ? rgb(pulse * 0.4, 0.5 + pulse * 0.5, 0.4) : FAINT },
      inner,
    )
    const right = `${shortOwner(item.owner).padStart(9)} ${(item.size ? bytes(item.size, 0) : "").padStart(sizeWidth - 3)}  ${status.padEnd(10)}`
    const nameWidth = Math.max(4, inner.columns - 3 - right.length - 1)
    text(
      frame,
      inner.x + 3,
      y,
      truncate(item.name, nameWidth),
      { fg: chosen ? TEXT : MUTED, bold: chosen },
      inner,
    )
    const rightX = inner.x + inner.columns - right.length
    text(frame, rightX, y, shortOwner(item.owner).padStart(9), { fg: FAINT }, inner)
    text(
      frame,
      rightX + 10,
      y,
      (item.size ? bytes(item.size, 0) : "").padStart(sizeWidth - 3),
      { fg: FAINT },
      inner,
    )
    text(frame, rightX + 10 + sizeWidth - 1, y, status, { fg: color }, inner)
    y++
  }
  if (lines) {
    text(frame, inner.x, y++, "─".repeat(inner.columns), { fg: "#262626" }, inner)
  } else {
    const [status, color] = statusOf(model)
    const live = status !== "idle" && status !== "offline"
    const x = text(
      frame,
      inner.x,
      y,
      "●",
      { fg: live ? rgb(pulse * 0.4, 0.5 + pulse * 0.5, 0.4) : FAINT },
      inner,
    )
    text(
      frame,
      x + 1,
      y,
      truncate(model.name, inner.columns - status.length - 3),
      { fg: TEXT, bold: true },
      inner,
    )
    text(
      frame,
      inner.x + inner.columns - status.length,
      y,
      status,
      { fg: color, bold: true },
      inner,
    )
    y++
  }

  const via = model.owner === model.engine ? model.engine : `${model.engine} via ${model.owner}`
  const about = [
    model.params,
    model.quant,
    model.size ? `${bytes(model.size)} on disk` : "",
    model.kind,
    model.quant.toUpperCase().startsWith("UD-") ? "Unsloth Dynamic" : "",
    model.vision ? "vision" : "",
    via,
  ]
  text(
    frame,
    inner.x,
    y++,
    truncate(about.filter(Boolean).join(" · "), inner.columns),
    { fg: MUTED },
    inner,
  )
  const setup = [
    model.ctx
      ? `ctx ${tokens(model.ctx)}${model.maxCtx > model.ctx ? ` of ${tokens(model.maxCtx)}` : ""}`
      : "",
    model.kv ? `KV ${model.kv}` : "",
    model.flash ? "flash-attn" : "",
    model.spec ? `spec ${model.spec}` : "",
    model.uptime ? `up ${compactDuration(model.uptime)}` : "",
  ]
  text(frame, inner.x, y++, setup.filter(Boolean).join(" · "), { fg: FAINT }, inner)
  // A caller's count is its processes; through an app server in front of the model, like a batch
  // job's, it's the connections it has open there.
  const users = clientsOf(model)
  label(
    frame,
    inner.x,
    y++,
    "connected",
    truncate(users || "no one", Math.max(4, inner.columns - 10)),
    inner,
    users ? TEXT : FAINT,
  )
  // A batch job working the model, busiest first: who started it, and how far it has got.
  for (const job of jobsOf(model)) {
    if (y >= bottom - 3) {
      break
    }
    const since = localTime(job.started)
    const when = job.started ? ` at ${pad(since.hours)}:${pad(since.minutes)}` : ""
    const x = text(frame, inner.x, y, "▶ ", { fg: GREEN, bold: true }, inner)
    const after = text(frame, x, y, job.name, { fg: TEXT, bold: true }, inner)
    text(
      frame,
      after,
      y++,
      ` · started${job.by ? ` by ${job.by}` : ""}${when}`,
      { fg: MUTED },
      inner,
    )
    if (job.total) {
      const stalled = jobStalled(job)
      const left = jobLeft(job)
      const status = stalled
        ? `no progress for ${compactDuration(stalled)}`
        : left
          ? `~${compactDuration(left)} left`
          : ""
      const value = `${job.done}/${job.total} · ${((job.done / job.total) * 100).toFixed(0)}%${status ? ` · ${status}` : ""}`
      const color = stalled ? AMBER : TEAL
      meterRow(frame, inner, y++, "", job.done / job.total, value, color, { name: 2, value: 7 })
      if (stalled && job.gap && y < bottom - 3) {
        text(
          frame,
          inner.x + 2,
          y++,
          `stuck? it usually reports every ${compactDuration(job.gap)}; check its longest generations`,
          { fg: AMBER },
          inner,
        )
      }
    } else if (job.results) {
      // Counted from its results file: how many so far, and how long since the last.
      const stalled = jobStalled(job)
      const value = `${job.done ? `${job.done} done · ` : ""}${stalled ? `no new result for ${compactDuration(stalled)}` : `last result ${compactDuration(jobSilent(job))} ago`}`
      const end = text(frame, inner.x + 2, y, value, { fg: stalled ? AMBER : TEAL }, inner)
      text(frame, end, y++, ` · ${job.results.split("/").pop()}`, { fg: FAINT }, inner)
      if (stalled && job.gap && y < bottom - 3) {
        text(
          frame,
          inner.x + 2,
          y++,
          `stuck? it usually writes a result every ${compactDuration(job.gap)}; check its longest generations`,
          { fg: AMBER },
          inner,
        )
      }
    }
  }
  if (model.notes.length) {
    text(frame, inner.x, y++, model.notes.join(" · "), { fg: FAINT }, inner)
  }
  y++

  const metric = (key: string) => model.metrics.get(key) ?? 0
  const footer = 2
  // A fine-tune: its loss so far, falling as it learns.
  if (model.engine === "Unsloth" && model.history.length > 1 && y < bottom - footer - 1) {
    text(frame, inner.x, y++, "loss", { fg: MUTED }, inner)
    const graph = Math.min(4, bottom - footer - y)
    drawSparkline(frame, { x: inner.x, y, columns: inner.columns, rows: graph }, model.history, {
      min: 0,
      style: { fg: AMBER },
    })
    y += graph
  }
  if (model.engine === "llama.cpp" && model.pid && y < bottom - footer) {
    // Speed: live while it writes, the session's average otherwise.
    // Without the server's own seconds there's no average to tell, rather than a made-up one.
    const writing = metric("tokens_predicted_seconds_total")
    const reading = metric("prompt_seconds_total")
    const average = writing > 0 ? metric("tokens_predicted_total") / writing : 0
    const prefillAverage = reading > 0 ? metric("prompt_tokens_total") / reading : 0
    const live = model.rate > 0
    const speed = live ? model.rate : average
    let x = inner.x
    if (model.locked) {
      // Without its stats, what can be seen: the GPU it's using and the connections held open.
      const gpu = gpuOf(model)
      const open = openOf(model)
      const [status] = statusOf(model)
      const parts = [
        status === "connected" ? "idle?" : status,
        open ? `${open} connection${open > 1 ? "s" : ""} open` : "no connections",
        gpu >= 0.005 ? `GPU ${(gpu * 100).toFixed(0)}%` : open ? "GPU quiet" : "",
        "no stats without its key",
      ]
      x = label(
        frame,
        x,
        y,
        "activity",
        parts.filter(Boolean).join(" · "),
        inner,
        status === "busy" ? GREEN : MUTED,
      )
    } else if (live || model.metrics.size) {
      x = label(
        frame,
        x,
        y,
        live ? "speed" : "session avg",
        `${speed.toFixed(1)} tok/s`,
        inner,
        GREEN,
      )
    } else {
      x = model.lastRate
        ? label(frame, x, y, "last speed", `${model.lastRate.toFixed(1)} tok/s`, inner, GREEN)
        : label(frame, x, y, "speed", "— no tokens yet", inner, MUTED)
    }
    const prefill = model.prefill > 0 ? model.prefill : prefillAverage
    if (prefill) {
      label(frame, x + 3, y, "prefill", `${short(prefill)} tok/s`, inner, AMBER)
    }
    y++
    // Against its own history: is this speed normal for this model on this Mac?
    const stats = speedStats(model)
    const previous = stats?.runs[stats.runs.length - 1]
    const current = live ? model.rate : (previous?.rate ?? 0)
    if (stats && current && y < bottom - footer) {
      const change = current / Math.max(0.001, stats.typical) - 1
      const slow = change < -0.2
      const fast = change > 0.1
      const after = label(
        frame,
        inner.x,
        y,
        live ? "vs typical" : "last run vs typical",
        `${stats.typical.toFixed(1)} tok/s`,
        inner,
        MUTED,
      )
      const verdict =
        Math.abs(change) < 0.05
          ? "  normal"
          : `  ${change < 0 ? "▼" : "▲"} ${Math.abs(change * 100).toFixed(0)}% ${change < 0 ? "slower" : "faster"}`
      text(frame, after, y, verdict, { fg: slow ? AMBER : fast ? GREEN : MUTED, bold: slow }, inner)
      y++
      if (slow && y < bottom - footer) {
        const depth = live
          ? Math.max(
              0,
              ...model.slots.filter((slot) => slot.busy).map((slot) => slot.prompt + slot.decoded),
            )
          : (previous?.depth ?? 0)
        const reasons = slowdowns(model, depth, stats.depth)
        text(
          frame,
          inner.x,
          y++,
          `why: ${reasons.length ? reasons.join(" · ") : "nothing obvious here"}`,
          { fg: AMBER },
          inner,
        )
      }
    }
    const graph = Math.min(
      3,
      Math.max(0, bottom - footer - y - model.slots.length - (stats ? 4 : 2)),
    )
    if (graph > 0) {
      drawSparkline(frame, { x: inner.x, y, columns: inner.columns, rows: graph }, model.history, {
        min: 0,
        style: { fg: GREEN },
      })
      y += graph
    }
    if (stats && y < bottom - footer - model.slots.length - 1) {
      const width = Math.min(inner.columns - 5, stats.runs.length)
      text(frame, inner.x, y, "runs", { fg: FAINT }, inner)
      drawSparkline(
        frame,
        { x: inner.x + 5, y, columns: width, rows: 1 },
        stats.runs.slice(-width).map((entry) => entry.rate),
        { min: 0, style: { fg: TEAL } },
      )
      y++
      text(
        frame,
        inner.x,
        y++,
        `best ${stats.best.rate.toFixed(1)} tok/s (${monthDay(stats.best.at)}${stats.best.battery ? ", on battery" : ""}) · ${stats.runs.length} runs · ${short(stats.tokens)} tokens`,
        { fg: FAINT },
        inner,
      )
    }
  }

  const drafted = metric("spec_decode_num_draft_tokens_total")
  const accepted = metric("spec_decode_num_accepted_tokens_total")
  if (drafted && y < bottom - footer) {
    meterRow(
      frame,
      inner,
      y++,
      "drafts",
      accepted / drafted,
      `${((accepted / drafted) * 100).toFixed(0)}% kept`,
      VIOLET,
    )
  }
  const fresh = metric("prompt_tokens_total")
  const reused = metric("prompt_tokens_cached_total")
  if (fresh + reused && y < bottom - footer) {
    meterRow(
      frame,
      inner,
      y++,
      "cache",
      reused / (fresh + reused),
      `${((reused / (fresh + reused)) * 100).toFixed(0)}% reused`,
      TEAL,
    )
  }

  // Slots, each a conversation: how much of its context is filled, and what it's doing.
  for (const slot of model.slots) {
    if (y >= bottom - footer) {
      break
    }
    const used = slot.busy ? slot.prompt + slot.decoded : 0
    const doing = !slot.busy
      ? "idle"
      : slot.decoded > 0
        ? `+${short(slot.decoded)} out`
        : `${(((slot.cached + slot.processed) / Math.max(1, slot.prompt)) * 100).toFixed(0)}% read`
    const value = slot.busy ? `${short(used)}/${tokens(slot.ctx)} ${doing}` : doing
    const color = !slot.busy ? FAINT : slot.decoded > 0 ? GREEN : AMBER
    meterRow(frame, inner, y++, `slot ${slot.id}`, slot.ctx ? used / slot.ctx : 0, value, color)
  }

  const out = metric("tokens_predicted_total")
  const running = metric("requests_processing")
  const queued = metric("requests_deferred")
  const session = model.metrics.size
    ? `session ${short(fresh + reused)} in · ${short(out)} out${running || queued ? ` · ${running} requests running, ${queued} queued` : ""}`
    : shelf
      ? `installed · ${shelf}`
      : ""
  text(frame, inner.x, bottom - 2, session, { fg: MUTED }, inner)
  const room = Math.min(2, bottom - 3 - y)
  drawServers(frame, inner, bottom - 2 - room, room)
  // An agent's replies, on a timeline that takes the room, leaving a few rows for recent runs.
  const free = bottom - 3 - room - y
  const turns =
    free >= 7
      ? drawTurns(frame, inner, y + 1, Math.min(20, Math.max(7, Math.floor(free * 0.45))), model) +
        1
      : 0
  // Under the timeline, the replies themselves, a line each; else the recent runs.
  const replies = drawReplies(frame, inner, y + 1 + turns, bottom - 3 - room - y - turns, model)
  if (!replies) {
    drawActivity(frame, inner, y + 1 + turns, bottom - 3 - room - y - turns)
  }
  const meta = [
    model.engine === "llama.cpp" && model.build ? `llama.cpp ${model.build}` : "",
    model.endpoint.replace(/^https?:\/\//, ""),
    model.rss ? `${bytes(model.rss)} rss` : "",
    model.pid ? `pid ${model.pid}` : "",
  ]
  text(frame, inner.x, bottom - 1, meta.filter(Boolean).join(" · "), { fg: FAINT }, inner)
}

/** The keys the models panel takes when it has the focus: pick a model, unload it, see its replies. */
function modelsKeys(key: Key) {
  const ids = [...models.keys()].toSorted((a, b) => a.localeCompare(b))
  const at = Math.max(0, ids.indexOf(pick.id))
  if (matchesShortcut(key, "up") || matchesShortcut(key, "k")) {
    pick.id = ids[Math.max(0, at - 1)] ?? pick.id
    pick.manual = true
    return true
  }
  if (matchesShortcut(key, "down") || matchesShortcut(key, "j")) {
    pick.id = ids[Math.min(ids.length - 1, at + 1)] ?? pick.id
    pick.manual = true
    return true
  }
  if (matchesShortcut(key, "enter") && ui.rects.timeline.rows > 0) {
    ui.focus = "timeline"
    return true
  }
  if (matchesShortcut(key, "u")) {
    const model = models.get(pick.id)
    if (!model) {
      return false
    }
    const way = unloadingOf(model)
    const callers = clientsOf(model)
      .split(", ")
      .filter((name) => name && !name.startsWith(`${model.owner} app`))
      .join(", ")
    ui.confirm = way.reason
      ? { title: `Can't unload ${model.name}`, lines: [way.reason], act: "", run: () => {} }
      : {
          title: `${way.label} ${model.name}?`,
          lines: [
            way.note,
            model.size || model.rss ? `frees about ${bytes(Math.max(model.size, model.rss))}` : "",
            callers ? `in use by ${callers}: a reply in progress will fail` : "",
          ].filter(Boolean),
          act: way.label,
          run: () => {
            void unload(model).then((done) => {
              ui.notice = done.text
              ui.noticeAt = now()
            })
          },
        }
    return true
  }
  return false
}

export { drawModels, modelsKeys }
