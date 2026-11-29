# Design

- `src/llm/toolset.ts` (pure): `selectTools` (builtins in order, then core actions in catalog order,
  then meta tools; descriptions and parameter descriptions shortened), `searchTools` (name words 3,
  description words 1, prefix match), `signature`, `fmtToolLine`. The listed set does not depend on
  the turn, so it stays byte-identical for prompt caches. Turn relevance goes into the user message
  (suggested signatures), which is volatile anyway.
- `run_tool` is unwrapped in `BotTools.call` before the limit check, so the inner tool is counted,
  dispatched with the turn scope (owner gates hold) and recorded under its own name (goal progress,
  failure tracking and evals see the real tool). Meta tools can't be run through it. `noTool`
  actions are not in the catalog, so neither find_tool nor run_tool reaches them.
- `src/llm/contextWindow.ts` (pure): `windowEvents`, `summarizeEvents`, `truncateResult`,
  `compactTranscript`. The SDK-driven providers (Claude Code, Codex) own their transcript, so for them
  the lever is the per-request base size and capped results; the in-process loops also compact.
- `Budget.weigh` uses `weighTokens`; `pressure()` is the largest share of any limit; `lean` from
  `degradeAt`. Lean turns shrink the history, observation and hints and cap round trips and tool calls.
- `src/llm/requestSize.ts`: estimates (4 chars/token, 3.3 for JSON) and per-round-trip growth,
  shared by the script and the tests. Real tokenizer counts and CLI overhead are not modelled.
- Trade-off: a model may need one find_tool round trip for an unusual action; the hints and the
  core set cover common requests, and a profile can add actions with `addCore` or go back to `all`.
