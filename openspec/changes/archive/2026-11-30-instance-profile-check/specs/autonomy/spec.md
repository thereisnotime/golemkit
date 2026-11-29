## MODIFIED Requirements

### Requirement: Gated changes
A run SHALL work in a fresh git worktree of the instance repository, start the configured agent command with a brief (problem, evidence, recent commits, standing rules, no secrets) under a time limit, and commit only when the configured check passes. The gate SHALL include the instance check's profile step, also before a custom check unless `autonomy.checkProfile` is false. With `autonomy.push` it SHALL pull with rebase first and report a conflict without pushing. Commit messages SHALL carry no em dashes and no Co-Authored-By lines.

#### Scenario: a failing check
- **WHEN** the agent's change fails the check
- **THEN** nothing is committed or pushed and the worktree is kept for the owner

#### Scenario: a change that breaks the profile
- **WHEN** the agent's change leaves golem.yaml with options the bot would refuse at startup
- **THEN** the gate fails on the profile step and nothing is committed
