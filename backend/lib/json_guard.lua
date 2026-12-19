-- Checks that text is complete, valid JSON before it is handed to json.decode.
--
-- A data file can be left cut short or scrambled when the PC loses power or Steam is killed while
-- it is being written. json.decode raises an error on such a file, and on some Millennium versions
-- (v3.6.3) that error crashes the plugin's backend even when it is caught with pcall: the plugin
-- then fails to start every time until the file is deleted by hand. So a damaged file must be
-- recognised without raising anything. This is plain Lua with no modules, and it never raises.
--
-- It is stricter than the JSON standard needs where that is simpler (no control characters in
-- strings, no lone surrogates, a nesting limit). Gratitude's own files never contain those, and
-- turning away an odd file only means it is read again from Steam.

local MAX_DEPTH = 200

local QUOTE, BACKSLASH = 34, 92
local OPEN_BRACE, CLOSE_BRACE = 123, 125
local OPEN_BRACKET, CLOSE_BRACKET = 91, 93
local COMMA, COLON = 44, 58

-- The characters that may follow a backslash, other than u: " \ / b f n r t
local SIMPLE_ESCAPES = { [34] = true, [92] = true, [47] = true, [98] = true, [102] = true, [110] = true, [114] = true, [116] = true }

local function skip_space(text, at)
    local _, last = text:find("^[ \t\r\n]*", at)
    return last + 1
end

-- text:byte(at) is the opening quote. Returns the position after the closing quote, or nil.
local function string_end(text, at)
    at = at + 1
    while true do
        -- The next quote, backslash or control character; everything before it is plain text
        local found = text:find('["\\%c]', at)
        if not found then
            return nil
        end
        local byte = text:byte(found)
        if byte == QUOTE then
            return found + 1
        elseif byte ~= BACKSLASH then
            return nil
        end
        local escaped = text:byte(found + 1)
        if escaped == 117 then
            local code = tonumber(text:match("^%x%x%x%x", found + 2) or "", 16)
            if not code or code == 0 or (code >= 0xDC00 and code <= 0xDFFF) then
                return nil
            end
            if code >= 0xD800 and code <= 0xDBFF then
                -- The first half of a pair must be followed by the second half
                local low = tonumber(text:match("^\\u(%x%x%x%x)", found + 6) or "", 16)
                if not low or low < 0xDC00 or low > 0xDFFF then
                    return nil
                end
                at = found + 12
            else
                at = found + 6
            end
        elseif escaped and SIMPLE_ESCAPES[escaped] then
            at = found + 2
        else
            return nil
        end
    end
end

-- Returns the position after the number starting at `at`, or nil
local function number_end(text, at)
    local _, last = text:find("^%-?%d+", at)
    if not last then
        return nil
    end
    -- No leading zeros: 0 and 0.5 are numbers, 05 is not
    local digits = text:match("^%-?(%d+)", at)
    if #digits > 1 and digits:sub(1, 1) == "0" then
        return nil
    end
    local _, fraction = text:find("^%.%d+", last + 1)
    last = fraction or last
    local _, exponent = text:find("^[eE][%+%-]?%d+", last + 1)
    return (exponent or last) + 1
end

local value_end

-- text:byte(at) is the opening bracket. Returns the position after the closing bracket, or nil.
local function array_end(text, at, depth)
    at = skip_space(text, at + 1)
    if text:byte(at) == CLOSE_BRACKET then
        return at + 1
    end
    while true do
        at = value_end(text, at, depth)
        if not at then
            return nil
        end
        at = skip_space(text, at)
        local byte = text:byte(at)
        if byte == CLOSE_BRACKET then
            return at + 1
        elseif byte ~= COMMA then
            return nil
        end
        at = skip_space(text, at + 1)
    end
end

-- text:byte(at) is the opening brace. Returns the position after the closing brace, or nil.
local function object_end(text, at, depth)
    at = skip_space(text, at + 1)
    if text:byte(at) == CLOSE_BRACE then
        return at + 1
    end
    while true do
        if text:byte(at) ~= QUOTE then
            return nil
        end
        at = string_end(text, at)
        if not at then
            return nil
        end
        at = skip_space(text, at)
        if text:byte(at) ~= COLON then
            return nil
        end
        at = value_end(text, skip_space(text, at + 1), depth)
        if not at then
            return nil
        end
        at = skip_space(text, at)
        local byte = text:byte(at)
        if byte == CLOSE_BRACE then
            return at + 1
        elseif byte ~= COMMA then
            return nil
        end
        at = skip_space(text, at + 1)
    end
end

-- Returns the position after the value starting at `at`, or nil when there isn't a valid one
value_end = function(text, at, depth)
    local byte = text:byte(at)
    if byte == OPEN_BRACE or byte == OPEN_BRACKET then
        if depth >= MAX_DEPTH then
            return nil
        end
        if byte == OPEN_BRACE then
            return object_end(text, at, depth + 1)
        end
        return array_end(text, at, depth + 1)
    elseif byte == QUOTE then
        return string_end(text, at)
    elseif text:sub(at, at + 3) == "true" or text:sub(at, at + 3) == "null" then
        return at + 4
    elseif text:sub(at, at + 4) == "false" then
        return at + 5
    end
    return number_end(text, at)
end

-- True when text is one complete JSON value with nothing after it. Never raises.
local function is_valid_json(text)
    if type(text) ~= "string" then
        return false
    end
    local at = value_end(text, skip_space(text, 1), 0)
    if not at then
        return false
    end
    return skip_space(text, at) == #text + 1
end

-- Decodes text with the given json module, only after checking it here. Returns true and the value,
-- or false and a reason. Use this in place of pcall(json.decode, text).
local function decode(json, text)
    if not is_valid_json(text) then
        return false, "not complete, valid JSON"
    end
    return pcall(json.decode, text)
end

return {
    is_valid_json = is_valid_json,
    decode = decode,
}
