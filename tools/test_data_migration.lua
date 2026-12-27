-- Test suite for moving the data files from the old folder to the data folder
--
-- Runs whole start-and-stop sessions through the real JsonStore and data_dir on real temporary
-- files. Folders and copy failures are simulated by the fs stand-in.
local base = os.tmpname()
os.remove(base)

local function read(path)
    local file = io.open(path, "rb")
    if not file then
        return nil
    end
    local content = file:read("*all")
    file:close()
    return content
end

local made = {}
local function write(path, text)
    local file = assert(io.open(path, "wb"))
    file:write(text)
    file:close()
    made[path] = true
end

local function assert_equal(expected, actual, message)
    if expected ~= actual then
        error(string.format("%s\nexpected: %s\nactual:   %s", message, tostring(expected), tostring(actual)), 2)
    end
end

local folders = {}
local failing_copies = {}
local fs = {
    join = function(a, b) return a .. "-" .. b end,
    exists = function(path) return folders[path] or read(path) ~= nil end,
    remove = function(path) return os.remove(path) end,
    create_directories = function(path) folders[path] = true return true end,
    copy = function(from, to)
        for name in pairs(failing_copies) do
            if from:find(name, 1, true) then
                return nil
            end
        end
        write(to, read(from))
        return true
    end,
    rename = function(from, to)
        os.remove(to)
        made[to] = true
        return os.rename(from, to)
    end,
}

local quiet = function() end
package.preload["logger"] = function() return { info = quiet, warn = quiet, error = quiet } end
package.preload["json"] = function()
    return {
        decode = function(text)
            if text:sub(-1) ~= "}" then
                error("json.decode was given damaged text")
            end
            return { raw = text }
        end,
        encode = function(data) return data.raw or "{}" end,
    }
end
package.preload["fs"] = function() return fs end
package.preload["lib.json_guard"] = function() return require("backend.lib.json_guard") end

local JsonStore = require("backend.lib.JsonStore")
local data_dir = require("backend.lib.data_dir")
local logger = require("logger")

local FILES = { "cache.json", "givers.json", "settings.json" }
local run = 0

local function install()
    run = run + 1
    local home = { steam = base .. "steam" .. run, old = base .. "old" .. run }
    folders[home.old] = true
    home.new = data_dir.path({ steam_path = function() return home.steam end }, fs)
    home.old_file = function(name) return fs.join(home.old, name) end
    home.new_file = function(name) return fs.join(home.new, name) end
    return home
end

local function start(home)
    local millennium = { steam_path = function() return home.steam end }
    local dir = data_dir.ensure(millennium, fs, logger, home.old)
    local session = { stores = {}, state = {} }
    for _, name in ipairs(FILES) do
        session.stores[name] = JsonStore.new(dir, name, name)
    end
    if dir ~= home.old then
        local _, left_behind = data_dir.adopt_legacy_files(fs, logger, dir, { home.old }, FILES)
        for name, old_path in pairs(left_behind or {}) do
            session.stores[name].path = old_path
        end
    end
    for _, name in ipairs(FILES) do
        session.state[name] = session.stores[name]:load(nil)
    end
    function session.stop()
        for _, name in ipairs(FILES) do
            session.stores[name]:save(session.state[name])
        end
    end
    return session
end

local function run_tests()
    print("Running Lua data migration tests...")

    -- A normal upgrade: the files are copied once and used from the data folder
    local home = install()
    write(home.old_file("cache.json"), '{"licenses":683}')
    write(home.old_file("givers.json"), '{"gifters":33}')
    local session = start(home)
    assert_equal('{"gifters":33}', session.state["givers.json"].raw, "the first start reads what the old folder had")
    assert_equal('{"gifters":33}', read(home.new_file("givers.json")), "and has copied it to the data folder")
    session.state["givers.json"] = { raw = '{"gifters":34}' }
    session.stop()
    assert_equal('{"gifters":34}', read(home.new_file("givers.json")), "changes are saved in the data folder")
    assert_equal('{"gifters":33}', read(home.old_file("givers.json")), "and the old file is left as it was")
    assert_equal("{}", read(home.new_file("settings.json")), "a file the old folder never had is made in the data folder")
    assert_equal(nil, read(home.old_file("settings.json")), "and not in the old folder")
    session = start(home)
    assert_equal('{"gifters":34}', session.state["givers.json"].raw, "the second start reads the data folder")
    assert_equal('{"licenses":683}', session.state["cache.json"].raw, "for every file")
    session.stop()

    -- One file can't be copied: it stays in use from the old folder, and is copied on the next start
    home = install()
    write(home.old_file("cache.json"), '{"licenses":683}')
    write(home.old_file("givers.json"), '{"gifters":33}')
    failing_copies = { ["givers.json"] = true }
    session = start(home)
    assert_equal('{"gifters":33}', session.state["givers.json"].raw, "a file that couldn't be copied is read from the old folder")
    assert_equal('{"licenses":683}', read(home.new_file("cache.json")), "the other files are copied")
    session.state["givers.json"] = { raw = '{"gifters":34}' }
    session.stop()
    assert_equal(nil, read(home.new_file("givers.json")), "nothing is written to the data folder in its place")
    assert_equal('{"gifters":34}', read(home.old_file("givers.json")), "its changes are saved in the old folder")
    failing_copies = {}
    session = start(home)
    assert_equal('{"gifters":34}', session.state["givers.json"].raw, "the next start copies it, with those changes")
    assert_equal('{"gifters":34}', read(home.new_file("givers.json")), "into the data folder")
    session.stop()

    -- A file that never copies keeps being used and saved where it was
    home = install()
    write(home.old_file("givers.json"), '{"gifters":33}')
    failing_copies = { ["givers.json"] = true }
    for attempt = 1, 3 do
        session = start(home)
        assert_equal('{"gifters":' .. (32 + attempt) .. '}', session.state["givers.json"].raw, "a copy that never works keeps the old file in use, start " .. attempt)
        session.state["givers.json"] = { raw = '{"gifters":' .. (33 + attempt) .. '}' }
        session.stop()
    end
    failing_copies = {}

    -- A new install has nothing to copy
    home = install()
    session = start(home)
    assert_equal(nil, next(session.state["givers.json"]), "a new install starts with nothing")
    session.state["givers.json"] = { raw = '{"gifters":1}' }
    session.stop()
    assert_equal('{"gifters":1}', read(home.new_file("givers.json")), "and saves in the data folder")
    assert_equal(nil, read(home.old_file("givers.json")), "not in the plugin's folder")

    -- A file already in the data folder wins over an old one
    home = install()
    folders[home.new] = true
    write(home.old_file("givers.json"), '{"gifters":10}')
    write(home.new_file("givers.json"), '{"gifters":33}')
    session = start(home)
    assert_equal('{"gifters":33}', session.state["givers.json"].raw, "a file already in the data folder is never replaced by an old one")
    session.stop()
    assert_equal('{"gifters":10}', read(home.old_file("givers.json")), "and the old one is left alone")

    -- A crash part way through a copy left a temporary file
    home = install()
    folders[home.new] = true
    write(home.old_file("givers.json"), '{"gifters":33}')
    write(home.new_file("givers.json") .. ".copying", '{"gift')
    session = start(home)
    assert_equal('{"gifters":33}', session.state["givers.json"].raw, "a half copied file left by a crash doesn't stop the copy")
    assert_equal(nil, read(home.new_file("givers.json") .. ".copying"), "and is gone afterwards")
    session.stop()

    -- The old file is damaged
    home = install()
    write(home.old_file("givers.json"), '{"gifters":3')
    write(home.old_file("cache.json"), '{"licenses":683}')
    session = start(home)
    assert_equal(nil, next(session.state["givers.json"]), "a damaged old file is started without")
    assert_equal('{"licenses":683}', session.state["cache.json"].raw, "and the others are read")
    assert_equal('{"gifters":3', read(home.new_file("givers.json") .. ".damaged"), "a copy of the damaged file is kept")
    made[home.new_file("givers.json") .. ".damaged"] = true
    session.stop()
    assert_equal('{"gifters":3', read(home.old_file("givers.json")), "and the old folder still has it")

    for path in pairs(made) do
        os.remove(path)
        os.remove(path .. ".tmp")
    end
    print("All data migration tests passed.")
end

run_tests()
