import { ConfirmModal, DialogLabel, TextField, showModal, type ShowModalResult } from '@steambrew/client';
import { t, giftDate as formatDate, uiLanguage } from '../i18n';
import React, { useEffect, useState, ReactNode } from 'react';
import { log, logError } from '../../lib/logger';
import { giverCache } from '../injection/givercache';
import { isTruthy } from '../utils/truthy';
import { POPUPS, type GiverData, type GiverSource } from '../types';
import { GifterChooser, SteamPartBoundary } from './GifterChooser';
import { steamFriendParts, type FriendParts } from '../steam/friendParts';
import { parseProfileEntry } from '../../lib/steam-friend-parts';
import { normalizeProfileUrl, steamID64FromProfileUrl } from '../../lib/gift-history';
import { friendCustomLinks, steamIDForCustomLink } from '../steam/profileLinks';

type GiverModalOptions = {
	parentWindow: EventTarget;
	steamUserID: string;
	gameTitle: string;
	licenseKey: string;
	giftDate: string;
	existingGiver?: GiverData | null;
	onSaved?: () => void;
	onDeleted?: () => void;
};

type GiverModalProps = GiverModalOptions & {
	// Steam's friend chooser parts, or null to use plain fields
	parts: FriendParts | null;
	closeModal: () => void;
};

interface FormGroupProps {
	label: ReactNode;
	children?: ReactNode;
}

function FormGroup({ label, children }: FormGroupProps) {
	return (
		<div className="DialogInputLabelGroup _DialogLayout">
			<DialogLabel>{label}</DialogLabel>
			{children}
		</div>
	);
}

function GiftIndicator({ title }: { title: string }) {
	return (
		<span
			title={title}
			style={{ display: 'inline-flex', width: '22px', height: '22px', opacity: 0.8, flex: '0 0 auto' }}
		>
			<svg viewBox="0 0 512 512" fill="currentColor" xmlns="http://www.w3.org/2000/svg" style={{ width: '22px', height: '22px' }}>
				<path fill="none" d="M346 110a34 34 0 0 0-68 0v34h34a34 34 0 0 0 34-34zm-112 0a34 34 0 1 0-34 34h34z"></path>
				<path d="M234 144h44v112h164a22 22 0 0 0 22-22v-68a22 22 0 0 0-22-22h-59.82A77.95 77.95 0 0 0 256 55.79 78 78 0 0 0 129.81 144H70a22 22 0 0 0-22 22v68a22 22 0 0 0 22 22h164zm44-34a34 34 0 1 1 34 34h-34zm-112 0a34 34 0 1 1 68 0v34h-34a34 34 0 0 1-34-34zm112 370h132a22 22 0 0 0 22-22V288H278zM80 458a22 22 0 0 0 22 22h132V288H80z"></path>
			</svg>
		</span>
	);
}

const detailLabelStyle = {
	fontSize: '13px',
	fontWeight: 600,
	opacity: 0.82,
} as const;

const modalContentWidthStyle = {
	width: '440px',
	maxWidth: '100%',
} as const;



function buildProfileUrl(giver?: GiverData | null): string | null {
	if (!giver) {
		return null;
	}

	if (giver.profileUrl) {
		return giver.profileUrl;
	}

	if (giver.steamID64) {
		return `https://steamcommunity.com/profiles/${giver.steamID64}`;
	}

	return null;
}

// Anything parseProfileEntry can't read is kept as typed, so nothing the user entered is lost
function profileOf(profileField: string): { steamID64?: string; profileUrl?: string } {
	const trimmed = profileField.trim();
	return parseProfileEntry(trimmed) ?? (trimmed ? { profileUrl: trimmed } : {});
}

function GiverModalContent({
	parentWindow,
	steamUserID,
	gameTitle,
	licenseKey,
	giftDate,
	existingGiver,
	onSaved,
	onDeleted,
	parts,
	closeModal,
}: GiverModalProps) {
	const [displayName, setDisplayName] = useState(existingGiver?.displayName ?? '');
	const [profileField, setProfileField] = useState(
		existingGiver?.profileUrl ?? existingGiver?.steamID64 ?? '',
	);
	const [notes, setNotes] = useState(existingGiver?.notes ?? '');
	const bigPicture = (parentWindow as Window).name === POPUPS.bigPicture;
	const [source, setSource] = useState<GiverSource>(existingGiver?.source ?? 'manual');
	const [linkedFriendID, setLinkedFriendID] = useState<string | undefined>(undefined);
	const [isSaving, setIsSaving] = useState(false);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [isEditing, setIsEditing] = useState(!existingGiver);

	// A gifter saved with only a custom profile link gets a SteamID if a friend owns that link
	useEffect(() => {
		const link = existingGiver?.profileUrl;
		if (!link || existingGiver?.steamID64 || steamID64FromProfileUrl(link)) return;
		let disposed = false;
		void friendCustomLinks().then((owners) => {
			if (!disposed) setLinkedFriendID(owners.get(normalizeProfileUrl(link)));
		});
		return () => {
			disposed = true;
		};
	}, [existingGiver]);

	const handleSave = async () => {
		if (!displayName.trim()) {
			setStatusMessage(t('giver.nameRequired'));
			return;
		}

		setIsSaving(true);
		setStatusMessage(null);
		log(
			`Saving giver modal data for license ${licenseKey}: displayName="${displayName.trim()}", source=${source}, hasProfileField=${Boolean(profileField.trim())}`,
		);

		try {
			if (existingGiver && existingGiver.licenseKey !== licenseKey) {
				log(`Migrating legacy giver entry from "${existingGiver.licenseKey}" to "${licenseKey}"`);
				await giverCache.remove(steamUserID, existingGiver.licenseKey);
			}

			// Save the SteamID where it can be found, as a custom link can change. Otherwise keep the link.
			const entered = profileOf(profileField);
			const lookedUp = entered.steamID64 ? undefined : await steamIDForCustomLink(entered.profileUrl);
			const { steamID64, profileUrl } = lookedUp ? { steamID64: lookedUp, profileUrl: undefined } : entered;
			const success = await giverCache.upsert(steamUserID, {
				licenseKey,
				libraryTitle: gameTitle,
				displayName: displayName.trim(),
				steamID64,
				profileUrl,
				notes: notes.trim() || undefined,
				source,
			});

			if (isTruthy(success)) {
				log(`Giver modal save succeeded for license ${licenseKey}`);
				onSaved?.();
				closeModal();
				return;
			}

			log(`Giver modal save returned false for license ${licenseKey}`);
			setStatusMessage(t('giver.saveFailed'));
		} catch (error) {
			logError('Error saving giver data:', error);
			setStatusMessage(t('giver.saveFailed'));
		} finally {
			setIsSaving(false);
		}
	};

	const handleDelete = async () => {
		setIsSaving(true);
		setStatusMessage(null);
		log(
			`Attempting to delete giver data for license ${licenseKey} (steamUserID=${steamUserID}, existingDisplayName="${existingGiver?.displayName ?? ''}")`,
		);

		try {
			const success = await giverCache.remove(steamUserID, licenseKey);
			if (isTruthy(success)) {
				log(`Delete giver succeeded for ${licenseKey}, invoking onDeleted callback`);
				onDeleted?.();
				log(`onDeleted callback finished for ${licenseKey}, closing modal`);
				closeModal();
				return;
			}

			log(`Delete giver returned false for ${licenseKey}`);
			setStatusMessage(t('giver.removeFailed'));
		} catch (error) {
			logError('Error deleting giver data:', error);
			setStatusMessage(t('giver.removeFailed'));
		} finally {
			setIsSaving(false);
		}
	};

	const handleEmailSearch = () => {
		// Steam sends the gift email in the account's language, so the English subject only helps an
		// English client; elsewhere the sender and the game's name find it
		const subject = uiLanguage() === 'en' ? ` subject:"You've received a gift copy of the game"` : '';
		const query = encodeURIComponent(`from:noreply@steampowered.com${subject} "${gameTitle}"`);
		window.open(`steam://openurl/https://mail.google.com/mail/u/0/#search/${query}`);
	};






	const linkedProfileUrl = buildProfileUrl(existingGiver);

	// Steam's picture and name need a SteamID, which a custom link only gives through a friend match
	const linkedSteamID = existingGiver?.steamID64 ?? steamID64FromProfileUrl(existingGiver?.profileUrl) ?? linkedFriendID;
	// Swap that link for the friend's SteamID, so the editor's combobox shows them selected
	useEffect(() => {
		if (linkedFriendID && existingGiver?.profileUrl && profileField === existingGiver.profileUrl) setProfileField(linkedFriendID);
	}, [linkedFriendID]);
	const handleOpenLinkedProfile = () => {
		if (!linkedProfileUrl) {
			return;
		}

		closeModal();
		window.setTimeout(() => {
			window.open(`steam://openurl/${linkedProfileUrl}`);
		}, 0);
	};

	// For when Steam's picture and name can't be shown
	const savedGifter = (
		<>
			{existingGiver?.displayName ? (
				<div
					title={t('giver.manualEntry')}
					style={{
						width: '32px',
						height: '32px',
						borderRadius: '6px',
						border: '1px solid rgba(255,255,255,0.08)',
						background: 'rgba(255,255,255,0.04)',
						display: 'inline-flex',
						alignItems: 'center',
						justifyContent: 'center',
						flex: '0 0 auto',
					}}
				>
					<GiftIndicator title={t('giver.manualEntry')} />
				</div>
			) : null}
			<span>{existingGiver?.displayName ?? t('giver.unknown')}</span>
		</>
	);

	const renderDetailView = () => (
		<div style={{ display: 'grid', gap: '14px', ...modalContentWidthStyle }}>
			<div style={{ display: 'grid', gap: '4px' }}>
				<div style={detailLabelStyle}>{t('giver.game')}</div>
				<div>{gameTitle}</div>
			</div>
			<div style={{ display: 'grid', gap: '10px' }}>
				<div>
					<div style={detailLabelStyle}>{t('giver.giftedOn')}</div>
					<div>{formatDate(giftDate)}</div>
				</div>
				<div>
					<div style={detailLabelStyle}>{t('giver.giftedBy')}</div>
					<div
						style={{
							display: 'inline-flex',
							alignItems: 'center',
							gap: '10px',
							cursor: linkedProfileUrl ? 'pointer' : 'default',
						}}
						title={linkedProfileUrl ? t('giver.openProfile') : undefined}
						onClick={handleOpenLinkedProfile}
					>
						{parts && linkedSteamID ? (
							<SteamPartBoundary fallback={savedGifter}>
								{/* Steam's own, so a friend's status is current */}
								<parts.Chip steamid={linkedSteamID} size="Small" />
							</SteamPartBoundary>
						) : savedGifter}
					</div>
				</div>
				{existingGiver?.notes ? (
					<div>
						<div style={detailLabelStyle}>{t('giver.notes')}</div>
						<div>{existingGiver.notes}</div>
					</div>
				) : null}
			</div>
			{statusMessage ? (
				<div style={{ fontSize: '12px', opacity: 0.8 }}>{statusMessage}</div>
			) : null}
		</div>
	);

	const renderEditorView = () => (
		<div className="giver-modal-editor-container" style={{ display: 'flex', flexDirection: 'column', position: 'relative', paddingTop: '12px', ...modalContentWidthStyle }}>
			<style>{`
				.giver-modal-editor-container > .DialogInputLabelGroup:last-of-type {
					margin-bottom: 0 !important;
				}
			`}</style>
			<FormGroup label={t('giver.game')}>
				<div style={{ fontSize: '14px', color: 'rgba(255,255,255,0.82)' }}>{gameTitle}</div>
			</FormGroup>
			<GifterChooser
				parts={parts}
				gifter={{ displayName, profileField, source }}
				onChange={(gifter) => {
					setDisplayName(gifter.displayName);
					setProfileField(gifter.profileField);
					setSource(gifter.source);
				}}
				onEmailSearch={handleEmailSearch}
			/>
			{/* TODO: a multi-line input would suit Notes better in Big Picture too, but Millennium's SDK doesn't expose one */}
			{bigPicture ? (
				<TextField
					label={t('giver.notes')}
					value={notes}
					onChange={(event) => setNotes(event.currentTarget.value)}
				/>
			) : (
				<FormGroup label={t('giver.notes')}>
					<textarea
						value={notes}
						onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setNotes(event.target.value)}
						rows={3}
						style={{
							background: 'rgba(0, 0, 0, 0.2)',
							border: '1px solid rgba(255, 255, 255, 0.12)',
							borderRadius: '4px',
							color: 'inherit',
							padding: '8px 10px',
							fontFamily: 'inherit',
							fontSize: '13px',
							resize: 'vertical',
							outline: 'none',
							transition: 'border-color 0.2s',
							width: '100%',
							boxSizing: 'border-box',
						}}
						onFocus={(e: React.FocusEvent<HTMLTextAreaElement>) => { e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.3)'; }}
						onBlur={(e: React.FocusEvent<HTMLTextAreaElement>) => { e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.12)'; }}
					/>
				</FormGroup>
			)}
			{statusMessage ? (
				<div style={{ fontSize: '12px', opacity: 0.8 }}>{statusMessage}</div>
			) : null}
		</div>
	);

	return (
		<ConfirmModal
			strTitle={isEditing ? (existingGiver ? t('giver.titleEdit') : t('giver.titleAdd')) : t('giver.titleDetails')}
			strDescription={isEditing ? renderEditorView() : renderDetailView()}
			strOKButtonText={isEditing ? t('giver.save') : `✎ ${t('giver.edit')}`}
			strCancelButtonText={t('giver.cancel')}
			strMiddleButtonText={isEditing && existingGiver ? t('giver.remove') : undefined}
			bOKDisabled={isEditing ? isSaving || !displayName.trim() : false}
			bCancelDisabled={isSaving}
			bMiddleDisabled={isSaving}
			bDisableBackgroundDismiss={isSaving}
			bAlertDialog={false}
			onOK={isEditing ? handleSave : () => setIsEditing(true)}
			onMiddleButton={isEditing && existingGiver ? () => void handleDelete() : undefined}
			onCancel={closeModal}
		/>
	);
}

export function showGiverModal(options: GiverModalOptions): void {
	const { parentWindow } = options;
	let modalResult: ShowModalResult | null = null;

	try {
		log(
			`Opening giver modal for license ${options.licenseKey} (steamUserID=${options.steamUserID}, existingGiver=${options.existingGiver ? 'yes' : 'no'})`,
		);
		// Looked up once per window, not on each render
		const parts = steamFriendParts();
		modalResult = showModal(
			<GiverModalContent
				{...options}
				parts={parts}
				closeModal={() => modalResult?.Close()}
			/>,
			parentWindow,
			{
				bNeverPopOut: false,
				popupHeight: 760,
				popupWidth: 720,
			},
		);
	} catch (error) {
		logError('Error showing giver modal:', error);
	}
}
