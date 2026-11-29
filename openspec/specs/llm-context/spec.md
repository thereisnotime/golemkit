# llm-context Specification

## Purpose
TBD - created by archiving change llm-context. Update Purpose after archive.

## Requirements

### Requirement: Core tool set with discovery
By default the LLM brain SHALL list only its built-in tools, a core set of actions and the meta tools find_tool, describe_tool and run_tool, in a fixed order that does not change between turns. Every other catalog action SHALL stay callable through run_tool, which SHALL count toward the per-turn tool limit, run with the turn's speaker (so owner-only tools stay owner-only) and be recorded as the tool it ran. Chat commands marked noTool SHALL stay unreachable. Each turn's message SHALL suggest up to `llm.tools.hints` unlisted tools that match the request. `llm.tools.mode: all` SHALL list every tool as before.

#### Scenario: an unlisted action
- **WHEN** the owner says "pax chop some trees" and chop_tree is not in the core set
- **THEN** the message suggests chop_tree's signature and the model runs it with run_tool; the call is logged as chop_tree

#### Scenario: a non-owner and request_fix through run_tool
- **WHEN** a non-owner's turn calls run_tool with request_fix
- **THEN** it is refused and no fix run is queued

### Requirement: Bounded turn context
Each turn's message SHALL carry the newest recent events that fit `llm.window.historyTokens` and one summary line for older ones, and one observation snapshot capped at `llm.window.observationChars`. Tool results longer than the result cap SHALL keep their head and tail with a marker, and fetch_result SHALL read the rest. In-process tool loops SHALL keep only the newest snapshot result in full. A plain chat answer SHALL need one model round trip (final text). The estimated request size SHALL stay flat as a conversation grows.

#### Scenario: a long conversation
- **WHEN** the owner sends 60 messages in a row
- **THEN** the request size after the window has filled does not grow

### Requirement: Weighted budget and lean turns
The token budgets SHALL count cache-read input tokens at `llm.budget.cachedWeight` (default 0.1). From `llm.budget.degradeAt` (default 0.7) of any hourly or daily limit, turns SHALL run lean (shorter history and observation, fewer suggestions, at most `leanMaxTurns` round trips and `leanMaxToolCalls` tool calls, a note to be brief) before the brain refuses at the limit.

#### Scenario: near the hourly limit
- **WHEN** 75% of tokensPerHour is used and the owner talks to the bot
- **THEN** the turn runs lean and still answers; only at 100% does the bot take a thinking break
