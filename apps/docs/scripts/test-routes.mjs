// oxlint-disable no-await-in-loop
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import console from "node:console"
import { createServer } from "node:net"
import process from "node:process"
import { clearTimeout, setTimeout } from "node:timers"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, URL } from "node:url"

const { AbortSignal, fetch } = globalThis
const cwd = fileURLToPath(new URL("../", import.meta.url))
const socket = createServer()
await new Promise((resolve, reject) => {
  socket.once("error", reject)
  socket.listen(0, "127.0.0.1", resolve)
})
const port = socket.address().port
await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())))

const server = spawn(
  process.execPath,
  [fileURLToPath(import.meta.resolve("next/dist/bin/next")), "start", "--port", String(port)],
  { cwd, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } },
)
const url = `http://127.0.0.1:${port}`

async function get(path, init) {
  try {
    return await fetch(`${url}${path}`, init)
  } catch (error) {
    throw new Error(`${path}: ${error.message}: ${error.cause?.message ?? ""}`, { cause: error })
  }
}

try {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Docs server exited with ${server.exitCode}`)
    }
    try {
      const response = await get("/robots.txt", { signal: AbortSignal.timeout(1000) })
      await response.body?.cancel()
      if (response.ok) {
        break
      }
    } catch {
      // not ready yet
    }
    await sleep(100)
  }

  for (const path of [
    "/",
    "/docs",
    "/docs/installation",
    "/docs/quick-start",
    "/docs/concepts/rendering-model",
    "/docs/concepts/layout",
    "/docs/reference/app",
    "/docs/reference/components",
    "/docs/examples",
    "/docs/guides/games",
  ]) {
    const response = await get(path, { signal: AbortSignal.timeout(30000) })
    assert.equal(response.status, 200, `${path} status`)
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/, `${path} type`)
    await response.body?.cancel()
  }

  const redirect = await get("/en", { redirect: "manual" })
  assert.equal(redirect.status, 308)
  assert.equal(new URL(redirect.headers.get("location"), url).pathname, "/")

  const index = await get("/index.md")
  assert.equal(index.status, 200)
  assert.match(index.headers.get("content-type") ?? "", /^text\/markdown\b/)
  assert.match(await index.text(), /^# Introduction$/m)

  const quick = await get("/docs/quick-start.md")
  assert.match(await quick.text(), /^canonical_url: ".*\/docs\/quick-start"$/m)

  const llms = await get("/llms.txt")
  assert.match(await llms.text(), /Installation/)

  const sitemap = await get("/sitemap.xml")
  assert.match(await sitemap.text(), /\/docs\/quick-start</)

  for (const path of ["/og", "/og/quick-start"]) {
    const response = await get(path)
    assert.equal(response.status, 200)
    assert.match(response.headers.get("content-type") ?? "", /^image\/png/)
    assert.ok((await response.arrayBuffer()).byteLength > 1000)
  }

  const search = await get("/api/search?query=renderer")
  const results = await search.json()
  assert.ok(results.some((result) => result.url.startsWith("/docs/concepts/rendering-model")))

  const rpc = await get("/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  })
  assert.equal(rpc.status, 200)
  const body = JSON.parse(
    (await rpc.text())
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"))
      ?.slice(5) ?? "{}",
  )
  assert.deepEqual(
    body.result.tools.map((tool) => tool.name),
    ["search_docs"],
  )

  const guide = await get("/docs/guides/games.md")
  assert.match(await guide.text(), /^# Games$/m)

  const source = await get("/api/example-source/dashboard")
  assert.equal(source.status, 200)
  assert.match(source.headers.get("content-type") ?? "", /^text\/html\b/)
  assert.match(await source.text(), /<pre class="font-mono/)

  const missing = await get("/missing-page")
  assert.equal(missing.status, 404)

  console.log("Route checks: passed")
} finally {
  if (server.exitCode === null) {
    server.kill("SIGTERM")
    const deadline = setTimeout(() => server.kill("SIGKILL"), 5000)
    await new Promise((resolve) => server.once("exit", resolve))
    clearTimeout(deadline)
  }
}
