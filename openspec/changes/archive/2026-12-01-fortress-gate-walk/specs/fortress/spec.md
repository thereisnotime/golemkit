## ADDED Requirements

### Requirement: The levers power the door
The wall blocks the gate's levers hang on SHALL be blocks that carry redstone power (the stone
family, bricks, planks), never glass, leaves, slabs, stairs, ice or other see-through or partial
blocks; the validator SHALL reject a lever on any other block.

#### Scenario: A glass wall block
- **WHEN** the block a lever hangs on could be glass
- **THEN** the validator reports that it may not carry power to the door
