-- Test suite for backend/lib/json_guard.lua
local json_guard = require("backend.lib.json_guard")

local function assert_equal(expected, actual, message)
    if expected ~= actual then
        error(message .. " (Expected: " .. tostring(expected) .. ", Got: " .. tostring(actual) .. ")", 2)
    end
end

local VALID = {
    '{}', '[]', ' { } ', '[ ]', 'null', 'true', 'false', '0', '-0', '12', '-1.5', '1e10', '1.25E-3', '""', '"a"',
    '{"a":1}', '{"a":{"b":[1,2,{"c":null}]},"d":"e"}', '[1,"two",[3],{"four":4},true,false,null]',
    '{"name":"Portal 2","date":"Dec 22, 2012","acquisition":"Gift/Guest Pass"}',
    '"quote \\" slash \\\\ solidus \\/ and \\b\\f\\n\\r\\t"', '"\\u00e9 and \\ud83c\\udf81"',
    '"caf\195\169 \240\159\142\129"', '\n{\r\n\t"a" : [ 1 , 2 ] \n}\n',
}

local INVALID = {
    '', ' ', '{', '}', '[', ']', '{"a"', '{"a":', '{"a":1', '{"a":1,', '{"a":1,}', '[1,', '[1,]', '[1 2]', '{"a" 1}',
    '{a:1}', "{'a':1}", '{"a":1}}', '{"a":1} x', '[1][2]', '"abc', '"abc\\', '"abc\\"', '"\\x"', '"\\u12"', '"\\u12g4"',
    '"\\u0000"', '"\\ud83c"', '"\\ud83c\\u0041"', '"\\udf81"', '"line\nbreak"', '"tab\there"', 'nul', 'tru', 'True',
    'nulll', '01', '1.', '.5', '-', '+1', '1e', '1e+', '0x10', 'NaN', 'Infinity', '{"a":1,"b"}', '{"a":[1,2}', '[{"a":1]',
    '{"a":"b', '{"date":"Dec 22, 20',
}

local function run_tests()
    print("Running Lua json_guard tests...")

    for _, text in ipairs(VALID) do
        assert_equal(true, json_guard.is_valid_json(text), "should accept " .. text)
    end
    for _, text in ipairs(INVALID) do
        assert_equal(false, json_guard.is_valid_json(text), "should turn away " .. text)
    end

    assert_equal(false, json_guard.is_valid_json(nil), "nil isn't JSON")
    assert_equal(false, json_guard.is_valid_json(12), "a number value isn't JSON text")
    assert_equal(false, json_guard.is_valid_json({}), "a table isn't JSON text")

    -- A file cut short anywhere is turned away: every prefix of a document, bar the whole of it
    local document = '{"byAppId":{"620":{"date":"Dec 22, 2012","acquisition":"Gift/Guest Pass"},"400":{"date":"Jan 2, 2011","acquisition":"Retail"}},"byName":{"Portal 2":{"date":"Dec 22, 2012","n":[1,-2.5e3,true,null]}},"count":2}'
    assert_equal(true, json_guard.is_valid_json(document), "the whole document is valid")
    for length = 0, #document - 1 do
        assert_equal(false, json_guard.is_valid_json(document:sub(1, length)), "cut to " .. length .. " bytes should be turned away")
    end

    -- Nesting deeper than any real file is turned away, without running out of stack
    assert_equal(true, json_guard.is_valid_json(string.rep("[", 100) .. string.rep("]", 100)), "100 levels are fine")
    assert_equal(false, json_guard.is_valid_json(string.rep("[", 100000) .. string.rep("]", 100000)), "100000 levels are turned away")
    assert_equal(false, json_guard.is_valid_json(string.rep("[", 100000)), "100000 unclosed brackets are turned away")

    -- decode only hands valid text to the json module
    local calls = 0
    local fake_json = {
        decode = function(text)
            calls = calls + 1
            return { text = text }
        end,
    }
    local ok, value = json_guard.decode(fake_json, '{"a":1}')
    assert_equal(true, ok, "valid text decodes")
    assert_equal('{"a":1}', value.text, "the decoded value is returned")
    assert_equal(1, calls, "json.decode was called for valid text")

    local bad_ok, reason = json_guard.decode(fake_json, '{"a":')
    assert_equal(false, bad_ok, "cut-off text doesn't decode")
    assert_equal("string", type(reason), "a reason is returned")
    assert_equal(1, calls, "json.decode was not called for cut-off text")

    local nil_ok = json_guard.decode(fake_json, nil)
    assert_equal(false, nil_ok, "nil doesn't decode")
    assert_equal(1, calls, "json.decode was not called for nil")

    -- A json module that still raises is caught
    local raising = { decode = function() error("boom") end }
    local raised_ok = json_guard.decode(raising, '{}')
    assert_equal(false, raised_ok, "an error from json.decode is caught")

    print("All tests passed successfully!")
end

run_tests()
