// Prepares a release: npm run release <version> [--dry-run]
//
// Bumps plugin.json, moves the changelog's Unreleased entries under the new version, and commits
// and tags the result. The commit's message is the version's changelog section, because Millennium
// shows that message as the plugin's Patch Notes on its Updates page (see lib/release-notes.ts).
// --dry-run prints the commit message and changes nothing.
import fs from 'fs';
import os from 'os';
import { execSync, execFileSync } from 'child_process';
import path from 'path';
import { prepareChangelog, releaseCommitMessage } from '../lib/release-notes.ts';

const pluginJsonPath = path.resolve('./plugin.json');
const changelogPath = path.resolve('./CHANGELOG.md');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
let version = args.find((arg) => !arg.startsWith('--'));

if (!version) {
  console.error("Usage: npm run release <version> [--dry-run]");
  console.error("Example: npm run release 1.2.0");
  process.exit(1);
}

if (version.startsWith('v')) {
  version = version.substring(1);
}

if (!/^[0-9]+\.[0-9]+\.[0-9]+(-.+)?$/.test(version)) {
  console.error(`Error: Version '${version}' is not a valid semantic version.`);
  process.exit(1);
}

const tag = `v${version}`;

// The release notes, checked before anything is changed
let prepared;
try {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  prepared = prepareChangelog(fs.readFileSync(changelogPath, 'utf8'), version, today);
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
const message = releaseCommitMessage('Gratitude', version, prepared.notes);

if (dryRun) {
  console.log(`The release commit for ${tag} would have this message, which Millennium shows as the Patch Notes:\n`);
  console.log(message);
  process.exit(0);
}

try {
  // Ensure working directory is clean
  const status = execSync('git status --porcelain', { encoding: 'utf8' });
  if (status.trim() !== '') {
    console.error("Error: You have uncommitted changes. Please commit or stash them before releasing.");
    process.exit(1);
  }
} catch(e) {
  console.error("Error checking git status.");
  process.exit(1);
}

try {
  // 1. Update plugin.json to target version
  console.log(`Bumping plugin.json to ${version}...`);
  const pluginData = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
  pluginData.version = version;
  // Use tabs to match original formatting
  fs.writeFileSync(pluginJsonPath, JSON.stringify(pluginData, null, '\t') + '\n');

  // 2. Move the Unreleased entries under the new version, unless its section was already written
  fs.writeFileSync(changelogPath, prepared.changelog);

  // 3. Commit the target version, with the release notes as the message
  console.log(`Committing release ${tag}...`);
  execSync('git add plugin.json CHANGELOG.md', { stdio: 'inherit' });
  const messagePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gratitude-release-')), 'message.txt');
  fs.writeFileSync(messagePath, message);
  // --cleanup=verbatim keeps the "### Fixed" headings, which git would otherwise drop as comments
  execFileSync('git', ['commit', '--cleanup=verbatim', '-F', messagePath], { stdio: 'inherit' });
  fs.rmSync(path.dirname(messagePath), { recursive: true });

  // 4. Tag the commit
  console.log(`Tagging as ${tag}...`);
  execSync(`git tag ${tag}`, { stdio: 'inherit' });

  console.log('\n✅ Success! The local release has been prepared and tagged.');
  console.log(`To publish to GitHub, run:\n\n  git push origin main --tags\n`);

} catch (e) {
  console.error('\n❌ Release failed!', e.message);
  process.exit(1);
}
