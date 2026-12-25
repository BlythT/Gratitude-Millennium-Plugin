// Gets the friend chooser's parts and the friends list from the running Steam client.
// lib/steam-friend-parts.ts says how the parts are recognised.

import type React from 'react';
import { findModuleDetailsByExport, findModuleExport } from '@steambrew/client';
import { log, logError } from '../../lib/logger';
import { STEAM_FRIEND_PARTS, friendRowName, matchesPart, sortFriendsLikeSteam, type SteamFriend, type SteamPartName } from '../../lib/steam-friend-parts';

// What we read from the state Steam's combobox hook returns
export interface ComboState {
	rgFilteredOptions: string[];
	inputValue: string;
}

// What the hook takes
export interface ComboStateOptions {
	rgOptions: string[];
	selectedValue: string | null;
	onSelectionChange: (value: string | null) => void;
	filter: (typed: string, option: string) => boolean;
	filterPlaceholder: string;
}

type Part = React.ComponentType<Record<string, unknown>>;

// Steam's components and hook. Their props aren't typed anywhere, so they are loose here
export interface FriendParts {
	Root: Part;
	Trigger: Part;
	Options: Part;
	Option: Part;
	useComboState: (options: ComboStateOptions) => ComboState;
	Row: Part;
	Chip: Part;
}

// The parts of g_FriendsUIApp read here
interface FriendsApp {
	FriendStore?: { all_friends?: SteamFriend[] };
	ChatStore?: { FriendChatStore?: { GetFriendLastChatTime?: (accountId: number) => number } };
}

const friendsApp = (): FriendsApp | undefined => (window as unknown as { g_FriendsUIApp?: FriendsApp }).g_FriendsUIApp;

// Steam's live friends list, so nothing has to be saved to show status
export function steamFriends(): SteamFriend[] {
	try {
		const friends = (friendsApp()?.FriendStore?.all_friends ?? []).filter((friend) => friend?.steamid64 && friend.display_name);
		if (!friends.length) return [];
		const chats = friendsApp()?.ChatStore?.FriendChatStore;
		// The comparator is a static on Steam's friend class
		const steamOrder = (friends[0].constructor as { DefaultFriendSortComparator?: (a: SteamFriend, b: SteamFriend) => number }).DefaultFriendSortComparator;
		return sortFriendsLikeSteam(
			friends,
			(accountId) => chats?.GetFriendLastChatTime?.(accountId) ?? 0,
			(a, b) => steamOrder?.(a, b) ?? a.display_name.localeCompare(b.display_name),
		);
	} catch (error) {
		logError("Couldn't read Steam's friends list:", error);
		return [];
	}
}

type Found = Partial<Record<SteamPartName, unknown>>;
let found: Found | null = null;

// Searches Steam's modules once for all the parts, as each search goes through every module
function findParts(): Found {
	if (found) return found;
	const parts: Found = {};
	const names = Object.keys(STEAM_FRIEND_PARTS) as SteamPartName[];
	findModuleExport((moduleExport: unknown) => {
		if (typeof moduleExport !== 'function') return false;
		const source = Function.prototype.toString.call(moduleExport);
		for (const name of names) {
			if (!parts[name] && matchesPart(source, STEAM_FRIEND_PARTS[name])) parts[name] = moduleExport;
		}
		return false;
	});
	found = parts;
	const missing = names.filter((name) => !parts[name]);
	if (missing.length) logError(`Steam's friend chooser parts not found: ${missing.join(', ')}`);
	return parts;
}

// Minified names are only unique within one module, so only the picker's own module is searched.
// Millennium exports a module's internal names with a __millennium_x_ prefix.
function friendRow(picker: unknown): Part | null {
	const name = friendRowName(Function.prototype.toString.call(picker));
	if (!name) return null;
	const [module] = findModuleDetailsByExport((moduleExport: unknown) => moduleExport === picker);
	const row = module?.[name] ?? module?.[`__millennium_x_${name}`];
	return row && (typeof row === 'function' || typeof row === 'object') ? (row as Part) : null;
}

let parts: FriendParts | null = null;

// Null isn't cached, because the friends list may not have loaded yet. The next window tries again.
export function steamFriendParts(): FriendParts | null {
	if (parts) return parts;
	try {
		const all = findParts();
		const { comboRoot, comboTrigger, comboOptions, comboOption, comboState, friendPicker, friendChip } = all;
		if (!comboRoot || !comboTrigger || !comboOptions || !comboOption || !comboState || !friendPicker || !friendChip) return null;
		if (!steamFriends().length) return null;
		const Row = friendRow(friendPicker);
		if (!Row) {
			logError("Steam's friend row wasn't found beside its picker");
			return null;
		}
		const useState = comboState as (options: ComboStateOptions, multiselect: boolean) => ComboState;
		parts = {
			Root: comboRoot as Part,
			Trigger: comboTrigger as Part,
			Options: comboOptions as Part,
			Option: comboOption as Part,
			useComboState: (options) => useState(options, false),
			Row,
			Chip: friendChip as Part,
		};
		log("Using Steam's own friend chooser");
		return parts;
	} catch (error) {
		logError("Couldn't set up Steam's friend chooser:", error);
		return null;
	}
}
