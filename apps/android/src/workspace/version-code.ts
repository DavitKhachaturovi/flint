/**
 * Android's own number for a version, which has to grow with every release (D-165): 1.2.3 is 10203.
 * Used by app.config.ts, which Node reads as it is: no imports here.
 */
export function versionCode(version: string): number {
  const [, major, minor, patch] = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(version) ?? [];
  if (major === undefined) throw new Error(`not a version Android can count: ${version}`);
  return Number(major) * 10_000 + Number(minor) * 100 + Number(patch);
}
