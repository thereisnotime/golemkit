## MODIFIED Requirements

### Requirement: Instance check
`cli.ts check <dir>` SHALL load the instance's golem.yaml the way `run` does (profile schema, variant and instance code, every brain's option validation such as the armed behaviours' option schemas), apply golemkit's reload rule to the instance's src/, forbid direct game package imports and bot access outside src/skills and src/adapters, typecheck the instance against the running checkout and run its tests, failing when any step fails.

#### Scenario: a listener outside a scope
- **WHEN** instance code calls `bot.on(...)` directly
- **THEN** the check fails and names the file and line

#### Scenario: stale behaviour options
- **WHEN** golem.yaml sets an option a behaviour no longer has
- **THEN** the check's profile step fails and names the file, the behaviour and the option, instead of the bot failing at startup
