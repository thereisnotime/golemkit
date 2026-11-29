## Why
Pax sat 54 blocks under its home in a flooded shaft for ten hours. Every go_home ended "stopped 1 blocks away" (the distance was measured across, not up), the pathfinder never climbs a shaft, and climb_out gave up after 32 blocks with "still no open sky".

## What Changes
- go_home climbs up to the sky first when home is goHome.climbBelow+ blocks straight above (within goHome.climbNear), and once more after a walk that ends under home; goHome.climbMax caps it.
- climb_out defaults to 96 blocks (max 256); the air dig-out uses 96.
- The travel error says how far above or below the target it stopped.
