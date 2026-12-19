import { describe, it, expect } from 'vitest';
import { prepareChangelog, releaseCommitMessage, setPluginVersion } from './release-notes';

const CHANGELOG = `# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

### Fixed

- Non-Steam games no longer show a badge stuck on "Loading...".

### Added

- A new check.

## v1.4.2 - 2026-12-19

### Fixed

- Fixed the badge after the Steam update.

## v1.4.1 - 2026-11-18

### Fixed

- Fixed the settings buttons.
`;

describe('prepareChangelog', () => {
	it('moves the Unreleased entries under a dated heading for a new version', () => {
		const { changelog, notes } = prepareChangelog(CHANGELOG, '1.4.3', '2026-12-21');
		expect(notes).toBe('### Fixed\n\n- Non-Steam games no longer show a badge stuck on "Loading...".\n\n### Added\n\n- A new check.');
		expect(changelog).toContain('## Unreleased\n\n## v1.4.3 - 2026-12-21\n\n### Fixed\n\n- Non-Steam games');
		expect(changelog).toContain('- A new check.\n\n## v1.4.2 - 2026-12-19\n');
		expect(changelog.endsWith('- Fixed the settings buttons.\n')).toBe(true);
	});

	it('leaves nothing under Unreleased, so preparing the same version again changes nothing', () => {
		const first = prepareChangelog(CHANGELOG, '1.4.3', '2026-12-21');
		const second = prepareChangelog(first.changelog, '1.4.3', '2026-12-22');
		expect(second.changelog).toBe(first.changelog);
		expect(second.notes).toBe(first.notes);
	});

	it('uses a section already written for the version and leaves the changelog alone', () => {
		const { changelog, notes } = prepareChangelog(CHANGELOG, '1.4.2', '2026-12-21');
		expect(notes).toBe('### Fixed\n\n- Fixed the badge after the Steam update.');
		expect(changelog).toBe(CHANGELOG);
	});

	it("doesn't mistake a longer version for the one asked for", () => {
		const text = '## Unreleased\n\n- New.\n\n## v1.4.20 - 2026-12-01\n\n- Other.\n';
		expect(prepareChangelog(text, '1.4.2', '2026-12-21').notes).toBe('- New.');
	});

	it('refuses to release with nothing under Unreleased', () => {
		const empty = CHANGELOG.replace(/## Unreleased[\s\S]*?(?=## v1\.4\.2)/, '## Unreleased\n\n');
		expect(() => prepareChangelog(empty, '1.4.3', '2026-12-21')).toThrow(/no entries for v1\.4\.3/);
		expect(() => prepareChangelog('# Changelog\n', '1.4.3', '2026-12-21')).toThrow(/no entries/);
	});

	it('refuses a version whose section is empty', () => {
		expect(() => prepareChangelog('## Unreleased\n\n## v1.5.0 - 2026-12-21\n\n## v1.4.2\n\n- Old.\n', '1.5.0', '2026-12-21')).toThrow(/nothing in it/);
	});

	it('keeps Windows line endings in the changelog and gives the notes plain ones', () => {
		const { changelog, notes } = prepareChangelog(CHANGELOG.replace(/\n/g, '\r\n'), '1.4.3', '2026-12-21');
		expect(changelog).toContain('## Unreleased\r\n\r\n## v1.4.3 - 2026-12-21\r\n\r\n### Fixed\r\n');
		expect(/[^\r]\n/.test(changelog)).toBe(false);
		expect(notes.includes('\r')).toBe(false);
	});
});

describe('releaseCommitMessage', () => {
	it('is a title line, a blank line, then the notes', () => {
		expect(releaseCommitMessage('Gratitude', '1.4.3', '### Fixed\n\n- One.')).toBe('Gratitude v1.4.3\n\n### Fixed\n\n- One.\n');
	});
});

describe('setPluginVersion', () => {
	const CONFIG = '[plugin]\nid = "gratitude"\nversion = "1.4.3"\n\n[compiler]\nstarlight_version = "1.1.7"\nversion = "9"\n';

	it("sets the [plugin] table's version and nothing else", () => {
		expect(setPluginVersion(CONFIG, '1.5.0')).toBe(CONFIG.replace('version = "1.4.3"', 'version = "1.5.0"'));
	});

	it('keeps Windows line endings', () => {
		const result = setPluginVersion(CONFIG.replace(/\n/g, '\r\n'), '1.5.0');
		expect(result).toContain('version = "1.5.0"\r\n');
		expect(/[^\r]\n/.test(result)).toBe(false);
	});

	it('fails when the [plugin] table has no version', () => {
		expect(() => setPluginVersion('[plugin]\nid = "gratitude"\n\n[compiler]\nversion = "9"\n', '1.5.0')).toThrow('no version');
	});
});
