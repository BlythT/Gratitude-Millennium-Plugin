local logger = require("logger")
local json = require("json")
local io = require("io")
local fs = require("fs")
local json_guard = require("lib.json_guard")

local JsonStore = {}
JsonStore.__index = JsonStore

function JsonStore.new(dir, filename, description)
    local self = setmetatable({}, JsonStore)
    self.path = fs.join(dir, filename)
    self.description = description
    return self
end

-- Writes text to a file. Returns true, or false and a reason.
local function write_file(path, text)
    local file, err = io.open(path, "wb")
    if not file then
        return false, err
    end
    local written, write_err = file:write(text)
    local closed, close_err = file:close()
    if not written then
        return false, write_err
    end
    if not closed then
        return false, close_err
    end
    return true
end

local function read_file(path)
    local file, err = io.open(path, "rb")
    if not file then
        return nil, err
    end
    local content = file:read("*all")
    file:close()
    return content
end

function JsonStore:save(data)
    if not self.path then
        logger:error("No valid path provided for " .. self.description .. " file")
        return false
    end

    if self.unreadable then
        logger:error("Not saving the " .. self.description .. " file: it couldn't be read, so it is left as it is")
        return false
    end

    local success, encoded = pcall(json.encode, data)
    if not success then
        logger:error("Failed to encode " .. self.description .. " data: " .. tostring(encoded))
        return false
    end

    -- Nothing changed since the file was last read or written, so leave it alone. Steam shutting
    -- down saves every store, and a file that isn't rewritten can't be cut short by it.
    if encoded == self.on_disk then
        return true
    end

    -- Write a new file beside the old one and swap it in, so the old file stays whole until the
    -- new one is completely written. Writing in place left a cut-off file when Steam or the PC
    -- stopped part way.
    local temp_path = self.path .. ".tmp"
    local written, write_err = write_file(temp_path, encoded)
    if not written then
        logger:error("Failed to write " .. self.description .. " file: " .. tostring(write_err))
        return false
    end
    if read_file(temp_path) ~= encoded then
        logger:error("The " .. self.description .. " file didn't read back as written; keeping the old one")
        fs.remove(temp_path, false)
        return false
    end

    local renamed, rename_err = fs.rename(temp_path, self.path, false)
    if not renamed then
        -- Swapping can fail when something else has the file open. Write in place instead.
        logger:warn("Couldn't swap in the new " .. self.description .. " file (" .. tostring(rename_err) .. "), writing in place")
        fs.remove(temp_path, false)
        written, write_err = write_file(self.path, encoded)
        if not written then
            logger:error("Failed to write " .. self.description .. " file: " .. tostring(write_err))
            return false
        end
    end

    self.on_disk = encoded
    logger:info(self.description .. " saved to " .. self.path)
    return true
end

function JsonStore:load(defaultState)
    if not self.path then
        logger:error("No valid path provided for " .. self.description .. " file")
        return defaultState or {}
    end

    if not fs.exists(self.path) then
        logger:info(self.description .. " file doesn't exist at " .. self.path)
        return defaultState or {}
    end

    local content, err = read_file(self.path)
    if not content then
        -- It may only be locked by another program, so save() must not replace it with what we have
        self.unreadable = true
        logger:error("Failed to open " .. self.description .. " file for reading: " .. tostring(err))
        return defaultState or {}
    end

    if #content == 0 then
        logger:info(self.description .. " file is empty at " .. self.path)
        return defaultState or {}
    end

    -- A damaged file must not reach json.decode: see lib/json_guard.lua
    local success, decoded = json_guard.decode(json, content)
    if not success then
        -- Keep the damaged file for a look later; the next save replaces the original
        local kept = fs.copy(self.path, self.path .. ".damaged", false)
        logger:error(self.description .. " file at " .. self.path .. " is damaged (" .. tostring(decoded) .. "), starting without it"
            .. (kept and ". A copy was kept as " .. self.path .. ".damaged" or ""))
        return defaultState or {}
    end

    self.on_disk = content
    logger:info(self.description .. " loaded successfully from " .. self.path)
    return decoded
end

return JsonStore
