import {
  type Color,
  type Frame,
  type Rect,
  text,
  truncate,
} from "../../../packages/tui/src/index.ts"
import { localTime, now } from "../core/clock.ts"
import { monthDay, pad, short, shortModel, wrapText } from "../core/format.ts"
import { AMBER, FAINT, GREEN, MUTED, PINK, TEXT, VIOLET } from "../core/theme.ts"
import { inside, NO_RECT } from "../core/ui.ts"
import {
  type BgJob,
  bgJobs,
  type JobChange,
  jobGroups,
  jobTimeline,
  sessionOfJob,
  timelineOf,
} from "../sources/tracing/bgjobs.ts"
import { claudeState, claudeStateText, toolName } from "../sources/tracing/claude.ts"
import { cachedShare, claudeUsage } from "../sources/tracing/claude-usage.ts"
import { panel } from "./widgets.ts"

// Claude Code's background agents on the agents page, the way Claude's own screen groups them:
// those that need input, those working and those done, one line each with the status the agent
// publishes. Worked out at most once a second; a frame only draws the lines.

/** One line of the list: a group's heading, a job, or how many more are folded away. */
interface JobLine {
  kind: "group" | "job" | "more" | "gap"
  text: string
  color: Color
  job?: BgJob
  /** What a working job's session is doing now, like "Bash 12s"; "" when not linked. */
  live: string
}

/** How many done jobs show until `d` shows them all. */
const DONE_SHOWN = 8
const SELECTED: Color = "#1f2a2a"

/** The list's lines, the selected job, whether every done job shows, and where it was drawn. */
const jobsView = {
  lines: [] as JobLine[],
  /** The jobs in the order they are listed, for moving the selection. */
  order: [] as string[],
  selected: "",
  showAll: false,
  scroll: 0,
  follow: false,
  rect: NO_RECT,
  /** The job on each row drawn, by row. */
  rows: new Map<number, string>(),
  header: { needs: 0, working: 0, doneToday: 0, stopped: 0 },
}

/** "now", "40s", "12m", "3h", "2d": an age as Claude's list gives it. */
function age(ms: number, at = now()) {
  const seconds = Math.max(0, (at - ms) / 1000)
  return seconds < 5
    ? "now"
    : seconds < 60
      ? `${Math.floor(seconds)}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : seconds < 86400
          ? `${Math.floor(seconds / 3600)}h`
          : `${Math.floor(seconds / 86400)}d`
}

function jobColor(state: string) {
  return state === "blocked"
    ? AMBER
    : state === "working"
      ? GREEN
      : state === "done"
        ? MUTED
        : FAINT
}

function stateWord(state: string) {
  return state === "blocked" ? "needs input" : state
}

/** When a job's age is counted from: its wait, its start, or when it finished. */
function ageFrom(job: BgJob) {
  if (job.state === "working") {
    return job.createdAt || job.updatedAt
  }
  return job.endedAt || job.updatedAt
}

/** What a working job's live session is doing: its tool and for how long, or its state. */
function liveOf(job: BgJob, at: number) {
  const session = sessionOfJob(job)
  if (!session) {
    return ""
  }
  const current = claudeState(session, at)
  if (current.tool) {
    return `${toolName(current.tool)} ${age(current.since, at)}`
  }
  return current.state === "thinking" ? "thinking" : ""
}

/** Works the lines out again from the jobs, for the filter: all, waiting or working. */
function buildJobs(filter: string, at = now()) {
  const groups = jobGroups(at)
  jobsView.header = {
    needs: groups.needs.length,
    working: groups.working.length,
    doneToday: groups.doneToday,
    stopped: groups.stopped.length,
  }
  const lines: JobLine[] = []
  const add = (title: string, color: Color, jobs: BgJob[], total: number, live: boolean) => {
    if (!jobs.length) {
      return
    }
    if (lines.length) {
      lines.push({ kind: "gap", text: "", color: FAINT, live: "" })
    }
    lines.push({ kind: "group", text: `${title}  ${total}`, color, live: "" })
    for (const job of jobs) {
      lines.push({ kind: "job", text: job.name, color, job, live: live ? liveOf(job, at) : "" })
    }
  }
  if (filter !== "working") {
    add("Needs input", AMBER, groups.needs, groups.needs.length, false)
  }
  if (filter !== "waiting") {
    add("Working", GREEN, groups.working, groups.working.length, true)
  }
  if (filter === "all") {
    const finished = [...groups.done, ...groups.stopped].toSorted(
      (a, b) => ageFrom(b) - ageFrom(a) || a.id.localeCompare(b.id),
    )
    const shown = jobsView.showAll ? finished : finished.slice(0, DONE_SHOWN)
    add("Done", MUTED, shown, finished.length, false)
    if (finished.length > DONE_SHOWN) {
      lines.push({
        kind: "more",
        text: jobsView.showAll
          ? "d shows the latest only"
          : `+${finished.length - DONE_SHOWN} more · d shows all`,
        color: FAINT,
        live: "",
      })
    }
  }
  jobsView.lines = lines
  jobsView.order = lines.flatMap((line) => (line.job ? [line.job.id] : []))
  if (!jobsView.order.includes(jobsView.selected)) {
    jobsView.selected = jobsView.order[0] ?? ""
  }
}

/** The header: "CLAUDE BACKGROUND AGENTS  1 needs input · 2 working · 46 done today · 15 stopped". */
function drawJobsHeader(frame: Frame, rect: Rect) {
  const { needs, working, doneToday, stopped } = jobsView.header
  let x = text(frame, rect.x, rect.y, "BACKGROUND AGENTS", { fg: FAINT, bold: true }, rect) + 2
  const parts: [string, Color, boolean][] = []
  if (needs) {
    parts.push([`${needs} needs input`, AMBER, true])
  }
  if (working) {
    parts.push([`${working} working`, GREEN, false])
  }
  parts.push([`${doneToday} done today`, MUTED, false])
  if (stopped) {
    parts.push([`${stopped} stopped`, FAINT, false])
  }
  for (const [index, [value, color, bold]] of parts.entries()) {
    if (index) {
      x = text(frame, x, rect.y, " · ", { fg: FAINT }, rect)
    }
    x = text(frame, x, rect.y, value, { fg: color, bold }, rect)
  }
}

/** One job's line: its mark, name, status, live tool, tokens, branch and age, age at the right. */
function drawJobLine(frame: Frame, rect: Rect, y: number, line: JobLine, at: number, on: boolean) {
  const job = line.job
  if (!job) {
    return
  }
  const bg = on ? SELECTED : undefined
  if (bg) {
    text(frame, rect.x, y, " ".repeat(rect.columns), { bg }, rect)
  }
  const right = rect.x + rect.columns
  const mark = job.state === "done" ? "✓" : job.state === "stopped" ? "○" : "●"
  text(frame, rect.x + 1, y, mark, { fg: jobColor(job.state), bg }, rect)
  const nameWidth = Math.min(34, Math.max(12, Math.floor(rect.columns * 0.3)))
  text(
    frame,
    rect.x + 3,
    y,
    truncate(job.name || job.id, nameWidth - 1),
    { fg: job.state === "stopped" ? MUTED : TEXT, bold: true, bg },
    rect,
  )
  // From the right: the age, the tokens, the branch, and a working job's live tool.
  const when = age(ageFrom(job), at)
  let end = right - 1 - when.length
  text(frame, end, y, when, { fg: job.state === "blocked" ? AMBER : MUTED, bg }, rect)
  const tokens = job.tokens ? short(job.tokens) : ""
  end -= 8
  text(frame, end + 7 - tokens.length, y, tokens, { fg: FAINT, bg }, rect)
  if (job.worktreeBranch && rect.columns >= 100) {
    const branch = truncate(job.worktreeBranch, 20)
    end -= branch.length + 2
    text(frame, end, y, branch, { fg: VIOLET, bg }, rect)
  }
  if (line.live && rect.columns >= 80) {
    const live = truncate(line.live, 16)
    end -= live.length + 2
    text(frame, end, y, live, { fg: GREEN, bg }, rect)
  }
  const from = rect.x + 3 + nameWidth
  const room = end - 2 - from
  if (room >= 8 && job.detail) {
    text(frame, from, y, truncate(job.detail, room), { fg: MUTED, bg }, rect)
  }
}

/** The background agents' list in `rect`, its selected job bright when `focused`; rows used. */
function drawJobs(frame: Frame, rect: Rect, focused: boolean, at = now()) {
  jobsView.rect = rect
  jobsView.rows.clear()
  if (rect.rows < 1) {
    return 0
  }
  drawJobsHeader(frame, rect)
  const list = { ...rect, y: rect.y + 2, rows: Math.max(0, rect.rows - 2) }
  if (!jobsView.lines.length) {
    text(frame, list.x + 1, list.y, "None of them here.", { fg: FAINT }, list)
    return Math.min(rect.rows, 3)
  }
  // When the lines overflow, the last row says how many more there are.
  const visible = jobsView.lines.length > list.rows ? Math.max(1, list.rows - 1) : list.rows
  const index = jobsView.lines.findIndex((line) => line.job?.id === jobsView.selected)
  if (jobsView.follow && index >= 0) {
    // The selected one's group heading stays in sight with it, when it can.
    const top = jobsView.lines[index - 1]?.kind === "group" ? index - 1 : index
    if (top < jobsView.scroll) {
      jobsView.scroll = top
    } else if (index >= jobsView.scroll + visible) {
      jobsView.scroll = index - visible + 1
    }
    jobsView.follow = false
  }
  jobsView.scroll = Math.max(0, Math.min(jobsView.scroll, jobsView.lines.length - visible))
  let y = list.y
  for (let row = jobsView.scroll; row < jobsView.lines.length && y < list.y + visible; row++) {
    const line = jobsView.lines[row]
    if (!line) {
      break
    }
    if (line.kind === "group") {
      text(frame, list.x + 1, y, line.text, { fg: line.color, bold: true }, list)
    } else if (line.kind === "more") {
      text(frame, list.x + 3, y, line.text, { fg: FAINT }, list)
    } else if (line.kind === "job" && line.job) {
      drawJobLine(frame, list, y, line, at, focused && line.job.id === jobsView.selected)
      jobsView.rows.set(y, line.job.id)
    }
    y++
  }
  const below = jobsView.lines.length - jobsView.scroll - visible
  if (below > 0 && list.rows > visible) {
    text(frame, list.x + 3, list.y + visible, `↓ ${below} more`, { fg: FAINT }, list)
  }
  return 2 + Math.min(visible, jobsView.lines.length)
}

/** How many rows the list wants: its header and every line. */
function jobsHeight() {
  return 2 + Math.max(1, jobsView.lines.length)
}

/** Moves the selection `step` jobs, as far as the list goes; false when it can't move at all. */
function moveJob(step: number) {
  const index = jobsView.order.indexOf(jobsView.selected)
  const next = Math.max(0, Math.min(jobsView.order.length - 1, index + step))
  if (index < 0 || next === index) {
    return false
  }
  jobsView.selected = jobsView.order[next] ?? jobsView.selected
  jobsView.follow = true
  return true
}

/** The job under a cell, "" for none. */
function jobAt(x: number, y: number) {
  return inside(jobsView.rect, x, y) ? (jobsView.rows.get(y) ?? "") : ""
}

function clockOf(ms: number, at: number) {
  const time = localTime(ms)
  const today = localTime(at)
  const day = time.day === today.day && time.month === today.month ? "" : `${monthDay(ms)} `
  return `${day}${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`
}

function field(
  frame: Frame,
  rect: Rect,
  y: number,
  name: string,
  value: string,
  color: Color = TEXT,
) {
  if (y >= rect.y + rect.rows || !value) {
    return y
  }
  text(frame, rect.x, y, name, { fg: MUTED }, rect)
  text(frame, rect.x + 12, y, truncate(value, rect.columns - 12), { fg: color }, rect)
  return y + 1
}

/** The job's life as a bar of its states from its start until now, then its changes listed. */
function drawChanges(frame: Frame, rect: Rect, job: BgJob, changes: JobChange[], at: number) {
  let y = rect.y
  text(frame, rect.x, y++, "STATE CHANGES", { fg: FAINT, bold: true }, rect)
  if (!changes.length) {
    text(frame, rect.x, y, "no timeline read yet", { fg: FAINT }, rect)
    return
  }
  const start = Math.min(job.createdAt || changes[0]?.at || at, changes[0]?.at ?? at)
  const end = Math.max(at, start + 1)
  const width = Math.max(10, Math.min(rect.columns, 60))
  let change = 0
  for (let column = 0; column < width; column++) {
    const moment = start + ((end - start) * (column + 0.5)) / width
    while (change + 1 < changes.length && (changes[change + 1]?.at ?? Infinity) <= moment) {
      change++
    }
    const one = changes[change]
    const state = one && one.at <= moment ? one.state : "working"
    text(frame, rect.x + column, y, "▆", { fg: jobColor(state) }, rect)
  }
  y++
  text(frame, rect.x, y, clockOf(start, at), { fg: FAINT }, rect)
  const nowText = "now"
  text(frame, rect.x + width - nowText.length, y++, nowText, { fg: FAINT }, rect)
  y++
  for (const one of changes.toReversed()) {
    if (y >= rect.y + rect.rows) {
      break
    }
    let x = text(frame, rect.x, y, clockOf(one.at, at).padStart(8), { fg: MUTED }, rect) + 2
    x = text(frame, x, y, stateWord(one.state).padEnd(11), { fg: jobColor(one.state) }, rect) + 1
    text(frame, x, y++, truncate(one.detail, rect.x + rect.columns - x), { fg: MUTED }, rect)
  }
}

/** A job's details: what it is and does now, and its states over time. */
function drawJobDetail(frame: Frame, rect: Rect, job: BgJob, at = now()) {
  void jobTimeline(job.id)
  const inner = panel(frame, rect, ` ${job.name || job.id} `, jobColor(job.state), true)
  if (inner.rows < 2) {
    return
  }
  const body = {
    x: inner.x + 1,
    y: inner.y,
    columns: Math.max(0, inner.columns - 2),
    rows: inner.rows - 1,
  }
  const two = body.columns >= 100
  const leftWidth = two ? Math.min(64, Math.floor(body.columns / 2) - 2) : body.columns
  const left = { ...body, columns: leftWidth }
  let y = body.y
  y = field(
    frame,
    left,
    y,
    "state",
    `${stateWord(job.state)} · ${age(ageFrom(job), at)}`,
    jobColor(job.state),
  )
  const status = wrapText(job.detail, Math.max(10, leftWidth - 12)).slice(0, 3)
  for (const [index, line] of status.entries()) {
    y = field(frame, left, y, index ? " " : "status", line, MUTED)
  }
  const session = sessionOfJob(job)
  if (session) {
    y = field(frame, left, y, "now", claudeStateText(session, at), GREEN)
    const usage = claudeUsage.get(session.path)
    if (usage?.messages) {
      y = field(frame, left, y, "model", shortModel(usage.model), PINK)
    }
  }
  if (job.tokens) {
    y = field(frame, left, y, "tokens", `${short(job.tokens)}`)
  } else if (session) {
    const usage = claudeUsage.get(session.path)
    if (usage?.messages) {
      y = field(
        frame,
        left,
        y,
        "tokens",
        `${short(usage.input + usage.created + usage.cached)} in, ${Math.round(cachedShare(usage) * 100)}% cached · ${short(usage.output)} out`,
      )
    }
  }
  if (job.tasks || job.queued) {
    y = field(
      frame,
      left,
      y,
      "tasks",
      `${job.tasks} running${job.queued ? ` · ${job.queued} queued` : ""}`,
    )
  }
  y = field(frame, left, y, "project", job.project)
  y = field(frame, left, y, "branch", job.worktreeBranch, VIOLET)
  y = field(frame, left, y, "worktree", job.worktreePath, MUTED)
  y = field(frame, left, y, "session", job.sessionId.slice(0, 8), MUTED)
  y = field(frame, left, y, "job", job.id, MUTED)
  y = field(frame, left, y, "created", job.createdAt ? clockOf(job.createdAt, at) : "", MUTED)
  y = field(frame, left, y, "updated", job.updatedAt ? clockOf(job.updatedAt, at) : "", MUTED)
  const right = two
    ? {
        x: body.x + leftWidth + 4,
        y: body.y,
        columns: body.columns - leftWidth - 4,
        rows: body.rows,
      }
    : { ...body, y: y + 1, rows: body.y + body.rows - y - 1 }
  if (right.rows > 2) {
    drawChanges(frame, right, job, timelineOf(job.id) ?? [], at)
  }
  text(frame, body.x, inner.y + inner.rows - 1, "esc closes", { fg: FAINT }, inner)
}

function selectedJob() {
  return bgJobs.get(jobsView.selected)
}

export {
  age,
  buildJobs,
  drawJobDetail,
  drawJobs,
  jobAt,
  jobColor,
  type JobLine,
  jobsHeight,
  jobsView,
  moveJob,
  selectedJob,
}
