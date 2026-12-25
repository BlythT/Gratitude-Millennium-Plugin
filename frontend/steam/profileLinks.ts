// Finds which friend owns a custom profile link (steamcommunity.com/id/<name>). Steam's friend
// objects don't have the link, so it's requested with Player.GetPlayerLinkDetails, which Steam's
// own UI uses for player links, over the client's connection. Nothing is saved to disk.

import { findModuleExport } from '@steambrew/client';
import { customLinkOwners, type LinkedAccount } from '../../lib/gift-history';
import { logError } from '../../lib/logger';
import { steamFriends } from './friendParts';

// The part of Steam's answer read here. Steam's objects aren't typed
interface LinkDetails {
	Body(): { accounts(): { toObject(): { public_data?: LinkedAccount } }[] };
}

// The one method used from Steam's Player service
interface PlayerService {
	GetPlayerLinkDetails(transport: unknown, request: { steamids: string[] }): Promise<LinkDetails>;
}

// SteamIDs per request, as in Steam's own code
const BATCH = 100;
const FRIENDS_WAIT_MS = 30 * 1000;
const FRIENDS_POLL_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadOwners(): Promise<Map<string, string> | null> {
	let ids = steamFriends().map((friend) => friend.steamid64);
	// Gift history is applied soon after Steam starts, possibly before the friends list has loaded
	for (let waited = 0; !ids.length && waited < FRIENDS_WAIT_MS; waited += FRIENDS_POLL_MS) {
		await sleep(FRIENDS_POLL_MS);
		ids = steamFriends().map((friend) => friend.steamid64);
	}
	if (!ids.length) return null;
	const transport = (window as unknown as { g_FriendsUIApp?: { CMInterface?: { GetServiceTransport?: () => unknown } } })
		.g_FriendsUIApp?.CMInterface?.GetServiceTransport?.();
	const service = findModuleExport((moduleExport: Partial<PlayerService> | undefined) => typeof moduleExport?.GetPlayerLinkDetails === 'function') as PlayerService | undefined;
	if (!transport || !service) {
		logError("Steam's player link details aren't available, so custom profile links can't be matched to friends");
		return null;
	}
	const accounts: LinkedAccount[] = [];
	for (let start = 0; start < ids.length; start += BATCH) {
		const details = await service.GetPlayerLinkDetails(transport, { steamids: ids.slice(start, start + BATCH) });
		for (const account of details.Body().accounts()) {
			const publicData = account.toObject().public_data;
			if (publicData) accounts.push(publicData);
		}
	}
	return customLinkOwners(accounts);
}

let owners: Promise<Map<string, string>> | null = null;

// Friends' SteamID64s by normalised custom profile link, requested once per session. A failed load
// (including a friends list that never appeared) isn't kept, so the next caller tries again.
export function friendCustomLinks(): Promise<Map<string, string>> {
	if (owners) return owners;
	const loading = loadOwners()
		.catch((error) => {
			logError("Couldn't read friends' custom profile links from Steam:", error);
			return null;
		})
		.then((loaded) => {
			if (!loaded) owners = null;
			return loaded ?? new Map<string, string>();
		});
	owners = loading;
	return loading;
}
