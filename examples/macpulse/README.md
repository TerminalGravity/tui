# macpulse

macpulse is a live system monitor for Macs running local models. `examples/macpulse.ts` is its entry, because examples are found as top-level files; the code is in this folder.

Run it with `node examples/macpulse.ts`, or build it with `pnpm exec scriptc build examples/macpulse.ts -o build/mp` and run `mp`.

## Commands

- `mp`: asks what you'd like to do: open the dashboard, free up memory, a quick status, or manage local models.
- `mp top`, `mp dashboard`: the live dashboard, full screen.
- `mp status`: one look at CPU, GPU, memory, power, disk, the loaded models and the apps holding the most memory, then exits. Each model lists who is connected to it, and each job working it shows its progress, time left or stall.
- `mp status --json`: the same, as JSON.
- `mp free`: lists the apps holding the most memory, quits the ones you check once you confirm, then reads memory again.
- `mp models`: picks a loaded model, then shows its details or unloads it once you confirm.
- `mp help`, `--help`, `-h`: prints the usage.

`--dry-run`, with `free`, `models` or `mp` alone, says what would be quit or unloaded and does nothing. An unknown command prints the usage and exits 2. A cancelled question exits 130.

`free` never offers macOS's own processes, or what macpulse runs inside: its shell, its terminal, an agent's session. It asks an .app to quit as the Dock would, so it can save its work first, and sends SIGTERM to anything else.

With no command and `MACPULSE_SNAPSHOT` set, `mp` draws the dashboard as before. `MP_PRESS` presses keys instead of reading the terminal, like `MP_PRESS="down down enter"` for the quick status, and prints what each question left behind. With `MP_PRESS`, choosing the dashboard prints one screen.

### `mp status --json`

Numbers are in bytes and seconds, and shares go from 0 to 1. Fields are only ever added, never renamed or removed.

- `host`, `model`, `chip`, `macos`, `uptime`
- `cpu`: `usage`, `cores`, `load` (the 1, 5 and 15 minute load averages)
- `gpu`: `usage`, `memory`, `limit` (what Metal lets the GPU wire)
- `memory`: `total`, `used`, `free`, `paging` (bytes a second written out now), `swap`
- `power`: `battery` (a share, or `null` without one), `external`, `charging`
- `disk`: `total`, `free`
- `models`, biggest first: `name`, `owner`, `engine`, `memory`, `status`, `pid` (or `null`), `locked`, `clients` (`name` and `connections`, busiest first), and `jobs`: `name`, `by` (the app that started the container), `done`, `total`, `left` (seconds, or `null` without a total), `stalled` (seconds silent past its usual wait, 0 when it isn't), `results` (the results file's name, or `""`)
- `apps`: the ten holding the most memory, models apart: `name`, `memory`, `cpu`, `gpu`, `processes`
- `warnings`: what the dashboard's warning banner would say
- `agents`: coding agents' CLI sessions by project, each agent's busiest first: `agent` (`claude` or `codex`), `project` (the working folder, short, or `spare` for a background session waiting to be claimed), `sessions`, `memory`, `cpu`, and `background` (how many of those sessions run in the background). A session's memory and CPU include everything it started.

## Pages

The dashboard has a page for each question, opened with its number key. `?` lists every key.

- `1` work: the Now band, which says which agent session is driving which model, how full its context is and how often it was compacted, and what the server is doing. Under it, the models, each session's replies on a timeline, and every reply and compaction in a table. Pick a reply with the arrows or a click; `⏎` opens its details.
- `2` who: every agent, container and app, with the details of the row you pick beside the list.
- `3` machine: the CPU, GPU, memory, power, fans and network at full size.
- `4` time: where the last hour went, one ribbon per session: reading, writing, tools, waiting on you and re-reading after a compaction.
- `5` agents: every Claude Code, omp and Codex session as a card, with its state, model and tokens, and the cloud quotas omp records.
- `6` models: every model installed on the Mac, its measured speed, and whether it fits in memory now.
- `7` serving: every listening port, how far it reaches, what's behind it and who is connected.
- `8` events: a feed of what changed: models loaded, compactions, sessions starting and ending, containers restarting, memory pressure.
- `9` aura: the GPU's plasma, what the models wrote lately, a heat ribbon and the fun facts.

Pages 1, 2, 4, 5 and 8 also show one line of what needs a look, under the Now band.

## How data flows

Sources sample the Mac and write what they find into shared state. Panels read that state when the frame is drawn and never sample anything themselves.

1. `examples/macpulse.ts` routes the command. `app.ts` holds `dashboard()`, and `sampleOnce()`, which takes one reading for a command that prints and exits.
2. For the dashboard, `app.ts` starts every source with `every()` from `core/scheduler.ts`, each on its own interval, and two long-running streams: `top` for memory footprints and a Swift loop for fans and temperatures.
3. Each source reaches the outside world only through `core/io.ts` (commands, HTTP, streams, files and actions), `core/clock.ts` (the time) and `core/host.ts` (what Node's `os` module reports).
4. Sources write into `core/state.ts` (`info`, `state`) and into their own records: `models` in `sources/models/model.ts`, `jobs` in `sources/tracing/jobs.ts`, and the speed history in `sources/speed.ts`.
5. `ui/view.ts` lays out the screen and calls one draw function per panel. Keys in `ui/keys.ts` pause sampling, change the sort order or pick the model shown.

## Module map

`core/` holds what every other file uses:

- `fixture.ts` loads a fixture's `index.json`, replays its answers and records new ones.
- `io.ts` runs commands, sends HTTP requests, follows streams and reads or writes files. `act()` is the one way to change the Mac: quitting an app, signalling a process, or asking an engine to unload.
- `clock.ts` gives the time and local dates, from the wall or from a fixture.
- `host.ts` gives the host's name, home folder, chip, memory, uptime, load and CPU times.
- `scheduler.ts` runs samplers on intervals; in a fixture, `advance()` steps them.
- `state.ts` holds the machine's facts, the sampled readings and their histories.
- `history.ts` saves the histories to `~/.local/share/macpulse/history.txt` (or `$MACPULSE_HOME`) every 30 seconds and on exit, and loads them at start when they're under ten minutes old, so the charts aren't empty after a launch.
- `format.ts` formats bytes, durations, token counts and dates, and parses JSON.
- `theme.ts` holds the colors, and `hexColor` makes a style's color from red, green and blue.
- `ui.ts` holds what you're looking at: the page, the focused panel, each selection and a question waiting for an answer.

`sources/` samples the Mac:

- `system/` reads the CPU, GPU, memory, network, power, disk, sensors, per-process footprints and the machine's own description.
- `quit.ts` decides which apps may be quit and quits them through `act()`.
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
- `tracing/sessions.ts` counts Claude Code and Codex CLI sessions, each with everything it started, and adds them up by the project each works in.
- `tracing/browsers.ts` counts agent-browser's daemons and the Chrome for Testing each one starts into sessions, and adds the sessions up by agent and project.
- `tracing/omp.ts` names omp sessions by the title omp gave them, through the terminal they run in or, without one, the folder omp keeps their sessions in.
- `tracing/turns.ts` reads each omp session's replies, compactions, tool runs and your messages from the end of its session file, numbers and names only.
- `tracing/claude.ts` maps each Claude Code session to its transcript and says whether it's working, thinking, waiting on you or idle, from record types, times and tool names, plus one yes or no from its last reply: does it ask you something (a closing question, or a `needs input:` line). A session at rest waits on you only then, in AskUserQuestion, or when it's an ADR ticket writer whose dossier's newest `next:` line in LOG.md names Jack; anything else at rest is idle (finished, or waiting on someone else), and a headless `claude -p` or coordinator run never waits on you. `tracing/claude-usage.ts` adds up its tokens and notes its model.
- `tracing/quota.ts` reads the cloud quotas omp records in its database, without account details.
- `tracing/hour.ts` works out where each session's time went over a window.
- `tracing/ports.ts` lists listening ports with how far each reaches, what's behind it and who is connected, with secrets in command lines redacted.
- `models/library.ts` lists every installed model across oMLX, Ollama, LM Studio and the Hugging Face cache, with measured speeds, and works out whether one fits in memory.
- `events.ts` notes what changed each second, once a change has held for two samples, and keeps the last 500.
- `speed.ts` saves each finished run's speed and compares the current speed with the model's history.
- `cloud.ts` reads Claude Code and Codex session logs; its panel is off for now.
- `trouble.ts` decides when to warn, and what to suggest.

`ui/` draws:

- `view.ts` lays out each page and glides the shown values toward the sampled ones. `page.ts` defines a page and `pages.ts` registers the ones in their own files: `page-time.ts`, `page-agents.ts`, `page-models.ts`, `page-serving.ts` and `page-events.ts`.
- `turns.ts` draws the Now band, the replies timeline and table, and a reply's details; `models.ts` draws the models panel around them.
- `apps.ts` draws who, `rail.ts` the vitals strip and the machine rail, `lounge.ts` the aura page and `attention.ts` the line of what needs a look.
- `overlay.ts` draws a question before an action and the help.
- `widgets.ts` draws a panel's box, a label and a meter row.
- `cpu.ts`, `gpu.ts`, `memory.ts`, `power.ts`, `thermals.ts`, `network.ts`, `apps.ts`, `models.ts`, `cloud.ts` and `aura.ts` each draw one panel.
- `generating.ts` draws the now generating card in the aura panel, under the plasma: the busiest model, who it works for, its speed, its recent speeds and how full its context is; a model whose stats are locked shows its GPU share instead, and with nothing generating, the last run.
- `trouble.ts` draws the warning banner, `header.ts` the top line and `footer.ts` the key hints.
- `facts.ts` works out the facts the aura panel shows, three about the models to each bit of trivia, and `keys.ts` handles keys.

`cli/` holds the commands:

- `menu.ts` asks what to do and runs it.
- `prompts.ts` draws the questions under the cursor: pick one, check some, and yes or no. It reads `MP_PRESS`.
- `status.ts` prints one look at the Mac, or its JSON.
- `free.ts` asks which apps to quit, and quits them.
- `models.ts` shows a model's details, or unloads it.

## Run with a fixture

A fixture is a folder that answers every command, request, stream and file read in place of the Mac. With `MACPULSE_FIXTURE` set, macpulse runs no commands and sends no requests. Its clock starts at the fixture's time and moves only when the scheduler steps it, so the same fixture gives the same screen on any machine and in any time zone.

```sh
MACPULSE_FIXTURE=examples/macpulse/fixtures/demo node examples/macpulse.ts
```

Add `MACPULSE_SNAPSHOT=1` to print one screen as text after six and a half seconds of sampling, without a terminal. The demo fixture's screen at 200 by 56 is in `fixtures/demo/screen.txt`, and `packages/tui/test/macpulse.test.ts` checks that macpulse still draws it:

```sh
MACPULSE_SNAPSHOT=1 MACPULSE_FIXTURE=examples/macpulse/fixtures/demo COLUMNS=200 LINES=56 node examples/macpulse.ts
```

The demo is a made-up Mac. A llama.cpp model is served by Unsloth Studio, two containers started by a benchmark app call it through Studio, one of them making progress and one stalled, and an idle Ollama model is loaded. Docker's VM runs alongside, and the chip is throttling for heat. The `idle` fixture is the same Mac a few seconds after the model finished its reply, with the containers gone; it reuses the demo's files and has only its own slots.

### The fixture format

`index.json` maps each thing macpulse asks for to a file in the fixture folder:

- `run` maps a command and its arguments, joined by spaces, to its output. An argument longer than 120 characters or with line breaks is cut to its first 32 characters, followed by `…` and a hash of the whole.
- `http` maps a method and URL, like `GET http://127.0.0.1:8081/slots`, to `{ "status", "body", "auth" }`. With `auth`, a request without that exact `authorization` header gets a 401.
- `stream` maps a long-running command to everything it prints.
- `files` maps an absolute path to a file.
- `clock`, `utcOffset` and `pid` set the starting time, the local time zone in minutes east of UTC, and macpulse's own process id. `host` sets the host's name, home folder, chip, memory, uptime, load and each core's busy share.

A `run` output or an HTTP `body` can be a list of files. They answer in turn, and the last one answers from then on, which is how a fixture shows counters that grow, like network bytes or a model's decoded tokens.

Set `MACPULSE_FIXTURE_MISSES=1` to print, once each, every key the fixture has no answer for. A missing answer reads as an empty output, as if the command failed.

### Side effects in a fixture

Quitting an app, signalling a process and asking an engine to unload all go through `act()` in `core/io.ts`. In a fixture, under `--dry-run`, or with `MACPULSE_SNAPSHOT` set, `act()` does nothing: it keeps a record of the action in `effects.recorded`, and with `MACPULSE_ACTIONS=<file>` appends it to that file as one JSON line, like:

```json
{
  "what": "stop demo-tiny-1b's server",
  "kind": "signal",
  "pid": 101,
  "signal": "SIGTERM",
  "mode": "fixture"
}
```

A request's record names its headers without their values, so a key never lands in one. The output says what didn't happen: `would quit Sketchpad` under `--dry-run`, and `recorded, not run: quit Sketchpad` in a fixture. `packages/tui/test/macpulse-cli.test.ts` runs every command against the fixtures and checks these records.

The `engines` fixture has one model in each engine, and macpulse running inside a terminal app that `mp free` must not offer to quit. Its oMLX models answer only with the key from `MACPULSE_OMLX_KEYCHAIN=demo-omlx`; without it, oMLX's models are locked, which is how the tests see a model that can't be unloaded.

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

### Coding agents' sessions

`sources/tracing/sessions.ts` finds each Claude Code and Codex CLI session in the process list: a `claude` or `codex` process with no session above it. Everything a session starts, through any shell, counts toward it, until an app of its own like a browser, so its CPU is what it really costs. Claude Code's daemon and the hosts that hold a background session's terminal count toward `claude` but toward no session, and a session under them is a background one.

Each session's working folder is read once with `lsof`, through `run` so a fixture replays it, and labelled by `projectOf()`. A background session waiting to be claimed sits in the daemon's spare folder and is labelled `spare`; it is asked again every ten seconds, since a claim moves it. Environments are never read for sessions.

The apps panel shows `claude` and `codex` with their session counts, and under each one row per project, the busiest first by CPU, then memory, with how many sessions it has and how many run in the background (`bg`). Past five projects, four are shown and the rest fold into one row that names them. `mp free` never offers an agent's sessions. The `coding-agents` fixture is a made-up Mac with seven Claude Code sessions in six folders, three of them in the background, and one Codex session.

## Add a harness

`sources/models/access.ts` is the seam for anything that uses the models instead of watching them, such as a harness that runs eval suites or benchmarks against any local model and compares runs. It imports nothing from `ui/`.

- `discoverModels()` asks the engines what is loaded, without the scheduler, and `listModels()` returns what was last found. Each call to `discoverModels()` polls the servers again, which moves their live speed readings.
- `accessOf(model)` returns where the model takes OpenAI-style requests, the name to ask for, and the headers that carry its key.
- `chat(model, messages, options)` sends one chat request and returns the reply, its token counts, its wall time and its output speed.
- `statsOf(model)` returns the model's status, live speed, server counters and its speed history on this Mac.

- `unloadingOf(model)` says how a model can be let go, or why it can't, and `unload(model)` does it through its adapter's optional `unload`: Ollama with `keep_alive: 0`, LM Studio with `lms unload`, oMLX with its documented `POST /v1/models/{id}/unload`, and a llama.cpp or MLX server with SIGTERM to the model's own server. Unsloth Studio's training runs, and a model macpulse can't tell how to reach, can't be unloaded.

Keys only ever travel in request headers, never in a URL or a process's arguments, where `ps` would show them. A new engine needs a sampler in its own file under `sources/models/`, a call from `discover.ts`, and an `EngineAdapter` listed in `access.ts`, with an `unload` when the engine has a way to let a model go.

A harness would live in its own folder, for example `sources/harness/`, and record its runs apart from `speed.ts`, which only keeps what macpulse sees models do. The demo fixture answers a chat request for both of its models, so a harness can be tested the same way as the screen.
