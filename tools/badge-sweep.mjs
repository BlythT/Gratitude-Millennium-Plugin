#!/usr/bin/env node
// Checks the Gifted badge in the running Steam client, game by game.
//
// Opens each gifted game's Library page and checks that the badge shows with the cached gift date,
// appears once, sits after Play Time, that its icon lines up with Steam's stat icons and sits
// on the text baseline, and that its icon, label, date and box have the same colours, fonts and
// size as one of Steam's own stats. As controls, a sample of non-gifted games, games borrowed through Family
// Sharing and non-Steam games must show no badge.
//
// It also times how the badge renders: how many frames (and ms) after Steam's stats row appears its
// container is inserted and its content drawn. 0 frames means the badge appears in the same frame
// as the page, with no pop-in. Frames are only counted while Steam's window is being drawn (not
// minimised or fully covered); otherwise only milliseconds are reported and pop-in isn't checked.
//
// Pages are opened with Steam's own navigator, so the Steam window isn't focused and you can keep
// typing elsewhere while it runs. That holds for the desktop Library; with --big-picture the sweep
// opens Big Picture mode (full screen) if it isn't open, checks the games there, and closes it after
// if it opened it. Big Picture keeps the same stats row between games, so there it also checks that
// no badge is left over from the previous game. Big Picture doesn't draw the stat icons (even
// Steam's own have no size), so the icon alignment checks only run on the desktop.
//
// Needs Node 22 or later (for its built-in WebSocket), and Steam running with Gratitude installed
// and CEF remote debugging enabled: create an empty `.cef-enable-remote-debugging` file in the Steam
// folder before launching Steam (Steam deletes it on startup). DevTools is then at
// http://127.0.0.1:8080. Close any DevTools window attached to Steam first: an attached target
// can't be connected to.
//
// Usage: npm run test:badges -- --cache "<Steam>/millennium/data/gratitude/gratitude_cache.json"
//   --account <id>     Steam account ID in the cache (default: the only one in it)
//   --only <ids>       Comma-separated app IDs to check instead of every gifted game (no controls)
//   --controls <n>     Non-gifted and borrowed games to check for no badge (default 5 of each)
//   --devtools <url>   CEF DevTools address (default http://127.0.0.1:8080)
//   --timeout <ms>     How long to wait for each page to open (default 15000)
//   --max-popin-frames <n>  Frames the badge may trail Steam's stats row by (default 0: same frame)
//   --big-picture      Check Big Picture mode instead of the desktop Library
//   --json             Print results as JSON
//
// Expected badges come from Steam's license list (licenses_print) where it can tell, as in the
// plugin, and the sweep fails if that list's format looks changed (see npm run test:license-list).
//
// Exit codes: 0 every check passed; 1 a check failed, a page didn't open, or the license list's
// format looks changed; 2 the sweep couldn't run (bad arguments, no Steam, nothing to check).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { STEAM_CLASS_SETS } from '../lib/steam-classes.ts';
import { selectorsFor, POPUPS } from '../lib/steam-selectors.ts';
import { chooseLicenseByDate } from '../lib/license-by-date.ts';
import { giftVerdictForApp, formatLicenseDate, checkLicensesPrintFormat } from '../lib/client-licenses.ts';
import { captureLicensesPrint } from './license-list-capture.mjs';
import { resolveLanguage, translate } from '../lib/i18n/index.ts';

// The plugin's own list only: Millennium's class table is available only inside Steam
const SELECTORS = selectorsFor(STEAM_CLASS_SETS);

const GIFT = 'Gift/Guest Pass';

const POLL_MS = 30;
const EMPTY_GRACE_MS = 250;
const SETTLE_TIMEOUT_MS = 2500;
const NAV_ATTEMPT_MS = 3000;
const EVALUATE_TIMEOUT_MS = 5000;
const CONNECT_TIMEOUT_MS = 5000;
const BIG_PICTURE_OPEN_TIMEOUT_MS = 15000;
// Big Picture finishes drawing its first page a moment after its window appears
const BIG_PICTURE_SETTLE_MS = 2000;

// Each Steam window the sweep can check: Steam's name for its popup (its DevTools page title is
// translated, so the sweep asks Steam for it), the navigator that drives it,
// its selectors, whether it draws the stat icons (so a badge isn't finished until its icon is),
// and whether it keeps the same stats row from one game to the next
const MODES = {
	desktop: { label: 'the desktop Library', popup: POPUPS.main, navigator: 'MainWindowInstance', selectors: SELECTORS.standard, drawsIcons: true, reusesRow: false },
	bigPicture: { label: 'Big Picture', popup: POPUPS.bigPicture, navigator: 'GamepadUIMainWindowInstance', selectors: SELECTORS.bigPicture, drawsIcons: false, reusesRow: true },
};
// The timing observer in Steam's window stops itself after this, even if the sweep dies
const TIMING_SELF_STOP_MS = 30000;

class UsageError extends Error {}

function parseArgs(argv) {
	const options = {
		cachePath: path.resolve('backend/gratitude_cache.json'),
		account: null,
		only: null,
		controls: 5,
		devtools: 'http://127.0.0.1:8080',
		timeoutMs: 15000,
		maxPopinFrames: 0,
		json: false,
		bigPicture: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const value = () => {
			const v = argv[++i];
			if (v === undefined || v.startsWith('--')) throw new UsageError(`${arg} needs a value`);
			return v;
		};
		const count = () => {
			const v = value();
			if (!/^\d+$/.test(v)) throw new UsageError(`${arg} must be a whole number, not "${v}"`);
			return Number(v);
		};
		if (arg === '--cache') options.cachePath = path.resolve(value());
		else if (arg === '--account') options.account = value();
		else if (arg === '--only') {
			options.only = value().split(',').map((s) => s.trim()).filter(Boolean);
			const bad = options.only.find((id) => !/^\d+$/.test(id));
			if (bad || !options.only.length) throw new UsageError(`--only takes comma-separated app IDs, not "${bad ?? ''}"`);
		}
		else if (arg === '--controls') options.controls = count();
		else if (arg === '--devtools') options.devtools = value();
		else if (arg === '--timeout') options.timeoutMs = count();
		else if (arg === '--max-popin-frames') options.maxPopinFrames = count();
		else if (arg === '--json') options.json = true;
		else if (arg === '--big-picture') options.bigPicture = true;
		else throw new UsageError(`Unknown argument: ${arg}`);
	}
	return options;
}

const withTimeout = (promise, ms, message) => Promise.race([
	promise,
	new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
]);

// One DevTools connection per page target, reused for every evaluation
async function connect(target) {
	if (!target.webSocketDebuggerUrl) {
		throw new Error(`Steam's "${target.title}" page can't be connected to. Close any DevTools window attached to Steam and run again.`);
	}
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await withTimeout(new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = () => reject(new Error(`Could not connect to ${target.title}`));
	}), CONNECT_TIMEOUT_MS, `Connecting to ${target.title} timed out`);
	let nextId = 0;
	const pending = new Map();
	ws.onmessage = (event) => {
		const message = JSON.parse(event.data);
		pending.get(message.id)?.(message);
		pending.delete(message.id);
	};
	return {
		async evaluate(expression) {
			const id = ++nextId;
			const reply = await new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error(`Steam didn't answer within ${EVALUATE_TIMEOUT_MS} ms (${target.title})`));
				}, EVALUATE_TIMEOUT_MS);
				pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
				ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
			});
			const result = reply.result?.result;
			if (reply.result?.exceptionDetails || result?.subtype === 'error') {
				throw new Error(result?.description ?? JSON.stringify(reply.result?.exceptionDetails));
			}
			return result?.value;
		},
		close: () => ws.close(),
	};
}

async function listTargets(devtools) {
	try {
		const response = await fetch(`${devtools}/json/list`, { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
		return await response.json();
	} catch {
		throw new Error(`No DevTools at ${devtools}. Launch Steam with .cef-enable-remote-debugging in the Steam folder.`);
	}
}

const findPage = (list, title) => list.find((t) => t.type === 'page' && t.title === title);

// The DevTools page of one of Steam's windows, or undefined when it isn't open. Window titles are
// translated ("Modalità Big Picture di Steam"), so the title comes from Steam's popup manager.
async function findWindow(devtools, shared, mode) {
	const title = await shared.evaluate(`window.g_PopupManager?.GetExistingPopup?.(${JSON.stringify(mode.popup)})?.m_popup?.document?.title ?? null`);
	return title ? findPage(await listTargets(devtools), title) : undefined;
}

async function findShared(devtools) {
	const shared = (await listTargets(devtools)).find((t) => t.title === 'SharedJSContext');
	if (!shared) throw new Error("Steam's SharedJSContext was not found. Is Steam running?");
	return shared;
}

async function findMain(devtools, shared) {
	const main = await findWindow(devtools, shared, MODES.desktop);
	if (!main) throw new Error("Steam's main window was not found. Is the Steam window open?");
	return main;
}

const BIG_PICTURE_URL = (action) => `window.SteamClient.URL.ExecuteSteamURL('steam://${action}/bigpicture'); true`;

// Returns Big Picture's window, opening Big Picture if needed. onOpening runs as soon as the sweep
// asks Steam to open it, so the caller can close it again even if the sweep stops while waiting;
// Big Picture is only closed if it wasn't open before.
async function openBigPicture(devtools, shared, onOpening) {
	const existing = await findWindow(devtools, shared, MODES.bigPicture);
	if (existing) return existing;
	onOpening();
	await shared.evaluate(BIG_PICTURE_URL('open'));
	const deadline = Date.now() + BIG_PICTURE_OPEN_TIMEOUT_MS;
	while (Date.now() < deadline) {
		await sleep(250);
		const target = await findWindow(devtools, shared, MODES.bigPicture);
		if (target) {
			await sleep(BIG_PICTURE_SETTLE_MS);
			return target;
		}
	}
	throw new Error(`Big Picture didn't open within ${BIG_PICTURE_OPEN_TIMEOUT_MS / 1000}s.`);
}

// Page-side helpers shared by the probe and the timing observer. A game's page is identified by
// the icon next to its title, or in Big Picture, whose icon has no App ID, by the window's route.
// The stats rows, Gratitude containers and title from before the current navigation are recorded
// in window.__gratitudeSweep and ignored, so a badge left from the previous game can't pass as the
// new game's. Desktop builds a new stats row for each game; Big Picture keeps the same one between
// games, so there a kept row counts as this game's once the title has changed. On the desktop the
// new title can appear before the new row, so only a new row counts. String.raw keeps the page
// script's backslashes (\n, \d) as written.
const PAGE_HELPERS = (mode) => String.raw`
	const sel = ${JSON.stringify(mode.selectors)};
	const reusesRow = ${mode.reusesRow};
	const last = (selector) => { const all = document.querySelectorAll(selector); return all[all.length - 1] || null; };
	const title = () => (last(sel.gameName)?.textContent || '').trim();
	const openAppId = () => {
		const src = last(sel.gameName)?.parentElement?.querySelector('img[src]')?.getAttribute('src') || '';
		const fromIcon = (src.match(/\/(?:apps|assets)\/(\d+)\//i) || [])[1];
		if (fromIcon) return fromIcon;
		const store = (window.opener || window).SteamUIStore?.WindowStore;
		const route = store?.GetWindowInstanceFromWindow?.(window)?.History?.location?.pathname || '';
		return (route.match(/\/library\/app\/(\d+)/) || [])[1] || null;
	};
	const before = window.__gratitudeSweep;
	const freshRow = () => {
		const row = last(sel.tooltipContainer);
		if (!row) return null;
		return !before?.rows.has(row) || (reusesRow && title() !== before.title) ? row : null;
	};
	const freshContainers = (row) => row ? [...row.querySelectorAll('#injection-gifted-badge')].filter((c) => !before?.containers.has(c)) : [];
`;

// Runs in the game's window before each navigation: records what belongs to the previous page
const MARK_OLD = (mode) => String.raw`(() => {
	${PAGE_HELPERS(mode)}
	window.__gratitudeSweep = {
		rows: new WeakSet(document.querySelectorAll(sel.tooltipContainer)),
		containers: new WeakSet(document.querySelectorAll('#injection-gifted-badge')),
		title: title(),
	};
	return true;
})()`;

// Runs in the game's window: reports the open game and everything the checks need about its badge
const PAGE_PROBE = (mode) => String.raw`(() => {
	${PAGE_HELPERS(mode)}
	const round = (n) => Math.round(n * 10) / 10;
	const row = freshRow();
	const containers = freshContainers(row);
	const badge = containers.find((b) => b.innerText.trim()) || containers[0] || null;
	// The badge's siblings: the stats row on the desktop, a section inside it in Big Picture
	const children = badge?.parentElement ? [...badge.parentElement.children] : [];
	const firstLine = (el) => (el.innerText || '').split('\n')[0].trim().toUpperCase();
	const playtime = children.find((el) => el.matches(sel.playtimeTooltip));
	// Steam's MiniAchievements class doesn't change with the client's language; its label does
	const achievements = children.find((el) => el.classList.contains('MiniAchievements') || firstLine(el) === 'ACHIEVEMENTS');
	const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.height ? [round(b.top), round(b.bottom)] : null; };
	const shapeBottom = (svg) => {
		const rs = svg ? [...svg.querySelectorAll('path, circle, rect, polygon')].filter((p) => p.getAttribute('fill') !== 'none').map((p) => p.getBoundingClientRect()).filter((b) => b.height) : [];
		return rs.length ? round(Math.max(...rs.map((b) => b.bottom))) : null;
	};
	const baseline = (el) => {
		if (!el) return null;
		const marker = document.createElement('span');
		marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
		el.appendChild(marker);
		const y = marker.getBoundingClientRect().bottom;
		marker.remove();
		return round(y);
	};
	const textLines = badge ? [...badge.querySelectorAll('div')].filter((d) => !d.children.length && d.textContent.trim()) : [];
	const badgeSvg = badge?.querySelector('svg') || null;
	const steamSvg = badge?.parentElement ? [...badge.parentElement.querySelectorAll('svg')].find((svg) => !badge.contains(svg)) : null;
	const colorOf = (el) => (el ? getComputedStyle(el).color : null);
	// The badge should look like one of Steam's stats: its label and date are compared with
	// Play Time's, or with another two-line stat when the game has no Play Time. Its box is
	// compared with a stat that has an icon, as stats without one are shorter.
	const leaves = (el) => (el ? [...el.querySelectorAll('div')].filter((d) => !d.children.length && d.textContent.trim()) : []);
	const steamStat = playtime || children.find((el) => el !== badge && el !== achievements && leaves(el).length === 2) || null;
	const steamLines = leaves(steamStat);
	const steamIconStat = [playtime, achievements].find((el) => el?.querySelector('svg')) || null;
	const statBox = (el) => (el ? (el.matches(sel.stat) ? el : el.querySelector(sel.stat)) : null);
	const TEXT_STYLE = ['color', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-transform', 'line-height'];
	const BOX_STYLE = ['height', 'padding-top', 'padding-bottom', 'margin-top', 'margin-bottom', 'align-items'];
	const styleDiffs = (part, ours, steams, properties) => {
		if (!ours || !steams) return [];
		const a = getComputedStyle(ours);
		const b = getComputedStyle(steams);
		return properties.filter((p) => a.getPropertyValue(p) !== b.getPropertyValue(p))
			.map((p) => part + ' ' + p + ' ' + a.getPropertyValue(p) + " differs from Steam's " + b.getPropertyValue(p));
	};
	return JSON.stringify({
		name: title(),
		appId: openAppId(),
		freshRow: !!row,
		injected: containers.length > 0,
		badgeCount: [...document.querySelectorAll('#injection-gifted-badge')].filter((b) => b.innerText.trim()).length,
		badgeText: badge ? badge.innerText.replace(/\s+/g, ' ').trim() : '',
		hasPlaytime: !!playtime,
		badgeFollowsPlaytime: !!playtime && playtime.nextElementSibling === badge,
		iconBox: box(badgeSvg),
		achievementsIconBox: box(achievements?.querySelector('svg')),
		iconBottom: shapeBottom(badgeSvg),
		iconColor: colorOf(badgeSvg),
		steamIconColor: colorOf(steamSvg),
		styleDiffs: [
			...styleDiffs('label', textLines[0], steamLines[0], TEXT_STYLE),
			...styleDiffs('date', textLines[1], steamLines[1], TEXT_STYLE),
			...styleDiffs('box', statBox(badge), statBox(steamIconStat), BOX_STYLE),
		],
		textBaseline: baseline(textLines[1]),
	});
})()`;

// Navigates the Library without bringing the Steam window to the front, so the sweep can run
// while you type in another window. window.open("steam://nav/...") would steal keyboard focus.
const navigate = (mode, route) => `(() => {
	const main = window.SteamUIStore?.WindowStore?.${mode.navigator};
	if (typeof main?.NavigateWithoutChangingFocus !== 'function') return false;
	main.NavigateWithoutChangingFocus(${JSON.stringify(route)});
	return true;
})()`;

// Armed in the game's window before each navigation, after MARK_OLD. A MutationObserver notes
// when the target game's stats row, a new Gratitude container in it, and the badge's content first
// appear, each with
// performance.now() and a count of the window's animation frames. Gratitude's own observer was
// registered first, so when it renders synchronously its badge is already there when this one runs.
// It also watches src changes, in case Steam reuses the header icon instead of replacing it.
const ARM_TIMING = (mode, appId) => String.raw`(() => {
	window.__gratitudeSweepTiming?.stop();
	${PAGE_HELPERS(mode)}
	const target = ${JSON.stringify(String(appId))};
	const st = { frames: 0, framesAvailable: false, row: null, container: null, badge: null };
	let running = true;
	const tick = () => { if (!running) return; st.frames++; st.framesAvailable = true; requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
	const mark = () => ({ t: performance.now(), frame: st.frames });
	const check = () => {
		if (openAppId() !== target) return;
		const row = freshRow();
		if (!row) return;
		st.row ??= mark();
		const container = freshContainers(row)[0];
		if (container) st.container ??= mark();
		if (container && container.innerText.trim()) st.badge ??= mark();
	};
	const observer = new MutationObserver(check);
	observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src'] });
	const stop = () => { running = false; observer.disconnect(); };
	setTimeout(stop, ${TIMING_SELF_STOP_MS});
	window.__gratitudeSweepTiming = { st, stop };
	return true;
})()`;

const READ_TIMING = `(() => {
	const timing = window.__gratitudeSweepTiming;
	if (!timing) return 'null';
	timing.stop();
	const { st } = timing;
	const gap = (a, b) => (a && b ? { ms: Math.round((b.t - a.t) * 10) / 10, frames: b.frame - a.frame } : null);
	return JSON.stringify({
		framesAvailable: st.framesAvailable,
		rowToContainer: gap(st.row, st.container),
		containerToBadge: gap(st.container, st.badge),
		rowToBadge: gap(st.row, st.badge),
	});
})()`;

const STOP_TIMING = 'window.__gratitudeSweepTiming?.stop(); true';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function probePage(mode, main) {
	return JSON.parse(await main.evaluate(PAGE_PROBE(mode)));
}

// Navigates and waits until the page shows appId with a stats row it rendered for this visit.
// A navigation that doesn't take is sent again until the deadline.
async function openPage(mode, shared, main, appId, deadline) {
	let page = null;
	while (Date.now() < deadline) {
		if (!(await shared.evaluate(navigate(mode, `/library/app/${appId}`)))) {
			throw new Error(`Steam's navigator (SteamUIStore.WindowStore.${mode.navigator}) is unavailable.`);
		}
		const attemptDeadline = Math.min(deadline, Date.now() + NAV_ATTEMPT_MS);
		while (Date.now() < attemptDeadline) {
			page = await probePage(mode, main);
			if (page.appId === String(appId) && page.freshRow) return { opened: true, page };
			await sleep(POLL_MS);
		}
	}
	return { opened: false, page };
}

// Opens a game's page, waits until its badge has rendered, and probes it. Polling runs in Node:
// timers inside a background Steam window are throttled to as little as once a minute. A gifted
// game finishes as soon as its date shows; a game with no badge finishes once Gratitude's
// container has been on the page for EMPTY_GRACE_MS and is still empty (the badge renders within a
// frame of its container).
async function openAndProbe(mode, shared, main, appId, expectDate, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	// Already showing this game: go to the Library home first, so the game's page renders anew and
	// both the checks and the timing see this visit, not an earlier one
	if ((await probePage(mode, main)).appId === String(appId)) {
		await shared.evaluate(navigate(mode, '/library/home'));
		const leaveDeadline = Math.min(deadline, Date.now() + NAV_ATTEMPT_MS);
		while (Date.now() < leaveDeadline && (await probePage(mode, main)).appId === String(appId)) await sleep(POLL_MS);
	}

	await main.evaluate(MARK_OLD(mode));
	await main.evaluate(ARM_TIMING(mode, appId));
	try {
		const { opened, page: openedPage } = await openPage(mode, shared, main, appId, deadline);
		if (!opened) return { opened, page: openedPage, timing: null };

		let page = openedPage;
		const settleDeadline = Date.now() + SETTLE_TIMEOUT_MS;
		let emptySince = null;
		while (Date.now() < settleDeadline) {
			if (expectDate !== null && page.badgeText.includes(expectDate) && (page.iconBox || !mode.drawsIcons)) break;
			if (expectDate === null && page.badgeText) break;
			if (expectDate === null && page.injected) {
				emptySince ??= Date.now();
				if (Date.now() - emptySince >= EMPTY_GRACE_MS) break;
			}
			await sleep(POLL_MS);
			page = await probePage(mode, main);
		}
		const timing = JSON.parse(await main.evaluate(READ_TIMING));
		return { opened, page, timing };
	} finally {
		// Never leave the observer and frame loop running in Steam's window
		await main.evaluate(STOP_TIMING).catch(() => {});
	}
}

// "same frame", "+2 frames, 35ms", or "35ms" when frames couldn't be counted
function describeTiming(timing) {
	const gap = timing?.rowToBadge;
	if (!gap) return '';
	if (!timing.framesAvailable) return `${gap.ms}ms`;
	return gap.frames === 0 ? `same frame, ${gap.ms}ms` : `+${gap.frames} frame${gap.frames === 1 ? '' : 's'}, ${gap.ms}ms`;
}

const close = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

function checkGifted(page, license, timing, maxPopinFrames) {
	const problems = [];
	const gap = timing?.rowToBadge;
	if (gap && timing.framesAvailable && gap.frames > maxPopinFrames) {
		const parts = [timing.rowToContainer && `container +${timing.rowToContainer.frames}f`, timing.containerToBadge && `render +${timing.containerToBadge.frames}f`].filter(Boolean);
		problems.push(`popped in ${gap.frames} frame${gap.frames === 1 ? '' : 's'} (${gap.ms}ms) after the stats row (${parts.join(', ')})`);
	}
	if (page.badgeCount !== 1) problems.push(`${page.badgeCount} badges shown`);
	// The label and date are in the client's language (license.shownLabel / shownDate)
	if (!page.badgeText.toLocaleUpperCase().includes(license.shownLabel.toLocaleUpperCase())) {
		problems.push(`no ${license.shownLabel} badge (shows "${page.badgeText || 'nothing'}")`);
	} else if (!page.badgeText.includes(license.shownDate)) {
		problems.push(`date "${page.badgeText}" doesn't match ${license.shownDate}`);
	}
	if (page.hasPlaytime && !page.badgeFollowsPlaytime) problems.push('not right after Play Time');
	if (page.achievementsIconBox && page.iconBox
		&& !(close(page.iconBox[0], page.achievementsIconBox[0], 0.5) && close(page.iconBox[1], page.achievementsIconBox[1], 0.5))) {
		problems.push(`icon box ${page.iconBox.join('-')} differs from Achievements ${page.achievementsIconBox.join('-')}`);
	}
	if (page.iconBox && page.steamIconColor && page.iconColor !== page.steamIconColor) {
		problems.push(`icon colour ${page.iconColor} differs from Steam's ${page.steamIconColor}`);
	}
	problems.push(...(page.styleDiffs || []));
	if (page.iconBottom !== null && page.textBaseline !== null && !close(page.iconBottom, page.textBaseline, 1.5)) {
		problems.push(`icon bottom ${page.iconBottom} is off the text baseline ${page.textBaseline}`);
	}
	return problems;
}

// badgeCount covers the whole window, so a badge left over from the previous game fails too
function checkNoBadge(page) {
	if (page.badgeText) return [`shows a badge: "${page.badgeText}"`];
	return page.badgeCount ? ['a badge from another game is still shown'] : [];
}

// One line on how the badges rendered across the run, so pop-in regressions stand out
function renderSummary(results) {
	const timed = results.filter((r) => r.kind === 'gifted' && r.timing?.rowToBadge);
	if (!timed.length) return 'Render timing: no gifted badges were timed.';
	const ms = timed.map((r) => r.timing.rowToBadge.ms).sort((a, b) => a - b);
	const median = ms[Math.floor(ms.length / 2)];
	const max = ms[ms.length - 1];
	const framed = timed.filter((r) => r.timing.framesAvailable);
	let frames = 'frames not counted (Steam\'s window wasn\'t being drawn), so pop-in wasn\'t checked';
	if (framed.length) {
		const sameFrame = framed.filter((r) => r.timing.rowToBadge.frames === 0).length;
		const maxFrames = Math.max(...framed.map((r) => r.timing.rowToBadge.frames));
		frames = `${sameFrame}/${framed.length} in the same frame as the stats row (max +${maxFrames} frames)`;
		if (framed.length < timed.length) frames += `; ${timed.length - framed.length} not frame-counted`;
	}
	return `Render timing: ${frames}; median ${median}ms, max ${max}ms after the row.`;
}

// Reads the Steam client's license list the way Gratitude does, and checks its format. Returns
// the licenses (or null when it couldn't be read) and any format problems, which fail the sweep:
// expected badges built from a misread list would make the checks meaningless.
async function readClientLicenses(shared) {
	const text = await captureLicensesPrint((expression) => shared.evaluate(expression));
	if (text === null) return { client: null, problems: ['licenses_print printed nothing within 15s.'] };
	const check = checkLicensesPrintFormat(text);
	return { client: check.licenses.length ? check.licenses : null, problems: check.problems };
}

// The license each game's badge should show, chosen the way the badge chooses it: Steam's license
// list when it can tell, otherwise the license the sync matched by name, checked against Steam's
// own date for when the user got the game. Games only the license list knows were gifted (their
// license name looked nothing like the game) are added.
async function expectedLicenses(shared, licenses) {
	const { client, problems } = await readClientLicenses(shared);
	const ids = Object.keys(licenses.byAppId ?? {});
	if (client) {
		const owned = new Set(JSON.parse(await shared.evaluate(`JSON.stringify((window.appStore?.allApps || []).filter((a) => a.app_type === 1 && !a.owner_account_id).map((a) => String(a.appid)))`)));
		for (const license of client) {
			if (license.active && !license.borrowed && license.method === 'Guest Pass') {
				for (const appId of license.appIds) if (owned.has(String(appId)) && !ids.includes(String(appId))) ids.push(String(appId));
			}
		}
	}
	const overviews = JSON.parse(await shared.evaluate(`JSON.stringify(${JSON.stringify(ids)}.map((id) => {
		const o = window.appStore?.GetAppOverviewByAppID(Number(id));
		return [o?.rt_purchased_time ?? null, o?.display_name ?? null];
	}))`));
	const byName = new Map(Object.entries(licenses.byName ?? {}));
	const expected = {};
	ids.forEach((id, i) => {
		const [purchasedTime, name] = overviews[i];
		const synced = licenses.byAppId[id];
		const verdict = client ? giftVerdictForApp(client, Number(id)) : null;
		if (verdict?.gifted && verdict.license.purchasedTime) {
			expected[id] = { date: formatLicenseDate(verdict.license.purchasedTime), acquisition: GIFT, name };
		} else if (verdict && !verdict.gifted) {
			expected[id] = { ...(synced ?? {}), acquisition: 'not a gift (Steam license list)' };
		} else {
			const chosen = chooseLicenseByDate(purchasedTime, synced, byName, name)?.data ?? synced;
			if (chosen) expected[id] = chosen;
		}
	});
	console.log(client ? `Expected badges from Steam's license list (${client.length} licenses), with the licenses page for the rest.` : "Steam's license list couldn't be read; expected badges from the licenses page.");
	return { expected, formatProblems: problems };
}

async function sweep(mode, options, account, licenses, shared, main) {
	const { expected: byAppId, formatProblems } = await expectedLicenses(shared, licenses);
	if (formatProblems.length && !options.json) {
		console.log(`Steam's license list doesn't read as expected (npm run test:license-list for details):\n${formatProblems.map((p) => `  - ${p}`).join('\n')}`);
	}
	const borrowed = JSON.parse(await shared.evaluate(`JSON.stringify((window.appStore?.allApps || [])
		.filter((a) => a.app_type === 1 && a.owner_account_id && String(a.owner_account_id) !== ${JSON.stringify(account)})
		.map((a) => a.appid))`));
	const borrowedSet = new Set(borrowed.map(String));
	// Non-Steam games added to the Library as shortcuts: they have no license, so no badge
	const nonSteam = JSON.parse(await shared.evaluate(`JSON.stringify((window.appStore?.allApps || [])
		.filter((a) => a.app_type === 1073741824).map((a) => a.appid))`));
	const nonSteamSet = new Set(nonSteam.map(String));
	const controlKind = (id) => (nonSteamSet.has(id) ? 'non-Steam' : borrowedSet.has(id) ? 'borrowed' : 'not gifted');

	const cases = [];
	const giftedIds = Object.keys(byAppId).filter((id) => byAppId[id].acquisition === GIFT);
	if (!options.only && !giftedIds.length) {
		throw new UsageError(`No gifted games with an App ID in the cache for account ${account}; nothing to check.`);
	}
	for (const id of options.only ?? giftedIds) {
		if (byAppId[id]?.acquisition === GIFT) cases.push({ appId: id, kind: 'gifted', license: { ...byAppId[id] } });
		else cases.push({ appId: id, kind: controlKind(id) });
	}
	if (!options.only && options.controls > 0) {
		const notGifted = Object.keys(byAppId).filter((id) => byAppId[id].acquisition !== GIFT && !borrowedSet.has(id));
		const controls = [
			...notGifted.slice(0, options.controls).map((id) => ({ appId: id, kind: 'not gifted' })),
			...borrowed.slice(0, options.controls).map((id) => ({ appId: String(id), kind: 'borrowed' })),
			...nonSteam.slice(0, options.controls).map((id) => ({ appId: String(id), kind: 'non-Steam' })),
		];
		// Spread the controls through the gifted games, starting with one, so the sweep also moves
		// from a game with no badge to a gifted one. Big Picture keeps the stats row between games,
		// and a badge that doesn't follow the open game shows up on exactly that move.
		const step = cases.length / controls.length;
		controls.forEach((control, i) => cases.splice(Math.round(i * step) + i, 0, control));
	}

	// The badge shows its label and date in the Steam client's language. Format the expected dates
	// with Steam's own Intl, so they match what the plugin renders exactly.
	const language = resolveLanguage(await shared.evaluate("window.LocalizationManager?.GetPreferredLocales?.()?.[0] ?? document.documentElement.lang"));
	const gifted = cases.filter((c) => c.license);
	const shownDates = JSON.parse(await shared.evaluate(`JSON.stringify(${JSON.stringify(gifted.map((c) => c.license.date))}.map((d) => {
		const time = Date.parse(d + ' UTC');
		if (Number.isNaN(time)) return d;
		try { return new Intl.DateTimeFormat(${JSON.stringify(language)}, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(time); } catch { return d; }
	}))`));
	gifted.forEach((c, i) => {
		c.license.shownDate = shownDates[i];
		c.license.shownLabel = translate(language, 'badge.label');
	});
	if (language !== 'en' && !options.json) console.log(`Steam is in ${language}: expecting "${translate(language, 'badge.label')}" badges with dates like ${shownDates[0] ?? '-'}.`);

	const results = [];
	for (const testCase of cases) {
		const { opened, page, timing } = await openAndProbe(mode, shared, main, testCase.appId, testCase.license?.shownDate ?? null, options.timeoutMs);
		let status;
		let problems = [];
		if (!opened) {
			status = 'SKIP';
			problems = [`page didn't open (showing "${page?.name || 'nothing'}")`];
		} else {
			problems = testCase.kind === 'gifted' ? checkGifted(page, testCase.license, timing, options.maxPopinFrames) : checkNoBadge(page);
			status = problems.length ? 'FAIL' : 'PASS';
		}
		const result = { ...testCase, name: page?.name || testCase.license?.name || '', status, problems, page, timing };
		results.push(result);
		if (!options.json) {
			const render = testCase.kind === 'gifted' ? describeTiming(timing) : '';
			const label = `${status}  ${testCase.kind.padEnd(10)} ${String(testCase.appId).padEnd(8)} ${result.name}${render ? `  [${render}]` : ''}`;
			console.log(problems.length ? `${label}\n        ${problems.join('; ')}` : label);
		}
	}

	const count = (status) => results.filter((r) => r.status === status).length;
	if (options.json) {
		console.log(JSON.stringify({ account, results }, null, 2));
	} else {
		console.log(`\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIP')} skipped in ${mode.label} (${results.length} games; ${giftedIds.length} gifted in cache)`);
		console.log(renderSummary(results));
		if (count('SKIP')) console.log('Skipped pages count as a failure: those games were not checked.');
	}
	if (formatProblems.length) {
		console.log("Failing the sweep: Steam's license list format looks changed, so the expected badges can't be trusted.");
		return 1;
	}
	return count('FAIL') || count('SKIP') ? 1 : 0;
}

// Set once connected, so Ctrl+C can stop the timing observer in Steam's window, and close Big
// Picture if the sweep opened it, before exiting
let mainConnection = null;
let closeBigPicture = null;

async function run() {
	if (typeof WebSocket !== 'function') {
		throw new UsageError(`The badge sweep needs Node 22 or later (this is ${process.version}).`);
	}
	const options = parseArgs(process.argv.slice(2));

	const cache = JSON.parse(await readFile(options.cachePath, 'utf8'));
	const accounts = Object.keys(cache);
	const account = options.account ?? (accounts.length === 1 ? accounts[0] : null);
	if (!account || !cache[account]) {
		throw new UsageError(`Pick an account with --account (cache has: ${accounts.join(', ') || 'none'})`);
	}
	const licenses = { byAppId: cache[account].byAppId ?? {}, byName: cache[account].byName ?? {} };

	const mode = options.bigPicture ? MODES.bigPicture : MODES.desktop;
	const shared = await connect(await findShared(options.devtools));
	let main = null;
	try {
		let mainTarget;
		if (options.bigPicture) {
			mainTarget = await openBigPicture(options.devtools, shared, () => {
				closeBigPicture = () => shared.evaluate(BIG_PICTURE_URL('close'));
			});
		} else {
			mainTarget = await findMain(options.devtools, shared);
		}
		main = await connect(mainTarget);
		mainConnection = main;
		return await sweep(mode, options, account, licenses, shared, main);
	} finally {
		await main?.evaluate(STOP_TIMING).catch(() => {});
		mainConnection = null;
		await closeBigPicture?.().catch(() => {});
		closeBigPicture = null;
		// Open connections would keep Node running after an error
		shared.close();
		main?.close();
	}
}

process.on('SIGINT', () => {
	const stop = Promise.all([
		mainConnection?.evaluate(STOP_TIMING).catch(() => {}),
		closeBigPicture?.().catch(() => {}),
	]);
	withTimeout(stop, 1000, '').catch(() => {}).finally(() => process.exit(130));
});

run().then(
	(code) => process.exit(code),
	(error) => {
		console.error(error.message);
		process.exit(2);
	},
);
