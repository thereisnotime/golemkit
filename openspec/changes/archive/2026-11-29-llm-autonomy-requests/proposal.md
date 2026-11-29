## Why
An owner told Pax in chat "fix your code this should not happen" and its LLM brain answered "I can't change my own code. I can only report what failed". That was false: Pax runs as an instance with autonomy mode, which can start a coding run that commits to the instance repo and opens golemkit PRs. The brain was never told, and it had no way to ask for a run (`autonomy` is a noTool owner command, on purpose).

## What Changes
- The LLM brain knows about autonomy when an autonomy supervisor is attached and `autonomy.llmRequests` is on (new toggle, default on): a static system prompt section (what it is, that owners can ask for fixes, never claim the code can't change) and, on an owner's chat turn, a status line (automatic runs on/off, paused, runs and minutes in the last 24 h against the caps, running, queued, last run).
- A narrow LLM tool `request_fix` (`src/llm/autonomy.ts`), offered only while autonomy is available and usable only when the turn's speaker is an owner (`agent.isOwner`): it queues an autonomy run on the owner's described problem as a `manual` problem (fingerprinted from the note) with recent brain memory plus the last hour of journal deaths, failures and status changes as evidence (`recentEvidence`).
- `planRequest` (pure): owner requests go past the daily caps, cooldowns, attempt cap and `autonomy.enabled` like `!autonomy cmd=run`, but not past a pause, a running run, or `minGapMinutes` unless forced. The supervisor keeps up to 3 waiting requests and starts them by itself; duplicates don't start a second run.
- The tool answers started / queued (and what it waits for) / paused; the owner is whispered when the run ends (`runNotice`: commit, PR, or the failure reason). `!autonomy run` uses the same notice.
- BotTools builtins can be conditionally available (`define(..., { available })`).
- The `autonomy` command stays noTool; agentCommand, check and rules stay profile-only.
