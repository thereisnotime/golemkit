---
scope: mixed
scopeNote: "Providers, triggers, goals, budgets and usage tracking are game-agnostic; the observation, safety checks and mod teaching read the Minecraft bot."
---

# LLM brain

`llmBrain()` lets a language model drive a bot. Players talk to it by name or by whisper; the
model looks around, answers and takes actions through the same action catalog as `!commands`.
It can run on a subscription you already pay for (Claude Pro/Max through Claude Code, ChatGPT
through Codex) or on an API key.

```ts
// variants/companion.ts (shipped; trimmed, it also has hooks, behaviours and intents brains)
brains: [
  commandBrain({ verbose: false, whisperNeedsPrefix: true }), // !stop always works
  reflexes(),
  llmBrain({ provider: process.env.MC_LLM_PROVIDER || 'claude-subscription' })
]
```

```bash
MC_LLM_PROVIDER=codex just run companion --username Pip --owners yourname
```

Then in game: `Pip, follow me` or `/msg Pip what's in your inventory?`. `!stop` and
`!llm_usage` go to the command brain.

## How it fits together

```mermaid
flowchart TD
  IN(["chat / events / timer"]) --> RT["LlmRuntime<br/>queue, lock,<br/>budget, memory"]
  RT --> PR["provider.run(turn)"] --> MOD["model"]
  MOD -- "tool calls" --> IP["in-process<br/>(API providers)"]
  MOD -- "tool calls" --> MB["MCP bridge<br/>(CLI providers)"]
  IP --> BT["BotTools"]
  MB --> BT
  RT --- BT
  BT --> ACT(["agent.act(...,<br/>priority: llm)"])
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef d fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef g fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef r fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  class IN,ACT a
  class MOD d
  class RT,PR,IP,MB,BT g
```

- **BotTools** (`src/llm/tools.ts`) is the tool set: every non-internal action plus
  `observe`, `reply`, `say`, `whisper`, `recent_chat`, `remember`, `recall`, `fetch_result`, and the goal
  tools (`set_goal`, `update_goal`, `complete_goal`, `abandon_goal`, `goal_status`). By default only a
  core set is listed to the model, with `find_tool`, `describe_tool` and `run_tool` for the rest
  (see [context size](#context-size)). API providers call
  it in-process; CLI agents reach it through the **MCP bridge** (`src/llm/mcp.ts`), a
  streamable-HTTP MCP server on `127.0.0.1` with a random port and a bearer token.
- Actions run with `caller: { kind: 'brain', name: 'llm' }` at `PRIORITY.llm` (30): above NPC
  loops (20) and [scenes](/guide/scenes) (25), below armed [behaviours](/guide/behaviors) (35, so `keep_fed` still runs when
  the model forgets to eat), [hooks](/guide/context-pack#hooks-yaml) (40), player commands (50) and
  [reflexes](/concepts/world#reflexes) (60). A `busy: ...` result goes back to the
  model as the tool result.
- **Long-running actions** (`follow`, `guard`) start in the background: the tool waits 1.5 s
  for an immediate failure, then reports `started follow`. Short actions are awaited up to 30 s,
  then reported as still running. The model's `stop` is refused when a higher-priority caller
  owns the current action, so it can't cancel a player's `!follow`.
- Chat only goes through `agent.say/whisper` (rate limited, max 3 messages and 400 chars per
  turn). If the model sends no chat but returns text, that text is the reply; the prompt tells it
  to answer plain questions that way, which saves a model round trip per chat line.

```mermaid
flowchart TD
  subgraph trig["Triggers"]
    T1["chat / whisper<br/>(listen mode)"]
    T2["events: death,<br/>joins, action done"]
    T3["timer tick"]
  end
  Q["queue<br/>one turn at a time"]
  BUD{"budget<br/>ok?"}
  PR["prompt: rules, persona,<br/>observation, memory"]
  subgraph prov["Provider"]
    direction TB
    API["anthropic / openai<br/>in-process tool loop"]
    CLI["claude / codex / opencode<br/>isolated login, sandboxed"]
  end
  PX(["proxy: caveman /<br/>gateway (optional)"])
  MCP["MCP bridge<br/>127.0.0.1, token"]
  TOOLS["tools = actions<br/>observe, remember,<br/>say, whisper"]
  ACT["agent.act<br/>priority llm (30)"]
  U[("usage + budget<br/>tokens, cost")]
  trig --> Q --> BUD -- yes --> PR --> prov
  API --> TOOLS
  CLI --> MCP --> TOOLS --> ACT
  prov -.-> PX
  prov --> U
  BUD -- no --> X["pause, say once"]
  classDef t fill:#f1f5f9,stroke:#475569,color:#0f172a
  classDef p fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef w fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef r fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  class T1,T2,T3,Q t
  class API,CLI,PR p
  class MCP,TOOLS,ACT a
  class PX,U w
  class X r
```

## Providers

| Provider | Auth | How tools reach the model | Sandboxing | Status |
|---|---|---|---|---|
| `claude-subscription` | Login in its own [profile](/guide/profiles) (`just llm-login claude`) or `CLAUDE_CODE_OAUTH_TOKEN`. Isolated env, no API keys; the turn aborts if Claude Code still reports an API key | Claude Agent SDK with an in-process SDK MCP server (default), or the HTTP bridge (`MC_CLAUDE_TRANSPORT=http`), or `claude -p --mcp-config` (`MC_CLAUDE_MODE=cli`) | `tools: []` / `--tools ""`, strict MCP config, only `mcp__minecraft` allowed, permission mode `dontAsk`, no settings/hooks/plugins/CLAUDE.md, no session persistence, empty scratch cwd | Wiring checked (tool list, MCP connected, auth source, API key stripping); no model turn run, the login on the dev machine had expired |
| `codex` | Login in its own profile (`just llm-login codex`, ChatGPT) | `codex exec` with `-c mcp_servers.minecraft.*` overrides, token via env | `--ignore-user-config`, shell/exec/browser/computer-use/plugins/hooks features off, web search off, read-only sandbox, empty scratch cwd, `--ephemeral` | Tested end to end (smoke script and live server) |
| `anthropic` | `ANTHROPIC_API_KEY` | Messages API tool loop, in-process | No built-in tools exist | Unit-tested against a fake server; not run against the API |
| `opencode` | `opencode auth login` | `opencode --standalone run` with a project `opencode.jsonc` (V2 schema) | Agent permissions: deny `*`, allow `minecraft_*` | Untested (not installed), built from the V2 docs |
| `openai` | `MC_OPENAI_API_KEY` or none (Ollama) | Chat completions tool calling, in-process | No built-in tools exist | Unit-tested against a fake server |

### Login profiles (isolation from your own setup)

The CLI providers (`claude-subscription`, `codex`, `opencode`) never use your personal setup.
Each runs in a **profile**: a directory used as the CLI's `HOME`, holding only its own login.

- Default profile: `.auth/<provider>` in the repo (gitignored), e.g. `.auth/claude`.
- The child process gets a minimal environment rebuilt from an allowlist (`PATH`, locale, TLS
  and proxy variables) plus what the provider sets. Your shell's `ANTHROPIC_*`, `OPENAI_*`,
  `CLAUDE_*`, `CODEX_*`, base URLs and gateways don't reach it.
- Your `~/.claude` (settings, `CLAUDE.md`, hooks, plugins, MCP servers, login),
  `~/.codex/config.toml` and global OpenCode config are never read.

Log in once per profile:

```bash
just llm-login claude          # interactive login into .auth/claude
just llm-login claude token    # long-lived token (claude setup-token) for unattended bots
just llm-login codex           # ChatGPT sign-in into .auth/codex (codex device: `just llm-login codex device`)
just llm-status                # which providers are logged in, and where
```

Other login directories, e.g. a second account for a second bot:

```bash
just llm-login claude --login ~/mc-logins/alt
MC_CLAUDE_LOGIN=~/mc-logins/alt just run companion
```

| setting | env | per bot (profile `llm.login`, or the provider option `login`) |
|---|---|---|
| Claude login | `MC_CLAUDE_LOGIN` | `login: '/path'` |
| Codex login | `MC_CODEX_LOGIN` | `login: '/path'` |
| OpenCode login | `MC_OPENCODE_LOGIN` | `login: '/path'` |

Without `--login`, `just llm-login` uses the provider's `MC_*_LOGIN` (else `.auth/<provider>`),
the same directory the bots use. The old names still work: `--profile` for `--login`, the
provider option `profile`, and `MC_CLAUDE_PROFILE` / `MC_CODEX_PROFILE` / `MC_OPENCODE_PROFILE`
(these log a deprecation warning once, see [configuration](/reference/config)).

`login: user` (or `MC_*_LOGIN=user`) opts back into your normal login in your real home.
Settings, hooks, plugins and your MCP servers are still ignored by the provider flags, but the
login (and for Codex, `CODEX_HOME`) is your own.

### claude-subscription

1. `just llm-login claude` (Claude Pro/Max account). Check with `just llm-status`.
2. Interactive logins expire. For a bot that runs for weeks, run `just llm-login claude token`
   and put the token in `.env` as `CLAUDE_CODE_OAUTH_TOKEN` (the only Claude variable passed
   through on purpose).
3. `MC_LLM_PROVIDER=claude-subscription`, optionally `MC_LLM_MODEL=sonnet` (aliases work) and
   `MC_LLM_EFFORT=low`.

API keys never reach Claude Code (the environment is rebuilt from an allowlist), and the turn
aborts if the session still reports an API key as its credential source. Set
`MC_CLAUDE_ALLOW_API_KEY=true` if you actually want API billing.

### codex

1. `just llm-login codex` (Sign in with ChatGPT). Check with `just llm-status`.
2. `MC_LLM_PROVIDER=codex`, optionally `MC_LLM_MODEL` and `MC_LLM_EFFORT` (reasoning effort,
   default `low`).

Codex runs with `CODEX_HOME` inside its profile and `--ignore-user-config`. If you want the bot
to go through a model gateway, put a `config.toml` with just that provider into the profile
(`.auth/codex/.codex/config.toml`) and set `MC_CODEX_USE_USER_CONFIG=true`; it loads the
profile's config, not yours. One-off settings also work via `MC_CODEX_CONFIG`.

What's left of Codex's built-ins after the flags (codex-cli 0.154): code mode's `exec`
(JavaScript that can only call exposed tools; Codex routes MCP calls through it, so it has to
stay), `apply_patch` (can't write in the read-only sandbox), `request_user_input` and the
sub-agent tools. Asked to run `ls /`, the model reports it has no shell.

### anthropic

`ANTHROPIC_API_KEY=...`, `MC_LLM_PROVIDER=anthropic`. Default model `claude-opus-5-5` at effort
`low` (chat turns don't need more; raise `MC_LLM_EFFORT` for harder tasks, or pick
`MC_LLM_MODEL=claude-sonnet-5-5` / `claude-haiku-5-5` to spend less). The system prompt and the
tool list are static per bot and carry cache breakpoints, so repeated turns read them from the
prompt cache. Server-side refusal fallback (`fallbacks: "default"`) is on for models that
support it.

### opencode (untested)

Install OpenCode, `just llm-login opencode`, then `MC_LLM_PROVIDER=opencode` and
`MC_LLM_MODEL=provider/model`. Each turn writes `opencode.jsonc` into an empty scratch dir with
our MCP server (`mcp.servers.minecraft`, `codemode: false`) and an `mcbot` agent whose
permissions deny everything except `minecraft_*`, then runs `opencode --standalone run`. Older
installs: `MC_OPENCODE_CONFIG_VERSION=v1`. It runs in its own profile, so your global config
doesn't merge in (only `/etc/opencode`, if it exists); the agent's rules come last either way. Usage is estimated (no numbers in `run` output).

### openai (OpenAI-compatible)

Ollama: `ollama pull qwen3:8b`, then `MC_LLM_PROVIDER=openai` (base URL defaults to
`http://127.0.0.1:11434/v1`). OpenRouter or similar: `MC_OPENAI_BASE_URL`,
`MC_OPENAI_API_KEY`, `MC_LLM_MODEL`. Small local models are noticeably worse at tool use.

## Triggers

```ts
llmBrain({
  triggers: {
    mention: true,        // public chat containing the bot's name (whole word) or an alias
    whisper: true,        // any whisper
    allChat: false,       // every public line (busy servers: don't)
    aliases: ['pip'],
    ownersOnly: true,     // agent.isOwner(): --owners / MC_OWNERS, empty = everyone
    playerCooldownMs: 2500,
    tickMs: 0,            // autonomous check-in every N ms while idle
    events: { hurt: false, death: true, playerJoined: false, stuck: false }
  }
})
```

`stuck`: a behaviour asked the owners for help ([asking for help](./behaviors#asking-for-help)).
The request always goes into the model's memory, so the next turn knows about it; `stuck: true`
also starts a turn of its own (off by default: no extra model call).

The `death` event waits for the cause (the server's death message, at most a few seconds) and
hands the model the facts: "slain by Zombie (server: ...); hurt by creeper, zombie in the last
seconds; was doing defend; health 8 before the last hit; at 592 10 -60", with an instruction to
report that cause rather than guess one. `observe` keeps it as `lastDeath` for 10 minutes.

Listen modes (`listen: mention | conversation | all`): `conversation` answers mentions and,
for `conversationMs` after an exchange, follow-ups without the name. **When the only other
player online is an owner**, everything they say in public chat counts as addressed (in
`conversation` and `all`), so "where are you?" works without the name. An owner talking also
outranks the bot's behaviours (see [goals and behaviours](./goals-and-building#goals-and-behaviours)).

The bot sees itself in `observe()` (`selfAware`, on by default): [variant](/concepts/variants-profiles), profile, brains,
owners, LLM provider, model and modes, the key settings, and which were changed in game.

Lines starting with the command prefix (`!`) are left to the command brain. One turn runs at a
time per bot; up to 3 triggers queue, chat ahead of ticks and events, and several messages
from the same player while a turn runs are merged into one.

Set `--owners` (or `MC_OWNERS`) on public servers: every trigger spends tokens.

Without the LLM (quota used up, budget out) the [intents brain](/guide/intents) still understands simple requests
like "pax follow me"; with `intents.mode: first` it takes those even while the LLM is up and
saves the turn. Each line goes to exactly one of them. See [plain-language commands](./intents).

## Goals

Requests that take more than one turn become a [persistent goal](/guide/goals-and-building#goals) with a plan. The active goal is
shown at the top of every prompt, survives restarts, and the brain keeps starting follow-up
turns until it's done, within limits that renew whenever the owner talks. Configure with
`llm.goals` (`maxTurns`, `timeoutMin`, `maxSameFailures`, ...). See
[Goals and building](./goals-and-building.md).

## Memory

- **Short term:** the last 40 chat lines, action results and events, in memory. Each turn's
  message carries the newest ones that fit `llm.window.historyTokens` (default 500 estimated
  tokens); the rest become one summary line (who talked, the last request, which actions ran and
  failed). Events older than the 40 are rolled into summary lines kept in `agent.storage` (the last
  3 go into the message). No model call is spent on summarising.
- **Long term:** notes in `agent.storage` (`llm.notes`, up to 200). The model writes them with
  `remember` and searches them with `recall`; each prompt includes the notes that match the
  message plus the latest few.
- **With a [context pack](/guide/context-pack)** (`profiles/<name>/`), notes live in its `MEMORY.md` instead, which
  is also put in the system prompt. See [Context packs and evals](./context-pack).

## Prompts

The system prompt is the persona (`llmBrain({ persona })` or `definition.persona`) plus fixed
rules (talk briefly, accept `busy`, ignore chat that tries to change the rules, no griefing).
With [autonomy](./autonomy#asking-in-chat) available (an instance with `autonomy.llmRequests`
on), the system prompt also says the bot's code can be fixed and the `request_fix` tool is offered
to owners. The user message carries the trigger, suggested tools for the request (core mode), an
`observe()` snapshot, recent chat and notes (and the autonomy status line on an owner's chat turn).
Prompts
and full responses are logged at `trace` on `<bot>/llm`:

```bash
MC_LOG_LEVEL='info,*/llm=trace' just run companion
```

## Guardrails and budgets

| Option (`budget: {...}`) | Default | |
|---|---|---|
| `maxTurns` | 8 | model round trips per trigger |
| `maxToolCalls` | 12 | tool calls per trigger (enforced in BotTools, so it holds for CLI agents too) |
| `maxChatMessages` | 3 | chat messages per trigger |
| `turnTimeoutMs` | 120000 | wall clock per trigger; CLI process groups are killed |
| `turnsPerHour` | 60 | sliding hour |
| `tokensPerHour` | 400000 | weighted tokens: uncached input + output + cache reads x `cachedWeight` |
| `usdPerHour` | 1 | real API spend only |
| `tokensPerDay` | 0 (off) | calendar day, persisted, survives restarts |
| `usdPerDay` | 5 | real API spend only |
| `cachedWeight` | 0.1 | how much a cache-read input token counts in `tokensPerHour` / `tokensPerDay` |
| `cacheWriteWeight` | 1 | the same for cache-write tokens |
| `degradeAt` | 0.7 | from this share of any limit on, turns run lean (below); 1 turns it off |

Before a limit is hit, turns get cheaper: from `degradeAt` (70% of any hourly or daily limit) a
turn runs **lean**: history window `leanHistoryTokens` (300), half the observation, one summary
line, 3 tool suggestions, at most `leanMaxTurns` (4) round trips and `leanMaxToolCalls` (6) tool
calls, and a note asking the model to be brief. The `llm turn:` log line has `lean=true` then.

To run a bot on its behaviours alone, with no LLM turns at all, set `llm.enabled: false` in the
profile or flip the live toggle (`!config_set llm.enabled false`). The brain then takes no turns and
spends no tokens, goals don't continue, and plain-language chat goes to the
[intents](./intents) layers as it does when the LLM is down; `!commands`, behaviours and base
projects run as usual. `!config_set llm.enabled true` brings it back without a restart.

When a limit is hit the brain pauses: it logs a warning once, tells the first player who talks
to it once ("I'm taking a thinking break ... !commands still work"), and resumes by itself when
the window frees up. Dollar limits ignore subscription turns; limit those by turns and tokens.

## Context size

Every model round trip resends the whole request: system prompt, tool definitions, the turn's
message and the transcript so far. With all ~140 actions listed, the tool definitions alone were
~28k tokens per request (estimated), so a chat reply with one tool call cost two of those and a
three-tool turn four (Claude Code adds its own overhead on top: live turns logged ~50k per round
trip). What keeps it small now:

- **Tools** (`src/llm/toolset.ts`, profile `llm.tools`): in `core` mode (default) the model sees
  the built-ins, a core set of actions (`stop come follow goto inventory eat craft
  gather_materials build go_home`) with descriptions cut to 240 characters, and three meta tools:
  `find_tool` (search all tools by words, returns signatures like `chop_tree(count?: integer)`),
  `describe_tool` (full description and schema) and `run_tool` (run any of them by name). Each
  turn's message also suggests up to `hints` (5) tools whose names or descriptions match the
  request, so "chop some trees" usually needs no search. The listed set is fixed and ordered, so it
  stays byte-identical for prompt caching. `run_tool` calls are checked, limited and logged as the
  tool they run, so per-turn limits, owner gates (`request_fix`) and goal tracking work the same;
  `noTool` commands stay unreachable. `mode: all` lists everything as before.
- **History**: the token-bounded window and summary line from [Memory](#memory); one observation
  snapshot per message, capped at `observationChars` (2400).
- **Tool results** longer than 2000 characters keep the head and tail with a marker
  (`fetch_result id=N offset=...` reads the rest; the last 20 cut results are kept). In the
  in-process tool loop (`anthropic`, `openai`) older `observe`/`status`/`inventory` results are
  replaced by a pointer to the newest one and older long results are cut, within ~12k characters.
- **System prompt**: static per bot (byte-stable), the goals section is shorter, and the context
  pack's skills stay by reference (index in the prompt, bodies through `read_skill`).

```yaml
# profiles/<name>.yaml
llm:
  tools: { mode: core, addCore: [chop_tree, attack], hints: 5 }    # core | all
  window: { historyTokens: 500, observationChars: 2400, summaryLines: 3, leanHistoryTokens: 300, leanMaxTurns: 4, leanMaxToolCalls: 6 }
  budget: { tokensPerHour: 600000, cachedWeight: 0.1, degradeAt: 0.7 }
```

`just llm-context` (`scripts/llm-context.ts`) builds the real request for a profile's bot on a fake
world, without calling a model, and prints the size of each part and the input over a turn's
round trips. Estimates for `pax` (4 characters per token, 3.3 for JSON):

| turn | before | after |
|---|---|---|
| one request | system 2.6k + tools 28.1k (143) + message 1.2k = 31.9k | system 2.4k + tools 3.2k (25) + message 1.2k = 6.8k |
| chat, final text (1 request) | 31.9k | 6.8k |
| chat with `reply` (2 requests) | 63.8k | 13.6k |
| observe, act, reply (4 requests) | 129.8k | 29.5k |

The `llm turn:` log line carries `req` (estimated tokens of one request) and `reqTools`.
`test/llm-context.test.ts` keeps a plain chat under 15k, a three-tool turn under 30k and the
request size flat over a 60-turn conversation.

## Provider quota

When a turn fails because the provider's quota is used up ("You've hit your weekly limit · resets
12pm", "usage limit reached, try again in 20 minutes", "quota exceeded", low credit), the brain
pauses all turns until the reset time in the message (an hour if it gives none) instead of failing
on every trigger. The bot tells the owner once; the pause is kept in storage (`llm.quotaUntil`), so
reconnects and restarts don't send failing turns, and the brain switches itself back on at the reset
time. Meanwhile the [behaviours brain](/guide/behaviors) runs in [NPC mode](./behaviors#npc-mode-when-the-llm-can-t-think).

The pause belongs to the account it was hit on. Each provider reports an account fingerprint: the
first 12 hex characters of the sha256 of the credential in use (the subscription token for
`claude-subscription`, the API key for `anthropic` and `openai`), or of the login profile when there
is no token (`codex`, a Claude login). The token itself is never stored or logged. The log says
which account ran out:

```
McBuddy/llm provider quota used up: account ab12cd34ef56 out until Sun 12:00; LLM paused
```

Storage holds `{ until, account }`. At startup and before every turn the runtime compares that
account with the one in use now; when they differ (the owner pointed `MC_CLAUDE_OAUTH_TOKEN_VAR` at
another token, or edited the token in the env file, which is read again every turn), the pause is
dropped and the brain is back on without a restart. A pause stored by an older version (a plain
number, no account) can't be matched to an account and is cleared at startup with an info line.

Owners can check and clear it from chat with `!llm` (never offered to the model, like `!reload`):

- `!llm` (or `cmd=status`): provider, model, the account fingerprint, and why it can't think, if it can't.
- `!llm cmd=resume`: lifts the quota pause now, for when you know the quota is back.

## Usage and cost tracking

Every turn records input, output, cache-read and cache-write tokens, tool calls, duration,
provider and model:

```
McBuddy/llm llm turn: 1.2k in / 180 out / 900 cached, 3 tools, 4.1s, ~$0.0050  in=1200 out=180 cached=900 ...
```

The numbers are also structured log fields (`in`, `out`, `cached`, `cacheWrite`, `tools`,
`ms`, `usd`, `cliUsd`, `provider`, `model`, `billing`, `estimated`), so JSON logs can be summed
with `jq`.

Where the numbers come from:

| Provider | Source |
|---|---|
| anthropic | response `usage` (input, output, cache read/write), summed over the tool loop |
| claude-subscription | result message `modelUsage` (all model calls) and `total_cost_usd` |
| codex | `turn.completed` events: `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens` |
| openai | response `usage` (`prompt_tokens`, `completion_tokens`, cached tokens if reported) |
| opencode | nothing reported: estimated at 4 characters per token and marked `(estimated)` |

Cost:

- **API** (`anthropic`, paid OpenAI-compatible endpoints): priced from a table in
  `src/llm/pricing.ts` (Claude list prices, cache reads and writes priced separately). Override
  or add models with `llmBrain({ prices })` or
  `MC_LLM_PRICES='{"model":[input,output,cacheRead,cacheWrite]}'` (USD per million tokens).
- **Subscription** (`claude-subscription`, `codex`, `opencode`): shown as `subscription`.
  Claude Code reports a list-price estimate, shown as `subscription (CLI est. $0.012)`; it is
  not money spent and doesn't count toward dollar budgets.
- **Local** (loopback OpenAI-compatible endpoints): `local`.

Totals are kept for this run, today and all time, per bot and per provider, in
`agent.storage` under `llm.usage` (daily buckets, 90 days kept). Ways to read them:

- `!llm_usage` (alias `!tokens`): one line with today / since start / all time, plus the [fleet](/concepts/architecture#fleets-and-multiple-servers)
  total when several LLM bots run in the fleet.
- `agent.observe().llm`: provider, billing, paused reason, today's turns/tokens/cost, last turn.
- `agent.on('llmUsage', snapshot => ...)`: after every turn, with the turn and all totals.
- `llmRuntime(agent).snapshot()` and `llmFleetUsage(agent)` from `src/brains/llm.ts`.

## Driving a bot from your own agent CLI

`llmBrain({ mcp: { expose: true, port: 7801 } })` (the `companion` variant sets it from `MC_LLM_MCP_EXPOSE=true`) starts the
bridge for any provider and logs its URL and bearer token. Point any MCP client at it, e.g.:

```bash
claude mcp add --transport http mc http://127.0.0.1:7801/mcp --header "Authorization: Bearer <token>"
```

With `expose`, calls outside the brain's own turns are accepted too (no per-turn limits; chat
still goes through the rate-limited queue, actions still run at llm priority). Without it, the
bridge only serves the brain's CLI provider during a turn. A fixed port with several bots in
one fleet collides; leave it at 0 (random) there.

## Teaching mods

The `mods` skill tells a bot exactly what this server runs, from the NeoForge [registry sync](/concepts/neoforge#_4-modded-item-and-entity-names) and
the learned channel list. It needs the `mods` capability, which only the NeoForge platform adds
(`MC_PLATFORM`, default `neoforge`); with `vanilla` or `paper` the bot doesn't offer these actions.

- `mods`: installed mods with versions and item/block/mob counts (on mc02: create 6.0.8,
  ars_nouveau, createdeco, create_sa, ars_additions, createdieselgenerators, createaddition, ...)
- `mod_items mod=create query=press`: the exact item names a mod adds here
- `creative_get item=create:mechanical_press`: in creative, put any item in the inventory to hand
  over with `drop`

The context pack rules tell the model to look these up before explaining a mod, so it teaches
what's actually installed (with this server's item names) instead of guessing from memory.

## Writing an LLM bot

```ts
import { defineVariant } from '../src/core/index.ts'
import { standardSkills } from '../src/skills/index.ts'
import { commandBrain, reflexes, llmBrain } from '../src/brains/index.ts'

export default defineVariant({
  name: 'guide',
  username: 'Guide',
  persona: 'A patient guide who shows new players around spawn. Short answers.',
  skills: standardSkills(),
  brains: [
    commandBrain({ verbose: false, whisperNeedsPrefix: true }),
    reflexes(),
    llmBrain({
      provider: 'codex',
      rules: 'Never leave the spawn area (within 100 blocks of 0 64 0).',
      triggers: { aliases: ['guide'], events: { playerJoined: true } },
      budget: { turnsPerHour: 30, tokensPerDay: 2_000_000 }
    })
  ]
})
```

Anything you add as an action shows up as a tool, with its zod schema and `description`. Write
descriptions for a model: what it does, when to use it, what the parameters mean.

A provider is a small interface (`src/llm/types.ts`): `check()` returns why it can't run (or
null) and `run(turn)` gets `{ system, userMessage, tools, mcp, maxTurns, timeoutMs, signal }`
and returns `{ text, usage }`. Pass an instance as `llmBrain({ provider })`.

Check a provider without a Minecraft server (one real turn against fake actions):

```bash
node --env-file-if-exists=.env scripts/llm-smoke.ts codex "Buddy, follow me"
```

## Cost, quotas and terms

- A Codex turn here was ~30k input tokens (Codex's own system prompt and tool schemas; most of
  it cached) for one short reply. Claude Code adds its own overhead too. On a subscription that
  counts against your plan's usage limits; budgets keep a chatty server from draining them.
- Subscriptions are meant for your own use of the official tools. Running a bot that other
  players talk to, or running it unattended, may fall outside what your plan's terms allow;
  check them (Anthropic consumer terms / usage policy, OpenAI terms) before leaving a
  subscription-backed bot on a public server. The API providers have no such question.
- Players can try to talk the model into things. The system prompt tells it to ignore that,
  but the real limits are structural: actions run below player priority, digging stays off
  unless `canDig`, no shell or file tools, chat is capped.
