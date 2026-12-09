# llm-quota Specification

## Purpose
TBD - created by archiving change quota-account. Update Purpose after archive.

## Requirements

### Requirement: Quota pause belongs to an account
When a provider error says the quota is used up, the LLM runtime SHALL pause turns until the reset time and SHALL store the pause as `{ until, account }` in `llm.quotaUntil`, where `account` is the provider's account fingerprint: the first 12 hex characters of the sha256 of the credential in use, or of the login profile when there is no credential, or of the provider name. The credential itself SHALL NOT be stored or logged; the quota log line SHALL name the fingerprint. At startup and before every turn the runtime SHALL compare the stored account with the account in use now and SHALL lift and delete a pause from another account without a restart. A stored plain number (from before accounts were tracked) SHALL be treated as an unknown account and deleted at startup with an info log line.

#### Scenario: Owner switches to another subscription
- **WHEN** the quota was hit on account A and the bot restarts with a token of account B
- **THEN** the pause is deleted and turns run on account B

#### Scenario: Same account after a restart
- **WHEN** the quota was hit on account A and the bot restarts still on account A before the reset time
- **THEN** turns stay paused until the reset time

#### Scenario: Token changed while running
- **WHEN** the quota was hit on account A and the token in the env file changes to account B while the bot runs
- **THEN** the next turn or blocked check lifts the pause and NPC mode is told the brain is back

#### Scenario: Old stored value
- **WHEN** `llm.quotaUntil` holds a plain future timestamp at startup
- **THEN** it is deleted and turns run

### Requirement: Owner can clear a quota pause
The `llm` action SHALL be an owner-only chat command that is never offered to an LLM: `cmd=status` reports the provider, the account fingerprint and why turns can't run; `cmd=resume` lifts a provider quota pause. Brains, hooks and non-owners SHALL be refused.

#### Scenario: Owner resumes
- **WHEN** an owner sends `!llm cmd=resume` during a quota pause
- **THEN** the pause is lifted and the brain thinks again

### Requirement: The LLM can be switched off
The profile key and live toggle `llm.enabled` SHALL switch the LLM brain off when false: the runtime SHALL run no provider turn for chat, events or goal continuation, and `blockedReason()` SHALL report that it is switched off, so the intents brain answers plain-language chat itself. Setting it back to true SHALL take effect live, without a restart.

#### Scenario: Owner runs the bot without inference
- **WHEN** `llm.enabled` is false and a player whispers the bot
- **THEN** no provider call is made and the intents layers handle the line

#### Scenario: Switched back on
- **WHEN** `llm.enabled` goes from false to true while the bot runs
- **THEN** the next chat line runs an LLM turn
