import { callable, sleep, type BrowserViewCreateOptions, type BrowserViewPopup } from '@steambrew/client';
import { log, logError } from '../../lib/logger';
import { GIFT_METHOD } from '../../lib/client-licenses';
import { GIFT_HISTORY_CUTOFF } from '../../lib/gift-history-search';
import { loadClientLicenses } from './clientlicenses';
import { applyGiftHistory } from './gifthistory';

// Searches the Community inventory history for who sent older gifts, in a hidden browser view, so
// nobody has to sit and watch it. The webkit script does the search (webkit/index.tsx) and reports
// each step to the backend; this starts it once per session when there's something to find, and
// closes the view when it finishes, fails, or stops making progress.

const getGiftHistory = callable<[{ steamUserID: string }], string>('GetGiftHistory');
const getGiftSearchStatus = callable<[{ steamUserID: string }], string>('GetGiftSearchStatus');
const hasUserConsented = callable<[{ steamUserID: string }], boolean | string>('HasUserConsented');
const setGiftSearchStatus = callable<[{ statusJson: string; steamUserID: string }], boolean | string>('SetGiftSearchStatus');

const SEARCH_URL = 'https://steamcommunity.com/my/inventoryhistory/?l=english&gratitude_import=1&gratitude_background=1';
// A search that failed (the page was signed out, Steam was busy) is tried again this much later,
// this many more times in a session
const RETRY_DELAY_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 3;
// Steam's own start-up goes first
export const START_DELAY_MS = 2 * 60 * 1000;
const POLL_MS = 15 * 1000;
// A hidden page's timers can slow to one a minute, so only a long silence means it's stuck
export const STALL_MS = 5 * 60 * 1000;

interface SearchStatus {
	state?: 'running' | 'done' | 'failed';
	step?: string;
	// Seconds, when the backend last heard from the search
	updatedAt?: number;
}

let started = false;
let running = false;

/** True while a background search is open, so the settings button doesn't start a second one. */
export function isGifterSearchRunning(): boolean {
	return running;
}

async function readStatus(steamUserID: string): Promise<SearchStatus> {
	try {
		return JSON.parse((await getGiftSearchStatus({ steamUserID })) || '{}') as SearchStatus;
	} catch {
		return {};
	}
}

// True when a search has finished before, so the gifts it names are already saved. A whole-history
// read that was cut short (it saved a resume point) hasn't finished.
async function searchedBefore(steamUserID: string): Promise<boolean> {
	try {
		const raw = await getGiftHistory({ steamUserID });
		const saved = raw && raw !== '{}' ? (JSON.parse(raw) as { updatedAt?: number; resumeTime?: number }) : null;
		return !!saved?.updatedAt && !saved.resumeTime;
	} catch {
		return false;
	}
}

// True when a search (the settings button's, in a visible page) reported in the last minute
async function searchInProgress(steamUserID: string): Promise<boolean> {
	const status = await readStatus(steamUserID);
	return status.state === 'running' && typeof status.updatedAt === 'number' && Date.now() / 1000 - status.updatedAt < 60;
}

// Gift licenses old enough to have gone through the inventory, so the history may name a sender
async function hasOldGifts(steamUserID: string): Promise<boolean> {
	const licenses = await loadClientLicenses(steamUserID);
	if (!licenses) return true; // can't tell: the search falls back to the licenses page dates
	return licenses.some((l) => !l.borrowed && l.method === GIFT_METHOD && l.purchasedTime !== null && l.purchasedTime < GIFT_HISTORY_CUTOFF);
}

async function createHiddenView(): Promise<{ view: BrowserViewPopup; destroy: () => void } | null> {
	// Checked before use: a Steam update can take these away
	const browserViews = window.SteamClient?.BrowserView;
	// g_PopupManager is Steam's own global; the library doesn't type it
	const popups = (window as unknown as { g_PopupManager?: { GetExistingPopup?: (name: string) => { window?: typeof window } | undefined } }).g_PopupManager;
	if (!browserViews?.Create || !browserViews.Destroy) return null;
	const mainWindow = popups?.GetExistingPopup?.('SP Desktop_uid0')?.window;
	// Awaited because the library types this as a promise; Steam returns the number itself
	const parentPopupBrowserID = (await mainWindow?.SteamClient?.Browser?.GetBrowserID?.()) ?? (await window.SteamClient?.Browser?.GetBrowserID?.());
	if (parentPopupBrowserID === undefined) return null;
	// strName isn't in the library's options type
	const options: BrowserViewCreateOptions & { strName: string } = { parentPopupBrowserID, strName: 'GratitudeGifterSearch', strUserAgentIdentifier: 'Valve Steam Client' };
	const view = browserViews.Create(options);
	view.SetVisible(false);
	return { view, destroy: () => browserViews.Destroy(view) };
}

/** Runs the hidden search and waits for it. Returns true when it finished and saved its gifts. */
export async function runHiddenGifterSearch(steamUserID: string): Promise<boolean> {
	const hidden = await createHiddenView();
	if (!hidden) {
		log('Gifter search: no hidden browser view available.');
		return false;
	}
	let lastStep = '';
	let lastChange = Date.now();
	running = true;
	try {
		// Clears the last search's result, so it isn't read as this one's
		await setGiftSearchStatus({ statusJson: JSON.stringify({ state: 'running', step: 'opening' }), steamUserID }).catch(() => false);
		hidden.view.LoadURL(`${SEARCH_URL}&gratitude_user=${encodeURIComponent(steamUserID)}`);
		log('Gifter search: started in the background.');
		// No limit on the total time; only a search that stops making progress is given up on
		for (;;) {
			await sleep(POLL_MS);
			const status = await readStatus(steamUserID);
			if (status.state === 'done' || status.state === 'failed') {
				log(`Gifter search: ${status.state}.`);
				return status.state === 'done';
			}
			const step = `${status.state ?? ''}:${status.step ?? ''}`;
			if (step !== lastStep) {
				lastStep = step;
				lastChange = Date.now();
			} else if (Date.now() - lastChange > STALL_MS) {
				log('Gifter search: no progress for five minutes; stopping.');
				return false;
			}
		}
	} finally {
		running = false;
		try {
			hidden.destroy();
		} catch (error) {
			logError('Gifter search: could not close the hidden view:', error);
		}
	}
}

/**
 * Starts the background search once per session, a little after Steam starts: only with consent,
 * when the history hasn't been searched yet, and when there are old enough gifts to look for.
 */
export function startBackgroundGifterSearch(steamUserID: string) {
	if (started) return;
	started = true;
	void (async () => {
		await sleep(START_DELAY_MS);
		for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			if (attempt > 1) await sleep(RETRY_DELAY_MS);
			const consented = await hasUserConsented({ steamUserID }).catch(() => false);
			if (consented !== true && consented !== 'true') return;
			if (await searchedBefore(steamUserID)) return;
			if (await searchInProgress(steamUserID)) continue;
			if (!(await hasOldGifts(steamUserID))) return;
			if (await runHiddenGifterSearch(steamUserID)) {
				await applyGiftHistory(steamUserID);
				return;
			}
		}
	})().catch((error) => logError('Gifter search failed:', error));
}
