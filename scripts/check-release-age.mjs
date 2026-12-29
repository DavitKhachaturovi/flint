// Supply-chain cooldown guard (D-30): every package in package-lock.json must have been published at
// least MIN_DAYS days ago, unless it is a recorded security exception below. npm's own
// `min-release-age` (.npmrc) applies when versions are resolved; this re-checks the committed lockfile,
// which `npm ci` installs as-is.
import { readFileSync } from 'node:fs';

const MIN_DAYS = 7;

/** One-off exceptions for security fixes from the project's official maintainers (D-30). */
const EXCEPTIONS = {
  // Electron 45.1.0 (27 Oct 2026) embeds Node 24.22.1, the fix for CVE-2026-111497 "Node2Shell".
  electron: '45.1.0',
  // node-forge 1.5.0 (27 Dec 2026): GHSA-9qhm-wq3j-j774 and GHSA-q5xr-2c22-5qfr; Expo's build tool only.
  'node-forge': '1.5.0',
};

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = new Map();
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  if (!path.startsWith('node_modules/') && !path.includes('/node_modules/')) continue;
  if (entry.link || !entry.version || !entry.resolved?.startsWith('https://registry.npmjs.org/'))
    continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  packages.set(`${name}@${entry.version}`, { name, version: entry.version });
}

/**
 * The registry URL of a package's metadata. A scoped name keeps its "@" and has its "/" encoded
 * ("@types/node" → "@types%2Fnode", as npm itself requests it); every other character is
 * percent-encoded too, so no name from the lockfile can change the URL's path or query.
 */
const registryUrl = (name) =>
  `https://registry.npmjs.org/${
    name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)
  }`;

const cutoff = Date.now() - MIN_DAYS * 86_400_000;
const failures = [];
const queue = [...packages.values()];
async function worker() {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const response = await fetch(registryUrl(item.name));
    if (!response.ok) {
      failures.push(`${item.name}@${item.version}: registry returned ${response.status}`);
      continue;
    }
    const published = (await response.json()).time?.[item.version];
    if (!published) failures.push(`${item.name}@${item.version}: no publish time`);
    else if (Date.parse(published) > cutoff && EXCEPTIONS[item.name] !== item.version) {
      failures.push(
        `${item.name}@${item.version}: published ${published.slice(0, 10)}, under ${MIN_DAYS} days`,
      );
    }
  }
}
await Promise.all(Array.from({ length: 12 }, worker));

if (failures.length > 0) {
  console.error(`Release-age check failed (D-30):\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `Release-age check passed: ${packages.size} packages are at least ${MIN_DAYS} days old (or recorded exceptions).`,
);
