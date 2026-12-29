/**
 * What the sync cloud shows (SYNC-01, D-215). A run starts a second after every change, so a mark that
 * follows each one never stands still while the user types: a run is only shown once it is slow.
 */
export const SLOW_SYNC_MS = 10_000;

/** States a short run leaves on the screen; after any other (connecting, say) it shows at once. */
const SETTLED: ReadonlySet<string> = new Set(['synced', 'offline', 'attention']);

/** The phase a run leaves on the screen, or null when nothing settled was shown before it. */
export function settledPhase<P extends string>(phase: P, before: P | null): P | null {
  if (phase === 'syncing') return before;
  return SETTLED.has(phase) ? phase : null;
}

/** The phase to show; `slow`: this run has gone on for `SLOW_SYNC_MS`. */
export function shownPhase<P extends string>(phase: P, settled: P | null, slow: boolean): P {
  return phase === 'syncing' && settled !== null && !slow ? settled : phase;
}
