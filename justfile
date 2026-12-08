set dotenv-load := false

# Node's compile cache keeps the type-stripped source between runs, so a bot start doesn't load
# the TypeScript stripper (a wasm module, about 25 MB per process). NODE_COMPILE_CACHE= (empty)
# or NODE_DISABLE_COMPILE_CACHE=1 turns it off. docs/guide/deployment.md#memory
export NODE_COMPILE_CACHE := env("NODE_COMPILE_CACHE", justfile_directory() / "node_modules/.cache/node-compile")

# V8 flags for bot processes (run, dev, fleet). V8 lets the young generation grow to 2 x 32 MB,
# which a busy bot keeps full; 8 MB semi-spaces keep about 45 MB less heap for a little more GC
# time (measured: docs/guide/deployment.md#memory). GOLEM_NODE_FLAGS="" uses V8's defaults.
node_flags := env("GOLEM_NODE_FLAGS", "--max-semi-space-size=8")

# Malloc for bot processes. glibc keeps the native memory a busy bot used (scouting, long paths);
# jemalloc gives it back: Pax on mc02 went from 265 to about 210 MB. GOLEM_MALLOC=auto (default)
# preloads jemalloc when it's installed, =system keeps glibc, or give a path to a .so.
# docs/guide/deployment.md#memory
malloc_preload := `m="${GOLEM_MALLOC:-auto}"; case "$m" in system|off|"") ;; auto) for p in /usr/lib64/libjemalloc.so.2 /usr/lib/x86_64-linux-gnu/libjemalloc.so.2 /usr/lib/aarch64-linux-gnu/libjemalloc.so.2 /usr/lib/libjemalloc.so.2 /usr/local/lib/libjemalloc.so.2; do [ -f "$p" ] && { echo "$p"; break; }; done ;; *) [ -f "$m" ] && echo "$m" ;; esac; true`
node := if malloc_preload == "" { "node" } else { "LD_PRELOAD=" + malloc_preload + " node" }

# Show available recipes
[group('help')]
default:
    @just --list --unsorted

# Install dependencies into ./node_modules
[group('setup')]
setup:
    @echo "{{BOLD}}{{CYAN}}==> installing dependencies{{NORMAL}}"
    npm ci
    @test -f .env || (cp .env.example .env && echo "{{YELLOW}}created .env from .env.example{{NORMAL}}")
    @echo "{{GREEN}}✔ ready, run: just run{{NORMAL}}"

# Run a profile (profiles/), a variant (variants/) or an instance directory (default $GOLEM_INSTANCE, else buddy); extra args go to the CLI (--username X --owners a,b --dig -v)
[group('run')]
run name=env("GOLEM_INSTANCE", "buddy") *args:
    @echo "{{BOLD}}{{GREEN}}==> starting {{name}}{{NORMAL}}"
    {{node}} {{node_flags}} --env-file-if-exists=.env src/cli.ts run {{name}} {{args}}

# Same as run, restarting on file changes
[group('run')]
dev name="buddy" *args:
    @echo "{{BOLD}}{{GREEN}}==> starting {{name}} (watch mode){{NORMAL}}"
    {{node}} {{node_flags}} --watch --env-file-if-exists=.env src/cli.ts run {{name}} {{args}}

# Run a fleet (fleets/<name>.yaml or a file path) in one process
[group('run')]
fleet name="example" *args:
    @echo "{{BOLD}}{{GREEN}}==> starting fleet {{name}}{{NORMAL}}"
    {{node}} {{node_flags}} --env-file-if-exists=.env src/cli.ts fleet {{name}} {{args}}

# List variants, profiles and fleets
[group('bots')]
bots:
    @node src/cli.ts list

# List a profile's or variant's actions (= its chat commands and LLM tools)
[group('bots')]
actions name="buddy":
    @node src/cli.ts actions {{name}}

# Puppeteer a running bot through its control socket: just ctl ../golemkit-mc-gex act build_upkeep | say hi | cmd "/tp ..." | status | actions
ctl name *args:
    @node src/cli.ts ctl {{name}} {{args}}

# What a running bot is doing and why, from its status file (no name: every bot; --json, -w to watch)
[group('bots')]
status name="" *args:
    @node src/cli.ts status {{name}} {{args}}

# Connect once, report how far login gets, then quit
[group('debug')]
probe:
    @echo "{{BOLD}}{{BLUE}}==> probing server{{NORMAL}}"
    node --env-file-if-exists=.env scripts/probe.ts

# Join as a second offline player and send commands to the bot (comma-separated)
[group('debug')]
chat-test cmds="!help,!pos,!hp,!come,!follow,!inventory,!stop":
    @echo "{{BOLD}}{{BLUE}}==> chat test: {{cmds}}{{NORMAL}}"
    node --env-file-if-exists=.env scripts/chat-test.ts "{{cmds}}"

# Bodyguard mob-wave benchmark on the live server (ClaudeTest directs): guard vs follow_owner vs no bot
[group('debug')]
guard-bench *args:
    @echo "{{BOLD}}{{BLUE}}==> guard benchmark {{args}}{{NORMAL}}"
    node --env-file-if-exists=.env scripts/guard-bench.ts {{args}}

# Bot-vs-bot PvP benchmark (PvpA vs PvpB, ClaudeTest directs): new tactics vs the old loop, or a mirror match
[group('debug')]
pvp-bench *args:
    @echo "{{BOLD}}{{BLUE}}==> pvp benchmark {{args}}{{NORMAL}}"
    node --env-file-if-exists=.env scripts/pvp-bench.ts {{args}}

# Survival benchmark: a test bot with a profile's behaviours alone for N in-game days (--compare a b)
[group('debug')]
survival-bench *args:
    @echo "{{BOLD}}{{BLUE}}==> survival benchmark {{args}}{{NORMAL}}"
    node --env-file-if-exists=.env scripts/survival-bench.ts {{args}}

# Private local test server for scenarios (rootless podman, NeoForge 1.21.1, flat world, 127.0.0.1:25570): up | down [--purge] | reset | status | rcon "<cmd>"
[group('scenarios')]
testserver cmd="status" *args:
    @node scripts/scenarios/testserver.ts {{cmd}} {{args}}

# Randomized scenarios per category on the local test server, scorecard vs baseline: just scenarios [movement|safety|needs|all] [--runs N] [--seed S] [--bot pax|<instance-dir>] [--save-baseline] [--list]
[group('scenarios')]
scenarios category="all" *args:
    @echo "{{BOLD}}{{BLUE}}==> scenarios {{category}} {{args}}{{NORMAL}}"
    node scripts/scenarios/run.ts {{category}} {{args}}

# Ice palace on the local test server: survival refusal, scouting, the owner's yes, a scaled-down creative build, read back: just palace-test [scale] [x] [z]
[group('scenarios')]
palace-test *args:
    @echo "{{BOLD}}{{BLUE}}==> ice palace test {{args}}{{NORMAL}}"
    node scripts/palace-test.ts {{args}}

# Rollercoaster on the local test server: a creative bot builds the default coaster, then rides it two laps from the station: just coaster-test [x] [z] [facing]
[group('scenarios')]
coaster-test *args:
    @echo "{{BOLD}}{{BLUE}}==> rollercoaster test {{args}}{{NORMAL}}"
    node scripts/coaster-test.ts {{args}}

# Forget learned NeoForge channels (relearned on next join)
[group('debug')]
reset-channels:
    @echo "{{YELLOW}}==> removing learned channel caches{{NORMAL}}"
    rm -f data/channels-*.json

# Benchmark intent layers on labelled phrasings (--config patterns+embeddings:threshold=0.58@vote --set heldout --errors --grid --json f)
[group('intents')]
intents-bench *args:
    @echo "{{BOLD}}{{BLUE}}==> intents benchmark{{NORMAL}}"
    node scripts/intents-bench.ts {{args}}

# Docs site dev server (http://127.0.0.1:5173)
[group('docs')]
docs: docs-gen
    @echo "{{BOLD}}{{BLUE}}==> docs dev server{{NORMAL}}"
    npx vitepress dev docs --host 127.0.0.1 --port 5173

# Regenerate the action reference from the code
[group('docs')]
docs-gen:
    @node scripts/gen-docs.ts

# Add in-text cross links between docs pages (first mention of each concept); safe to re-run
[group('docs')]
docs-links:
    @node scripts/docs-interlink.ts

# Which directories import Mineflayer / PrismarineJS or touch agent.bot (informational, see docs/concepts/scope.md)
[group('docs')]
scope-check *args:
    @node scripts/scope-check.ts {{args}}

# Build the static docs site into docs/.vitepress/dist
[group('docs')]
docs-build: docs-gen
    @echo "{{BOLD}}{{BLUE}}==> building docs{{NORMAL}}"
    npx vitepress build docs
    @echo "{{GREEN}}✔ open docs/.vitepress/dist/index.html (or: npx vitepress preview docs){{NORMAL}}"

# Log a subscription CLI into its isolated login dir (claude [token] | codex [device] | opencode) [--login DIR]
[group('llm')]
llm-login provider mode="" *args:
    @node scripts/llm-login.ts {{provider}} {{mode}} {{args}}

# Show which LLM providers are logged in (isolated logins in .auth/, or --login DIR)
[group('llm')]
llm-status *args:
    @node scripts/llm-login.ts status {{args}}

# LLM usage from a bot's journal: turns and tokens by trigger, model, hour, plus proxy (caveman) counters
[group('llm')]
llm-usage bot="Pax" *args:
    @node scripts/llm-usage.ts {{bot}} {{args}}

# A/B eval of a profile's context pack: --dry (scripted, free) or a real provider with --yes (costs quota)
[group('llm')]
llm-eval *args:
    @node --env-file-if-exists=.env scripts/llm-eval.ts {{args}}

# Size of what the LLM brain sends per turn (system, tools, message, round trips), no model call: --profile pax --json
[group('llm')]
llm-context *args:
    @node scripts/llm-context.ts {{args}}

# Print a blueprint as text (top view, layers, materials); no name lists them all
[group('blueprints')]
blueprint-preview name="" *args:
    @node scripts/blueprint-preview.ts {{name}} {{args}}

# Browse the blueprint library in 3D in a browser (read only; --host 0.0.0.0 for the LAN, --port 8787, --bot NAME adds its learned library)
[group('blueprints')]
blueprint-viewer *args:
    node src/cli.ts blueprints serve {{args}}

# Convert a .schem / .schematic / .litematic / .nbt / .bp into a blueprint (--bot <name> or --out <dir> to save, else print)
[group('blueprints')]
blueprint-import file *args:
    @echo "{{BOLD}}{{CYAN}}==> importing {{file}}{{NORMAL}}"
    node scripts/blueprint-import.ts "{{file}}" {{args}}

# Download the schematics in blueprints/sources.yaml and convert them (--only a,b --force --check --keep-raw)
[group('blueprints')]
blueprint-fetch *args:
    @echo "{{BOLD}}{{CYAN}}==> fetching blueprints from blueprints/sources.yaml{{NORMAL}}"
    node scripts/blueprint-fetch.ts {{args}}

# Validate every shipped blueprint (parses, 1.21.1 blocks, preview, size limits; blueprints/library/: license, author, source, LICENSES.md). --full adds the survival simulation, --fix rewrites computed meta and LICENSES.md
[group('blueprints')]
blueprint-check *args:
    @node scripts/blueprint-check.ts -q {{args}}

# Build the container image (podman)
[group('deploy')]
image tag="golemkit":
    podman build -t {{tag}} .

# An instance directory's gate: reload/adapter rules on its code, typecheck against this checkout, its tests (docs/guide/instances.md)
[group('check')]
check-instance dir=env("GOLEM_INSTANCE", "") *args:
    @node src/cli.ts check {{dir}} {{args}}

# Typecheck + unit tests + the adapter line + hot reload ownership + the blueprint library
[group('check')]
check: typecheck test lint-adapters lint-reload lint-steer blueprint-check

# No Minecraft imports or agent.bot outside src/adapters and src/skills (an error)
[group('check')]
lint-adapters:
    @node scripts/adapter-lint.ts | tail -1

# Reloadable code attaches listeners and timers through a Scope (docs/guide/hot-reload.md)
[group('check')]
lint-reload:
    @node scripts/reload-lint.ts | tail -1

# Movement keys only through the guarded steer helper (src/skills/steer.ts: no steps into lava)
[group('check')]
lint-steer:
    @node scripts/steer-lint.ts | tail -1

# Offline parity checks for the adapter split: tsc, tests, golden snapshots, replay, intents bench
[group('check')]
parity *args:
    @node scripts/parity.ts {{args}}

# Live smoke test (connect, follow, chop, find iron, bring planks, go home) with test accounts
[group('debug')]
smoke-test *args:
    node --env-file-if-exists=.env scripts/smoke-test.ts {{args}}

# Record a short real session for the packet replay test (test/fixtures/replay/)
[group('debug')]
replay-record *args:
    node --env-file-if-exists=.env scripts/replay-record.ts {{args}}

# Typecheck everything (tsc, no emit)
[group('check')]
typecheck:
    @echo "{{BOLD}}{{MAGENTA}}==> typecheck{{NORMAL}}"
    npx tsc -p .

# Unit tests
[group('check')]
test:
    @echo "{{BOLD}}{{MAGENTA}}==> tests{{NORMAL}}"
    npm test --silent
