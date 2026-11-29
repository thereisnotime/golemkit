## 1. Safety: ranged decision
- [x] 1.1 safetyPlan: bow, raised shield, ghast without a bow; cover's quickest way (coverDist, wallS, digInS, params.how); tests
- [x] 1.2 ranged_defense carries out the planner's pick; rangedResponse and the heavy-fire helpers deleted; tests moved to safety-plan

## 2. Safety: escape routes
- [x] 2.1 Routes are go_home, shelter (method) and flee; shelter breaks contact and holds a pillar; flee sprints from melee mobs
- [x] 2.2 escapeCrowd, backOff and the duplicate runners deleted

## 3. Needs: keep_fed
- [x] 3.1 requirePlan: known places, relocate step, starving rules, starveClock; tests
- [x] 3.2 requirements.ts: places in the snapshot, starving clock and settings, forage, harvest, goto, start_over in the executor
- [x] 3.3 keep_fed eats, cooks via the planner, runs the food goal; ladder, starvePlan and their tests deleted

## 4. Docs and specs
- [x] 4.1 world, behaviors, requirements, start-over, live-config, config reference, roadmap
- [x] 4.2 specs: food, requirements, stay-safe, safety
- [ ] 4.3 scenarios on the local test server (parent)
