// Builds the badge's class names and DOM selectors from a list of class sets. This is separate from
// frontend/types.ts because that imports Millennium's SDK, which can't be loaded outside Steam, and
// tools/badge-sweep.mjs needs the selectors under Node.

import { anySetSelector, everySetClassName, type SteamClassSet } from './steam-classes.ts';

// The names of Steam's main and Big Picture windows
export const POPUPS = {
  main: 'SP Desktop_uid0',
  bigPicture: 'SP BPM_uid0',
};

// The class names for the badge's parts, so it looks like one of Steam's stats
export function uiClassesFor(sets: SteamClassSet[]) {
  return {
    iconContainer: everySetClassName(sets, ['statIcon']),
    textContainer: everySetClassName(sets, ['statText']),
    label: everySetClassName(sets, ['statLabel']),
    value: everySetClassName(sets, ['statValue']),
    displayContainer: everySetClassName(sets, ['stat', 'buttonStat']),
  };
}

// Selectors for the desktop Library and Big Picture: the game name, the stats row, the Play Time stat
// and any stat
export function selectorsFor(sets: SteamClassSet[]) {
  const gameName = anySetSelector(sets, ['gameName']);
  const playtimeTooltip = anySetSelector(sets, ['stat', 'playtimeStat']);
  const stat = anySetSelector(sets, ['stat']);
  return {
    standard: { gameName, tooltipContainer: anySetSelector(sets, ['statsRow']), playtimeTooltip, stat },
    bigPicture: { gameName, tooltipContainer: anySetSelector(sets, ['bigPictureStatsRow']), playtimeTooltip, stat },
  };
}
