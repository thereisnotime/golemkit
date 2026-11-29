# LLM context size

## Why

Pax (claude-subscription, Sonnet) logged 101k, 149k and 197k input tokens for plain chat replies and
hit its 600k/hour budget after about four messages, then told its owner it was out of thinking
budget. Measuring the request (scripts/llm-context.ts) showed why: every model round trip resent
all ~143 action schemas (~28k of ~32k estimated tokens per request, before Claude Code's own
overhead), and a turn with N tool calls is N+1 round trips. History was already small; the tool
catalog and the number of round trips were the cost. The budget also counted cache reads, which
were 90%+ of the input, at full weight.

## What changes

- Tools: a core set of built-ins and common actions is listed, with short descriptions; the rest of
  the catalog is reached through find_tool, describe_tool and run_tool, and each turn's message
  suggests matching tools. `llm.tools.mode: all` keeps the old listing.
- Plain answers go out as the final text (one round trip) instead of a reply tool call.
- History window by tokens with a summary line for older events; tool results cut to head and tail
  with a fetch handle; stale snapshots dropped from in-process tool loops.
- Budget: cache reads weighted (`cachedWeight`, default 0.1); lean turns from `degradeAt` (70%) of
  a limit before refusing at 100%.
- A request-size helper, a measuring script and tests that hold the targets.
