import { now } from "../../core/clock.ts"
import { act, type ActMode, actMode, told } from "../../core/io.ts"
import { mac } from "../../core/state.ts"
import { unload, unloadingOf } from "./access.ts"
import {
  type Copy,
  fitOf,
  HF_HUB,
  type LibraryModel,
  LMS_MODELS,
  rereadLibrary,
} from "./library.ts"
import { LMS } from "./lmstudio.ts"
import { type LocalModel } from "./model.ts"
import { OLLAMA } from "./ollama.ts"
import { omlxApiKey, omlxEndpoint, omlxSettings } from "./omlx.ts"

// Managing the library from the models page: loading a model in the engine that keeps it,
// unloading it, and deleting its files. Loading first lets go of what the fit planner said to
// unload. Deleting moves files to the Trash, so it can be undone, except for Ollama's own store,
// which only Ollama can delete from. Everything goes through act(), so a fixture records it.

// A load waits until the model is in memory, which for a big one takes minutes.
const LOAD_MS = 10 * 60000
const OMLX_MODELS = `${mac.home}/.omlx/models`

/** What macpulse is doing to a model right now, by its name: shown on its row. */
const pending = new Map<string, { doing: string; since: number }>()

/** What an action did: whether it worked, and in words. */
interface Done {
  ok: boolean
  mode: ActMode
  text: string
}

/** A library row: the model on disk, and the loaded model it is, if it's loaded. */
interface Managed {
  entry: LibraryModel
  loaded?: LocalModel
}

/** The engine that loads a model: the first copy that isn't only in the Hugging Face cache. */
function loaderOf(entry: LibraryModel) {
  return entry.copies.find((copy) => copy.engine !== "HF cache" && copy.ref)
}

/**
 * How a model would load: in which engine, what it lets go first, and what to warn about; or
 * the `reason` it can't, like a model only in the Hugging Face cache.
 */
function loadingOf(row: Managed) {
  const copy = loaderOf(row.entry)
  const fit = fitOf(row.entry, row.loaded)
  const first = fit.verdict === "unload" ? fit.let.filter((one) => one.held) : []
  const apps = fit.verdict === "unload" ? fit.let.filter((one) => !one.held) : []
  const reason = row.loaded
    ? `${row.entry.name} is already loaded`
    : pending.has(row.entry.name)
      ? `macpulse is already ${pending.get(row.entry.name)?.doing} ${row.entry.name}`
      : !copy
        ? `Only the Hugging Face cache has ${row.entry.name}: add it to oMLX or LM Studio to load it`
        : ""
  const warn =
    fit.verdict === "wont"
      ? `It likely won't fit: it needs about ${gb(fit.need)} and there's ${gb(fit.room.free + fit.room.spare)} even after letting go of everything idle`
      : apps.length
        ? `It may not fit until you quit ${apps.map((one) => one.name).join(", ")}`
        : ""
  return { engine: copy?.engine ?? "", copy, first, warn, reason }
}

function gb(value: number) {
  return `${(value / 1024 ** 3).toFixed(value >= 10 * 1024 ** 3 ? 0 : 1)} GB`
}

async function omlxHeaders() {
  const key = await omlxApiKey(omlxSettings())
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (key) {
    headers.authorization = `Bearer ${key}`
  }
  return headers
}

// oMLX's POST /v1/models/{id}/load answers once the model is in memory; 507 means no room.
async function loadOmlx(copy: Copy, name: string): Promise<Done> {
  const done = await act({
    what: `load ${name} in oMLX`,
    kind: "request",
    method: "POST",
    url: `${omlxEndpoint(omlxSettings())}/v1/models/${encodeURIComponent(copy.ref)}/load`,
    headers: await omlxHeaders(),
    timeout: LOAD_MS,
  })
  const text = done.ok
    ? `loaded ${name} in oMLX`
    : done.status === 507
      ? `oMLX says there isn't room for ${name}`
      : done.status === 401 || done.status === 403
        ? `oMLX refused the key, so ${name} didn't load`
        : `oMLX didn't load ${name}${done.status ? ` (${done.status})` : ""}`
  return { ok: done.ok, mode: done.mode, text: told(done.mode, text, `load ${name} in oMLX`) }
}

// Ollama loads a model on a request with no prompt; keep_alive -1 keeps it until it's unloaded,
// like the other engines. An embedding model can't generate, so it's loaded through embed.
async function loadOllama(copy: Copy, name: string): Promise<Done> {
  const post = (endpoint: string, extra: Record<string, unknown>) =>
    act({
      what: `load ${name} in Ollama`,
      kind: "request",
      method: "POST",
      url: `${OLLAMA}/api/${endpoint}`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: copy.ref, keep_alive: -1, ...extra }),
      timeout: LOAD_MS,
    })
  let done = await post("generate", {})
  if (done.mode === "real" && (!done.ok || done.out.includes('"error"'))) {
    done = await post("embed", { input: "" })
  }
  const ok = done.ok && !done.out.includes('"error"')
  return {
    ok,
    mode: done.mode,
    text: told(
      done.mode,
      ok ? `loaded ${name} in Ollama` : `Ollama didn't load ${name}`,
      `load ${name} in Ollama`,
    ),
  }
}

async function loadLmStudio(copy: Copy, name: string): Promise<Done> {
  const done = await act({
    what: `load ${name} in LM Studio`,
    kind: "run",
    command: LMS,
    args: ["load", copy.ref, "-y"],
  })
  return {
    ok: done.ok,
    mode: done.mode,
    text: told(
      done.mode,
      done.ok ? `loaded ${name} in LM Studio` : `LM Studio didn't load ${name}`,
      `load ${name} in LM Studio`,
    ),
  }
}

/** Runs `work` with the model marked as being worked on, then reads the library again. */
async function tracked(name: string, doing: string, work: () => Promise<Done>) {
  pending.set(name, { doing, since: now() })
  try {
    return await work()
  } finally {
    pending.delete(name)
    void rereadLibrary()
  }
}

/**
 * Loads a model in the engine that keeps it, after unloading the idle models the fit planner
 * said to let go. A model that can't be loaded says why.
 */
async function loadModel(row: Managed): Promise<Done> {
  const way = loadingOf(row)
  const copy = way.copy
  if (way.reason || !copy) {
    return { ok: false, mode: actMode(), text: way.reason }
  }
  const name = row.entry.name
  return tracked(name, "loading", async () => {
    for (const one of way.first) {
      if (!one.held) {
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- each lets go before the next, and a refusal stops it
      const freed = await unload(one.held)
      if (!freed.ok) {
        return { ok: false, mode: freed.mode, text: `${freed.text}, so ${name} wasn't loaded` }
      }
    }
    return copy.engine === "oMLX"
      ? loadOmlx(copy, name)
      : copy.engine === "Ollama"
        ? loadOllama(copy, name)
        : loadLmStudio(copy, name)
  })
}

/** Unloads a library row's loaded model through its engine. */
function unloadModel(row: Managed): Promise<Done> {
  const model = row.loaded
  if (!model) {
    return Promise.resolve({
      ok: false,
      mode: actMode(),
      text: `${row.entry.name} isn't loaded`,
    })
  }
  return tracked(row.entry.name, "unloading", () => unload(model))
}

/** Why a loaded model can't be unloaded, or "" when it can. */
function unloadReason(row: Managed) {
  return !row.loaded
    ? `${row.entry.name} isn't loaded`
    : pending.has(row.entry.name)
      ? `macpulse is already ${pending.get(row.entry.name)?.doing} ${row.entry.name}`
      : unloadingOf(row.loaded).reason
}

// Where model files may be moved to the Trash from: the engines' own folders, never above them.
function trashable(path: string) {
  const roots = [OMLX_MODELS, LMS_MODELS, HF_HUB]
  return roots.some((root) => path.startsWith(`${root}/`) && path.length > root.length + 1)
}

/**
 * What deleting a model would remove: each copy once (oMLX may read a model in the Hugging Face
 * cache, so a path inside another copy's is that copy), and which can't be removed and why.
 */
function deletingOf(row: Managed) {
  const copies: Copy[] = []
  const sorted = row.entry.copies.toSorted((a, b) => a.path.length - b.path.length)
  for (const copy of sorted) {
    const inside = copies.some(
      (one) =>
        one.engine !== "Ollama" && (copy.path === one.path || copy.path.startsWith(`${one.path}/`)),
    )
    if (!inside) {
      copies.push(copy)
    }
  }
  const refused = copies.filter((copy) => copy.engine !== "Ollama" && !trashable(copy.path))
  const reason = row.loaded
    ? `${row.entry.name} is loaded: unload it with u first`
    : pending.has(row.entry.name)
      ? `macpulse is already ${pending.get(row.entry.name)?.doing} ${row.entry.name}`
      : refused.length
        ? `macpulse only deletes inside the engines' model folders, and ${refused[0]?.path ?? ""} isn't in one`
        : !copies.length
          ? `macpulse doesn't know where ${row.entry.name}'s files are`
          : ""
  const size = copies.reduce((sum, copy) => sum + copy.size, 0)
  return { copies, size, reason }
}

async function deleteCopy(copy: Copy, name: string): Promise<Done> {
  if (copy.engine === "Ollama") {
    const done = await act({
      what: `delete ${name} from Ollama`,
      kind: "request",
      method: "DELETE",
      url: `${OLLAMA}/api/delete`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: copy.ref }),
    })
    return {
      ok: done.ok,
      mode: done.mode,
      text: told(
        done.mode,
        done.ok ? `deleted ${name} from Ollama` : `Ollama didn't delete ${name}`,
        `delete ${name} from Ollama`,
      ),
    }
  }
  const done = await act({
    what: `move ${name}'s ${copy.engine} files to the Trash`,
    kind: "run",
    command: "/usr/bin/trash",
    args: [copy.path],
  })
  return {
    ok: done.ok,
    mode: done.mode,
    text: told(
      done.mode,
      done.ok
        ? `moved ${name}'s ${copy.engine} files to the Trash`
        : `couldn't move ${name}'s ${copy.engine} files to the Trash`,
      `move ${name}'s ${copy.engine} files to the Trash`,
    ),
  }
}

/** Deletes every copy of a model that isn't loaded: Ollama's through Ollama, the rest to the Trash. */
async function deleteModel(row: Managed): Promise<Done> {
  const way = deletingOf(row)
  if (way.reason) {
    return { ok: false, mode: actMode(), text: way.reason }
  }
  const name = row.entry.name
  return tracked(name, "deleting", async () => {
    const said: Done[] = []
    for (const copy of way.copies) {
      // oxlint-disable-next-line no-await-in-loop -- one copy at a time, each said in turn
      said.push(await deleteCopy(copy, name))
    }
    // oMLX forgets a model whose folder is gone only when it looks again, even one it read
    // from the Hugging Face cache.
    if (row.entry.engines.includes("oMLX") && said.some((one) => one.ok)) {
      await act({
        what: "have oMLX look for its models again",
        kind: "request",
        method: "POST",
        url: `${omlxEndpoint(omlxSettings())}/admin/api/reload`,
        headers: await omlxHeaders(),
        timeout: 60000,
      })
    }
    const failed = said.find((one) => !one.ok)
    return failed ?? said[said.length - 1] ?? { ok: false, mode: actMode(), text: "" }
  })
}

export {
  deleteModel,
  deletingOf,
  type Done,
  loadingOf,
  loadModel,
  type Managed,
  pending,
  unloadModel,
  unloadReason,
}
