/**
 * Steam ID Utilities
 * Works in both main window and webkit contexts
 */

import { log } from './logger';

// SteamID64 = AccountID (32-bit) + 76561197960265728
// http://forum.tsgk.com/viewtopic.php?t=26238
// https://stackoverflow.com/a/36472887
const ACCOUNT_ID_BASE = BigInt("76561197960265728");

/**
 * Convert SteamID64 to AccountID (32-bit)
 */
export function steamID64ToAccountID(steamID64: string | number): string {
  return (BigInt(steamID64) - ACCOUNT_ID_BASE).toString();
}

/**
 * Convert AccountID (32-bit) to SteamID64
 */
export function accountIDToSteamID64(accountID: string | number): string {
  return (BigInt(accountID) + ACCOUNT_ID_BASE).toString();
}

/**
 * The signed-in user's Account ID (32-bit) as a Store or Community page's HTML states it, or null
 * when the page is signed out. The webkit script runs in an isolated world, where it shares the
 * page's document but not the page's variables (g_steamID, g_AccountID), so it reads what the
 * page wrote into the document: the Store's config element, or the inline script that sets those
 * variables.
 */
export function accountIDFromDocument(doc: Pick<Document, 'getElementById' | 'scripts'> | undefined): string | null {
  if (!doc) return null;
  try {
    const userInfo = doc.getElementById('application_config')?.getAttribute('data-userinfo');
    if (userInfo) {
      const info = JSON.parse(userInfo) as { logged_in?: boolean; accountid?: number | string; steamid?: string };
      if (info.logged_in === false) return null;
      if (info.accountid && /^\d+$/.test(String(info.accountid))) return String(info.accountid);
      if (info.steamid && /^\d{17}$/.test(info.steamid)) return steamID64ToAccountID(info.steamid);
    }
  } catch {
    // Not the JSON it used to be; try the inline scripts
  }
  for (let i = 0; i < doc.scripts.length; i++) {
    const script = doc.scripts[i];
    if (script.src) continue;
    const text = script.textContent ?? '';
    const steamID = text.match(/\bg_steamID\s*=\s*"(\d{17})"/);
    if (steamID) return steamID64ToAccountID(steamID[1]);
    const accountID = text.match(/\bg_AccountID\s*=\s*(\d+)\s*;/);
    if (accountID && accountID[1] !== '0') return accountID[1];
  }
  return null;
}

/**
 * Get the current user's Account ID (32-bit)
 * Works in both main window and webkit contexts
 * Returns null if not available
 */
export function getCurrentAccountID(): string | null {
  try {
    // Method 1: App.m_CurrentUser.strSteamID (main window only)
    // Convert SteamID64 to AccountID
    const appSteamID = (window as any).App?.m_CurrentUser?.strSteamID;
    if (appSteamID) {
      const accountID = steamID64ToAccountID(appSteamID);
      log('[SteamID] Got Account ID from App.m_CurrentUser:', accountID);
      return accountID;
    }

    // Method 2: g_steamID (most web contexts, webkit)
    // Convert SteamID64 to AccountID
    const globalSteamID = (window as any).g_steamID;
    if (globalSteamID) {
      const accountID = steamID64ToAccountID(globalSteamID);
      log('[SteamID] Got Account ID from g_steamID:', accountID);
      return accountID;
    }

    // Method 3: g_AccountID (store pages, some webkit)
    // Already in correct format
    const accountID = (window as any).g_AccountID;
    if (accountID) {
      log('[SteamID] Got Account ID from g_AccountID:', accountID);
      return accountID.toString();
    }

    // Method 4: the page's HTML (webkit, which can't see the page's variables)
    const documentAccountID = accountIDFromDocument(typeof document !== 'undefined' ? document : undefined);
    if (documentAccountID) {
      log('[SteamID] Got Account ID from the page document:', documentAccountID);
      return documentAccountID;
    }

    log('[SteamID] Account ID not available from any source');
    return null;
  } catch (error) {
    console.error('[SteamID] Error getting Account ID:', error);
    return null;
  }
}

/**
 * Get the current user's SteamID64
 * Works in both main window and webkit contexts
 * Returns null if not available
 */
export function getCurrentSteamID64(): string | null {
  try {
    // Method 1: App.m_CurrentUser.strSteamID (main window only)
    const appSteamID = (window as any).App?.m_CurrentUser?.strSteamID;
    if (appSteamID) {
      log('[SteamID] Got SteamID64 from App.m_CurrentUser:', appSteamID);
      return appSteamID;
    }

    // Method 2: g_steamID (most web contexts, webkit)
    const globalSteamID = (window as any).g_steamID;
    if (globalSteamID) {
      log('[SteamID] Got SteamID64 from g_steamID:', globalSteamID);
      return globalSteamID;
    }

    // Method 3: g_AccountID (store pages, some webkit)
    // Convert to SteamID64
    const accountID = (window as any).g_AccountID;
    if (accountID) {
      const steamID64 = accountIDToSteamID64(accountID);
      log('[SteamID] Got SteamID64 from g_AccountID:', accountID, '→', steamID64);
      return steamID64;
    }

    // Method 4: the page's HTML (webkit, which can't see the page's variables)
    const documentAccountID = accountIDFromDocument(typeof document !== 'undefined' ? document : undefined);
    if (documentAccountID) {
      return accountIDToSteamID64(documentAccountID);
    }

    log('[SteamID] SteamID64 not available from any source');
    return null;
  } catch (error) {
    console.error('[SteamID] Error getting SteamID64:', error);
    return null;
  }
}

/**
 * Check if we're in the main window context (has App object)
 */
export function isMainWindowContext(): boolean {
  return typeof (window as any).App !== 'undefined';
}

/**
 * Check if we're in a webkit context (embedded web page)
 */
export function isWebkitContext(): boolean {
  // Webkit contexts typically have g_steamID or g_AccountID but not App
  return !isMainWindowContext() &&
    (typeof (window as any).g_steamID !== 'undefined' ||
      typeof (window as any).g_AccountID !== 'undefined');
}

/**
 * Get debug info about available Steam ID sources
 */
export function getSteamIDDebugInfo(): {
  context: string;
  sources: { [key: string]: any };
  accountID: string | null;
  steamID64: string | null;
} {
  const sources = {
    'App.m_CurrentUser.strSteamID': (window as any).App?.m_CurrentUser?.strSteamID,
    'g_steamID': (window as any).g_steamID,
    'g_AccountID': (window as any).g_AccountID,
  };

  let context = 'unknown';
  if (isMainWindowContext()) {
    context = 'main-window';
  } else if (isWebkitContext()) {
    context = 'webkit';
  }

  return {
    context,
    sources,
    accountID: getCurrentAccountID(),
    steamID64: getCurrentSteamID64(),
  };
}
