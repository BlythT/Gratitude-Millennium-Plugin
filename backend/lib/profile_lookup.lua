-- Finds the SteamID64 behind a custom profile link (steamcommunity.com/id/<name>). A player can
-- rename that link and someone else can then take it, but their SteamID doesn't change.
--
-- Adding ?xml=1 gives a profile's public data with no sign-in or API key. Valve documents this and
-- marks it deprecated, with no removal date. The backend makes the request because Steam sends no
-- CORS header, so the frontend can't.
--
-- lookup returns the SteamID64, "none" when Steam says there is no such profile, or nil when it
-- couldn't find out.

local DIGITS = string.rep("%d", 17)
local XML_PATTERN = "<steamID64>(" .. DIGITS .. ")</steamID64>"
-- From the ordinary profile page, in case Steam ever serves that in place of the XML
local PAGE_PATTERN = '"steamid":"(' .. DIGITS .. ')"'

-- The name goes into a URL, so nothing that could change the path or query is accepted
local function is_custom_link_name(name)
    return type(name) == "string" and #name >= 1 and #name <= 64 and name:match("^[%w_%-]+$") ~= nil
end

local function steam_id_from_profile_xml(body)
    if type(body) ~= "string" then
        return nil
    end
    return body:match(XML_PATTERN) or body:match(PAGE_PATTERN)
end

local function lookup(http, name)
    if not http or not is_custom_link_name(name) then
        return nil
    end
    local ok, response = pcall(http.get, "https://steamcommunity.com/id/" .. name .. "/?xml=1", { timeout = 8 })
    if not ok or type(response) ~= "table" or response.status ~= 200 then
        return nil
    end
    local steam_id = steam_id_from_profile_xml(response.body)
    if steam_id then
        return steam_id
    end
    -- Only Steam's own error counts, so a changed or broken page isn't taken to mean the profile is gone
    if type(response.body) == "string" and response.body:find("<error>", 1, true) then
        return "none"
    end
    return nil
end

return {
    is_custom_link_name = is_custom_link_name,
    steam_id_from_profile_xml = steam_id_from_profile_xml,
    lookup = lookup,
}
