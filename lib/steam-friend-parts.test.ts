import { describe, it, expect } from 'vitest';
import {
	profileLookupAnswer,
	STEAM_FRIEND_FIELDS,
	STEAM_FRIEND_PARTS,
	friendMatches,
	matchesPart,
	friendRowName,
	missingFriendParts,
	parseProfileEntry,
	sortFriendsLikeSteam,
	type SteamFriend,
} from './steam-friend-parts';

// Cut-down copies of the real functions from Steam's December 2026 client
const STEAM_CODE = {
	comboRoot: 'function DRe(e){let{children:t,state:n,placement:r=`bottom-end`,popoverWidth:i=`dropdown`}=e;return kIe({role:`combobox`,scroll:!1})}',
	comboTrigger: 'function PRe(e){let{bOpen:i,rgFilteredOptions:h,onItemSelectionChange:d,filterPlaceholder:x}=Ng(`<ComboboxTrigger>`);return null}',
	comboOptions: 'function ORe(e){let{inputValue:n,filterPlaceholder:d}=Ng(`<Combobox.Options>`);return null}',
	comboOption: 'function Ag(e){let{value:t}=e,{onItemSelectionChange:i}=Ng(`<Combobox.Option>`);return null}',
	comboState: 'function RRe(e,t){let{rgOptions:n,filterPlaceholder:i}=e;return{rgFilteredOptions:m,onItemSelectionChange:f,filterPlaceholder:i,multiselect:t}}',
	friendPicker: 'e=>{let r=U(`FriendPicker_SuggestedFriend`);return(0,Y.jsx)(wT,{noActions:!0,friend:e,context:null})}',
	friendChip: 'function vei(e){let{steamid:t,size:n=`Small`}=e;return(0,Y.jsxs)(ud,{children:[(0,Y.jsx)(NO,{steamid:t,size:n}),(0,Y.jsx)(MO,{steamid:t,showStatus:!1})]})}',
};

describe('finding Steam\'s friend chooser parts', () => {
	it('recognises each part by its own code and no other part\'s', () => {
		for (const [name, part] of Object.entries(STEAM_FRIEND_PARTS)) {
			const matched = Object.entries(STEAM_CODE).filter(([, source]) => matchesPart(source, part)).map(([key]) => key);
			expect(matched, name).toEqual([name]);
		}
	});

	it('still recognises the combobox when a build quotes its strings differently', () => {
		expect(matchesPart('function a(e){let{popoverWidth:i}=e;return b({role:"combobox"})}', STEAM_FRIEND_PARTS.comboRoot)).toBe(true);
	});

	it("reads the friend row's name from the picker's code", () => {
		expect(friendRowName(STEAM_CODE.friendPicker)).toBe('wT');
		expect(friendRowName('(0,Y.jsx)($a,{friend:e,context:null,noActions:!0})')).toBe('$a');
		expect(friendRowName(STEAM_CODE.comboRoot)).toBeNull();
	});

	it('reports nothing missing for files that have every part and field', () => {
		const files = [...Object.values(STEAM_CODE), ...STEAM_FRIEND_FIELDS.map((field) => `x.${field}`)].join('\n');
		expect(missingFriendParts(files)).toEqual([]);
	});

	it('names the part and the field Steam no longer has', () => {
		const files = [...Object.entries(STEAM_CODE).filter(([name]) => name !== 'comboTrigger').map(([, source]) => source.replace(/<ComboboxTrigger>/g, '')),
			...STEAM_FRIEND_FIELDS.filter((field) => field !== 'steamid64').map((field) => `x.${field}`)].join('\n');
		const missing = missingFriendParts(files);
		expect(missing).toHaveLength(2);
		expect(missing[0]).toContain("the combobox's field");
		expect(missing[1]).toBe("Steam's steamid64");
	});

	it("doesn't take a longer name for a field", () => {
		expect(missingFriendParts('x.all_friends_accountids')).toContain("Steam's all_friends");
	});
});

const friend = (accountid: number, display_name: string, extra: Partial<SteamFriend> = {}): SteamFriend => ({
	accountid,
	steamid64: String(76561197960265728n + BigInt(accountid)),
	display_name,
	...extra,
});

describe('sortFriendsLikeSteam', () => {
	it('puts recent chats first, then keeps Steam\'s own order', () => {
		const friends = [friend(1, 'Casey'), friend(2, 'Alex'), friend(3, 'Blake'), friend(4, 'Devon')];
		const lastChat = new Map([[3, 500], [4, 900]]);
		const sorted = sortFriendsLikeSteam(friends, (id) => lastChat.get(id) ?? 0, (a, b) => a.display_name.localeCompare(b.display_name));
		expect(sorted.map((f) => f.display_name)).toEqual(['Devon', 'Blake', 'Alex', 'Casey']);
		expect(friends.map((f) => f.display_name)).toEqual(['Casey', 'Alex', 'Blake', 'Devon']);
	});
});

describe('friendMatches', () => {
	it('matches everyone when nothing is typed', () => {
		expect(friendMatches(friend(1, 'Casey'), '  ')).toBe(true);
	});

	it("uses Steam's own match, with what was typed trimmed and in lower case", () => {
		const asked: string[] = [];
		const casey = friend(1, 'Casey', { BMatchesSearchString: (search) => { asked.push(search); return search === 'cas'; } });
		expect(friendMatches(casey, ' Cas ')).toBe(true);
		expect(friendMatches(casey, 'zzz')).toBe(false);
		expect(asked).toEqual(['cas', 'zzz']);
	});

	it("matches on the name when Steam's match is missing or throws", () => {
		expect(friendMatches(friend(1, 'Casey'), 'ASE')).toBe(true);
		expect(friendMatches(friend(1, 'Casey', { BMatchesSearchString: () => { throw new Error('gone'); } }), 'blake')).toBe(false);
	});
});

describe('parseProfileEntry', () => {
	it('reads a SteamID64', () => {
		expect(parseProfileEntry(' 76561198000000001 ')).toEqual({ steamID64: '76561198000000001' });
	});

	it('keeps only the ID of a /profiles/ link', () => {
		expect(parseProfileEntry('https://steamcommunity.com/profiles/76561198000000001/games?tab=all')).toEqual({ steamID64: '76561198000000001' });
		expect(parseProfileEntry('steamcommunity.com/profiles/76561198000000001')).toEqual({ steamID64: '76561198000000001' });
	});

	it('keeps a custom link as a link', () => {
		expect(parseProfileEntry('http://www.steamcommunity.com/id/sam-example/')).toEqual({ profileUrl: 'https://steamcommunity.com/id/sam-example' });
	});

	it('gives null for a name or another site', () => {
		for (const text of ['', 'Sam Example', '1234', 'https://example.com/id/sam', 'https://steamcommunity.com/groups/sam']) {
			expect(parseProfileEntry(text), text).toBeNull();
		}
	});
});

describe('profileLookupAnswer', () => {
	it('reads a SteamID64 as text', () => {
		expect(profileLookupAnswer('{"steamID64":"76561197960287930"}')).toBe('76561197960287930');
	});
	it('reads a missing profile as null', () => {
		expect(profileLookupAnswer('{"missing":true}')).toBeNull();
	});
	it('reads anything else as not known', () => {
		for (const raw of ['{}', '[]', '', 'none', '"none"', '76561197960287930', 76561197960287930, '{"steamID64":76561197960287930}', undefined]) {
			expect(profileLookupAnswer(raw)).toBeUndefined();
		}
	});
});
