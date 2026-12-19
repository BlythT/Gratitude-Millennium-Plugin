import { describe, expect, it } from 'vitest';
import { accountIDFromDocument, accountIDToSteamID64, steamID64ToAccountID } from './steamid';

// A stand-in for the parts of a page's document the lookup reads
function page(options: { userInfo?: string; scripts?: Array<{ src?: string; text?: string }> }) {
	return {
		getElementById: (id: string) =>
			id === 'application_config' && options.userInfo !== undefined
				? ({ getAttribute: (name: string) => (name === 'data-userinfo' ? options.userInfo : null) } as unknown as HTMLElement)
				: null,
		scripts: (options.scripts ?? []).map((s) => ({ src: s.src ?? '', textContent: s.text ?? '' })) as unknown as HTMLCollectionOf<HTMLScriptElement>,
	};
}

describe('steamID64ToAccountID and accountIDToSteamID64', () => {
	it('convert both ways', () => {
		expect(steamID64ToAccountID('76561197960265729')).toBe('1');
		expect(accountIDToSteamID64('1')).toBe('76561197960265729');
	});
});

describe('accountIDFromDocument', () => {
	it("reads the Store's config element", () => {
		expect(accountIDFromDocument(page({ userInfo: JSON.stringify({ logged_in: true, steamid: '76561197960265730', accountid: 2 }) }))).toBe('2');
	});

	it('uses the SteamID64 when the config has no Account ID', () => {
		expect(accountIDFromDocument(page({ userInfo: JSON.stringify({ logged_in: true, steamid: '76561197960265730' }) }))).toBe('2');
	});

	it('gives null for a signed-out Store page', () => {
		expect(accountIDFromDocument(page({ userInfo: JSON.stringify({ logged_in: false, accountid: 0 }) }))).toBeNull();
	});

	it("reads g_steamID from a Community page's inline script", () => {
		const scripts = [{ src: 'https://example.test/a.js' }, { text: 'g_sessionID = "abc";\n\t\tg_steamID = "76561197960265731";\n' }];
		expect(accountIDFromDocument(page({ scripts }))).toBe('3');
	});

	it('reads g_AccountID from an inline script', () => {
		expect(accountIDFromDocument(page({ scripts: [{ text: 'var g_AccountID = 4;\nvar g_sessionID = "abc";' }] }))).toBe('4');
	});

	it('gives null when the page says nobody is signed in', () => {
		expect(accountIDFromDocument(page({ scripts: [{ text: 'g_steamID = false;\nvar g_AccountID = 0;' }] }))).toBeNull();
	});

	it('falls back to the inline scripts when the config is not JSON', () => {
		expect(accountIDFromDocument(page({ userInfo: 'not json', scripts: [{ text: 'var g_AccountID = 5;' }] }))).toBe('5');
	});

	it('gives null without a document', () => {
		expect(accountIDFromDocument(undefined)).toBeNull();
	});
});
