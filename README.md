[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Banxia8023/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Banxia8023/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# diff-speed-01-run-20261126

A faster drop-in for makefun-diff 1.0.0, entered in the [make.fun bounty "Diff two texts faster, 27 November 2026"](https://make.fun/bounty/diff-speed-01-run-20261126).

`run(input)` returns exactly makefun-diff's patch of `{ old, new }`, as one JSON string — the same common prefix/suffix trim, the same Myers greedy search (furthest into the old text on each diagonal, the deletion when a deletion and an insertion reach the same point, no move past either text's end, no edge diagonal pruned, every run of equal lines followed as far as it goes), and the same patch layout.

The speed comes from the implementation, not from a different answer:

- Lines are interned to small integer ids (one Map per case; the id carries a bit for whether the line ends in `\n`, so id equality is line equality, exactly). Every comparison inside the search is one integer compare instead of a string compare.
- The middle regions are copied into fresh zero-offset `Int32Array`s.
- The search runs on flat `Int32Array` rows, one per depth, with the two edge diagonals handled outside the inner loop and no per-step allocation.
- The backtrack reads the recorded rows and recomputes the forward rule from them, reproducing the forward path exactly.

On the kit's practice set (4 cases, 21k–31k lines each) it runs about 4–5x faster than the house baseline, with byte-identical answers.

## Files

- `solve.js` — the entry: `run(input)` as above, a dependency-free ES module.
- `main.ts` — the driver the harness runs (`node /bot/main.ts`): reads `/input/cases.json`, answers each case alone with `run()`, writes `/output/answers.json`.
- `package.json` — `{"type": "module"}`.

## License

MIT. See [LICENSE](LICENSE).
