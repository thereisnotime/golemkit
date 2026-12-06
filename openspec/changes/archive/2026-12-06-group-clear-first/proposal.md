# Clear the site first

## Why

Group builds went bottom-up, layer by layer. On a slope (the cathedral ordered into a hillside on
fenrir) the natural ground above the plaza level is only dug out by the later, higher units, so
the bots built the low layers in tunnels: Jax spent 22 minutes on one unit, shut in and flying in
and out of the hill, without finishing any.

## What changes

- A group build job starts with clear units: every cell of the design's footprint that the
  design wants as air, and the natural ground the design leaves unset over a column's lowest
  solid cell, cut into bands top-down and into the build's strips. A clear unit waits for the one
  above it in its strip; the bottom band of build units waits for the lowest clear unit of its
  strip. Clear units are levels below every build unit, so bots take them first. They run
  through the existing clear machinery (diffCells' clear list, construction's clear pass), so
  only natural blocks and the bots' own are dug, never board marks or player blocks.
- Board version 2, job spec `v: 2`. A bot that loads a build job of an older spec inserts the
  clear units (build units keep their index and done state; a held build unit that now waits for
  clearing is let go).
- New single-bot big builds (build jobs) dig their site out the same way before the sections; jobs
  from before (stored plan) are unchanged.
- A creative builder's breakout goes once per target and stops after three breakouts that broke
  nothing; those log at debug.
