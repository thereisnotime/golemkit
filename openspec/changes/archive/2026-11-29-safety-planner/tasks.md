## 1. Planner
- [x] 1.1 safetyPlan.ts: situation, options, loss, hard rules, creeperChoice, exitPoint, toDawnS
- [x] 1.2 test/safety-plan.test.ts: generated cases for every death of 2026-11-29 plus invariants

## 2. Apply it
- [x] 2.1 safety.ts glue (readSituation, safetyNow, registerAgent) and the `shelter` action
- [x] 2.2 stay_safe runs the pick; reflexes fight-or-flee; retreatCheck; escape route ranking; defend go-home and eat-first; fight loop lull eating; keep_fed ranged danger; creeper technique auto

## 3. Delete what it subsumes
- [x] 3.1 assessDanger, rangedDanger, needsHome, nightUnready, unpreparedForNight, standPlan.ts, incomingDamage, retreatDecision, engageDecision, ESCAPE_ROUTES, planEscape, retreatPointless, retreatReason, shouldEatInLull, eatBeforeFight, creeperTechnique
- [x] 3.2 settings and toggles that went with them; scripts and profiles updated
- [x] 3.3 Pax instance: night_shelter and rest_up removed

## 4. Knobs and docs
- [x] 4.1 settings.safety with a toggle per key (test checks every key)
- [x] 4.2 docs (world, behaviors, live-config, config reference)
- [ ] 4.3 live validation on the podman test server (separate work)
