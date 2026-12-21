// D-30: `npm audit` for CI. Fails on any high or critical advisory, except the ones listed below:
// each with its package, the reason and a date after which it fails again. An advisory not listed
// (a new one, or one in another package) fails at once. `--today=YYYY-MM-DD` checks another day.
import { execFileSync } from 'node:child_process';

const EXCEPTIONS = [
  {
    // D-30, 11 Dec 2026 (Davit): tar 7.5.22 is used only by electron-builder and node-gyp at build
    // time, on their own downloads; its fix is tar 8, an API rewrite electron-builder 26.18.1
    // doesn't support. Until it does (checked at each release), or this date.
    package: 'tar',
    until: '2027-01-31',
    advisories: [
      'GHSA-25mm-r35j-6hgm',
      'GHSA-343g-5v7x-x325',
      'GHSA-3wwj-8j6r-q339',
      'GHSA-4pf9-5fpx-xmr6',
      'GHSA-5qxq-cgm8-6j7r',
      'GHSA-6wwr-g865-f46r',
      'GHSA-72fp-85cc-g945',
      'GHSA-7c32-79xj-j3jp',
      'GHSA-9239-v992-p74f',
      'GHSA-98v3-7xjr-fg83',
      'GHSA-9hmx-4f52-v64x',
      'GHSA-ffhw-4r4q-5cwv',
      'GHSA-gvrf-jx37-rjv5',
      'GHSA-hqgx-p3r3-2cfg',
      'GHSA-jmj2-9c5q-vw73',
      'GHSA-mhqm-9wj8-w7r4',
      'GHSA-mpg7-vg3p-wc3m',
      'GHSA-ph3c-p786-j4rp',
      'GHSA-qv2w-fc3h-pm27',
      'GHSA-rgjp-p5j7-w36x',
      'GHSA-wpwg-r92p-fjjh',
      'GHSA-xm6h-2993-3ch9',
    ],
  },
  {
    // D-30, 22 Dec 2026 (Davit): plist 3.1.0 is used only by electron-builder's macOS signing
    // (@electron/osx-sign) and expo's iOS project tools (xcode, simple-plist), at build time, on
    // .plist files of our own builds; nothing in the app or the Windows build parses one. Its fix
    // is plist 5, which neither supports yet. Until they do (checked at each release), or this date.
    package: 'plist',
    until: '2027-01-31',
    advisories: ['GHSA-rwwr-mcmf-whxp'],
  },
];

const todayArg = process.argv.find((arg) => arg.startsWith('--today='));
const today = todayArg ? todayArg.slice('--today='.length) : new Date().toISOString().slice(0, 10);

const npm = process.env.npm_execpath;
const command = npm ? [process.execPath, [npm, 'audit', '--json']] : ['npm', ['audit', '--json']];
let output;
try {
  output = execFileSync(command[0], command[1], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: !npm,
  });
} catch (error) {
  // npm audit exits with 1 when it finds anything; its report is still on stdout.
  output = error.stdout;
  if (!output) throw error;
}
const report = JSON.parse(output);

const failing = [];
const excused = [];
for (const entry of Object.values(report.vulnerabilities ?? {})) {
  for (const via of entry.via) {
    // A string names another vulnerable package (counted there); objects are advisories.
    if (typeof via === 'string') continue;
    if (via.severity !== 'high' && via.severity !== 'critical') continue;
    const id = String(via.url).split('/').pop();
    const exception = EXCEPTIONS.find(
      (each) => each.package === via.name && each.advisories.includes(id),
    );
    const line = `${via.severity} ${via.name} ${id}: ${via.title}`;
    if (exception && today <= exception.until)
      excused.push(`${line} (excused until ${exception.until})`);
    else failing.push(line);
  }
}
const unique = (lines) => [...new Set(lines)].sort();
for (const line of unique(excused)) console.log(`excused  ${line}`);
for (const line of unique(failing)) console.log(`FAILING  ${line}`);
if (failing.length > 0) {
  console.error(`\nnpm audit: ${unique(failing).length} high or critical advisories (D-30).`);
  process.exit(1);
}
console.log('\nnpm audit: no high or critical advisories beyond the excused ones (D-30).');
