## ADDED Requirements

### Requirement: What is at hand before a search
Within a plan, a step that searches for something out of sight SHALL come after the gathering steps right behind it. When the first goal that can be planned starts with a search, `nextRequirement` SHALL take a later goal (at most 3 looked at) whose first step is not a search and whose plan doesn't spend what the first goal's plan uses. keep_spawn_bed SHALL leave a bed whose next step is a search to meet_needs when that is armed.

#### Scenario: Sheep out of sight, trees in sight
- **WHEN** the bot holds 7 planks, no sheep are in sight and a tree is
- **THEN** the next requirement is the pickaxe from the tree, keeping the planks for the bed, not a search for sheep

### Requirement: Reservations for the goals that come first
A goal planned on its own (keep_spawn_bed, upgrade_tools, a trip) SHALL keep back from what is held what the goals before it in `requirements.goals` will use (all survival goals for a goal not in that list), except goals one item meets for both.

#### Scenario: Planks for the bed
- **WHEN** the bot holds 9 planks, sheep are in sight, no trees, and upgrade_tools plans a wooden pickaxe
- **THEN** the pickaxe can't be planned, because 7 planks are kept for the bed
