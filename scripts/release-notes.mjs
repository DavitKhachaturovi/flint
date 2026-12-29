// The release text for a version tag (D-136): checks that the tag (v1.2.3) is the app's version and
// prints that version's section of docs/whats-new.md (what the app's What's new card shows), with
// a short note about the unsigned installer. Flint for Android (D-165) has a version and a file of its
// own. Usage: node scripts/release-notes.mjs v1.2.3 (or android-v1.2.3)
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const tag = process.argv[2] ?? '';
const fail = (message) => {
  console.error(`release-notes: ${message}`);
  process.exit(1);
};

const android = tag.startsWith('android-');
const app = android ? 'apps/android' : 'apps/desktop';
const file = android ? 'docs/android-whats-new.md' : 'docs/whats-new.md';
const version = JSON.parse(readFileSync(new URL(`${app}/package.json`, root), 'utf8')).version;
const expected = `${android ? 'android-' : ''}v${version}`;
if (tag !== expected) fail(`the tag "${tag}" is not ${expected}, the app's version`);

const lines = readFileSync(new URL(file, root), 'utf8').replace(/\r\n/g, '\n').split('\n');
// The heading is "## <version> (<date>)". Matched as plain text rather than a regular expression
// built from the version, so no character in a version (a prerelease's "-", "+" or ".") needs escaping.
const start = lines.findIndex((line) => line.startsWith(`## ${version} (`) && line.endsWith(')'));
if (start < 0) fail(`${file} has no "## ${version} (…)" section`);
const body = lines.slice(start + 1);
const next = body.findIndex((line) => line.startsWith('## '));
const section = (next < 0 ? body : body.slice(0, next)).join('\n').trim();
if (!section) fail(`the ${version} section of ${file} is empty`);

const installing = android
  ? `**Installing:** open this page on your phone, download \`Flint-Android-${version}.apk\` below and open it. ` +
    'Android asks once whether your browser may install apps; on a Samsung, Auto Blocker (Security and privacy) may have to be off meanwhile. ' +
    'Android 12 or newer. A new version installs over the old one and keeps your notes; Settings → About says when there is one.\n'
  : '**Installing:** download `Flint-Setup-' +
    version +
    '.exe` below and run it; it installs for you only, no admin rights needed. ' +
    'The installer is not code-signed yet, so Windows SmartScreen may ask once: **More info → Run anyway**. ' +
    'An installed Flint updates itself (Settings → About).\n';
process.stdout.write(`${section}\n\n---\n\n${installing}`);
