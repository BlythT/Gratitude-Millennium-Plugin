// Checks that Steam's UI files still contain the class names Gratitude relies on
// (lib/steam-classes.ts). Steam generates those names and a client update can rename them, which
// stops the badge showing with no error. It also checks the files still have the text the gifter
// window's friend chooser parts are recognised by (lib/steam-friend-parts.ts); without them the
// window falls back to plain name fields. This reads Steam's files, so it needs no running Steam.
//
//   npm run test:steam-classes                       the Steam installed on this computer
//   npm run test:steam-classes -- --channel stable   the current stable client, downloaded from Valve
//   npm run test:steam-classes -- --channel beta     the current beta client, downloaded from Valve
//   npm run test:steam-classes -- --channel all      both; --channel stable,beta is the same
//   npm run test:steam-classes -- --steamui <dir>    a steamui folder somewhere else
//
// A client passes when every class name of one set is present and none of the friend chooser's
// text is missing, and it exits 1 when any client it checked fails either. The chooser check only
// looks for each pattern somewhere in the files, so it can miss a change. It also says when a client matches an older set than the newest, which is expected
// while a rename is only in the beta. A download is about 45 MB and is checked against the
// manifest's SHA-256. Channels whose clients ship the same UI files share one download and check.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { STEAM_CLASS_SETS, checkClassSets, findSteamUiPackage, groupChannelsByPackage } from '../lib/steam-classes.ts';
import { missingFriendParts } from '../lib/steam-friend-parts.ts';

const UPDATE_HOST = 'https://client-update.steamstatic.com';
const MANIFESTS = { stable: 'steam_client_win64', beta: 'steam_client_publicbeta_win64' };
const TEXT_FILE = /\.(css|js)$/i;

function parseArgs(argv) {
	const options = { channels: [], steamui: null };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--channel') {
			const value = argv[++i] ?? '';
			const names = value === 'all' ? Object.keys(MANIFESTS) : value.split(',').map((name) => name.trim());
			if (!names.length || names.some((name) => !MANIFESTS[name])) throw new Error('--channel must be stable, beta, or all');
			options.channels = [...new Set(names)];
		} else if (argv[i] === '--steamui') options.steamui = argv[++i];
		else throw new Error(`Unknown option ${argv[i]}`);
	}
	if (options.channels.length && options.steamui) throw new Error('Pass --channel or --steamui, not both');
	return options;
}

function findInstalledSteamUi() {
	if (process.platform !== 'win32') throw new Error('Pass --steamui <path to Steam\'s steamui folder>, or --channel stable.');
	const output = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8' });
	const steamPath = output.match(/SteamPath\s+REG_SZ\s+(.+)/)?.[1]?.trim();
	if (!steamPath) throw new Error("Couldn't find Steam in the registry. Pass --steamui <path to Steam's steamui folder>.");
	return path.join(steamPath, 'steamui');
}

function readFolderText(dir) {
	const parts = [];
	const walk = (folder) => {
		for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
			const full = path.join(folder, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (TEXT_FILE.test(entry.name)) parts.push(fs.readFileSync(full, 'utf8'));
		}
	};
	walk(dir);
	if (!parts.length) throw new Error(`No .css or .js files in ${dir}. Is it Steam's steamui folder?`);
	return { text: parts.join('\n'), files: parts.length };
}

// The text of every .css and .js file in a zip. Reads the central directory at the end of the
// file; Steam's package is far below the sizes that need the zip64 format.
function readZipText(zip) {
	let end = zip.length - 22;
	while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
	if (end < 0) throw new Error("The downloaded package isn't a zip file.");
	const count = zip.readUInt16LE(end + 10);
	let offset = zip.readUInt32LE(end + 16);
	const parts = [];
	for (let i = 0; i < count; i++) {
		if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("The downloaded package's file list is damaged.");
		const method = zip.readUInt16LE(offset + 10);
		const compressedSize = zip.readUInt32LE(offset + 20);
		const nameLength = zip.readUInt16LE(offset + 28);
		const extraLength = zip.readUInt16LE(offset + 30);
		const commentLength = zip.readUInt16LE(offset + 32);
		const localOffset = zip.readUInt32LE(offset + 42);
		const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
		offset += 46 + nameLength + extraLength + commentLength;
		if (!TEXT_FILE.test(name)) continue;
		const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
		const data = zip.subarray(dataStart, dataStart + compressedSize);
		if (method === 0) parts.push(data.toString('utf8'));
		else if (method === 8) parts.push(zlib.inflateRawSync(data).toString('utf8'));
		else throw new Error(`${name} in the downloaded package uses a compression this check can't read (${method}).`);
	}
	if (!parts.length) throw new Error('The downloaded package has no .css or .js files.');
	return { text: parts.join('\n'), files: parts.length };
}

async function download(url) {
	const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

async function readChannelPackage(channel) {
	const manifest = (await download(`${UPDATE_HOST}/${MANIFESTS[channel]}`)).toString('utf8');
	const uiPackage = findSteamUiPackage(manifest);
	if (!uiPackage) throw new Error(`Steam's ${channel} update manifest no longer lists a steamui_websrc_all package. This check needs updating.`);
	return { channel, uiPackage };
}

async function readPackageText(uiPackage) {
	const zip = await download(`${UPDATE_HOST}/${uiPackage.file}`);
	const sha2 = createHash('sha256').update(zip).digest('hex');
	if (sha2 !== uiPackage.sha2) throw new Error(`The downloaded package doesn't match the manifest's SHA-256 (${sha2}).`);
	return readZipText(zip);
}

const listed = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]);

// What to check: one entry per distinct set of UI files, each with a label and a way to read it
async function findSources(options) {
	if (!options.channels.length) {
		const dir = options.steamui ?? findInstalledSteamUi();
		return [{ label: dir, read: async () => readFolderText(dir) }];
	}
	const packages = await Promise.all(options.channels.map(readChannelPackage));
	return groupChannelsByPackage(packages).map(({ uiPackage, channels }) => ({
		label: `Steam's ${listed(channels)} client${channels.length > 1 ? 's, which ship the same UI files' : ''} (version ${uiPackage.version ?? 'unknown'}, ${Math.round(uiPackage.size / 1e6)} MB download)`,
		read: () => readPackageText(uiPackage),
	}));
}

// Checks one source and prints its result. Returns whether it has a complete set of names.
async function checkSource(source) {
	const ui = await source.read();
	const result = checkClassSets(ui.text);
	console.log(`Checked ${ui.files} files from ${source.label}`);
	for (const set of result.sets) {
		console.log(set.missing.length === 0
			? `  names from ${set.since}: all present`
			: `  names from ${set.since}: ${set.missing.length} missing (${set.missing.join(', ')})`);
	}
	if (!result.matched) console.log("  FAILED: none of the sets is complete, so the Gifted badge won't show on this client.");
	else if (result.matched !== STEAM_CLASS_SETS[0].since) console.log(`  Passed with the older names (${result.matched}). This client hasn't had the newest rename.`);
	else console.log('  Passed.');
	const missingParts = missingFriendParts(ui.text);
	if (missingParts.length) {
		console.log(`  FAILED: missing from the friend chooser: ${missingParts.length}. The gifter window may show only its plain name fields on this client.`);
		for (const part of missingParts) console.log(`    ${part}`);
	} else console.log("  Friend chooser's parts: all present");
	return { classes: result.matched !== null, friendParts: missingParts.length === 0 };
}

async function run() {
	const sources = await findSources(parseArgs(process.argv.slice(2)));
	let classesFailed = false;
	let friendPartsFailed = false;
	for (const source of sources) {
		const passed = await checkSource(source);
		classesFailed ||= !passed.classes;
		friendPartsFailed ||= !passed.friendParts;
		console.log('');
	}
	if (classesFailed) {
		console.error('FAILED: Steam has renamed the classes Gratitude looks for.');
		console.error('Add a set with the new names to lib/steam-classes.ts (see the note at the top of that file).');
	}
	if (friendPartsFailed) {
		console.error("FAILED: Steam has changed the parts Gratitude builds its friend chooser from.");
		console.error('Update how they are recognised in lib/steam-friend-parts.ts (see the note at the top of that file).');
	}
	if (classesFailed || friendPartsFailed) process.exit(1);
	console.log('Passed.');
}

run().catch((error) => {
	console.error(error.message);
	process.exit(1);
});
