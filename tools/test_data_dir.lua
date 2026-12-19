-- Test suite for backend/lib/data_dir.lua
--
-- The fs stand-in is a table of file names and contents, so nothing touches the disk.
local data_dir = require("backend.lib.data_dir")

local function assert_equal(expected, actual, message)
    if expected ~= actual then
        error(string.format("%s\nexpected: %s\nactual:   %s", message, tostring(expected), tostring(actual)), 2)
    end
end

local function fake_fs(files)
    local fs = { files = files, fail_copy = false }
    function fs.join(a, b) return a .. "/" .. b end
    function fs.exists(path) return fs.files[path] ~= nil end
    function fs.copy(from, to)
        if fs.fail_copy then return nil, "disk full" end
        fs.files[to] = fs.files[from]
        return true
    end
    function fs.rename(from, to)
        fs.files[to] = fs.files[from]
        fs.files[from] = nil
        return true
    end
    function fs.remove(path) fs.files[path] = nil return true end
    return fs
end

local logged = {}
local logger = {
    info = function(_, message) logged[#logged + 1] = "info: " .. message end,
    error = function(_, message) logged[#logged + 1] = "error: " .. message end,
}

local millennium = { steam_path = function() return "/steam" end }
local function env(values)
    return function(name) return values[name] end
end

local function run_tests()
    print("Running Lua data_dir tests...")

    local fs = fake_fs({})
    assert_equal("/steam/millennium/data/gratitude", data_dir.path(millennium, fs), "the data folder is in Millennium's data folder")

    -- Windows: Millennium names its plugins folder, which is also the one under Steam
    local dirs = data_dir.legacy_dirs(millennium, fs, env({ MILLENNIUM__PLUGINS_PATH = "/steam/millennium/plugins" }))
    assert_equal(1, #dirs, "the same folder is listed once")
    assert_equal("/steam/millennium/plugins/gratitude/backend", dirs[1], "the unpacked plugin's backend folder")

    -- Linux: plugins are under the user's data folder
    dirs = data_dir.legacy_dirs(millennium, fs, env({ HOME = "/home/me" }))
    assert_equal("/steam/millennium/plugins/gratitude/backend", dirs[1], "Steam's folder comes first without the variable")
    assert_equal("/home/me/.local/share/millennium/plugins/gratitude/backend", dirs[2], "then the user's data folder")
    dirs = data_dir.legacy_dirs(millennium, fs, env({ XDG_DATA_HOME = "/data", HOME = "/home/me" }))
    assert_equal("/data/millennium/plugins/gratitude/backend", dirs[2], "XDG_DATA_HOME is used when set")
    assert_equal(3, #dirs, "every candidate is listed")

    -- Files are copied once, from the first folder that has each
    fs = fake_fs({
        ["/old/givers.json"] = "old givers",
        ["/old/cache.json"] = "old cache",
        ["/older/cache.json"] = "older cache",
        ["/older/friends.json"] = "older friends",
        ["/new/cache.json"] = "new cache",
    })
    local copied = data_dir.adopt_legacy_files(fs, logger, "/new", { "/old", "/older" }, { "cache.json", "friends.json", "givers.json", "settings.json" })
    assert_equal(2, copied, "only the files the data folder doesn't have are copied")
    assert_equal("new cache", fs.files["/new/cache.json"], "a file already in the data folder is kept")
    assert_equal("old givers", fs.files["/new/givers.json"], "a missing file is copied")
    assert_equal("older friends", fs.files["/new/friends.json"], "a later folder is used when the first lacks the file")
    assert_equal(nil, fs.files["/new/settings.json"], "a file no folder has isn't made")
    assert_equal("old givers", fs.files["/old/givers.json"], "the old file is left where it was")
    assert_equal(nil, fs.files["/new/givers.json.copying"], "no temporary file is left")

    assert_equal(0, data_dir.adopt_legacy_files(fs, logger, "/new", { "/old", "/older" }, { "cache.json", "friends.json", "givers.json" }), "a second run copies nothing")

    -- A failed copy leaves nothing behind that could be read as the real file
    fs = fake_fs({ ["/old/givers.json"] = "old givers" })
    fs.fail_copy = true
    logged = {}
    assert_equal(0, data_dir.adopt_legacy_files(fs, logger, "/new", { "/old" }, { "givers.json" }), "a failed copy isn't counted")
    assert_equal(nil, fs.files["/new/givers.json"], "a failed copy leaves no file")
    assert_equal(true, logged[1]:find("^error: ") ~= nil, "a failed copy is logged as an error")
    fs.fail_copy = false
    assert_equal(1, data_dir.adopt_legacy_files(fs, logger, "/new", { "/old" }, { "givers.json" }), "the copy is tried again next time")

    print("All data_dir tests passed.")
end

run_tests()
