## ADDED Requirements

### Requirement: Owners ask for fixes in chat
When an autonomy supervisor is attached and `autonomy.llmRequests` is on, the LLM brain SHALL be told in its system prompt that its code can be fixed through autonomy, SHALL see an autonomy status line on an owner's chat turn, and SHALL have a `request_fix` tool that only works when the speaker of the current turn is an owner. The request SHALL become a `manual` problem fingerprinted from its text with recent evidence. It SHALL skip the daily caps, cooldowns and the off switch, but SHALL NOT start while autonomy is paused or another run is going, nor within `autonomy.minGapMinutes` of the last run unless the owner explicitly forces it; requests that can't start wait in a small queue and start by themselves. The owner SHALL be whispered the outcome (commit, PR or failure reason) when the run ends. The `autonomy` command SHALL stay unavailable to the LLM.

#### Scenario: fix your code
- **WHEN** an owner tells the bot "fix your code, this should not happen" and no run is going and the gap has passed
- **THEN** the brain calls request_fix, a run starts on the owner's description, and the owner hears the commit or the failure when it ends

#### Scenario: a non-owner asks
- **WHEN** a player who is not an owner asks the bot to fix its code
- **THEN** request_fix refuses and no run is queued

#### Scenario: right after a run
- **WHEN** an owner asks for a fix 10 minutes after the last run ended with a 30 minute gap
- **THEN** the request is queued, the tool says it waits 20 more minutes, and it starts by itself afterwards
