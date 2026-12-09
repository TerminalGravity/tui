import { now } from "../../core/clock.ts"
import { json } from "../../core/format.ts"
import { act, readSecret, request, runSecret, told } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import {
  type EngineAdapter,
  installed,
  type LocalModel,
  models,
  newModel,
  traitsOf,
} from "./model.ts"

// oMLX: its server renames itself `omlx-server`, so its arguments name no model. It says what it has
// loaded at /v1/models/status, on the host and port in its settings, to whoever has its API key.
const omlx = {
  pid: 0,
  uptime: 0,
  cpu: 0,
  rss: 0,
  /** The server's own counts: requests running and waiting, and its cache's hit rate, in %. */
  active: 0,
  waiting: 0,
  cache: 0,
  /** Its average reading and writing speeds, in tokens a second, over every request. */
  prefill: 0,
  generation: 0,
}

const OMLX_SETTINGS = `${mac.home}/.omlx/settings.json`

// oMLX's own settings hold its key. A keychain item can hold it instead, named by
// MACPULSE_OMLX_KEYCHAIN. Read once, again on a 401.
const OMLX_KEYCHAIN = process.env.MACPULSE_OMLX_KEYCHAIN ?? ""

let omlxKey: string | undefined

// What the server process is doing, given to each model it holds.
function fromOmlx(model: LocalModel, endpoint: string, locked: boolean) {
  model.pid = omlx.pid
  model.uptime = omlx.uptime
  model.cpu = omlx.cpu
  model.rss = omlx.rss
  model.endpoint = endpoint
  model.locked = locked
  model.seen = true
}

interface OmlxSettings {
  server?: { host?: string; port?: number }
  auth?: { api_key?: string }
}

function omlxSettings() {
  try {
    return json<OmlxSettings>(readSecret(OMLX_SETTINGS)) ?? undefined
  } catch {
    return undefined
  }
}

function omlxEndpoint(settings: OmlxSettings | undefined) {
  const server = settings?.server
  const host = !server?.host || server.host === "0.0.0.0" ? "127.0.0.1" : server.host
  return `http://${host}:${server?.port || 8000}`
}

async function omlxApiKey(settings: OmlxSettings | undefined) {
  if (omlxKey === undefined) {
    const stored = OMLX_KEYCHAIN
      ? await runSecret("security", ["find-generic-password", "-s", OMLX_KEYCHAIN, "-w"])
      : ""
    omlxKey = settings?.auth?.api_key || stored.trim() || ""
  }
  return omlxKey
}

// Asked with fetch, not curl, so the key never sits in a process's arguments for `ps` to show.
async function omlxGet(url: string, key: string) {
  const reply = await request(url, { headers: key ? { authorization: `Bearer ${key}` } : {} })
  if (reply.status === 401 || reply.status === 403) {
    omlxKey = undefined
  }
  return reply.body
}

async function sampleOmlx() {
  const settings = omlxSettings()
  const endpoint = omlxEndpoint(settings)
  const key = await omlxApiKey(settings)
  const status = json<{
    model_count?: number
    models?: {
      id: string
      model_path?: string
      loaded?: boolean
      is_loading?: boolean
      estimated_size?: number
      actual_size?: number | null
      engine_type?: string
      model_type?: string
      config_model_type?: string
      model_context_length?: number
      max_context_window?: number
      pinned?: boolean
      last_access?: number | null
    }[]
  }>(await omlxGet(`${endpoint}/v1/models/status`, key))
  // The server's own totals, for all its models: whether a request is running, and its average
  // speed. They only move when a request finishes, so they can't say how fast one is going now.
  const server = json<{
    active_requests?: number
    waiting_requests?: number
    cache_efficiency?: number
    avg_prefill_tps?: number
    avg_generation_tps?: number
  }>(await omlxGet(`${endpoint}/api/status`, key))
  omlx.active = server?.active_requests ?? 0
  omlx.waiting = server?.waiting_requests ?? 0
  omlx.cache = server?.cache_efficiency ?? 0
  omlx.prefill = server?.avg_prefill_tps ?? 0
  omlx.generation = server?.avg_generation_tps ?? 0
  if (!status?.models) {
    // Up but not answering, or wanting the API key: it's running, just not saying what.
    const model = models.get("omlx:") ?? newModel("omlx:", "MLX", "oMLX", "oMLX server")
    models.set(model.id, model)
    fromOmlx(model, endpoint, true)
    return
  }
  if (status.model_count !== undefined) {
    installed.set("oMLX", status.model_count)
  }
  for (const loaded of status.models) {
    if (!loaded.loaded && !loaded.is_loading) {
      continue
    }
    const id = `omlx:${loaded.id}`
    const model = models.get(id) ?? newModel(id, "MLX", "oMLX", loaded.id)
    models.set(id, model)
    fromOmlx(model, endpoint, false)
    model.path = loaded.model_path ?? ""
    model.size = loaded.actual_size || loaded.estimated_size || 0
    model.ctx = loaded.max_context_window ?? 0
    model.maxCtx = loaded.model_context_length ?? 0
    model.vision = loaded.engine_type === "vlm" || loaded.model_type === "vlm"
    const traits = traitsOf(loaded.id)
    model.quant = traits.quant
    model.params = traits.params
    model.kind = loaded.engine_type === "embedding" ? "embeddings" : ""
    const alone = status.models.filter((one) => one.loaded || one.is_loading).length === 1
    const running = alone && server?.active_requests !== undefined
    model.status = loaded.is_loading
      ? "loading"
      : (running ? (server?.active_requests ?? 0) > 0 : model.cpu > 15)
        ? "busy"
        : "idle"
    if (alone && server?.avg_generation_tps) {
      model.lastRate = server.avg_generation_tps
    }
    if (model.status === "busy") {
      model.activeAt = now()
    }
    model.notes = [
      loaded.config_model_type ? `arch ${loaded.config_model_type}` : "",
      loaded.pinned ? "pinned" : "",
    ].filter(Boolean)
  }
}

// oMLX's documented unload (docs/admin-api.md): POST /v1/models/{id}/unload, with its API key as
// a bearer token, never in the URL. 202 means it unloads once its running requests are aborted.
async function omlxUnload(model: LocalModel) {
  const key = await omlxApiKey(omlxSettings())
  const name = model.id.slice("omlx:".length)
  const done = await act({
    what: `unload ${model.name}`,
    kind: "request",
    method: "POST",
    url: `${model.endpoint}/v1/models/${encodeURIComponent(name)}/unload`,
    headers: key ? { authorization: `Bearer ${key}` } : {},
  })
  const refused = done.status === 401 || done.status === 403
  if (refused) {
    omlxKey = undefined
  }
  return {
    ok: done.ok,
    mode: done.mode,
    text: told(
      done.mode,
      done.status === 202
        ? `oMLX is unloading ${model.name} once its requests stop`
        : done.ok
          ? `unloaded ${model.name}`
          : refused
            ? `oMLX refused the key, so ${model.name} is still loaded`
            : `oMLX didn't unload ${model.name}`,
      `unload ${model.name}`,
    ),
  }
}

/** oMLX's models, on the host and port in its settings, with its API key. */
const omlxAdapter: EngineAdapter = {
  name: "oMLX",
  serves: (model) => model.id.startsWith("omlx:") && model.id !== "omlx:",
  api: (model) => (model.endpoint ? `${model.endpoint}/v1` : ""),
  requestName: (model) => model.id.slice("omlx:".length),
  headers: async () => {
    const key = await omlxApiKey(omlxSettings())
    const headers: Record<string, string> = {}
    if (key) {
      headers.authorization = `Bearer ${key}`
    }
    return headers
  },
  unload: { label: "Unload", note: () => "oMLX frees it", run: omlxUnload },
}

export { omlx, omlxAdapter, omlxApiKey, omlxEndpoint, omlxGet, omlxSettings, sampleOmlx }
