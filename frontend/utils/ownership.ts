// Family Sharing: games borrowed from another account show in the Library but are not the user's
// licenses, so they were never gifted to the user and have nothing on the licenses page.

// True when the game belongs to another account. Steam leaves owner_account_id unset on games the
// user owns and sets it to the lender's account ID on borrowed ones.
export function isBorrowed(ownerAccountId: unknown, accountId: string): boolean {
	if (ownerAccountId === undefined || ownerAccountId === null || ownerAccountId === 0 || ownerAccountId === '') {
		return false;
	}
	return String(ownerAccountId) !== accountId;
}

// Non-Steam games: a game added to the Library as a shortcut has no Steam license, so it was
// never gifted through Steam and neither the license list nor the licenses page will ever list it.

// Steam's app type for a shortcut to a non-Steam game
const SHORTCUT_APP_TYPE = 1073741824;

// True when Steam's app type says the game is a non-Steam shortcut
export function isNonSteamGame(appType: unknown): boolean {
	return appType === SHORTCUT_APP_TYPE;
}

interface AppOverview {
	owner_account_id?: unknown;
	rt_purchased_time?: number;
	app_type?: unknown;
}

// Steam's app data for a game. appStore is Steam's own global in the client UI context; it isn't
// typed, and it can throw before Steam has loaded its apps.
function appOverviewOf(appId: number): AppOverview | null {
	try {
		const appStore = (window as unknown as { appStore?: { GetAppOverviewByAppID?: (id: number) => AppOverview | null } }).appStore;
		return appStore?.GetAppOverviewByAppID?.(appId) ?? null;
	} catch {
		return null;
	}
}

// The lender's account ID from Steam's app store, or undefined when the user owns the game or
// Steam's app data isn't available.
export function ownerAccountIdOf(appId: number): unknown {
	return appOverviewOf(appId)?.owner_account_id;
}

// When the user got the game, in seconds, as Steam records it (from the package that grants it),
// or undefined when Steam's app data isn't available
export function purchasedTimeOf(appId: number): number | undefined {
	return appOverviewOf(appId)?.rt_purchased_time;
}

// Steam's type for the app (a game, a tool, a non-Steam shortcut), or undefined when Steam's app
// data isn't available
export function appTypeOf(appId: number): unknown {
	return appOverviewOf(appId)?.app_type;
}
