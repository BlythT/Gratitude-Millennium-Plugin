// Release notes from CHANGELOG.md, for the release commit's message.
//
// Millennium's Updates page shows, as a plugin's "Patch Notes", the whole message of the commit the
// PluginDatabase points to, read as markdown. That commit is the release commit, so its message is
// the version's changelog section. A message of only "chore: release v1.4.2" showed just that.

const HEADING = /^## +(.+?)\s*$/;

interface Section {
	title: string;
	start: number; // the heading's line
	end: number; // the line after the section's last
}

function sections(lines: string[]): Section[] {
	const found: Section[] = [];
	lines.forEach((line, i) => {
		const match = HEADING.exec(line);
		if (!match) return;
		if (found.length) found[found.length - 1].end = i;
		found.push({ title: match[1], start: i, end: lines.length });
	});
	return found;
}

function bodyOf(lines: string[], section: Section): string {
	return lines.slice(section.start + 1, section.end).join('\n').trim();
}

const isVersion = (title: string, version: string) => title === `v${version}` || title.startsWith(`v${version} `);

export interface PreparedChangelog {
	changelog: string; // the changelog to write; the same text when nothing needed moving
	notes: string; // the version's section, without its heading
}

// Finds the notes for a version. When the changelog has no section for it yet, the entries under
// "## Unreleased" become that version's section, dated `date` (YYYY-MM-DD), and Unreleased is left
// empty. Throws when there is nothing to release notes from.
export function prepareChangelog(changelog: string, version: string, date: string): PreparedChangelog {
	const newline = changelog.includes('\r\n') ? '\r\n' : '\n';
	const lines = changelog.split(/\r?\n/);
	const all = sections(lines);

	const existing = all.find((s) => isVersion(s.title, version));
	if (existing) {
		const notes = bodyOf(lines, existing);
		if (!notes) throw new Error(`CHANGELOG.md has a section for v${version} but nothing in it.`);
		return { changelog, notes };
	}

	const unreleased = all.find((s) => s.title.toLowerCase() === 'unreleased');
	const notes = unreleased ? bodyOf(lines, unreleased) : '';
	if (!unreleased || !notes) {
		throw new Error(`CHANGELOG.md has no entries for v${version}: add them under "## Unreleased" first.`);
	}
	const moved = [
		...lines.slice(0, unreleased.start + 1),
		'',
		`## v${version} - ${date}`,
		'',
		...notes.split('\n'),
		'',
		...lines.slice(unreleased.end),
	];
	return { changelog: moved.join(newline), notes };
}

// The release commit's message: a title line, then the notes
export function releaseCommitMessage(pluginName: string, version: string, notes: string): string {
	return `${pluginName} v${version}\n\n${notes}\n`;
}
