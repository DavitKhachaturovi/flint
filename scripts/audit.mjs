// D-30: `npm audit` for CI. Fails on any high or critical advisory, except the ones listed below:
// each with its package, the reason and a date after which it fails again. An advisory not listed
// (a new one, or one in another package) fails at once. `--today=YYYY-MM-DD` checks another day.
import { execFileSync } from 'node:child_process';

/** @type {{ package: string, until: string, advisories: string[] }[]} */
const EXCEPTIONS = [];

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
