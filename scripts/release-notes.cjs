/**
 * The release notes from CHANGELOG.md.
 *
 *     node scripts/release-notes.mjs 1.1.0
 *
 * Prints the section of this version from CHANGELOG.md: the heading and the
 * points under it. If there is no section, it prints a blank, and the
 * release still goes out: empty notes are better than their absence.
 */
const fs = require('node:fs');
const path = require('node:path');

const CHANGELOG = path.join(__dirname, '..', 'CHANGELOG.md');

const version = process.argv[2];
if (!version) {
  process.stderr.write('usage: release-notes.mjs <version>\n');
  process.exit(2);
}

const text = fs.readFileSync(CHANGELOG, 'utf8');
const lines = text.split('\n');

// The section of the version: the heading "## 1.1.0" and everything up to the
// next "##".
const start = lines.findIndex((l) => l.trim() === `## ${version}`);
if (start === -1) {
  process.stdout.write(`## ${version}\n\n- Build ${version}.\n`);
  process.exit(0);
}

const rest = lines.slice(start + 1);
const end = rest.findIndex((l) => l.startsWith('## '));
const body = (end === -1 ? rest : rest.slice(0, end));

const notes = [
  '',
  '',
  '**macOS:** there is no Developer ID signature, so macOS does not let the app',
  'through without a confirmation. The easiest way is to drop the quarantine',
  'from the image before opening it:',
  '',
  '```',
  'xattr -dr com.apple.quarantine puuush-*.dmg',
  '```',
  '',
  'After that the image opens as usual, without questions. If the quarantine is',
  'already there, drag puuush.app into "Applications", open it with the right',
  'click → **Open** and confirm once: after that the app starts with an ordinary',
  'double click.',
  '',
  '**Windows:** if SmartScreen stops the installer, click **More info** → **Run anyway**.',
  '',
  '**Linux:** the AppImage runs after `chmod +x`, the .deb is installed by an',
  'ordinary package manager. The settings and the local copies of the shots lie',
  'in the data directory of the app and survive the update.',
  '',
].join('\n');

process.stdout.write([`## ${version}`, ...body].join('\n').replace(/\s+$/, '') + notes);
