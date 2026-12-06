# Tasks

- [x] `group:` profile key, validated, into settings.group; instance check summary shows it
- [x] Pure board planner (post/join, claims, leases, renewals, releases, backoff, final check, marks, progress) with unit tests
- [x] File store with lock and atomic write, multi-process test
- [x] Units from big-build sections (bands x strips, dependencies) with unit tests
- [x] `buildCells` and `flyToBuild` factored out of `buildBig` (no change for single-bot jobs)
- [x] groupBuilds skill: group_post, group_build, group_control, the join timer; groupBuildBrain for the owner's chat order
- [x] Watcher marks shared on the board; group mates never taken for players
- [x] build_status shows the group job
- [x] Live test on the local test server (scripts/group-build-test.ts): two bots post/join and work different units
- [ ] Live test run to completion with the kill halfway (the script does it; not run to the end yet)
- [x] Docs: docs/guide/groups.md
