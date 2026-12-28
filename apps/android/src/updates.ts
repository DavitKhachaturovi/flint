import { appState, saveAppState } from './app-state';
import { newestOf } from './workspace/versions';

/** MOB-12: the only thing Flint asks the internet for besides sync: GitHub's list of releases. */
const RELEASES = 'https://api.github.com/repos/DavitKhachaturovi/flint/releases?per_page=30';
const DAY = 86_400_000;

export const releasePage = (version: string): string =>
  `https://github.com/DavitKhachaturovi/flint/releases/tag/android-v${version}`;

/** The newest version, asked for at most once a day, when Settings is opened; null when unknown. */
export async function newestVersion(now: number): Promise<string | null> {
  const known = appState().newest;
  if (known && now - known.at < DAY && now >= known.at) return known.version || null;
  try {
    const answer = await fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' } });
    if (!answer.ok) return known?.version ?? null;
    const version = newestOf(await answer.json());
    saveAppState({ newest: { version: version ?? '', at: now } });
    return version;
  } catch {
    // No network: nothing to say.
    return known?.version ?? null;
  }
}
