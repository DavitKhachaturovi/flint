const PHONE = /^android-v(\d+)\.(\d+)\.(\d+)$/;

/** The newest of the phone's own releases (`android-v1.2.0`), the PC's left out. */
export function newestOf(releases: unknown): string | null {
  if (!Array.isArray(releases)) return null;
  const versions = releases.flatMap((release: unknown): [number, number, number][] => {
    if (typeof release !== 'object' || release === null) return [];
    const { tag_name: tag, draft, prerelease } = release as Record<string, unknown>;
    const match = typeof tag === 'string' && !draft && !prerelease ? PHONE.exec(tag) : null;
    return match ? [[Number(match[1]), Number(match[2]), Number(match[3])]] : [];
  });
  versions.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  return versions[0]?.join('.') ?? null;
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((each) => each.split('.').map(Number));
  for (let at = 0; at < 3; at++) {
    const by = (a?.[at] ?? 0) - (b?.[at] ?? 0);
    if (by !== 0) return by > 0;
  }
  return false;
}
