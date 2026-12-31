// The class names Gratitude relies on in Steam's Library markup.
//
// Steam generates these names when it builds its UI, and a client update can rename all of them at
// once (it did in December 2026). Gratitude puts the names Millennium gives for the running client
// (classSetFromMillennium) ahead of its own list, STEAM_CLASS_SETS. Each listed set is the names
// from one generation of the client, newest first. Selectors match any set, and the badge gets
// every set's names, so one build of Gratitude works on the stable client, the beta, and a client
// that hasn't updated yet.
//
// The list is still needed when Millennium has no names for the running client, so update it when
// Steam renames them: add a set at the top with the new names (read them from the Library in
// DevTools, the stats row under a game's Play button) and keep the older sets while clients that
// use them are still around. `npm run test:steam-classes` checks the sets against Steam's files.

export interface SteamClassSet {
  // When the Steam client started using these names
  since: string;
  // The row of stats under the Play button (Last Played, Play Time, Achievements) on the desktop
  statsRow: string;
  // The same row in Big Picture
  bigPictureStatsRow: string;
  // The game's title next to the Play button
  gameName: string;
  // One stat in the row
  stat: string;
  // Added to the Play Time stat
  playtimeStat: string;
  // Added to stats that can be clicked
  buttonStat: string;
  // Inside a stat: the icon's box, the box around the two lines of text, and the two lines
  // The second statIcon name is the one that sets the icon's colour
  statIcon: string[];
  statText: string;
  statLabel: string;
  statValue: string;
}

export const STEAM_CLASS_SETS: SteamClassSet[] = [
  {
    since: 'December 2026',
    statsRow: 'DX26wbzR1iU-',
    bigPictureStatsRow: 'DX26wbzR1iU-',
    gameName: 'nottVSCFmRA-',
    stat: 'pcJlQbCSw0s-',
    playtimeStat: 'lMK7gi3by4c-',
    buttonStat: '-VCaHeSjjEY-',
    statIcon: ['mm2G4jPX0l0-', '_8UtT01H9PIw-'],
    statText: 'gQw-04bIsx0-',
    statLabel: 'uTs6uvkNsJc-',
    statValue: '_2a1N51LfkC0-',
  },
  {
    since: 'before December 2026',
    statsRow: '_1mDAVT4sTzFRwJtlKCw2Ws',
    bigPictureStatsRow: 'zjtAIAWI6HE0oCtJzw6Qt',
    gameName: '_3rpUkswF6xc_ste4Ros_xM',
    stat: '_1kiZKVbDe-9Ikootk57kpA',
    playtimeStat: '_1aKegVl9_lSdNAyWYZQlr9',
    buttonStat: '_3pS8kMrtScuY1Qf-W8tmRV',
    statIcon: ['_1tIg-QIrwMNtCm7NcYADyi', 'k-QNT9kzOEOvG0U_kGmwr'],
    statText: '_3m_zjRTQBqcfzCjXLXUHcR',
    statLabel: '_34lrt5-Fc3usZU6trA1P0-',
    statValue: '_2TYVGoD27ZMfjRirKQNLfk',
  },
];

// Which entry of playSectionClasses, from Millennium's SDK, fills each field of a set. Millennium's
// maintainers keep that table up to date for all plugins and themes.
const MILLENNIUM_NAMES = {
  statsRow: 'GameStatsSection',
  bigPictureStatsRow: 'GameStatsSection',
  gameName: 'PlayBarGameName',
  stat: 'GameStat',
  playtimeStat: 'Playtime',
  buttonStat: 'LastPlayed',
  statIcon: ['GameStatIcon', 'AchievementSVG'],
  statText: 'GameStatRight',
  statLabel: 'PlayBarLabel',
  statValue: 'PlayBarDetailLabel',
} satisfies Omit<SteamClassSet, 'since'>;

// Null unless Millennium has every name, as on an older Millennium or just after a Steam update it
// hasn't caught up with. An empty name would make the selectors invalid.
export function classSetFromMillennium(playSectionClasses: unknown): SteamClassSet | null {
  if (typeof playSectionClasses !== 'object' || playSectionClasses === null) return null;
  const classes = playSectionClasses as Record<string, unknown>;
  const classFor = (name: string): string => {
    const value = classes[name];
    return typeof value === 'string' ? (value.trim().split(/\s+/)[0] ?? '') : '';
  };
  const set: Record<string, string | string[]> = { since: 'Millennium' };
  for (const [field, names] of Object.entries(MILLENNIUM_NAMES)) {
    const found = Array.isArray(names) ? names.map(classFor) : classFor(names);
    if (Array.isArray(found) ? found.includes('') : found === '') return null;
    set[field] = found;
  }
  return set as unknown as SteamClassSet;
}

type ClassField = Exclude<keyof SteamClassSet, 'since'>;

const namesOf = (set: SteamClassSet, field: ClassField): string[] => {
  const value = set[field];
  return Array.isArray(value) ? value : [value];
};

const unique = <T>(items: T[]): T[] => [...new Set(items)];

// A selector matching the element in any set. Each part is one or more fields that must all be on
// the element: anySetSelector(sets, ['stat', 'playtimeStat']) is ".a.b, .c.d".
export function anySetSelector(sets: SteamClassSet[], fields: ClassField[]): string {
  return unique(sets.map((set) => fields.flatMap((field) => namesOf(set, field)).map((name) => `.${name}`).join(''))).join(', ');
}

// Every set's names for these fields, as a className. Names from a generation the running client
// doesn't use match no styles, so they do nothing.
export function everySetClassName(sets: SteamClassSet[], fields: ClassField[]): string {
  return unique(sets.flatMap((set) => fields.flatMap((field) => namesOf(set, field)))).join(' ');
}

export function classNamesOf(set: SteamClassSet): string[] {
  const fields = (Object.keys(set) as (keyof SteamClassSet)[]).filter((field): field is ClassField => field !== 'since');
  return unique(fields.flatMap((field) => namesOf(set, field)));
}

export interface ClassSetCheck {
  since: string;
  missing: string[];
}

export interface ClassCheckResult {
  // The newest set whose names are all in Steam's files, or null when none is
  matched: string | null;
  sets: ClassSetCheck[];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Checks each set against the text of Steam's UI files (its CSS and JavaScript together). A name
// counts only as a whole class name, not as part of a longer one.
export function checkClassSets(steamUiText: string, sets: SteamClassSet[] = STEAM_CLASS_SETS): ClassCheckResult {
  const has = (name: string) => new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`).test(steamUiText);
  const checks = sets.map((set) => ({ since: set.since, missing: classNamesOf(set).filter((name) => !has(name)) }));
  return { matched: checks.find((check) => check.missing.length === 0)?.since ?? null, sets: checks };
}

export interface SteamUiPackage {
  // The Steam client version the manifest describes
  version: string | null;
  file: string;
  size: number;
  sha2: string;
}

// Finds the package holding Steam's UI files in a client update manifest (Valve's text format, as
// served at client-update.steamstatic.com/steam_client_win64).
export function findSteamUiPackage(manifest: string): SteamUiPackage | null {
  const block = manifest.match(/"steamui_websrc_all"\s*\{([^}]*)\}/)?.[1];
  if (!block) return null;
  const field = (text: string, name: string) => text.match(new RegExp(`"${name}"\\s+"([^"]*)"`))?.[1] ?? null;
  const file = field(block, 'file');
  const size = Number(field(block, 'size'));
  const sha2 = field(block, 'sha2');
  if (!file || !sha2 || !Number.isFinite(size) || size <= 0) return null;
  return { version: field(manifest, 'version'), file, size, sha2 };
}

export interface SharedSteamUiPackage<Channel extends string> {
  uiPackage: SteamUiPackage;
  // Every channel whose client ships this package, in the order they were given
  channels: Channel[];
}

// Groups Steam's release channels by the UI package their client ships. Valve names a package
// after its contents, so channels on the same UI files name the same file, and it only needs
// downloading and checking once.
export function groupChannelsByPackage<Channel extends string>(
  packages: { channel: Channel; uiPackage: SteamUiPackage }[],
): SharedSteamUiPackage<Channel>[] {
  const groups = new Map<string, SharedSteamUiPackage<Channel>>();
  for (const { channel, uiPackage } of packages) {
    const group = groups.get(uiPackage.file);
    if (group) group.channels.push(channel);
    else groups.set(uiPackage.file, { uiPackage, channels: [channel] });
  }
  return [...groups.values()];
}
