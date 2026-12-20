local logger = require("logger")
local millennium = require("millennium")
local json = require("json")
local io = require("io")
local fs = require("fs")

local JsonStore = require("lib.JsonStore")
local json_guard = require("lib.json_guard")
local cache_merger = require("lib.cache_merger")
local data_dir = require("lib.data_dir")

-- What the Get* functions return. The compiler writes the TypeScript types for the frontend and
-- webkit from these. It understands classes, lists and "|nil", but not maps or fixed sets of
-- strings: a map is written "table" and its entries are typed by the caller. A list can arrive
-- as {} when it is empty, so callers check lists.

---@class GratitudeLicenseEntry
---@field date string
---@field acquisition string
---@field name? string

---@class GratitudeLicenseCache
---@field byAppId? table App ID to GratitudeLicenseEntry
---@field byName? table License name to GratitudeLicenseEntry
---@field completedLicenseCount? number

---@class GratitudeGiver
---@field licenseKey string
---@field libraryTitle string
---@field displayName string
---@field source string "manual", "friend-cache" or "steam-history"
---@field steamID64? string
---@field profileUrl? string
---@field notes? string
---@field createdAt number
---@field updatedAt number

---@class GratitudeFriend
---@field steamID64 string
---@field displayName string
---@field profileUrl? string
---@field nicknameOrAlias? string
---@field avatarUrl? string
---@field updatedAt number

---@class GratitudeFriendsCache
---@field friends GratitudeFriend[]
---@field updatedAt number

---@class GratitudeUiSettings
---@field showFriendPickerSteamUrl? boolean
---@field playSound? boolean

---@class GratitudeHistoryGift
---@field date string
---@field senderName string
---@field senderProfileUrl? string
---@field senderAccountId? number
---@field items string[]

---@class GratitudeGiftHistory
---@field gifts? GratitudeHistoryGift[]
---@field filled? number[]
---@field updatedAt? number
---@field resumeTime? number

---@class GratitudeGiftSearchStatus
---@field state? string "running", "done" or "failed"
---@field step? string
---@field updatedAt? number

local DATA_DIR = data_dir.path(millennium, fs)
local STORE_FILES = {
    cache = "gratitude_cache.json",
    consent = "gratitude_consent.json",
    givers = "gratitude_givers.json",
    friends = "gratitude_friends.json",
    settings = "gratitude_settings.json",
    gift_history = "gratitude_gift_history.json",
}

local cacheStore = JsonStore.new(DATA_DIR, STORE_FILES.cache, "Game license cache")
local consentStore = JsonStore.new(DATA_DIR, STORE_FILES.consent, "Consent state")
local giverStore = JsonStore.new(DATA_DIR, STORE_FILES.givers, "Giver store")
local friendsStore = JsonStore.new(DATA_DIR, STORE_FILES.friends, "Friends cache")
local settingsStore = JsonStore.new(DATA_DIR, STORE_FILES.settings, "Settings store")
local giftHistoryStore = JsonStore.new(DATA_DIR, STORE_FILES.gift_history, "Gift history")

-- Makes the data folder and, the first time a packed Gratitude runs, copies in the files an
-- unpacked install (up to v1.4.3) kept in its own folder. See lib/data_dir.lua.
local function prepare_data_dir()
    local ok, err = pcall(function()
        fs.create_directories(DATA_DIR)
        local filenames = {}
        for _, filename in pairs(STORE_FILES) do
            filenames[#filenames + 1] = filename
        end
        table.sort(filenames)
        local copied = data_dir.adopt_legacy_files(fs, logger, DATA_DIR, data_dir.legacy_dirs(millennium, fs, os.getenv), filenames)
        if copied > 0 then
            logger:info("Copied " .. copied .. " data file(s) from the earlier install to " .. DATA_DIR)
        end
    end)
    if not ok then
        logger:error("Couldn't prepare the data folder " .. DATA_DIR .. ": " .. tostring(err))
    end
end

-- Global caches (in-memory)
local GameLicenseCache = {}
local consentState = {}
local GiverStore = {}
local FriendsCacheStore = {}
local SettingsStore = {}
local GiftHistoryStore = {}

-- Helper function to count table entries
local function table_size(t)
    local count = 0
    for _ in pairs(t) do
        count = count + 1
    end
    return count
end

-- Leaves out accounts that denied local storage. Every caller, including on_unload, goes through
-- here. SetGameLicenseData separately refuses to save a sync for an account that hasn't allowed it.
local function save_cache_to_file()
    return cacheStore:save(cache_merger.without_denied(GameLicenseCache, consentState))
end

local function load_cache_from_file()
    local loadedCache = cacheStore:load(nil)
    if loadedCache and next(loadedCache) ~= nil then
        GameLicenseCache = cache_merger.normalize_loaded_cache(loadedCache)
        return true
    end
    return false
end

local function save_consent_to_file()
    return consentStore:save(consentState)
end

local function load_consent_from_file()
    local loaded = consentStore:load(nil)
    if loaded and next(loaded) ~= nil then
        consentState = loaded
        return true
    end
    return false
end

local function save_givers_to_file()
    return giverStore:save(GiverStore)
end

local function load_givers_from_file()
    local loaded = giverStore:load(nil)
    if loaded and next(loaded) ~= nil then
        GiverStore = loaded
        return true
    end
    return false
end

local function save_friends_to_file()
    return friendsStore:save(FriendsCacheStore)
end

local function load_friends_from_file()
    local loaded = friendsStore:load(nil)
    if loaded and next(loaded) ~= nil then
        FriendsCacheStore = loaded
        return true
    end
    return false
end

local function save_gift_history_to_file()
    return giftHistoryStore:save(GiftHistoryStore)
end

local function load_gift_history_from_file()
    local loaded = giftHistoryStore:load(nil)
    if loaded and next(loaded) ~= nil then
        GiftHistoryStore = loaded
        return true
    end
    return false
end

local function save_settings_to_file()
    return settingsStore:save(SettingsStore)
end

local function load_settings_from_file()
    local loaded = settingsStore:load(nil)
    if loaded and next(loaded) ~= nil then
        SettingsStore = loaded
        return true
    end
    return false
end

local function ensure_account_store(store, steamUserID)
    if not store[steamUserID] then
        store[steamUserID] = {}
    end

    return store[steamUserID]
end

local function validate_required_string(value, fieldName)
    if type(value) ~= "string" or value == "" then
        return false, fieldName .. " must be a non-empty string"
    end

    return true
end

local function normalize_giver_payload(payload, steamUserID)
    if type(payload) ~= "table" then
        return nil, "giver payload must decode to a table"
    end

    local requiredFields = { "licenseKey", "libraryTitle", "displayName", "source" }
    for _, fieldName in ipairs(requiredFields) do
        local ok, message = validate_required_string(payload[fieldName], fieldName)
        if not ok then
            return nil, message
        end
    end

    if payload.source ~= "manual" and payload.source ~= "friend-cache" and payload.source ~= "steam-history" then
        return nil, "source must be manual, friend-cache or steam-history"
    end

    local accountStore = ensure_account_store(GiverStore, steamUserID)
    local existingRecord = accountStore[payload.licenseKey]
    local now = os.time()

    local normalized = {
        licenseKey = payload.licenseKey,
        libraryTitle = payload.libraryTitle,
        displayName = payload.displayName,
        source = payload.source,
        createdAt = existingRecord and existingRecord.createdAt or now,
        updatedAt = now,
    }

    if type(payload.steamID64) == "string" and payload.steamID64 ~= "" then
        normalized.steamID64 = payload.steamID64
    end

    if type(payload.profileUrl) == "string" and payload.profileUrl ~= "" then
        normalized.profileUrl = payload.profileUrl
    end

    if type(payload.notes) == "string" and payload.notes ~= "" then
        normalized.notes = payload.notes
    end

    return normalized
end

local function normalize_friend_rows(decodedFriends)
    if type(decodedFriends) ~= "table" then
        return nil, "friends payload must decode to an array"
    end

    local normalizedFriends = {}
    local now = os.time()

    for _, friend in ipairs(decodedFriends) do
        if type(friend) == "table" and type(friend.steamID64) == "string" and friend.steamID64 ~= "" and
            type(friend.displayName) == "string" and friend.displayName ~= "" then
            local normalizedFriend = {
                steamID64 = friend.steamID64,
                displayName = friend.displayName,
                updatedAt = now,
            }

            if type(friend.profileUrl) == "string" and friend.profileUrl ~= "" then
                normalizedFriend.profileUrl = friend.profileUrl
            end

            if type(friend.nicknameOrAlias) == "string" and friend.nicknameOrAlias ~= "" then
                normalizedFriend.nicknameOrAlias = friend.nicknameOrAlias
            end

            if type(friend.avatarUrl) == "string" and friend.avatarUrl ~= "" then
                normalizedFriend.avatarUrl = friend.avatarUrl
            end

            table.insert(normalizedFriends, normalizedFriend)
        else
            logger:error("Skipping invalid friend record in SetFriendsCache")
        end
    end

    return normalizedFriends
end

local function normalize_settings_payload(decodedPayload)
    if type(decodedPayload) ~= "table" then
        return nil, "settings payload must decode to a table"
    end

    local ok, message = validate_required_string(decodedPayload.steamUserID, "steamUserID")
    if not ok then
        return nil, message
    end

    if type(decodedPayload.settings) ~= "table" then
        return nil, "settings must be a table"
    end

    local normalized = {
        showFriendPickerSteamUrl = decodedPayload.settings.showFriendPickerSteamUrl == true,
        -- On unless turned off
        playSound = decodedPayload.settings.playSound ~= false
    }

    return decodedPayload.steamUserID, normalized
end

-- Function to be called from frontend to set license data
---@ffi
---@param licenseData string
---@param steamUserID string
---@return boolean
function SetGameLicenseData(licenseData, steamUserID)
    assert(type(licenseData) == "string", "licenseData must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if #licenseData == 0 then
        logger:error("No license data provided")
        return false, "No license data provided"
    end

    if steamUserID == "" then
        logger:error("No Steam ID provided")
        return false, "Steam ID not provided"
    end

    logger:info("SetGameLicenseData called with data length: " ..
        tostring(#licenseData) .. " for Steam ID: " .. steamUserID)

    local success, decodedData = json_guard.decode(json, licenseData)
    if not success then
        logger:error("Failed to decode license data JSON: " .. tostring(decodedData))
        return false, "Failed to decode license data JSON"
    end

    if decodedData then
        local currentCache = GameLicenseCache[steamUserID]
        local updatedCache, byAppIdSize, byNameSize, isNewFormat = cache_merger.merge_license_page(currentCache, decodedData)
        GameLicenseCache[steamUserID] = updatedCache
        
        if isNewFormat then
            logger:info(string.format("Cached %d byAppId and %d byName license entries for user %s", byAppIdSize, byNameSize, steamUserID))
        else
            logger:info(string.format("Cached %d license entries in legacy format for user %s", byNameSize, steamUserID))
        end

        -- Only save if user has consented. A completed-sync count is kept only once it is on disk,
        -- so a sync that ran before consent, or whose save failed, runs again on the next visit.
        if consentState[steamUserID] and consentState[steamUserID].allowed then
            if not save_cache_to_file() then
                updatedCache.completedLicenseCount = nil
                logger:error("Failed to save license cache for user " .. steamUserID)
                return false, "Failed to save license cache"
            end
        else
            updatedCache.completedLicenseCount = nil
            logger:info("User " .. steamUserID .. " has not given consent, skipping cache save")
        end
    else
        logger:error("Failed to decode license data JSON")
        return false, "Failed to decode license data JSON"
    end

    return true
end

-- Retrieve entire license cache (for specific user)
---@ffi
---@param steamUserID string
---@return GratitudeLicenseCache
function GetGameLicenseData(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" or not GameLicenseCache[steamUserID] then
        logger:info("GameLicenseCache is empty for Steam ID " .. steamUserID)
        return {}
    end

    logger:info("Returning " .. table_size(GameLicenseCache[steamUserID]) .. " entries for Steam ID " .. steamUserID)
    return GameLicenseCache[steamUserID]
end

-- The license count from the last sync that finished and was saved, or 0 when there isn't one.
-- The webkit compares it with the Store's count to skip an unchanged library.
---@ffi
---@param steamUserID string
---@return number
function GetCompletedLicenseCount(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    local cache = GameLicenseCache[steamUserID]
    if cache and type(cache.completedLicenseCount) == "number" then
        return cache.completedLicenseCount
    end
    return 0
end

-- Check if the license cache is populated (for specific user)
-- Used by frontend to distinguish between empty cache and cache misses
---@ffi
---@param steamUserID string
---@return boolean
function IsGameLicenseCachePopulated(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:info("No Steam ID provided")
        return false
    end

    local cache = GameLicenseCache[steamUserID]
    if cache then
        local hasAppIds = cache.byAppId and next(cache.byAppId) ~= nil
        local hasNames = cache.byName and next(cache.byName) ~= nil
        if hasAppIds or hasNames then
            logger:info("GameLicenseCache is populated for Steam ID " .. steamUserID)
            return true
        end
    end
    logger:info("GameLicenseCache is empty for Steam ID " .. steamUserID)
    return false
end

-- Clear cache entries for a specific user (both in-memory and on disk)
---@ffi
---@param steamUserID string
---@return boolean
function ClearCache(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    logger:info("ClearCache called for Steam ID: " .. steamUserID)

    GameLicenseCache[steamUserID] = nil
    save_cache_to_file()

    logger:info("Cache cleared for Steam ID: " .. steamUserID)
    return true
end

-- Store user consent decision (called from frontend)
---@ffi
---@param consent boolean
---@param steamUserID string
---@return boolean
function SetConsent(consent, steamUserID)
    assert(type(consent) == "boolean", "consent must be a boolean")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:error("No Steam ID provided")
        return false
    end

    logger:info("SetConsent called for user " .. steamUserID .. " with allowed=" .. tostring(consent))

    if not consentState[steamUserID] then
        consentState[steamUserID] = {}
    end

    consentState[steamUserID].allowed = consent
    consentState[steamUserID].timestamp = os.time()
    save_consent_to_file()
    return true
end

-- Check if user has already given consent
-- Returns nil if user hasn't been asked yet, true/false if they have
---@ffi
---@param steamUserID string
---@return boolean|nil
function HasUserConsented(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:info("Cannot check consent: No Steam ID provided")
        return nil
    end

    if consentState[steamUserID] then
        logger:info("HasUserConsented called for user " ..
            steamUserID .. ", returning: " .. tostring(consentState[steamUserID].allowed))
        return consentState[steamUserID].allowed
    end

    return nil
end

---@ffi
---@param licenseKey string
---@param steamUserID string
---@return GratitudeGiver|nil
function GetGiverData(licenseKey, steamUserID)
    assert(type(licenseKey) == "string", "licenseKey must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" or licenseKey == "" then
        logger:info("Cannot get giver data without Steam ID and license key")
        return nil
    end

    local accountStore = GiverStore[steamUserID]
    if not accountStore or not accountStore[licenseKey] then
        logger:info("No giver record found for user " .. steamUserID .. " and license " .. licenseKey)
        return nil
    end

    return accountStore[licenseKey]
end

---@ffi
---@param steamUserID string
---@return table License key to GratitudeGiver
function GetAllGiverData(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" or not GiverStore[steamUserID] then
        logger:info("No giver records found for Steam ID " .. steamUserID)
        return {}
    end

    logger:info("Returning " .. tostring(table_size(GiverStore[steamUserID])) .. " giver records for Steam ID " .. steamUserID)
    return GiverStore[steamUserID]
end

---@ffi
---@param payloadJson string
---@param steamUserID string
---@return boolean
function UpsertGiverData(payloadJson, steamUserID)
    assert(type(payloadJson) == "string", "payloadJson must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if payloadJson == "" then
        logger:error("No giver payload provided")
        return false, "No giver payload provided"
    end

    if steamUserID == "" then
        logger:error("No Steam ID provided for giver upsert")
        return false, "Steam ID not provided"
    end

    local success, decodedPayload = json_guard.decode(json, payloadJson)
    if not success then
        logger:error("Failed to decode giver payload JSON: " .. tostring(decodedPayload))
        return false, "Failed to decode giver payload JSON"
    end

    local normalizedPayload, errorMessage = normalize_giver_payload(decodedPayload, steamUserID)
    if not normalizedPayload then
        logger:error("Invalid giver payload: " .. tostring(errorMessage))
        return false, errorMessage
    end

    local accountStore = ensure_account_store(GiverStore, steamUserID)
    accountStore[normalizedPayload.licenseKey] = normalizedPayload

    if not save_givers_to_file() then
        return false, "Failed to save giver store"
    end

    logger:info("Upserted giver record for user " .. steamUserID .. " and license " .. normalizedPayload.licenseKey)
    return true
end

---@ffi
---@param licenseKey string
---@param steamUserID string
---@return boolean
function DeleteGiverData(licenseKey, steamUserID)
    assert(type(licenseKey) == "string", "licenseKey must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" or licenseKey == "" then
        logger:error("Steam ID and license key are required to delete giver data")
        return false
    end

    logger:info("DeleteGiverData called for user " .. steamUserID .. " and license " .. licenseKey)

    local accountStore = GiverStore[steamUserID]
    logger:info("Current giver store account exists before delete=" .. tostring(accountStore ~= nil))
    if accountStore then
        logger:info("Current giver store entry count before delete=" .. tostring(table_size(accountStore)))
    end

    local hadRecord = GiverStore[steamUserID] and GiverStore[steamUserID][licenseKey] ~= nil
    if GiverStore[steamUserID] then
        GiverStore[steamUserID][licenseKey] = nil
        if next(GiverStore[steamUserID]) == nil then
            GiverStore[steamUserID] = nil
        end
    end

    if not save_givers_to_file() then
        return false
    end

    local stillExists = GiverStore[steamUserID] and GiverStore[steamUserID][licenseKey] ~= nil
    local remainingCount = GiverStore[steamUserID] and table_size(GiverStore[steamUserID]) or 0

    logger:info("Deleted giver record for user " .. steamUserID .. " and license " .. licenseKey ..
        ", existed before delete=" .. tostring(hadRecord) ..
        ", still exists after delete=" .. tostring(stillExists) ..
        ", remaining account entries=" .. tostring(remainingCount))
    return true
end

---@ffi
---@param steamUserID string
---@return GratitudeFriendsCache|nil
function GetFriendsCache(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" or not FriendsCacheStore[steamUserID] then
        logger:info("No friends cache found for Steam ID " .. steamUserID)
        return nil
    end

    return FriendsCacheStore[steamUserID]
end

---@ffi
---@param steamUserID string
---@return boolean
function HasFriendsCache(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:info("Cannot check friends cache without Steam ID")
        return false
    end

    return FriendsCacheStore[steamUserID] ~= nil
end

---@ffi
---@param friendsJson string
---@param steamUserID string
---@return boolean
function SetFriendsCache(friendsJson, steamUserID)
    assert(type(friendsJson) == "string", "friendsJson must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if friendsJson == "" then
        logger:error("No friends payload provided")
        return false, "No friends payload provided"
    end

    if steamUserID == "" then
        logger:error("No Steam ID provided for friends cache")
        return false, "Steam ID not provided"
    end

    local success, decodedFriends = json_guard.decode(json, friendsJson)
    if not success then
        logger:error("Failed to decode friends payload JSON: " .. tostring(decodedFriends))
        return false, "Failed to decode friends payload JSON"
    end

    local normalizedFriends, errorMessage = normalize_friend_rows(decodedFriends)
    if not normalizedFriends then
        logger:error("Invalid friends payload: " .. tostring(errorMessage))
        return false, errorMessage
    end

    FriendsCacheStore[steamUserID] = {
        friends = normalizedFriends,
        updatedAt = os.time(),
    }

    if not save_friends_to_file() then
        return false, "Failed to save friends cache"
    end

    logger:info("Stored " .. tostring(#normalizedFriends) .. " friends for user " .. steamUserID)
    return true
end

-- Gifts read from the Steam Community inventory history that name their sender, kept so the
-- frontend can pair them with gift licenses. Only the expected fields are kept.
local function normalize_history_gifts(decoded)
    if type(decoded) ~= "table" then
        return nil, "gift history must decode to a list"
    end
    local gifts = {}
    for _, gift in ipairs(decoded) do
        if type(gift) == "table" and type(gift.date) == "string" and type(gift.senderName) == "string" and type(gift.items) == "table" then
            local items = {}
            for _, item in ipairs(gift.items) do
                if type(item) == "string" then table.insert(items, item) end
            end
            local entry = { date = gift.date, senderName = gift.senderName, items = items }
            if type(gift.senderProfileUrl) == "string" and gift.senderProfileUrl ~= "" then
                entry.senderProfileUrl = gift.senderProfileUrl
            end
            if type(gift.senderAccountId) == "number" then
                entry.senderAccountId = gift.senderAccountId
            end
            table.insert(gifts, entry)
        end
    end
    return gifts
end

---@ffi
---@param historyJson string
---@param steamUserID string
---@return boolean
function SetGiftHistory(historyJson, steamUserID)
    assert(type(historyJson) == "string", "historyJson must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    if steamUserID == "" then
        logger:error("No Steam ID provided for gift history")
        return false
    end
    local success, decoded = json_guard.decode(json, historyJson)
    if not success then
        logger:error("Failed to decode gift history JSON: " .. tostring(decoded))
        return false
    end
    -- { gifts = [...], resumeTime = number|nil }, or a plain list of gifts from older versions
    local giftList = decoded
    local resumeTime = nil
    if type(decoded) == "table" and type(decoded.gifts) == "table" then
        giftList = decoded.gifts
        if type(decoded.resumeTime) == "number" and decoded.resumeTime > 0 then
            resumeTime = decoded.resumeTime
        end
    end
    local gifts, errorMessage = normalize_history_gifts(giftList)
    if not gifts then
        logger:error("Invalid gift history: " .. tostring(errorMessage))
        return false
    end
    -- The games already filled in from the history are kept across searches, so a gifter the
    -- user deleted isn't filled in again
    local previous = GiftHistoryStore[steamUserID]
    GiftHistoryStore[steamUserID] = {
        gifts = gifts,
        updatedAt = os.time(),
        resumeTime = resumeTime,
        filled = previous and previous.filled or nil,
    }
    if not save_gift_history_to_file() then
        return false
    end
    logger:info("Stored " .. tostring(#gifts) .. " history gifts for user " .. steamUserID)
    return true
end

-- Records the App IDs the frontend has filled in a gifter for from the history, so each is filled
-- at most once. appIdsJson: a JSON list of App IDs.
---@ffi
---@param appIdsJson string
---@param steamUserID string
---@return boolean
function MarkGiftHistoryFilled(appIdsJson, steamUserID)
    assert(type(appIdsJson) == "string", "appIdsJson must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    local store = GiftHistoryStore[steamUserID]
    if steamUserID == "" or not store then
        return false
    end
    local success, decoded = json_guard.decode(json, appIdsJson)
    if not success or type(decoded) ~= "table" then
        return false
    end
    local seen = {}
    local filled = {}
    for _, appId in ipairs(store.filled or {}) do
        if type(appId) == "number" and not seen[appId] then
            seen[appId] = true
            table.insert(filled, appId)
        end
    end
    for _, appId in ipairs(decoded) do
        if type(appId) == "number" and not seen[appId] then
            seen[appId] = true
            table.insert(filled, appId)
        end
    end
    store.filled = filled
    return save_gift_history_to_file()
end

---@ffi
---@param steamUserID string
---@return GratitudeGiftHistory
function GetGiftHistory(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    if steamUserID == "" or not GiftHistoryStore[steamUserID] then
        return {}
    end
    return GiftHistoryStore[steamUserID]
end

-- How the latest inventory history search is going, kept in memory only. The webkit reports each
-- step; the frontend watches it to close a background search that finished or stopped making
-- progress. statusJson: { state = "running" | "done" | "failed", step = string }
local GiftSearchStatus = {}

---@ffi
---@param statusJson string
---@param steamUserID string
---@return boolean
function SetGiftSearchStatus(statusJson, steamUserID)
    assert(type(statusJson) == "string", "statusJson must be a string")
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    local success, decoded = json_guard.decode(json, statusJson)
    if not success or type(decoded) ~= "table" then
        return false
    end
    local state = decoded.state
    if state ~= "running" and state ~= "done" and state ~= "failed" then
        return false
    end
    GiftSearchStatus[steamUserID] = {
        state = state,
        step = type(decoded.step) == "string" and decoded.step or "",
        updatedAt = os.time(),
    }
    return true
end

---@ffi
---@param steamUserID string
---@return GratitudeGiftSearchStatus
function GetGiftSearchStatus(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")
    return GiftSearchStatus[steamUserID] or {}
end

---@ffi
---@param steamUserID string
---@return boolean
function ClearFriendsCache(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:error("No Steam ID provided for ClearFriendsCache")
        return false
    end

    FriendsCacheStore[steamUserID] = nil

    if not save_friends_to_file() then
        return false
    end

    logger:info("Cleared friends cache for Steam ID: " .. steamUserID)
    return true
end

---@ffi
---@param steamUserID string
---@return GratitudeUiSettings
function GetUiSettings(steamUserID)
    assert(type(steamUserID) == "string", "steamUserID must be a string")

    if steamUserID == "" then
        logger:info("No UI settings found without Steam ID")
        return {}
    end

    return SettingsStore[steamUserID] or {}
end

---@ffi
---@param payloadJson string
---@return boolean
function SetUiSettings(payloadJson)
    assert(type(payloadJson) == "string", "payloadJson must be a string")

    if payloadJson == "" then
        logger:error("No settings payload provided")
        return false, "No settings payload provided"
    end

    local success, decodedPayload = json_guard.decode(json, payloadJson)
    if not success then
        logger:error("Failed to decode settings payload JSON: " .. tostring(decodedPayload))
        return false, "Failed to decode settings payload JSON"
    end

    local steamUserID, normalizedSettingsOrError = normalize_settings_payload(decodedPayload)
    if not steamUserID then
        logger:error("Invalid settings payload: " .. tostring(normalizedSettingsOrError))
        return false, normalizedSettingsOrError
    end

    SettingsStore[steamUserID] = normalizedSettingsOrError

    if not save_settings_to_file() then
        return false, "Failed to save settings store"
    end

    logger:info("Saved UI settings for Steam ID " .. steamUserID)
    return true
end

local function on_load()
    print("Gratitude plugin loaded")

    prepare_data_dir()

    -- Load existing cache and consent data from disk
    load_cache_from_file()
    load_consent_from_file()
    load_givers_from_file()
    load_friends_from_file()
    load_settings_from_file()
    load_gift_history_from_file()

    logger:info("Gratitude plugin loaded with Millennium version " .. millennium.version())
    millennium.ready()
end

-- Called when your plugin is unloaded. This happens when the plugin is disabled or Steam is shutting down.
-- NOTE: If Steam crashes or is force closed by task manager, this function may not be called -- so don't rely on it for critical cleanup.
local function on_unload()
    logger:info("Plugin unloaded")

    -- Save cache and consent one last time before unloading
    save_cache_to_file()
    save_consent_to_file()
    save_givers_to_file()
    save_friends_to_file()
    save_settings_to_file()
    save_gift_history_to_file()
end

-- Called when the Steam UI has fully loaded.
local function on_frontend_loaded()
    logger:info("Frontend loaded")
end

return {
    on_frontend_loaded = on_frontend_loaded,
    on_load = on_load,
    on_unload = on_unload
}
