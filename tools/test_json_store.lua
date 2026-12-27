-- Test suite for backend/lib/JsonStore.lua
--
-- Millennium's modules are replaced with stand-ins that work on real temporary files.
-- The json stand-in stores text as-is ({ raw = text }) and raises on anything the real one would
-- reject, so a test fails if damaged text ever reaches json.decode.

-- Every file the store makes starts with this temporary name
local temp_base = os.tmpname()
os.remove(temp_base)

local function read(path)
    local file = io.open(path, "rb")
    if not file then
        return nil
    end
    local content = file:read("*all")
    file:close()
    return content
end

local function write(path, text)
    local file = assert(io.open(path, "wb"))
    file:write(text)
    file:close()
end

local logged = {}
local function log_as(level)
    return function(_, message)
        logged[#logged + 1] = level .. ": " .. message
    end
end

local decode_calls = 0
local fail_rename = false
local renames = 0
local unreadable_path = nil

package.preload["logger"] = function()
    return { info = log_as("info"), warn = log_as("warn"), error = log_as("error") }
end
package.preload["json"] = function()
    return {
        decode = function(text)
            decode_calls = decode_calls + 1
            if text:sub(-1) ~= "}" then
                error("json.decode was given damaged text")
            end
            return { raw = text }
        end,
        encode = function(data)
            return data.raw
        end,
    }
end
package.preload["fs"] = function()
    return {
        join = function(a, b) return a .. "-" .. b end,
        exists = function(path) return path == unreadable_path or read(path) ~= nil end,
        remove = function(path) return os.remove(path) end,
        copy = function(from, to)
            write(to, read(from))
            return true
        end,
        rename = function(from, to)
            renames = renames + 1
            if fail_rename then
                return nil, "access denied"
            end
            os.remove(to)
            return os.rename(from, to)
        end,
    }
end
package.preload["lib.json_guard"] = function()
    return require("backend.lib.json_guard")
end

local JsonStore = require("backend.lib.JsonStore")

local function assert_equal(expected, actual, message)
    if expected ~= actual then
        error(message .. " (Expected: " .. tostring(expected) .. ", Got: " .. tostring(actual) .. ")", 2)
    end
end

local function run_tests()
    print("Running Lua JsonStore tests...")
    local path = temp_base .. "-store.json"

    -- No file: the default comes back
    local store = JsonStore.new(temp_base, "store.json", "Test store")
    assert_equal(nil, store:load(nil) and nil, "loading a missing file doesn't fail")
    assert_equal("default", store:load("default"), "a missing file gives the default")

    -- Saving writes the file and leaves no temporary file behind
    assert_equal(true, store:save({ raw = '{"a":1}' }), "save succeeds")
    assert_equal('{"a":1}', read(path), "the file has the saved text")
    assert_equal(nil, read(path .. ".tmp"), "no temporary file is left")
    assert_equal(1, renames, "the new file was swapped in")

    -- Saving the same data again doesn't touch the file
    assert_equal(true, store:save({ raw = '{"a":1}' }), "an unchanged save succeeds")
    assert_equal(1, renames, "an unchanged save writes nothing")
    assert_equal(true, store:save({ raw = '{"a":2}' }), "a changed save succeeds")
    assert_equal(2, renames, "a changed save writes")
    assert_equal('{"a":2}', read(path), "the file has the changed text")

    -- A fresh store reads the file, and then also skips an unchanged save
    local second = JsonStore.new(temp_base, "store.json", "Test store")
    assert_equal('{"a":2}', second:load(nil).raw, "the saved file loads")
    assert_equal(true, second:save({ raw = '{"a":2}' }), "saving what was loaded succeeds")
    assert_equal(2, renames, "saving what was loaded writes nothing")

    -- When the swap fails, the file is still written and the temporary file is removed
    fail_rename = true
    assert_equal(true, second:save({ raw = '{"a":3}' }), "save succeeds when the swap fails")
    assert_equal('{"a":3}', read(path), "the file was written in place")
    assert_equal(nil, read(path .. ".tmp"), "the temporary file was removed")
    fail_rename = false

    -- A file cut short is never decoded: the default comes back and a copy is kept
    write(path, '{"byAppId":{"620":{"date":"Dec 22, 20')
    decode_calls = 0
    local third = JsonStore.new(temp_base, "store.json", "Test store")
    assert_equal("default", third:load("default"), "a cut-off file gives the default")
    assert_equal(0, decode_calls, "a cut-off file never reaches json.decode")
    assert_equal('{"byAppId":{"620":{"date":"Dec 22, 20', read(path .. ".damaged"), "a copy of the damaged file is kept")
    assert_equal(true, logged[#logged]:find("damaged", 1, true) ~= nil, "the damage is logged")

    -- The next save replaces the damaged file
    assert_equal(true, third:save({ raw = '{"a":4}' }), "saving over a damaged file succeeds")
    assert_equal('{"a":4}', read(path), "the damaged file was replaced")

    -- An empty file gives the default without decoding
    write(path, "")
    decode_calls = 0
    assert_equal("default", JsonStore.new(temp_base, "store.json", "Test store"):load("default"), "an empty file gives the default")
    assert_equal(0, decode_calls, "an empty file never reaches json.decode")

    os.remove(path)
    os.remove(path .. ".damaged")
    -- A file that exists but can't be opened is left alone
    unreadable_path = temp_base .. "-locked.json"
    local locked = JsonStore.new(temp_base, "locked.json", "Locked store")
    local loaded = locked:load(nil)
    assert_equal(nil, next(loaded), "a file that can't be read loads as nothing")
    assert_equal(false, locked:save({ raw = '{"a":5}' }), "and is not saved over")
    assert_equal(nil, read(unreadable_path), "so nothing is written in its place")
    unreadable_path = nil

    print("All tests passed successfully!")
end

run_tests()
