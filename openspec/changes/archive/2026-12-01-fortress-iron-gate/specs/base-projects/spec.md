## ADDED Requirements

### Requirement: Upgrade stages swap a stand-in
A blueprint stage MAY name `strict` items per role: in that stage only that item counts, so a block
another stage accepted (a wooden door) is replaced, and only once the item is carried, never dug
out for nothing. A stage with `obtain` SHALL get its items through the requirements planner.

#### Scenario: No iron door yet
- **WHEN** gate_upgrade is worked on and the bot has no iron door after the requirements planner ran
- **THEN** the wooden door stays, the levers go up, and the stage stays open
