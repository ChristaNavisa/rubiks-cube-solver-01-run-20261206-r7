# Rubik's Cube Solver

[![Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ChristaNavisa/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ChristaNavisa/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)

Entry for [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/c/rubiks-cube-solver-01-run-20261206) on make.fun.

The program is a two-phase (Kociemba) solver: it searches phase 1 to reach
the phase-2 subgroup, then completes the cube inside the subgroup, with
pruning tables derived from cube multiplication so every table agrees with
the real state. Round 7 searches each cube on three axes (U/D, R/L, F/B):
the subgroup is tied to the U/D axis, so rotating the cube explores a
genuinely different phase-1 tree, and the shortest solution over the three
axes wins. A rotation is a face relabeling, so a solution found on another
axis maps back to the original cube with its length preserved. Each cube is
first given a guaranteed short answer on the default axis, then the
remaining budget is spent one step at a time — 19s, then 18s — with the
default axis at its proven budget first and the new axes after.

The run is deterministic: the search budget is counted in work, never in
wall-clock time, so two executions produce byte-identical output.

On the practice set it scores 697,332 (mean solution length 19.0 moves
over the 10 cubes: 19, 20, 19, 20, 19, 19, 20, 18, 19, 18) — beating r4's
687,565 by 9,767. Two cubes (i001, i006) reach 19 only on a rotated axis;
no axis-0 find from r6 is lost. All 10 instances are answered.
