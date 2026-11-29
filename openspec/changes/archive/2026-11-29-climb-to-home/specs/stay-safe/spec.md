## ADDED Requirements

### Requirement: Climb to a home above
go_home SHALL climb up (dig and pillar to open sky) before walking when home is at least `goHome.climbBelow` blocks straight above within `goHome.climbNear` blocks across, and again after a walk that ends there, up to `goHome.climbMax` blocks.

#### Scenario: shaft under home
- **WHEN** the bot stands 54 blocks under its home in a shaft
- **THEN** go_home climbs to the sky and then walks home instead of failing "1 block away"
