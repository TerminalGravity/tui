import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// The serving page, on 7: the page-serving fixture's Mac has a dev server an agent started on
// every interface, a Docker database, a LAN file server, a tailnet webhook relay with secrets on
// its command line, two model servers (one shared on the tailnet with tailscale serve), and
// macOS's own listeners.
const root = fileURLToPath(new URL("../../../", import.meta.url))
process.env.MACPULSE_FIXTURE = join(root, "examples/macpulse/fixtures/page-serving")

const { createTestApp } = await import("../src/index.ts")
const { start } = await import("../../../examples/macpulse/app.ts")
const { advance } = await import("../../../examples/macpulse/core/scheduler.ts")
const { ui } = await import("../../../examples/macpulse/core/ui.ts")
const { lsofSeen } = await import("../../../examples/macpulse/sources/tracing/clients.ts")
const ports = await import("../../../examples/macpulse/sources/tracing/ports.ts")
const { register } = await import("../../../examples/macpulse/ui/pages.ts")
const { serving, servingPage } = await import("../../../examples/macpulse/ui/page-serving.ts")
const { keys } = await import("../../../examples/macpulse/ui/keys.ts")
const { view } = await import("../../../examples/macpulse/ui/view.ts")

const { exposureOf, listeners, parseEnd, parseServe, redactCommand, servingExtra } = ports

register(servingPage)
start()
await advance(6500)

/** The serving page, fresh, `columns` by `rows`, with what it asks for lazily landed. */
async function open(columns = 236, rows = 60) {
  ui.view = "work"
  ui.help = false
  ui.confirm = null
  Object.assign(serving, {
    index: 0,
    key: "",
    scroll: 0,
    open: false,
    exposedOnly: false,
    filter: "",
    typing: false,
  })
  const app = createTestApp({ fps: 30, view, keys, columns, rows })
  app.press("7")
  await advance(100)
  app.advance(100)
  return app
}

function has(lines: string[], text: string) {
  return lines.some((line) => line.includes(text))
}

/** The table's row for a port, as on screen. */
function rowOf(lines: string[], port: number, proto = "tcp") {
  return lines.find((line) => new RegExp(`^│ [ ▸]\\s+${port}  ${proto}`).test(line)) ?? ""
}

test("exposure: loopback is local, wildcards every interface, CGNAT and Tailscale's ULA the tailnet", () => {
  const cases: [string, string][] = [
    ["127.0.0.1", "local"],
    ["127.4.5.6", "local"],
    ["::1", "local"],
    ["[::1]", "local"],
    ["::ffff:127.0.0.1", "local"],
    ["localhost", "local"],
    ["*", "all"],
    ["0.0.0.0", "all"],
    ["::", "all"],
    ["[::]", "all"],
    ["100.64.0.1", "tailnet"],
    ["100.101.102.103", "tailnet"],
    ["100.127.255.254", "tailnet"],
    ["100.128.0.1", "public"],
    ["100.63.255.255", "public"],
    ["fd7a:115c:a1e0::1234", "tailnet"],
    ["FD7A:115C:A1E0:ab12::1", "tailnet"],
    ["192.168.1.20", "LAN"],
    ["10.0.0.5", "LAN"],
    ["172.16.0.1", "LAN"],
    ["172.31.255.1", "LAN"],
    ["172.32.0.1", "public"],
    ["169.254.10.1", "LAN"],
    ["fe80::1%en0", "LAN"],
    ["fd12:3456::1", "LAN"],
    ["8.8.8.8", "public"],
    ["2001:db8::1", "public"],
    ["999.1.1.1", "public"],
  ]
  for (const [address, reach] of cases) {
    assert.equal(exposureOf(address), reach, address)
  }
})

test("lsof's names split into an address and a port, v4, v6 and wildcard", () => {
  assert.deepEqual(parseEnd("127.0.0.1:8080"), { address: "127.0.0.1", port: 8080 })
  assert.deepEqual(parseEnd("[::1]:11434"), { address: "::1", port: 11434 })
  assert.deepEqual(parseEnd("[fd7a:115c:a1e0::1234]:9443"), {
    address: "fd7a:115c:a1e0::1234",
    port: 9443,
  })
  assert.deepEqual(parseEnd("*:5000"), { address: "*", port: 5000 })
  assert.equal(parseEnd("*:*").port, 0)
})

test("command lines lose every secret, keep ports, and come out drawable", () => {
  const secrets = [
    "sk-demo-0123456789abcdef",
    "ghp_demo0123456789abcdefXYZ",
    "hunter2",
    "opaque-demo-value",
    "pa55word",
    "shh",
    "abc123",
    "s3cr3t",
    "rootpw",
    "AKIAABCDEFGHIJKLMNOP",
    "tok-xyz",
    "pw-in-env",
    "basic-cred",
    "redispass",
  ]
  const command = [
    "/Users/demo/bin/relay --api-key sk-demo-0123456789abcdef --token=ghp_demo0123456789abcdefXYZ",
    "--password hunter2 -H Authorization: Bearer opaque-demo-value",
    "DATABASE_URL=postgres://relay:pa55word@db.local/relay SECRET_KEY=shh",
    "--callback https://hooks.example.com/in?id=7&token=abc123 --client-secret=s3cr3t",
    "AKIAABCDEFGHIJKLMNOP --auth-token tok-xyz MY_PASSWORD=pw-in-env",
    "-H X-Api-Key:basic-cred --port 8080 -p 8888",
  ].join(" ")
  const shown = redactCommand(command, "/Users/demo")
  for (const secret of secrets.slice(0, 13)) {
    assert.ok(!shown.includes(secret), `${secret} is gone from: ${shown}`)
  }
  assert.ok(shown.startsWith("~/bin/relay --api-key ••• --token=•••"), shown)
  assert.ok(shown.includes("--port 8080 -p 8888"), "ports stay")
  assert.ok(
    shown.includes("postgres://relay:•••@db.local/relay"),
    "the user stays, the password goes",
  )
  assert.ok(shown.includes("?id=7&token=•••"), "a query's harmless values stay")
  // -p is a password only where it's clearly one.
  assert.equal(redactCommand("mysql -uroot -prootpw app", ""), "mysql -uroot -p••• app")
  assert.equal(redactCommand("sshpass -p hunter2 ssh box", ""), "sshpass -p ••• ssh box")
  assert.equal(redactCommand("docker run -p 8080:80 nginx", ""), "docker run -p 8080:80 nginx")
  assert.equal(
    redactCommand("unsloth studio -H 127.0.0.1 -p 8888", ""),
    "unsloth studio -H 127.0.0.1 -p 8888",
  )
  assert.equal(redactCommand("redis-cli -a redispass ping", ""), "redis-cli -a ••• ping")
  // Hostile: control characters, escapes and text that turns around are dropped.
  const hostile = redactCommand("evil\x1b[2J‮name\x07 --x\u0000y ⁦z⁩", "")
  assert.ok(!/[\x00-\x1f\x7f‪-‮⁦-⁩]/.test(hostile), JSON.stringify(hostile))
  // Long input is read through, word by word, and a flag at the very end hides nothing past it.
  const long = redactCommand(`${"a".repeat(100000)} --token`, "")
  assert.ok(long.endsWith("--token"))
  assert.equal(redactCommand("--token= x", ""), "--token=••• x")
})

test("tailscale serve's JSON says which local ports it shares, and which publicly", () => {
  const { serve, funnel } = parseServe(`{
    "TCP": { "443": { "HTTPS": true }, "5432": { "TCPForward": "127.0.0.1:5432" } },
    "Web": {
      "box.tail.ts.net:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:3000" }, "/api": { "Proxy": "http://127.0.0.1:8080/v1" } } },
      "box.tail.ts.net:8443": { "Handlers": { "/": { "Proxy": "http://localhost:11434" } } }
    },
    "AllowFunnel": { "box.tail.ts.net:8443": true }
  }`)
  assert.deepEqual(serve.get(3000), ["https://box.tail.ts.net/ (tailnet)"])
  assert.deepEqual(serve.get(8080), ["https://box.tail.ts.net/api (tailnet)"])
  assert.deepEqual(serve.get(11434), ["https://box.tail.ts.net:8443/ (Funnel, public)"])
  assert.deepEqual(serve.get(5432), ["tcp :5432 (tailnet)"])
  assert.deepEqual([...funnel], [11434])
  assert.equal(parseServe("{}").serve.size, 0)
})

test("the summary counts ports, wildcards, model servers and connections", async () => {
  const app = await open()
  assert.ok(
    has(
      app.screen(),
      "15 ports listening · 5 on all interfaces · 2 model servers · 10 connections now",
    ),
    app.screen().join("\n"),
  )
  assert.equal(ui.view, "serving")
})

test("rows sort exposed first, then busiest, then by port; macOS's own come last", async () => {
  const app = await open()
  const order = app
    .screen()
    .map((line) => line.match(/^│ [ ▸]\s+(\d+)  (tcp|udp)/))
    .filter((match) => match !== null)
    .map((match) => Number(match[1]))
  assert.deepEqual(
    order,
    [5173, 5432, 6379, 8000, 9443, 11434, 41641, 8081, 8888, 8889, 49697, 3722, 7000],
  )
})

test("each row says how far it reaches and what it is: a model, a container, an agent's server", async () => {
  const lines = (await open()).screen()
  assert.match(
    rowOf(lines, 5173),
    /all interfaces\s+node · vite\s+started by claude · tui\s+2\s+192\.168\.1\.77 \(LAN\), Northwind Browser\s+1h 5m/,
  )
  assert.match(rowOf(lines, 5432), /all interfaces\s+Docker\s+pg-dev\s+1\s+node · vite/)
  assert.match(rowOf(lines, 8000), /LAN\s+python · http\s+1\s+192\.168\.1\.44 \(LAN\)/)
  assert.match(rowOf(lines, 9443), /tailnet\s+webhook-relay\s+1\s+100\.88\.1\.2 \(tailnet\)/)
  // Ollama is bound to loopback, but tailscale serve shares it on the tailnet.
  assert.match(rowOf(lines, 11434), /tailnet\s+Ollama\s+demo-chat:3b\s+·/)
  // macpulse's own polling of the model isn't a connection.
  assert.match(
    rowOf(lines, 8081),
    /local\s+Unsloth Studio\s+demo-coder-14b\s+2\s+Tern Notes, Unsloth Studio/,
  )
  assert.match(rowOf(lines, 8888), /2\s+eval-batch \(container\) ×2/)
  assert.match(rowOf(lines, 49697), /claude\s+\+2 ports · session · tui/)
  assert.match(rowOf(lines, 3722, "udp"), /all interfaces\s+rapportd\s+macOS/)
  assert.ok(!has(lines, "52527"), "a process's ephemeral loopback ports fold into one row")
})

test("amber marks real exposure only: the person's wildcard ports, not macOS's or loopback", async () => {
  const app = await open()
  const at = (port: number) => {
    const y = app.screen().findIndex((line) => line === rowOf(app.screen(), port))
    const x = app.screen()[y]?.search(/all interfaces|tailnet|local|LAN/) ?? -1
    return app.cell(x, y).fg
  }
  assert.equal(at(5173), "#ffb224")
  assert.equal(at(6379), "#ffb224")
  assert.notEqual(at(7000), "#ffb224")
  assert.equal(at(8081), "#4a4a4a")
  const model = app.find("demo-chat:3b")
  assert.ok(model)
  assert.equal(app.cell(model.x, model.y).fg, "#ff87d7", "a model's name is pink")
})

test("the listeners' data agrees with the screen", async () => {
  await open()
  const relay = listeners().find((row) => row.port === 9443)
  assert.ok(relay)
  assert.deepEqual(
    relay.binds.map((bind) => `${bind.address} ${bind.exposure}`),
    ["100.101.102.103 tailnet", "fd7a:115c:a1e0::1234 tailnet"],
  )
  const docker = listeners().find((row) => row.port === 5432)
  assert.equal(docker?.docker, "pg-dev 5432→5432")
  assert.equal(docker?.binds.length, 1, "v4 and v6 wildcards on one port are one bind")
})

test("e shows only the ports that reach past this Mac, and again every port", async () => {
  const app = await open()
  app.press("e")
  const lines = app.screen()
  assert.ok(has(lines, "9 shown  exposed only"))
  assert.ok(rowOf(lines, 9443))
  assert.ok(!rowOf(lines, 8081), "loopback is hidden")
  assert.ok(has(lines, "e every port"))
  app.press("e")
  assert.ok(rowOf(app.screen(), 8081))
})

test("/ filters by typed text, and esc clears it", async () => {
  const app = await open()
  app.type("/ollama")
  let lines = app.screen()
  assert.ok(has(lines, "/ollama▏"))
  assert.ok(rowOf(lines, 11434))
  assert.equal(lines.filter((line) => /^│ [ ▸]\s+\d+  (tcp|udp)/.test(line)).length, 1)
  assert.ok(has(lines, "type filter"))
  app.press("enter")
  assert.ok(has(app.screen(), "/ filter: ollama"), "enter keeps the filter and stops typing")
  app.type("/")
  app.type("zzz")
  lines = app.screen()
  assert.ok(has(lines, "No port matches “ollamazzz”."), lines.join("\n"))
  app.press("escape")
  lines = app.screen()
  assert.ok(rowOf(lines, 8081) && rowOf(lines, 5173), "esc clears the filter")
  app.type("/tailnet")
  assert.deepEqual(
    app
      .screen()
      .map((line) => line.match(/^│ [ ▸]\s+(\d+)  /)?.[1])
      .filter(Boolean),
    ["9443", "11434", "41641"],
  )
})

test("details show the command redacted, the binds, tailscale serve and each connection", async () => {
  const app = await open()
  app.type("/relay")
  app.press("enter")
  app.press("enter")
  let lines = app.screen()
  const text = lines.join("\n")
  assert.ok(has(lines, "╭ Details"))
  assert.ok(has(lines, ":9443 tcp · webhook-relay"))
  assert.ok(has(lines, "command     ~/bin/webhook-relay --listen 100.101.102.103:9443"))
  for (const shown of [
    "--api-key •••",
    "--token=•••",
    "--password •••",
    "Bearer •••",
    "relay:•••@db.local",
    "SECRET_KEY=•••",
  ]) {
    assert.ok(text.includes(shown), shown)
  }
  for (const secret of [
    "sk-demo",
    "ghp_demo",
    "hunter2",
    "opaque-demo",
    "pa55word",
    "shh",
    "abc123",
  ]) {
    assert.ok(!text.includes(secret), `${secret} isn't on screen`)
  }
  assert.ok(!text.includes("‮") && !text.includes("\x1b"))
  assert.ok(has(lines, "bound to    100.101.102.103:9443  tailnet"))
  assert.ok(has(lines, "[fd7a:115c:a1e0::1234]:9443  tailnet"))
  assert.ok(has(lines, "parent      launchd"))
  assert.ok(has(lines, "CONNECTIONS · 1"))
  assert.match(text, /100\.88\.1\.2:51111 → :9443  tailnet/)
  app.press("escape")
  assert.ok(!has(app.screen(), "╭ Details"), "esc closes the details")
  app.press("escape")
  assert.equal(serving.filter, "", "and again clears the filter")
  app.type("/ollama")
  app.press("enter")
  app.press("enter")
  lines = app.screen()
  assert.ok(has(lines, "tailscale   https://studio-mac.tail-demo.ts.net/ (tailnet)"))
  assert.ok(has(lines, "[::1]:11434  local"))
})

test("details of a model server name its callers, and a container's its mapping", async () => {
  const app = await open(160, 45)
  app.type("/coder")
  app.press("enter")
  app.press("enter")
  let lines = app.screen()
  assert.ok(has(lines, ":8081 tcp · Unsloth Studio"))
  assert.ok(has(lines, "CONNECTIONS · 2"))
  assert.ok(has(lines, "Tern Notes"))
  app.press("escape")
  app.press("escape")
  app.type("/pg-dev")
  app.press("enter")
  app.press("enter")
  lines = app.screen()
  assert.ok(has(lines, "docker      pg-dev 5432→5432"))
})

test("a click selects a row, a second opens it, and the wheel moves the selection", async () => {
  const app = await open(120, 36)
  const at = app.find("redis-server")
  assert.ok(at)
  app.click(at.x, at.y)
  assert.equal(serving.index, 2)
  assert.ok(app.screen()[at.y]?.startsWith("│ ▸  6379"))
  app.click(at.x, at.y)
  assert.ok(has(app.screen(), ":6379 tcp · redis-server"), "the second click opens the details")
  app.wheel(at.x, at.y, "down")
  assert.equal(serving.index, 3)
  app.wheel(at.x, at.y, "up")
  app.wheel(at.x, at.y, "up")
  assert.equal(serving.index, 1)
  app.press("down")
  app.press("down")
  assert.equal(serving.index, 3)
})

test("it reads at every size, the columns giving way narrowest first", async () => {
  for (const [columns, rows] of [
    [236, 60],
    [160, 45],
    [120, 36],
    [80, 24],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one size after the other, on one page
    const app = await open(columns, rows)
    const lines = app.screen()
    assert.equal(lines.length, rows)
    assert.ok(
      lines.every((line) => line.length <= columns),
      `${columns}x${rows} fits`,
    )
    assert.ok(has(lines, "PORT"), `${columns}x${rows} has the table`)
    assert.ok(rowOf(lines, 5173), `${columns}x${rows} has the first row`)
    assert.equal(has(lines, "WHO"), columns >= 120)
    assert.ok(has(lines, columns >= 120 ? "all interfaces" : "  all  "))
    app.press("enter")
    assert.ok(has(app.screen(), "╭ Details"), `${columns}x${rows} opens the details`)
  }
})

test("an empty Mac gets a calm sentence", async () => {
  const saved = { out: lsofSeen.out, udp: servingExtra.udp }
  lsofSeen.out = ""
  lsofSeen.seq++
  servingExtra.udp = ""
  servingExtra.seq++
  try {
    const app = await open(120, 36)
    // The lazy asks may have landed again: empty them once more and redraw.
    servingExtra.udp = ""
    servingExtra.seq++
    app.press("e")
    app.press("e")
    assert.ok(
      has(app.screen(), "Nothing is listening on this Mac right now."),
      app.screen().join("\n"),
    )
    assert.ok(!has(app.screen(), "PORT"))
  } finally {
    lsofSeen.out = saved.out
    lsofSeen.seq++
    servingExtra.udp = saved.udp
    servingExtra.seq++
  }
})

test("only exposed, with nothing exposed, says every port is on loopback", async () => {
  const app = await open(120, 36)
  app.type("/unsloth")
  app.press("enter")
  app.press("e")
  assert.ok(has(app.screen(), "reaches past this Mac."), app.screen().join("\n"))
})
