# Quota pause per account

## Why
Production: the bot hit the weekly limit on one Claude subscription and stored `llm.quotaUntil`.
The owner switched the bot to another subscription (another token through
`MC_CLAUDE_OAUTH_TOKEN_VAR`), but after restarts every turn was still refused with "provider quota
used up until Sun 12:00", because the pause was not tied to the account it was hit on.

## What changes
- `src/llm/account.ts`: `fingerprint` (first 12 hex of sha256), `accountFingerprint` (credential,
  else login profile, else provider name), `readQuotaPause` (old plain numbers have no account) and
  `quotaState` (none, active, expired, other, unknown). Pure, unit-tested.
- `LlmProvider.accountId?()`: claude-subscription (token from the env file or variable, else the
  profile), codex (profile), anthropic and openai (API key). Never the credential.
- Runtime stores `{ until, account }`; at startup a pause from another or an unknown account is
  deleted with an info line; before every turn and in `blockedReason()` an account change lifts the
  pause without a restart. The quota log line names the account fingerprint.
- `!llm` owner command (noTool): `cmd=status` (provider, account, blocked reason), `cmd=resume`
  (lift the quota pause).
- Docs: llm-brain (Provider quota), behaviours (NPC mode).
