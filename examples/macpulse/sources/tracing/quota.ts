import { now } from "../../core/clock.ts"
import { runSecret } from "../../core/io.ts"
import { mac } from "../../core/state.ts"

// How much of each cloud provider's rate limits is used, from the snapshots omp keeps in its
// SQLite database. Only the provider, the limit's names, the share used, its status and when it
// resets are asked for, the newest row of each limit; the accounts behind them never are. The
// answer goes through runSecret, so a recording never holds it.

/** One provider's rate limit, as omp last saw it. */
interface Quota {
  /** Like "anthropic" or "openai-codex". */
  provider: string
  /** The limit's name, like "Claude 7 Day (Fable)", and its window, like "7 Day". */
  label: string
  window: string
  /** The share used, 0 to 1; -1 when not told. */
  used: number
  /** omp's word for it, like "ok"; "" when not told. */
  status: string
  /** When it resets, in ms; 0 when not told. */
  resets: number
}

const QUOTA_SQL =
  "select provider, replace(label, '|', '/'), replace(coalesce(window_label, ''), '|', '/'), " +
  "coalesce(used_fraction, -1), replace(coalesce(status, ''), '|', '/'), coalesce(resets_at, 0) " +
  "from usage_history where id in (select max(id) from usage_history group by provider, limit_id) " +
  "order by provider, label"

const REFRESH_MS = 60_000

/** The quotas last read, and when; `busy` while a read is under way. */
const quotas = { list: [] as Quota[], at: -Infinity, busy: false }

function quotaDb() {
  return mac.home ? `${mac.home}/.omp/agent/agent.db` : ""
}

// Control characters and ones that turn text around never reach the screen.
function plain(value: string, most: number) {
  return [...value]
    .filter((char) => {
      const point = char.codePointAt(0) ?? 0
      return (
        point > 0x1f &&
        (point < 0x7f || point > 0x9f) &&
        !(point >= 0x200e && point <= 0x200f) &&
        !(point >= 0x202a && point <= 0x202e) &&
        !(point >= 0x2066 && point <= 0x2069)
      )
    })
    .join("")
    .trim()
    .slice(0, most)
}

/** sqlite3's rows, one a line with "|" between the columns, as quotas; bad rows are skipped. */
function parseQuotas(out: string) {
  const list: Quota[] = []
  for (const line of out.split("\n")) {
    const parts = line.split("|")
    if (parts.length !== 6 || !/^[\w.-]{1,40}$/.test(parts[0] ?? "")) {
      continue
    }
    const used = Number(parts[3])
    const resets = Number(parts[5])
    list.push({
      provider: parts[0] ?? "",
      label: plain(parts[1] ?? "", 60),
      window: plain(parts[2] ?? "", 30),
      used: Number.isFinite(used) && used >= 0 ? Math.min(1, used) : -1,
      status: plain(parts[4] ?? "", 20),
      resets: Number.isFinite(resets) && resets > 0 ? resets : 0,
    })
  }
  return list
}

/** Reads the quotas again when the last read is a minute old, never two reads at once. */
async function refreshQuotas(at = now()) {
  if (quotas.busy || at - quotas.at < REFRESH_MS) {
    return
  }
  const db = quotaDb()
  if (!db) {
    return
  }
  quotas.busy = true
  quotas.at = at
  try {
    quotas.list = parseQuotas(await runSecret("sqlite3", ["-readonly", db, QUOTA_SQL]))
  } finally {
    quotas.busy = false
  }
}

/** A quota's name: its window, with what the label says in brackets, like "7 Day (Fable)". */
function quotaName(quota: Quota) {
  const extra = quota.label.match(/\(([^()]{1,20})\)\s*$/)?.[1]
  const window = quota.window || quota.label
  return extra && !window.includes(extra) ? `${window} (${extra})` : window
}

export { parseQuotas, type Quota, QUOTA_SQL, quotaDb, quotaName, quotas, refreshQuotas }
