import { describe, it, expect } from 'vitest';
import {
  STEAM_CLASS_SETS,
  anySetSelector,
  everySetClassName,
  classNamesOf,
  checkClassSets,
  findSteamUiPackage,
  groupChannelsByPackage,
  type SteamClassSet,
  classSetFromMillennium,
} from './steam-classes';

const set = (since: string, prefix: string): SteamClassSet => ({
  since,
  statsRow: `${prefix}row`,
  bigPictureStatsRow: `${prefix}bprow`,
  gameName: `${prefix}name`,
  stat: `${prefix}stat`,
  playtimeStat: `${prefix}playtime`,
  buttonStat: `${prefix}button`,
  statIcon: [`${prefix}icon`, `${prefix}icon2`],
  statText: `${prefix}text`,
  statLabel: `${prefix}label`,
  statValue: `${prefix}value`,
});

const NEW = set('new', 'n-');
const OLD = set('old', 'o-');

const cssFor = (names: string[]) => names.map((name) => `.${name}{color:red}`).join('');

describe('anySetSelector', () => {
  it('matches the element in any set', () => {
    expect(anySetSelector([NEW, OLD], ['statsRow'])).toBe('.n-row, .o-row');
  });

  it('requires every field of a part on the same element', () => {
    expect(anySetSelector([NEW, OLD], ['stat', 'playtimeStat'])).toBe('.n-stat.n-playtime, .o-stat.o-playtime');
  });

  it('lists a name shared by two sets once', () => {
    expect(anySetSelector([NEW, { ...OLD, statsRow: 'n-row' }], ['statsRow'])).toBe('.n-row');
  });
});

describe('everySetClassName', () => {
  it('joins every set\'s names, including fields with several', () => {
    expect(everySetClassName([NEW, OLD], ['statIcon'])).toBe('n-icon n-icon2 o-icon o-icon2');
  });
});

describe('checkClassSets', () => {
  it('matches the newest set when all its names are present', () => {
    const result = checkClassSets(cssFor(classNamesOf(NEW)), [NEW, OLD]);
    expect(result.matched).toBe('new');
    expect(result.sets[0].missing).toEqual([]);
    expect(result.sets[1].missing.length).toBeGreaterThan(0);
  });

  it('matches an older set on a client without the newest rename', () => {
    expect(checkClassSets(cssFor(classNamesOf(OLD)), [NEW, OLD]).matched).toBe('old');
  });

  it('matches nothing and lists what is missing when one name is gone', () => {
    const names = classNamesOf(NEW).filter((name) => name !== 'n-playtime');
    const result = checkClassSets(cssFor(names), [NEW]);
    expect(result.matched).toBeNull();
    expect(result.sets[0].missing).toEqual(['n-playtime']);
  });

  it('does not count a name that is only part of a longer one', () => {
    const text = cssFor(classNamesOf(NEW)).replace('.n-row{', '.n-row-wide{');
    expect(checkClassSets(text, [NEW]).sets[0].missing).toEqual(['n-row']);
  });

  it('finds names written in JavaScript, and names that start or end with a hyphen', () => {
    const hyphens = { ...NEW, buttonStat: '-VCaHeSjjEY-' };
    const text = classNamesOf(hyphens).map((name) => `className:U(n,\`${name}\`)`).join(';');
    expect(checkClassSets(text, [hyphens]).matched).toBe('new');
  });
});

describe('STEAM_CLASS_SETS', () => {
  it('gives every set a different label, so a check result names one set', () => {
    const labels = STEAM_CLASS_SETS.map((s) => s.since);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('has no empty names', () => {
    for (const s of STEAM_CLASS_SETS) {
      expect(classNamesOf(s).every((name) => /^[\w-]+$/.test(name))).toBe(true);
    }
  });
});

describe('findSteamUiPackage', () => {
  const manifest = `"win64"
{
	"version"		"1797451042"
	"strings_all"
	{
		"file"		"strings_all.zip.aaa"
		"size"		"3991708"
		"sha2"		"bbb"
	}
	"steamui_websrc_all"
	{
		"file"		"steamui_websrc_all.zip.6147"
		"size"		"43485125"
		"sha2"		"87c1"
		"zipvz"		"steamui_websrc_all.zip.vz.716d_29508137"
	}
}`;

  it('reads the UI package and the client version', () => {
    expect(findSteamUiPackage(manifest)).toEqual({ version: '1797451042', file: 'steamui_websrc_all.zip.6147', size: 43485125, sha2: '87c1' });
  });

  it('returns null when the manifest has no UI package', () => {
    expect(findSteamUiPackage(manifest.replace('steamui_websrc_all"', 'renamed"'))).toBeNull();
  });
});

describe('groupChannelsByPackage', () => {
  const pkg = (file: string, version: string) => ({ version, file, size: 1, sha2: 'x' });

  it('puts channels on the same UI files in one group', () => {
    const groups = groupChannelsByPackage([
      { channel: 'stable', uiPackage: pkg('ui.zip.aaa', '1') },
      { channel: 'beta', uiPackage: pkg('ui.zip.aaa', '1') },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].channels).toEqual(['stable', 'beta']);
  });

  it('keeps channels on different UI files apart, in the order given', () => {
    const groups = groupChannelsByPackage([
      { channel: 'stable', uiPackage: pkg('ui.zip.aaa', '1') },
      { channel: 'beta', uiPackage: pkg('ui.zip.bbb', '2') },
    ]);
    expect(groups.map((g) => g.channels)).toEqual([['stable'], ['beta']]);
    expect(groups.map((g) => g.uiPackage.file)).toEqual(['ui.zip.aaa', 'ui.zip.bbb']);
  });

  it('groups by the package, not the client version', () => {
    const groups = groupChannelsByPackage([
      { channel: 'stable', uiPackage: pkg('ui.zip.aaa', '1') },
      { channel: 'beta', uiPackage: pkg('ui.zip.aaa', '2') },
    ]);
    expect(groups).toHaveLength(1);
  });
});

describe('classSetFromMillennium', () => {
  const PLAY_SECTION = {
    GameStatsSection: 'row-',
    PlayBarGameName: 'name-',
    GameStat: 'stat-',
    Playtime: 'playtime-',
    LastPlayed: 'button-',
    GameStatIcon: 'icon-',
    AchievementSVG: 'colour-',
    GameStatRight: 'text-',
    PlayBarLabel: 'label-',
    PlayBarDetailLabel: 'value-',
    Unrelated: 'other-',
  };

  it('builds a set from Millennium\'s names', () => {
    expect(classSetFromMillennium(PLAY_SECTION)).toEqual({
      since: 'Millennium',
      statsRow: 'row-',
      bigPictureStatsRow: 'row-',
      gameName: 'name-',
      stat: 'stat-',
      playtimeStat: 'playtime-',
      buttonStat: 'button-',
      statIcon: ['icon-', 'colour-'],
      statText: 'text-',
      statLabel: 'label-',
      statValue: 'value-',
    });
  });

  it('takes the first name when Millennium gives several', () => {
    expect(classSetFromMillennium({ ...PLAY_SECTION, GameStat: 'stat- extra-' })?.stat).toBe('stat-');
  });

  it('gives nothing when a name is missing, empty or not text', () => {
    const { AchievementSVG: _dropped, ...withoutOne } = PLAY_SECTION;
    expect(classSetFromMillennium(withoutOne)).toBeNull();
    expect(classSetFromMillennium({ ...PLAY_SECTION, GameStat: '' })).toBeNull();
    expect(classSetFromMillennium({ ...PLAY_SECTION, GameStat: true })).toBeNull();
  });

  it('gives nothing when Millennium has no class table', () => {
    expect(classSetFromMillennium(undefined)).toBeNull();
    expect(classSetFromMillennium(null)).toBeNull();
    expect(classSetFromMillennium('nope')).toBeNull();
  });

  it('works with the selector and class name builders beside the listed sets', () => {
    const set = classSetFromMillennium(PLAY_SECTION)!;
    expect(anySetSelector([set, NEW], ['stat', 'playtimeStat'])).toBe('.stat-.playtime-, .n-stat.n-playtime');
    expect(everySetClassName([set, set], ['statIcon'])).toBe('icon- colour-');
  });
});
