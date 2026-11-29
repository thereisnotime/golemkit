## 1. Baseline
- [x] 1.1 run every category on main (seeds 1 and 2) and record the scorecards

## 2. Fixes inside the category planners
- [x] 2.1 NeoForge command tree: argument types from the registry, guard against an unreadable tree
- [x] 2.2 movement: goto no-progress watchdog
- [x] 2.3 movement: water in the local planner (pillar in water, placed in dominance, digs counted where they happen, standing digs, drowning as damage, breath goal), air action asks the planner
- [x] 2.4 safety: reflexes leave the planner's running pick alone; runRoom for flee
- [x] 2.5 needs: certain before search (within and across goals), reservations, keep_spawn_bed leaves searches to meet_needs

## 3. Scenarios
- [x] 3.1 gap_jump, bridge_gap, pillar_up, ladder generators; drop powder_snow; feasible flooded sealed shafts and bed_needed kits
- [x] 3.2 re-run per iteration on the same seeds, keep changes that don't lower a category
- [x] 3.3 save the new baseline
