/**
 * For the random tests of syncs cut off anywhere: the same runs on every push. At CI's depth they
 * would else meet, once in thousands of runs, a known rare case (docs/handoff.md §3) and fail a push
 * that has nothing to do with it. `npm run fuzz` sets `FLINT_FUZZ_SEED` and tries new ones.
 */
export const SAME_RUNS: { readonly seed?: number } = process.env['FLINT_FUZZ_SEED']
  ? {}
  : { seed: 20_261_224 };
