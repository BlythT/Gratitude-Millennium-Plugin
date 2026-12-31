// Saves a SteamID in place of the custom profile link of gifters who have only the link. Steam loads
// a player's picture and name by SteamID, and unlike the link it can't be renamed or taken over.

import { customLinkName, normalizeProfileUrl } from '../../lib/gift-history';
import { log, logError } from '../../lib/logger';
import { steamIDForCustomLink } from '../steam/profileLinks';
import { giverCache } from './givercache';

// Links Steam says don't exist, remembered so they aren't requested on every start
const missingKey = (steamUserID: string) => `gratitude:missingProfiles:${steamUserID}`;

function readMissing(steamUserID: string): Set<string> {
	try {
		const saved: unknown = JSON.parse(window.localStorage.getItem(missingKey(steamUserID)) ?? '[]');
		return new Set(Array.isArray(saved) ? saved.filter((link): link is string => typeof link === 'string') : []);
	} catch {
		return new Set();
	}
}

function writeMissing(steamUserID: string, missing: Set<string>): void {
	try {
		window.localStorage.setItem(missingKey(steamUserID), JSON.stringify([...missing]));
	} catch {
		// The links are only requested again next start
		return;
	}
}

let running: Promise<number> | null = null;

// Resolves to the number of gifters updated. A call made while one is running shares its result.
export function saveGifterSteamIDs(steamUserID: string): Promise<number> {
	if (running) return running;
	running = (async () => {
		try {
			const givers = [...(await giverCache.getAll(steamUserID)).values()].filter((giver) => !giver.steamID64 && customLinkName(giver.profileUrl));
			if (!givers.length) return 0;
			const missing = readMissing(steamUserID);
			const missingBefore = missing.size;
			let saved = 0;
			for (const giver of givers) {
				const link = normalizeProfileUrl(giver.profileUrl);
				if (missing.has(link)) continue;
				const steamID64 = await steamIDForCustomLink(giver.profileUrl);
				if (steamID64 === null) missing.add(link);
				if (!steamID64) continue;
				const { createdAt: _createdAt, updatedAt: _updatedAt, ...record } = giver;
				if (await giverCache.upsert(steamUserID, { ...record, steamID64, profileUrl: undefined })) saved++;
			}
			if (missing.size !== missingBefore) writeMissing(steamUserID, missing);
			if (saved) log(`Saved a SteamID for gifters known by a custom profile link: ${saved}`);
			return saved;
		} catch (error) {
			logError("Couldn't look up SteamIDs for gifters with custom profile links:", error);
			return 0;
		} finally {
			running = null;
		}
	})();
	return running;
}
