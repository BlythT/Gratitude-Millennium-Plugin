// The gifter window's friend chooser is built from the Steam client's own components: its
// single-choice combobox (as on the achievements page), the friend row from chat's "invite
// friends" picker, and the small picture and name of one player. Steam gives them no public names,
// so each is recognised by text in its function's code, which is how Millennium's library finds
// TextField and Dropdown. The friend row has no such text, so it's found by the name the picker
// calls it by.
//
// When Steam changes one, the gifter window shows its plain name fields instead. To fix it, find
// the new function in Steam's UI files, change the part's patterns below to text that only that
// function has, and update its copy in steam-friend-parts.test.ts. `npm run test:steam-classes`
// checks Steam's files still have the text.

export interface SteamPart {
	what: string;
	// All of these have to be in one function's code
	needles: RegExp[];
	// None of these may be, to rule out another function that has all the needles
	excludes?: RegExp[];
}

// Steam's builds don't all quote strings the same way
const QUOTE = '[`\'"]';

// The row has no text of its own to recognise it by, but the picker's code draws it by its minified
// name, which this captures
const FRIEND_ROW_USE = /\(([\w$]+),\{[^{}]*noActions:!0/;

export const STEAM_FRIEND_PARTS = {
	// The outer component, which opens and closes the list
	comboRoot: { what: 'the combobox', needles: [new RegExp(`role:${QUOTE}combobox${QUOTE}`), /popoverWidth/] },
	// These three name themselves when they ask for the combobox's context
	comboTrigger: { what: "the combobox's field", needles: [/<ComboboxTrigger>/] },
	comboOptions: { what: "the combobox's list", needles: [/<Combobox\.Options>/] },
	comboOption: { what: "a row of the combobox's list", needles: [/<Combobox\.Option>/] },
	// The hook that filters the options and tracks the selection. The field reads the same names,
	// so it is excluded
	comboState: {
		what: "the combobox's state",
		needles: [/rgFilteredOptions:/, /onItemSelectionChange:/, /filterPlaceholder:/],
		excludes: [/<ComboboxTrigger>/],
	},
	// Only read to learn the name of the friend row
	friendPicker: { what: 'the chat friend picker', needles: [/FriendPicker_SuggestedFriend/, FRIEND_ROW_USE] },
	// Takes any SteamID, friend or not
	friendChip: { what: 'the picture and name of one player', needles: [/showStatus:!1/, /steamid:\w+,size:\w+/] },
} satisfies Record<string, SteamPart>;

export type SteamPartName = keyof typeof STEAM_FRIEND_PARTS;

// Names used to read Steam's friends list and player link details, for the daily check to look for
export const STEAM_FRIEND_FIELDS = ['all_friends', 'GetFriendLastChatTime', 'DefaultFriendSortComparator', 'BMatchesSearchString', 'steamid64', 'display_name', 'GetServiceTransport', 'GetPlayerLinkDetails', 'profile_url'];

export function matchesPart(source: string, part: SteamPart): boolean {
	return part.needles.every((needle) => needle.test(source)) && !(part.excludes ?? []).some((exclude) => exclude.test(source));
}

// The name changes between Steam builds, so it's read each time from the running client's picker
export function friendRowName(pickerSource: string): string | null {
	return FRIEND_ROW_USE.exec(pickerSource)?.[1] ?? null;
}

// For the daily check. It only needs each pattern somewhere in Steam's files, not all of a part's
// patterns in one function, so it can miss a change but won't report one that isn't there.
export function missingFriendParts(steamUiText: string): string[] {
	const missing: string[] = [];
	for (const part of Object.values(STEAM_FRIEND_PARTS) as SteamPart[]) {
		const absent = part.needles.filter((needle) => !needle.test(steamUiText));
		if (absent.length) missing.push(`${part.what} (${absent.map((needle) => needle.source).join(', ')})`);
	}
	for (const field of STEAM_FRIEND_FIELDS) {
		if (!new RegExp(`(?<![\\w$])${field}(?![\\w$])`).test(steamUiText)) missing.push(`Steam's ${field}`);
	}
	return missing;
}

export interface SteamFriend {
	steamid64: string;
	accountid: number;
	display_name: string;
	BMatchesSearchString?: (search: string, exact: boolean) => boolean;
}

// The order of Steam's chat friend picker: most recent chat first, then Steam's own comparator
export function sortFriendsLikeSteam<F extends SteamFriend>(
	friends: F[],
	lastChatTime: (accountId: number) => number,
	steamOrder: (a: F, b: F) => number,
): F[] {
	return [...friends].sort((a, b) => lastChatTime(b.accountid) - lastChatTime(a.accountid) || steamOrder(a, b));
}

export function friendMatches(friend: SteamFriend, typed: string): boolean {
	const search = typed.trim().toLocaleLowerCase();
	if (!search) return true;
	try {
		if (friend.BMatchesSearchString) return friend.BMatchesSearchString(search, false);
	} catch {
		// Steam's matcher no longer works as expected, so match on the name
	}
	return friend.display_name.toLocaleLowerCase().includes(search);
}

export interface ProfileEntry {
	steamID64?: string;
	profileUrl?: string;
}

// Reads a typed SteamID64 or profile link, or returns null for anything else. A custom /id/<name>
// link stays a link, because the client can't resolve it to an ID.
export function parseProfileEntry(text: string): ProfileEntry | null {
	const value = text.trim();
	if (/^\d{17}$/.test(value)) return { steamID64: value };
	const link = value.match(/^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles\/(\d{17})|id\/[^/?#\s]+)/i);
	if (!link) return null;
	return link[2] ? { steamID64: link[2] } : { profileUrl: `https://steamcommunity.com/${link[1]}` };
}

// Reads ResolveCustomProfile's answer: the SteamID64 as a string, null if there is no such profile,
// or undefined if it couldn't be found out.
export function profileLookupAnswer(raw: unknown): string | null | undefined {
	try {
		const answer = JSON.parse(String(raw)) as { steamID64?: unknown; missing?: unknown } | null;
		if (typeof answer?.steamID64 === 'string' && /^\d{17}$/.test(answer.steamID64)) return answer.steamID64;
		return answer?.missing === true ? null : undefined;
	} catch {
		return undefined;
	}
}
