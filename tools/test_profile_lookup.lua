-- Test suite for backend/lib/profile_lookup.lua
--
-- The http module is a stand-in that returns a set response, so nothing is requested from Steam.
local profile_lookup = require("backend.lib.profile_lookup")

local function assert_equal(expected, actual, message)
    if expected ~= actual then
        error(message .. " (Expected: " .. tostring(expected) .. ", Got: " .. tostring(actual) .. ")", 2)
    end
end

local FOUND = '<?xml version="1.0"?><profile><steamID64>76561198000000001</steamID64><steamID><![CDATA[Sam Example]]></steamID></profile>'
local NOT_FOUND = '<?xml version="1.0"?><response><error><![CDATA[The specified profile could not be found.]]></error></response>'

local PAGE = '<script>g_rgProfileData = {"url":"https:\\/\\/steamcommunity.com\\/id\\/sam-example\\/","steamid":"76561198000000001","personaname":"Sam Example"};</script>'

local function fake_http(response, fails)
    local fake = { url = nil, options = nil }
    function fake.get(url, options)
        fake.url = url
        fake.options = options
        if fails then
            error("no connection")
        end
        return response
    end
    return fake
end

local function run_tests()
    print("Running Lua profile_lookup tests...")

    assert_equal(true, profile_lookup.is_custom_link_name("sam-example_1"), "Letters, digits, hyphens and underscores make a name")
    assert_equal(false, profile_lookup.is_custom_link_name("sam/../x"), "A path is not a name")
    assert_equal(false, profile_lookup.is_custom_link_name("sam?x=1"), "A query is not a name")
    assert_equal(false, profile_lookup.is_custom_link_name(""), "An empty name is not a name")
    assert_equal(false, profile_lookup.is_custom_link_name(nil), "A missing name is not a name")
    assert_equal(false, profile_lookup.is_custom_link_name(string.rep("a", 65)), "A name over 64 characters is not a name")

    assert_equal("76561198000000001", profile_lookup.steam_id_from_profile_xml(FOUND), "The SteamID64 is read from the profile")
    assert_equal(nil, profile_lookup.steam_id_from_profile_xml(NOT_FOUND), "A missing profile has no SteamID64")
    assert_equal(nil, profile_lookup.steam_id_from_profile_xml("<steamID64>123</steamID64>"), "A short number is not a SteamID64")
    assert_equal(nil, profile_lookup.steam_id_from_profile_xml(nil), "No body has no SteamID64")
    assert_equal("76561198000000001", profile_lookup.steam_id_from_profile_xml(PAGE), "The SteamID64 is read from the profile page too")

    local found = fake_http({ status = 200, body = FOUND })
    assert_equal("76561198000000001", profile_lookup.lookup(found, "sam-example"), "A profile that exists gives its SteamID64")
    assert_equal("https://steamcommunity.com/id/sam-example/?xml=1", found.url, "The public profile page is asked")
    assert_equal(8, found.options.timeout, "with a short timeout")

    assert_equal("none", profile_lookup.lookup(fake_http({ status = 200, body = NOT_FOUND }), "sam-example"), "A profile Steam doesn't have gives none")
    assert_equal(nil, profile_lookup.lookup(fake_http({ status = 503, body = "" }), "sam-example"), "A failed page gives nothing")
    assert_equal(nil, profile_lookup.lookup(fake_http({ status = 200, body = "<html>Something else</html>" }), "sam-example"), "A page that says neither gives nothing")
    assert_equal("76561198000000001", profile_lookup.lookup(fake_http({ status = 200, body = PAGE }), "sam-example"), "The profile page in place of the XML still gives the SteamID64")
    assert_equal(nil, profile_lookup.lookup(fake_http(nil, true), "sam-example"), "A failed request gives nothing")
    assert_equal(nil, profile_lookup.lookup(fake_http(nil), "sam-example"), "No response gives nothing")
    local unasked = fake_http({ status = 200, body = FOUND })
    assert_equal(nil, profile_lookup.lookup(unasked, "sam/../x"), "A bad name gives nothing")
    assert_equal(nil, unasked.url, "and nothing is requested for it")
    assert_equal(nil, profile_lookup.lookup(nil, "sam-example"), "Without an http module nothing is looked up")

    print("All tests passed successfully!")
end

run_tests()
