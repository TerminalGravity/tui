# macpulse

macpulse is a live system monitor for Macs running local models. `examples/macpulse.ts` is its entry, because examples are found as top-level files; the code is in this folder.

Run it with `node examples/macpulse.ts`, or build it with `pnpm exec scriptc build examples/macpulse.ts -o build/macpulse`.

## How data flows

Sources sample the Mac and write what they find into shared state. Panels read that state when the frame is drawn and never sample anything themselves.

1. `app.ts` starts every source with `every()` from `core/scheduler.ts`, each on its own interval, and two long-running streams: `top` for memory footprints and a Swift loop for fans and temperatures.
2. Each source reaches the outside world only through `core/io.ts` (commands, HTTP, streams and files), `core/clock.ts` (the time) and `core/host.ts` (what Node's `os` module reports).
3. Sources write into `core/state.ts` (`info`, `state`) and into their own records: `models` in `sources/models/model.ts`, `jobs` in `sources/tracing/jobs.ts`, and the speed history in `sources/speed.ts`.
4. `ui/view.ts` lays out the screen and calls one draw function per panel. Keys in `ui/keys.ts` pause sampling, change the sort order or pick the model shown.

## Module map

`core/` holds what every other file uses:

- `fixture.ts` loads a fixture's `index.json`, replays its answers and records new ones.
- `io.ts` runs commands, sends HTTP requests, follows streams and reads or writes files.
- `clock.ts` gives the time and local dates, from the wall or from a fixture.
- `host.ts` gives the host's name, home folder, chip, memory, uptime, load and CPU times.
- `scheduler.ts` runs samplers on intervals; in a fixture, `advance()` steps them.
- `state.ts` holds the machine's facts, the sampled readings and their histories.
- `format.ts` formats bytes, durations, token counts and dates, and parses JSON.
- `theme.ts` holds the colors.

`sources/` samples the Mac:

- `system/` reads the CPU, GPU, memory, network, power, disk, sensors, per-process footprints and the machine's own description.
- `processes.ts` groups processes into apps, counts each app's CPU, GPU and memory, and names Docker's VM.
- `docker.ts` counts restarting and recently failed containers, asking Docker only while Docker Desktop runs.
- `models/model.ts` defines `LocalModel`, the record every engine fills in, and `EngineAdapter`.
- `models/discover.ts` finds model servers in the process list and asks each engine what it has loaded.
- `models/llama.ts`, `ollama.ts`, `lmstudio.ts`, `omlx.ts`, `mlx.ts` and `unsloth.ts` each read one engine and define its adapter.
- `models/status.ts` says whether a model is generating, reading a prompt or idle.
- `models/access.ts` is the model access layer described below.
- `tracing/clients.ts` finds who has a connection open to each model, one hop through an app's own server, and names an app's web view as its window.
- `tracing/containers.ts` maps Docker containers to the ports they call and to the app that ran `docker run --name`.
- `tracing/jobs.ts` reads a container's progress, time left and stalls from its log, or counts the results file it writes in a mounted folder when the log has no progress line.
- `tracing/agents.ts` says which coding agent started a process, Claude Code, Codex or Hermes, whether a Claude Code session runs in the background, and the project it was working in. It is described below.
- `tracing/browsers.ts` counts agent-browser's daemons and the Chrome for Testing each one starts into sessions, and adds the sessions up by agent and project.
- `speed.ts` saves each finished run's speed and compares the current speed with the model's history.
- `cloud.ts` reads Claude Code and Codex session logs; its panel is off for now.
- `trouble.ts` decides when to warn, and what to suggest.

`ui/` draws:

- `view.ts` lays out the panels and glides the shown values toward the sampled ones.
- `widgets.ts` draws a panel's box, a label and a meter row.
- `cpu.ts`, `gpu.ts`, `memory.ts`, `power.ts`, `thermals.ts`, `network.ts`, `apps.ts`, `models.ts`, `cloud.ts` and `aura.ts` each draw one panel.
- `trouble.ts` draws the warning banner, `header.ts` the top line and `footer.ts` the key hints.
- `facts.ts` works out the facts the aura panel shows, and `keys.ts` handles keys.

## Run with a fixture

A fixture is a folder that answers every command, request, stream and file read in place of the Mac. With `MACPULSE_FIXTURE` set, macpulse runs no commands and sends no requests. Its clock starts at the fixture's time and moves only when the scheduler steps it, so the same fixture gives the same screen on any machine and in any time zone.

```sh
MACPULSE_FIXTURE=examples/macpulse/fixtures/demo node examples/macpulse.ts
```

Add `MACPULSE_SNAPSHOT=1` to print one screen as text after six and a half seconds of sampling, without a terminal. The demo fixture's screen at 200 by 56 is in `fixtures/demo/screen.txt`, and `packages/tui/test/macpulse.test.ts` checks that macpulse still draws it:

```sh
MACPULSE_SNAPSHOT=1 MACPULSE_FIXTURE=examples/macpulse/fixtures/demo COLUMNS=200 LINES=56 node examples/macpulse.ts
```

The demo is a made-up Mac. A llama.cpp model is served by Unsloth Studio, two containers started by a benchmark app call it through Studio, one of them making progress and one stalled, and an idle Ollama model is loaded. Docker's VM runs alongside, and the chip is throttling for heat.

### The fixture format

`index.json` maps each thing macpulse asks for to a file in the fixture folder:

- `run` maps a command and its arguments, joined by spaces, to its output. An argument longer than 120 characters or with line breaks is cut to its first 32 characters, followed by `…` and a hash of the whole.
- `http` maps a method and URL, like `GET http://127.0.0.1:8081/slots`, to `{ "status", "body", "auth" }`. With `auth`, a request without that exact `authorization` header gets a 401.
- `stream` maps a long-running command to everything it prints.
- `files` maps an absolute path to a file.
- `clock`, `utcOffset` and `pid` set the starting time, the local time zone in minutes east of UTC, and macpulse's own process id. `host` sets the host's name, home folder, chip, memory, uptime, load and each core's busy share.

A `run` output or an HTTP `body` can be a list of files. They answer in turn, and the last one answers from then on, which is how a fixture shows counters that grow, like network bytes or a model's decoded tokens.

Set `MACPULSE_FIXTURE_MISSES=1` to print, once each, every key the fixture has no answer for. A missing answer reads as an empty output, as if the command failed.

## Record a fixture

`MACPULSE_RECORD=<dir>` runs macpulse against the real Mac and also writes what it saw into `<dir>`, in the fixture format. It keeps up to eight answers per key and 256 KB of each stream. It never records the keys macpulse reads, from a model server's key file or from the keychain, or a process's environment, and it doesn't record the cloud session logs.

```sh
MACPULSE_RECORD=/tmp/macpulse-recording node examples/macpulse.ts
```

A recording holds your process list, command lines, user name, home folder, host name, network addresses and whatever your models said. Treat it as private. To add a fixture to this repository, write it by hand or rewrite a recording until nothing in it is real:

1. Copy only the answers the scenario needs into a new folder under `fixtures/`.
2. Replace your user name, home folder and host name everywhere, keys in `index.json` included, with made-up ones like `/Users/demo` and `studio-mac`.
3. Replace app names, process lists, command lines, container names, model names, MAC and IP addresses, serial numbers and log lines with made-up ones.
4. Search the folder for anything that came from your Mac, for example with `grep -ri <your user name>`, before you commit it.
5. Run the fixture with `MACPULSE_FIXTURE_MISSES=1` and fill in what it asks for.

## Trace agents

`sources/tracing/agents.ts` maps a process to the agent that started it, for any view that wants to say what an agent is running. `traceAgents(pids, argsOf)` asks about the pids it is given, and `agentOf(pid)` then returns `{ agent, sessionPid, background, project, session }`:

- `agent` comes from the environment: `CLAUDECODE` or `CLAUDE_CODE_AGENT` is Claude Code, any `CODEX_` variable is Codex, and any `HERMES` variable is Hermes.
- `sessionPid` is the Claude Code process whose socket `CLAUDE_CODE_MESSAGING_SOCKET` names, and `background` says whether that process was started as `claude bg…`.
- `project` is the working folder: `<repo> · <name>` for a folder under `<repo>/.claude/worktrees/<name>`, and otherwise its last two folders, or `~` for the home folder itself.
- `session` is the name agent-browser was given with `--session`.

An environment holds secrets, so the module reads it with `ps eww` only for the pids it is passed, today agent-browser's daemons, and only once each. The output goes through `runSecret`, so a recording never holds it, and parsing keeps the values of `AGENT_BROWSER_SESSION`, `AGENT_BROWSER_DAEMON`, `CLAUDECODE`, `CLAUDE_CODE_AGENT`, `CLAUDE_CODE_CHILD_SESSION` and `CLAUDE_CODE_MESSAGING_SOCKET`, the names of `CODEX_` and `HERMES` variables, and nothing else. With no daemon running, it asks nothing.

The apps panel shows agent-browser as one app with its session count, and under it one row for each agent and project, with that row's memory, GPU and CPU. The `agent-browser` fixture is a made-up Mac with five sessions from three launchers.

## Add a harness

`sources/models/access.ts` is the seam for anything that uses the models instead of watching them, such as a harness that runs eval suites or benchmarks against any local model and compares runs. It imports nothing from `ui/`.

- `discoverModels()` asks the engines what is loaded, without the scheduler, and `listModels()` returns what was last found. Each call to `discoverModels()` polls the servers again, which moves their live speed readings.
- `accessOf(model)` returns where the model takes OpenAI-style requests, the name to ask for, and the headers that carry its key.
- `chat(model, messages, options)` sends one chat request and returns the reply, its token counts, its wall time and its output speed.
- `statsOf(model)` returns the model's status, live speed, server counters and its speed history on this Mac.

Keys only ever travel in request headers, never in a URL or a process's arguments, where `ps` would show them. A new engine needs a sampler in its own file under `sources/models/`, a call from `discover.ts`, and an `EngineAdapter` listed in `access.ts`.

A harness would live in its own folder, for example `sources/harness/`, and record its runs apart from `speed.ts`, which only keeps what macpulse sees models do. The demo fixture answers a chat request for both of its models, so a harness can be tested the same way as the screen.
