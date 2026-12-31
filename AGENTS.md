# Architectural Overview & Developer Guide (AGENTS.md)

This document provides a comprehensive guide to the **Gratitude** Steam library plugin, detailing its architectural patterns, runtime contexts, data synchronization flows, fuzzy matching algorithms, persistence mechanics, and development gotchas.

---

## 1. High-Level Purpose

The Steam Library does not natively indicate if a game was gifted to you or who the gifter was. **Gratitude** is a [Millennium](https://steambrew.app/) framework plugin that bridges this gap by:
1. **Scraping** the user's Steam Account license list to identify gifted games.
2. **Persisting** this metadata locally, categorized by Steam Account ID to support multiple users.
3. **Observing** the Steam UI DOM (in both Standard Desktop and Big Picture Mode) to inject a custom "Gifted" badge and details tooltip.
4. **Enabling annotations** where users can record who gifted a game (chosen from their friends list or typed in) and leave personal notes.

---

## 2. Runtime Architecture & Sandbox Contexts

Millennium plugins operate across three distinct environments. Each surface has unique security constraints and API accessibility:

```mermaid
graph TD
    subgraph Webkit Context [Steam Web Views Sandbox]
        W[webkit/index.tsx] -->|fetch HTML / Credentials| S[store.steampowered.com/account/licenses]
        W -->|fetch HTML / Credentials| C[steamcommunity.com/my/inventoryhistory]
        W -->|callable: SetGameLicenseData| B
        W -->|callable: SetGiftHistory| B
    end

    subgraph Backend Context [Host Node/Lua Runner]
        B[backend/main.lua]
        B -->|io.open / fs| D1[(gratitude_cache.json)]
        B -->|io.open / fs| D2[(gratitude_consent.json)]
        B -->|io.open / fs| D3[(gratitude_givers.json)]
        B -->|io.open / fs| D4[(gratitude_gift_history.json)]
        B -->|io.open / fs| D5[(gratitude_settings.json)]
    end

    subgraph Frontend Context [Steam Client UI Sandbox]
        F[frontend/index.tsx] -->|callable| B
        F_Obs[frontend/injection/observer.ts] -->|MutationObserver| DOM[Steam Library DOM]
        F_Obs -->|Fuzzy Match| Match[lib/license-matching.js]
        F_Obs -->|DOM Injection| UI[frontend/display/components.ts]
        UI -->|Patch HTML| DOM
        UI -->|Easter Egg| Confetti[canvas-confetti]
        UI -->|Open Modal| G_Mod[frontend/components/GiverModal.tsx]
        G_Mod --> Chooser[frontend/components/GifterChooser.tsx]
        Chooser -->|Steam's components and friends list| Parts[frontend/steam/friendParts.ts]
        G_Mod -->|SteamIDs for custom profile links| Links[frontend/steam/profileLinks.ts]
        Links -->|callable: ResolveCustomProfile| B
        G_Mod -->|Read/Write Giver| GiverCache[frontend/injection/givercache.ts]
    end
```

### Context Breakdown

| Context | Main File / Folder | Environment & Execution Context | Capabilities & Limits |
| :--- | :--- | :--- | :--- |
| **Backend** | [backend/main.lua](backend/main.lua) | Lua execution runtime running directly on the host system. | Has full filesystem access. Persists state, runs database lookups, and exposes callback functions called by the Frontend and Webkit. |
| **Frontend** | [frontend/](frontend) | React & TypeScript running inside Steam's main library interface. | Detects active games, hooks popup/window events via the SDK's `Millennium.AddWindowCreateHook`, listens to DOM mutations, and patches Steam UI. Restricted by Chromium sandbox (cannot write to host disk directly). |
| **Webkit** | [webkit/index.tsx](webkit/index.tsx) | Plain JavaScript & DOM running inside Steam browser views (Store/Community). | Runs on web pages like `store.steampowered.com` or `steamcommunity.com`. Uses standard browser `fetch` to scrape page markup. Cannot access Steam's React layer or direct host resources. |

---

## 3. Data Synchronization & Flows

### 3.1 License Synchronization
1. **Initialization**: When the user browses the Steam Store, [webkit/index.tsx](webkit/index.tsx) triggers a fetch request to `https://store.steampowered.com/account/licenses/`.
2. **Page Scraping**: The HTML is parsed for `table.account_table tbody tr`.
3. **Data Extraction**:
   - `item`: Name of the game or package.
   - `date`: The acquisition date (standardized to `"MMM DD, YYYY"`, e.g., `"Mar 5, 2025"`).
   - `acquisition`: Type of acquisition (filtered specifically for `"Gift/Guest Pass"`).
4. **Persistence**: Webkit invokes the backend callable `SetGameLicenseData` to parse and write this data to `gratitude_cache.json` in the data folder (see 4.2b).

### 3.1b Steam Client License List
The frontend also reads the Steam client's own license list by running the console command `licenses_print` through `SteamClient.Console` ([clientlicenses.ts](frontend/injection/clientlicenses.ts), parsed by [client-licenses.ts](lib/client-licenses.ts)). Each license has its package ID, state, purchase time, payment method ("Guest Pass" for gifts) and App IDs, so the badge decides gifted by App ID with no name matching. It's console text, not an API: the parser is strict, Steam cuts app lists off at 32, and anything the list can't answer falls back to the licenses page data. Family Sharing licenses are marked "Borrowed" and ignored. It's read only with consent and kept in memory.

### 3.2 Library UI Injection
1. **DOM Tracking**: The frontend observer in [observer.ts](frontend/injection/observer.ts) listens to subtree changes.
2. **Game Detection**: When a game details page is rendered, the active game name (e.g. `"Serious Sam 3: BFE"`) is extracted.
3. **Matching Algorithm**: The game name is matched against the local backend cache using the fuzzy matching module [license-matching.js](lib/license-matching.js).
4. **Badge Insertion**: If there is a match showing the game was acquired as a `"Gift/Guest Pass"`, the UI builder in [components.ts](frontend/display/components.ts) creates a "Gifted" badge and injects it adjacent to the playtime tooltip element.
5. **Confetti Easter Egg**: Clicking the gift icon fires a confetti animation using `canvas-confetti`.

### 3.2b Gifters From the Inventory History
Gifts received until about 2019 went through the Steam inventory, and the Community inventory history lists them as "Received a gift from <name>" with a link to the sender's profile. The history can be read from any date (its `cursor[time]`), so webkit reads only the pages around each gift license dated before 2020, a page every 3 seconds ([gift-history-search.ts](lib/gift-history-search.ts)), and reads the whole history back from 2020 only when that finds nothing. It saves those gifts with `SetGiftHistory` (`gratitude_gift_history.json`), added to any found before. The search runs by itself once, in a hidden `SteamClient.BrowserView` that [historysearch.ts](frontend/injection/historysearch.ts) opens two minutes after Steam starts, when the history hasn't been searched and there are gift licenses from before 2020; webkit reports each step with `SetGiftSearchStatus`, and the view is closed when it finishes or makes no progress for five minutes. The settings button runs it again in a visible page (`?gratitude_import=1`). Community pages load Prototype.js, which replaces `Array.prototype.entries`, so webkit code there uses index loops. The frontend ([gifthistory.ts](frontend/injection/gifthistory.ts), [gift-history.ts](lib/gift-history.ts)) pairs each with the gift license added at the same minute (or by package ID for "Unknown package N"), identifies the sender from the profile link (a custom link is looked up as in 3.3), and saves a gifter with source `steam-history` for each Library game in that license that has none. A gifter the user entered is never replaced.

### 3.3 Friends & Giver Association
1. **Friends**: The frontend reads Steam's live friends list (`g_FriendsUIApp.FriendStore.all_friends`); no copy is saved. Friend objects don't have custom profile links, so [profileLinks.ts](frontend/steam/profileLinks.ts) requests them with `Player.GetPlayerLinkDetails` over the client's connection, 100 friends at a time, and keeps them in memory for the session.
    - A gifter's SteamID64 is saved in place of a custom link wherever it can be found, as the link can be renamed or taken by someone else. `steamIDForCustomLink` checks friends' links first, then calls `ResolveCustomProfile`, which requests `https://steamcommunity.com/id/<name>/?xml=1` ([profile_lookup.lua](backend/lib/profile_lookup.lua); no sign-in or API key, and the frontend can't make the request because there's no CORS header). When no SteamID is found the link is kept.
    - [gifterids.ts](frontend/injection/gifterids.ts) does the same for gifters already saved with only a custom link, at startup and after gift history fills gifters in. Links Steam says don't exist are remembered in localStorage.
2. **Giver Dialog**: Clicking the text of the injected Gifted badge opens [GiverModal.tsx](frontend/components/GiverModal.tsx).
3. **Friend Chooser**: [GifterChooser.tsx](frontend/components/GifterChooser.tsx) is built from the Steam client's own combobox, friend row and player picture-and-name, and lists Steam's live friends list, ordered as chat's friend picker orders it. The components are internal to Steam, so they're recognised by text in their code ([steam-friend-parts.ts](lib/steam-friend-parts.ts), [friendParts.ts](frontend/steam/friendParts.ts)). The friend row has no distinctive text, so it's read from the friend picker's module by the minified name the picker's code uses for it. Non-friends are typed into plain name and profile fields, which are also the fallback when a part can't be found or throws.
4. **Annotation Persistence**: Saving details maps the game's license key to the gifter details in `gratitude_givers.json`.

---

## 4. Key Architectural Patterns

### 4.1 Fuzzy License Matching
Because library display names frequently vary from raw license names on Steam receipts, [license-matching.js](lib/license-matching.js) executes a cascade of fallback strategies:
1. **Exact Match**: Direct map query.
2. **Normalized Match**: Strips HTML entities, diacritics, trademark symbols (`™`, `®`), punctuation, and standardizes spacing and case.
3. **Prefix/Reverse Prefix Match**: Checks if the license starts with the game name or vice versa.
4. **Qualifier Suffix Stripping**: Removes tailing labels like `"- Special Edition"`, `"Test Server"`, `"Playtest"`, or `"(Beta)"`.
5. **Year/Classic Stripping**: Removes parenthetical regions or year indicators (e.g. `"(ROW)"`, `"(2023)"`).
6. **Alias Map Lookups**: Maps hardcoded equivalents (e.g., matching `"Counter-Strike 2"` to `"Counter-Strike: Global Offensive"`).

### 4.1b Translations
Every phrase Gratitude shows lives in [lib/i18n/en.ts](lib/i18n/en.ts), with a translation for each of Steam's 30 client languages in [lib/i18n/locales](lib/i18n/locales). The frontend's `t()` ([frontend/i18n.ts](frontend/i18n.ts)) picks the language from Steam's `LocalizationManager.GetPreferredLocales()` (not `navigator.language`, which can be stale) and falls back to English for anything missing. Gift dates are stored in English ("Dec 22, 2012") and formatted with `Intl` at display time. Where Steam already has the phrase, `steamPhrase()` in [frontend/i18n.ts](frontend/i18n.ts) uses Steam's own by its token, so it needs no entry in `en.ts`. Add a phrase to `en.ts` and every locale; the unit tests fail on missing phrases or changed placeholders. Write counts as "Label: {count}" so no language needs plural forms.

### 4.2 Multi-Account Database Isolation
Since Steam installations can be shared by multiple users, all state data is partitioned by the active user's **Steam Account ID** (resolved via [steamid.ts](lib/steamid.ts)):
- `gratitude_cache.json` keys licenses per Steam ID.
- `gratitude_givers.json` keys giver info per Steam ID, then by license.
- `gratitude_consent.json` maintains consent flags per Steam ID.
- `gratitude_gift_history.json` keys inventory history gifts per Steam ID.
- `gratitude_settings.json` houses settings per Steam ID.

### 4.2b Where The Data Files Are
The data files are in `<Steam>/millennium/data/gratitude/`, or on macOS in Millennium's own `data/gratitude/` ([data_dir.lua](backend/lib/data_dir.lua)), which Millennium doesn't remove when the plugin is uninstalled or replaced. Up to v1.4.3 they were in the plugin's own `backend/` folder; on start, any file the data folder doesn't have yet is copied from there, and nothing is removed from the old folder. A file that can't be copied is used from `backend/` for that session and tried again on the next start. When the data folder can't be made or written to, all the files stay in `backend/` as before.

### 4.3 Same-Frame Injection
Injected components must appear in the same frame as the Steam markup they attach to, with no pop-in. [InjectionEngine.ts](lib/framework/InjectionEngine.ts) therefore sweeps directly in its `MutationObserver` callback, a microtask that runs before the browser paints Steam's change. It doesn't defer to `requestAnimationFrame`: that runs in the hidden SharedJSContext's frame clock and let Steam's row paint 1-2 frames first. It also mounts components inside `flushSync`, because `createRoot().render()` alone schedules the render for a later task. Components read their data synchronously (`getDataSync`), and the caches they read are loaded when the main window opens. `npm run test:badges` measures this per game and fails on pop-in.

---

## 5. Development & Coding Gotchas

> [!WARNING]
> **Millennium Lua Argument Marshalling Gotcha**
> Lua backend callables exposed in Millennium do **not** guarantee the preservation of TypeScript object literal field order.
> When passing objects with multiple keys (e.g. `{ licenseKey, steamUserID }`), they may arrive in Lua sorted alphabetically by key name.
> - **Always verify** marshaled parameters in Lua using logger print statements.
> - **Best Practice**: Pass arguments as positional lists or wrap them inside JSON-serialized strings when calling backend methods.

> [!NOTE]
> **Steam Client DOM Selector Instability**
> Steam updates its client application regularly, changing class names and DOM shapes. Selectors are built in [steam-selectors.ts](lib/steam-selectors.ts) and exported to the frontend by [types.ts](frontend/types.ts). Their class names come from Millennium's `playSectionClasses` first, then the list in [steam-classes.ts](lib/steam-classes.ts). The badge sweep uses only the list. If the badge stops showing up in the Steam library, verify that:
> - `SELECTORS.standard.tooltipContainer` (playtime layout block for standard UI)
> - `SELECTORS.bigPicture.tooltipContainer` (playtime layout block for Big Picture Mode)
> still match Steam's client markup.

---

## 6. Directory Map & Code Index

- [MILLENNIUM_DEVELOPMENT.md](MILLENNIUM_DEVELOPMENT.md): Millennium framework development guide, detailing CEF, DevTools setup, and context roles.
- [backend/main.lua](backend/main.lua): Core backend logic. Exposes callables, runs JSON file operations, and manages lifecycle events.
- [backend/lib/profile_lookup.lua](backend/lib/profile_lookup.lua): Looks up the SteamID64 behind a custom profile link.
- [frontend/index.tsx](frontend/index.tsx): Plugin UI entry point. Registers window popup listeners and setups settings panel hooks.
- [frontend/injection/observer.ts](frontend/injection/observer.ts): Monitors client UI mutations and triggers fuzzy matching and badge injection.
- [frontend/injection/gifterids.ts](frontend/injection/gifterids.ts): Saves SteamIDs for gifters who have only a custom profile link.
- [frontend/display/components.ts](frontend/display/components.ts): Builds HTML elements for the gift badge, missing cache warn banners, and sets up click event animations.
- [frontend/components/GiverModal.tsx](frontend/components/GiverModal.tsx): Popup window for inputting gifter details, notes, and profile links.
- [frontend/components/GifterChooser.tsx](frontend/components/GifterChooser.tsx): The dialog's friend chooser and plain name fields.
- [frontend/steam/friendParts.ts](frontend/steam/friendParts.ts): Finds Steam's chooser components and reads its friends list.
- [frontend/steam/profileLinks.ts](frontend/steam/profileLinks.ts): Finds the SteamID behind a custom profile link.
- [lib/steam-friend-parts.ts](lib/steam-friend-parts.ts): The patterns Steam's components are recognised by, friend ordering and profile link parsing.
- [frontend/components/ConsentModal.tsx](frontend/components/ConsentModal.tsx): Overlay asking users for authorization to read/write license history.
- [webkit/index.tsx](webkit/index.tsx): Embedded web scraper. Queries Steam store licenses and the Community inventory history.
- [lib/license-matching.js](lib/license-matching.js): Pure JS normalization and string comparison logic for identifying gifted games.
- [lib/steam-selectors.ts](lib/steam-selectors.ts): Builds the badge's class names, DOM selectors and Steam window names.
- [lib/steamid.ts](lib/steamid.ts): Utility for translating between SteamID64 and 32-bit Account IDs across contexts.
- [tools/license-match-report.mjs](tools/license-match-report.mjs): Testing script to execute matches on offline HTML snapshots and output statistics.

---

## 7. Verification & Build Script Reference

- **Dev Build**: `npm run dev` compiles code for developers with live-reloads.
- **Prod Build**: `npm run build` runs compilation with minification into `.millennium/Dist/`.
- **Match Testing**: `npm run match:licenses -- --cache "<Steam>/millennium/data/gratitude/gratitude_cache.json" --dom path/to/snapshots` tests the matching algorithm against mock HTML pages.
- **Steam Files Check**: `npm run test:steam-classes` checks Steam's UI files still have the class names in [steam-classes.ts](lib/steam-classes.ts) and the text the friend chooser's parts are recognised by. It needs no running Steam, and [a daily workflow](.github/workflows/steam-classes.yml) runs it on the stable and beta clients.
- **Badge Sweep**: `npm run test:badges -- --cache "<Steam>/millennium/data/gratitude/gratitude_cache.json"` opens every gifted game in the running Steam client and checks the badge's text, date, placement and icon alignment, plus a sample of non-gifted and Family Sharing games that must show no badge. It also times each badge against Steam's stats row and fails any badge that appears in a later frame (pop-in); `--max-popin-frames <n>` relaxes that. Frames are only counted while the Steam window is being drawn. It needs Node 22+ and checks the desktop Library; add `--big-picture` to check Big Picture mode instead (it opens Big Picture full screen and closes it after). It exits 1 if any game fails or its page doesn't open. Needs Steam launched with an empty `.cef-enable-remote-debugging` file in the Steam folder (Steam deletes it on each start), which serves DevTools at `127.0.0.1:8080`. See [tools/badge-sweep.mjs](tools/badge-sweep.mjs) for options.
- **Language Sweep**: `npm run test:badges:languages -- --cache "<path>"` restarts Steam in Italian, German, Japanese and Russian (`--languages` to change) and runs the badge sweep on the desktop Library and in Big Picture in each. Steam saves the language it's launched with, so the runner reads Steam's language first and restarts Steam in it at the end. Needs Steam running with DevTools to start, and closes any running game. See [tools/language-sweep.mjs](tools/language-sweep.mjs).
- **Translation Review**: `npm run i18n:review -- --out <file.html>` builds a page with every phrase in every language side by side, the badge as it would read, and automatic flags (missing, left in English, badge label too long, much longer than the English). Use it to review translations outside Steam. The badge sweep expects the badge's label and date in Steam's current language, so `npm run test:badges:languages` checks the translations live.
- **License List Check**: `npm run test:license-list` runs `licenses_print` in the running Steam client and checks its output still has the format [client-licenses.ts](lib/client-licenses.ts) parses: every license parses, states are familiar, purchase times read, app counts add up. It prints the states, payment methods and how many App IDs gift licenses cover, and exits 1 if the format looks changed. Run it after a Steam update. The badge sweep runs the same check and fails if it does.
