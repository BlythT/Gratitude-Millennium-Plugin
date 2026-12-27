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
    local fs = { files = files, fail_copy = false, fail_mkdir = false }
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
    function fs.create_directories(path)
        if fs.fail_mkdir then error("access denied") end
        fs.files[path] = "folder"
        return true
    end
    return fs
end

local logged = {}
local logger = {
    info = function(_, message) logged[#logged + 1] = "info: " .. message end,
    error = function(_, message) logged[#logged + 1] = "error: " .. message end,
}

local millennium = { steam_path = function() return "/steam" end }

-- Stands in for io.open and os.remove in ensure's write test
local read_only = false
local files = {
    open = function() if read_only then return nil, "access denied" end return { close = function() end } end,
    remove = function() return true end,
}
local function run_tests()
    print("Running Lua data_dir tests...")

    local fs = fake_fs({})
    assert_equal("/steam/millennium/data/gratitude", data_dir.path(millennium, fs), "the data folder is in Millennium's data folder")

    -- The data folder is made when it's missing, and the old folder is used when it can't be
    assert_equal("/steam/millennium/data/gratitude", data_dir.ensure(millennium, fs, logger, "/old", files), "the data folder is used")
    assert_equal("folder", fs.files["/steam/millennium/data/gratitude"], "and made when it's missing")
    fs = fake_fs({})
    fs.fail_mkdir = true
    assert_equal("/old", data_dir.ensure(millennium, fs, logger, "/old", files), "the old folder is used when the data folder can't be made")
    assert_equal("/old", data_dir.ensure({}, fake_fs({}), logger, "/old", files), "and when Millennium can't say where Steam is")
    -- A folder that exists but refuses writes, and an empty answer from Millennium, both fall back
    read_only = true
    assert_equal("/old", data_dir.ensure(millennium, fake_fs({ ["/steam/millennium/data/gratitude"] = "folder" }), logger, "/old", files), "and when the data folder can't be written to")
    read_only = false
    assert_equal("/old", data_dir.ensure({ steam_path = function() return "" end }, fake_fs({}), logger, "/old", files), "and when Millennium gives an empty Steam folder")

    -- macOS uses Millennium's own folder; other systems use the Steam folder
    local mac = { steam_path = function() return "/Users/sam/Library/Application Support/Steam/Steam.AppBundle/Steam/Contents/MacOS" end, get_install_path = function() return "/Users/sam/Library/Application Support/Millennium" end }
    assert_equal("/Users/sam/Library/Application Support/Millennium/data/gratitude", data_dir.path(mac, fake_fs({}), "OSX"), "on macOS the data folder is in Millennium's own folder, outside the Steam app")
    assert_equal("/Users/sam/Library/Application Support/Millennium/data/gratitude", data_dir.ensure(mac, fake_fs({}), logger, "/old", files, "OSX"), "and is used there")
    assert_equal("/old", data_dir.ensure({ get_install_path = function() return "" end }, fake_fs({}), logger, "/old", files, "OSX"), "macOS keeps the old folder when Millennium gives no folder")
    assert_equal("/old", data_dir.ensure(millennium, fake_fs({}), logger, "/old", files, "OSX"), "or has no such function")
    assert_equal("/steam/millennium/data/gratitude", data_dir.path(millennium, fake_fs({}), "Linux"), "on Linux it is in the Steam folder")
    assert_equal("/steam/millennium/data/gratitude", data_dir.path(millennium, fake_fs({}), "Windows"), "and on Windows")
    assert_equal("/steam/millennium/data/gratitude", data_dir.path(millennium, fake_fs({}), nil), "and when the system isn't known")

    -- A plugin with no backend folder gives an empty name, which must not be read as a folder
    fs = fake_fs({ ["/givers.json"] = "stray", ["givers.json"] = "stray" })
    assert_equal(0, data_dir.adopt_legacy_files(fs, logger, "/new", { "" }, { "givers.json" }), "an empty old folder name is skipped")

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

    -- A copy that fails or raises is reported, and the other files are still copied
    fs = fake_fs({ ["/old/cache.json"] = "old cache", ["/old/givers.json"] = "old givers", ["/old/settings.json"] = "old settings" })
    local copy = fs.copy
    fs.copy = function(from, to)
        if from == "/old/cache.json" then return nil end
        if from == "/old/givers.json" then error("the copy blew up") end
        return copy(from, to)
    end
    local count, left_behind = data_dir.adopt_legacy_files(fs, logger, "/new", { "/old" }, { "cache.json", "givers.json", "settings.json" })
    assert_equal(1, count, "the files after a failed copy are still copied")
    assert_equal("old settings", fs.files["/new/settings.json"], "the file after the failed ones was copied")
    assert_equal("/old/cache.json", left_behind["cache.json"], "a file whose copy failed is reported with where it still is")
    assert_equal("/old/givers.json", left_behind["givers.json"], "and so is a file whose copy raised an error")
    assert_equal(nil, left_behind["settings.json"], "a copied file isn't reported")
    assert_equal(nil, fs.files["/new/givers.json.copying"], "no temporary file is left by a copy that raised")
    fs.copy = copy
    count, left_behind = data_dir.adopt_legacy_files(fs, logger, "/new", { "/old" }, { "cache.json", "givers.json", "settings.json" })
    assert_equal(2, count, "both are copied the next time")
    assert_equal(nil, next(left_behind), "and nothing is left behind")

    print("All data_dir tests passed.")
end

run_tests()
