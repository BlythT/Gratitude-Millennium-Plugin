import { DialogLabel, Focusable, TextField, type FocusableProps } from '@steambrew/client';
import React, { useEffect, useRef, useState } from 'react';
import { steamPhrase, t } from '../i18n';
import { logError } from '../../lib/logger';
import { friendMatches, parseProfileEntry, type SteamFriend } from '../../lib/steam-friend-parts';
import { steamFriends, type FriendParts } from '../steam/friendParts';
import type { GiverSource } from '../types';
import { SteamTooltip } from './SteamTooltip';

// Focusable declares children as required, which this project's JSX typing doesn't count as
// passed; the alias only relaxes that for the type checker
const Pressable = Focusable as unknown as React.FC<Omit<FocusableProps, 'children'> & { children?: React.ReactNode }>;

export interface Gifter {
	displayName: string;
	profileField: string;
	source: GiverSource;
}

// The list's last row, for a gifter who isn't a friend. Never a SteamID, so it can't clash with one
const SOMEONE_ELSE = 'someone-else';

// Steam's parts are internal and can change under us, so a throw while rendering shows the fallback
export class SteamPartBoundary extends React.Component<{ fallback: React.ReactNode; children?: React.ReactNode }, { failed: boolean }> {
	state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	componentDidCatch(error: unknown) {
		logError("One of Steam's friend chooser parts failed; using Gratitude's own fields:", error);
	}

	render() {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}

function Link({ onActivate, children }: { onActivate: () => void; children?: React.ReactNode }) {
	return (
		<Pressable
			onActivate={onActivate}
			onClick={onActivate}
			role="button"
			style={{ display: 'inline-block', marginTop: '8px', fontSize: '12px', color: '#66c0f4', cursor: 'pointer' }}
		>
			{children}
		</Pressable>
	);
}

// One press can arrive as more than one of click, Enter and a controller's A (a keyboard Enter
// in Big Picture is also an A), so it searches once
function GmailButton({ onSearch }: { onSearch: () => void }) {
	const lastSearch = useRef(0);
	const searchOnce = () => {
		if (Date.now() - lastSearch.current < 500) return;
		lastSearch.current = Date.now();
		onSearch();
	};
	return (
		// The button is inside the text field, so its clicks mustn't reach the field or take focus
		<div
			onClick={(e: React.MouseEvent<HTMLDivElement>) => e.stopPropagation()}
			onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => {
				e.stopPropagation();
				e.preventDefault();
			}}
			style={{ display: 'flex', alignItems: 'center', height: '100%', cursor: 'default' }}
		>
			<SteamTooltip toolTipContent={t('friends.searchGmail')}>
				<Pressable
					onActivate={searchOnce}
					onClick={searchOnce}
					onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
						if (e.key === 'Enter' || e.key === ' ') {
							e.preventDefault();
							searchOnce();
						}
					}}
					role="button"
					aria-label={t('friends.searchGmail')}
					style={{ display: 'inline-flex', alignItems: 'center', margin: '0 8px', height: '100%', cursor: 'pointer', opacity: 0.6 }}
				>
					<svg viewBox="0 0 24 24" fill="currentColor" style={{ width: '22px', height: '22px' }}>
						<path d="m18.73 5.41-1.28 1L12 10.46 6.55 6.37l-1.28-1A2 2 0 0 0 2 7.05v11.59A1.36 1.36 0 0 0 3.36 20h3.19v-7.72L12 16.37l5.45-4.09V20h3.19A1.36 1.36 0 0 0 22 18.64V7.05a2 2 0 0 0-3.27-1.64z"></path>
					</svg>
				</Pressable>
			</SteamTooltip>
		</div>
	);
}

// A typed name and profile link: for non-friends, and when Steam's parts aren't available
function OwnFields({ gifter, onChange, onEmailSearch }: { gifter: Gifter; onChange: (gifter: Gifter) => void; onEmailSearch: () => void }) {
	return (
		<>
			<TextField
				label={t('friends.displayName')}
				value={gifter.displayName}
				onChange={(event) => onChange({ ...gifter, displayName: event.currentTarget.value, source: 'manual' })}
				inlineControls={<GmailButton onSearch={onEmailSearch} />}
			/>
			<TextField
				label={t('giver.profileField')}
				value={gifter.profileField}
				onChange={(event) => onChange({ ...gifter, profileField: event.currentTarget.value, source: 'manual' })}
			/>
		</>
	);
}

// Must render only when parts exist, as it calls Steam's hook
function FriendCombo({ parts, friends, selected, onPick, onSomeoneElse }: {
	parts: FriendParts;
	friends: SteamFriend[];
	selected: string | null;
	onPick: (friend: SteamFriend) => void;
	onSomeoneElse: (typed: string) => void;
}) {
	const { Root, Trigger, Options, Option, Row, Chip } = parts;
	const byId = new Map(friends.map((friend) => [friend.steamid64, friend]));
	// Steam clears the search box as the list closes, so what was typed is kept here
	const typed = useRef('');
	const state = parts.useComboState({
		rgOptions: [...byId.keys(), SOMEONE_ELSE],
		selectedValue: selected,
		onSelectionChange: (value) => {
			const friend = value ? byId.get(value) : undefined;
			if (friend) onPick(friend);
			else if (value === SOMEONE_ELSE) onSomeoneElse(typed.current);
		},
		filter: (search, option) => option === SOMEONE_ELSE || friendMatches(byId.get(option) as SteamFriend, search),
		filterPlaceholder: steamPhrase('#SearchFriends'),
	});
	typed.current = state.inputValue ?? '';
	const name = typed.current.trim();
	return (
		<Root state={state} popoverWidth="target" popoverMaxHeight={300}>
			<Trigger>
				{selected ? <Chip steamid={selected} size="X-Small" /> : <span style={{ opacity: 0.7 }}>{steamPhrase('#SearchFriends')}</span>}
			</Trigger>
			<Options>
				{/* Steam's friend row is made for the friends list, so two rules are undone here. The dialog's
				    10px top margin puts rows off centre, and Big Picture turns the focused row white, where
				    the row's green, blue and grey names can't be read, so its text is made dark. */}
				<style>{`
					.gratitude-friend-row .friend { margin-top: 0 !important; }
					.GamepadMode [data-focused="true"] .gratitude-friend-row .labelHolder,
					.GamepadMode [data-focused="true"] .gratitude-friend-row .labelHolder * { color: #0e141b !important; }
				`}</style>
				{state.rgFilteredOptions.map((option) => (
					<Option key={option} value={option}>
						{option === SOMEONE_ELSE ? (
							<div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
								<div style={{ width: '36px', height: '36px', flex: '0 0 auto', background: 'rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '22px', lineHeight: 1 }}>+</div>
								<div style={{ minWidth: 0, lineHeight: 'normal' }}>
									{name ? <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div> : null}
									<div style={name ? { fontSize: '12px', opacity: 0.6 } : undefined}>{t('chooser.notOnList')}</div>
								</div>
							</div>
						) : (
							// Steam's combobox sets a 22px line height; its friends list uses normal.
							// With 22px the "zzz" away icon makes the name line 10px taller and pushes the status down.
							<div className="gratitude-friend-row" style={{ lineHeight: 'normal' }}>
								<Row friend={byId.get(option)} noActions={true} context={null} />
							</div>
						)}
					</Option>
				))}
			</Options>
		</Root>
	);
}

export interface GifterChooserProps {
	parts: FriendParts | null;
	gifter: Gifter;
	onChange: (gifter: Gifter) => void;
	onEmailSearch: () => void;
}

// Starts on the friend list, unless a gifter is already saved who isn't on it
export function GifterChooser({ parts, gifter, onChange, onEmailSearch }: GifterChooserProps) {
	// Read once, so the list doesn't reorder while the window is open
	const [friends] = useState(() => (parts ? steamFriends() : []));
	const friendId = parseProfileEntry(gifter.profileField)?.steamID64;
	const selected = friendId && friends.some((friend) => friend.steamid64 === friendId) ? friendId : null;
	// Set once the user has used a link or the last row to change modes
	const [swappedTo, setSwappedTo] = useState<'friends' | 'own' | null>(null);
	const mode = swappedTo ?? (selected || !gifter.displayName.trim() ? 'friends' : 'own');
	const ownFields = <OwnFields gifter={gifter} onChange={onChange} onEmailSearch={onEmailSearch} />;
	const box = useRef<HTMLDivElement>(null);
	// A swap removes the link that was pressed, and a controller's focus then went wherever Steam
	// chose, such as the profile field or Save. So the new view's first field is focused
	useEffect(() => {
		if (swappedTo) box.current?.querySelector<HTMLElement>('input, [role="combobox"]')?.focus();
	}, [swappedTo]);

	if (!parts || !friends.length) return ownFields;
	if (mode === 'own') {
		return (
			<div ref={box} style={{ display: 'contents' }}>
				{ownFields}
				<div style={{ marginTop: '-12px', marginBottom: '16px' }}>
					<Link
						onActivate={() => {
							// A typed non-friend would otherwise stay saved with nothing selected
							if (!selected) onChange({ displayName: '', profileField: '', source: 'manual' });
							setSwappedTo('friends');
						}}
					>
						{t('chooser.backToFriends')}
					</Link>
				</div>
			</div>
		);
	}
	return (
		<SteamPartBoundary fallback={ownFields}>
			<div ref={box} className="DialogInputLabelGroup _DialogLayout">
				<DialogLabel>{t('giver.giftedBy')}</DialogLabel>
				<FriendCombo
					parts={parts}
					friends={friends}
					selected={selected}
					onPick={(friend) => onChange({ displayName: friend.display_name, profileField: friend.steamid64, source: 'friend-cache' })}
					onSomeoneElse={(typed) => {
						const isProfile = parseProfileEntry(typed) !== null;
						onChange({ displayName: isProfile ? '' : typed.trim(), profileField: isProfile ? typed.trim() : '', source: 'manual' });
						setSwappedTo('own');
					}}
				/>
				<Link onActivate={() => setSwappedTo('own')}>{t('chooser.notOnList')}</Link>
			</div>
		</SteamPartBoundary>
	);
}
