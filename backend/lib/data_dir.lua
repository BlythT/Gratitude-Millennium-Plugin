-- Where Gratitude keeps its files.
--
-- A packed (.star) plugin has no folder of its own, and utils.get_backend_path() is empty for it,
-- so the files go in Millennium's data folder. Up to v1.4.3 Gratitude was an unpacked plugin and
-- kept them in its own backend folder; adopt_legacy_files copies those across once.

local FOLDER = "gratitude"

local function path(millennium, fs)
    return fs.join(fs.join(fs.join(millennium.steam_path(), "millennium"), "data"), FOLDER)
end

-- The backend folders an unpacked install could be in, most likely first
local function legacy_dirs(millennium, fs, getenv)
    local dirs = {}
    local seen = {}
    local function add(plugins_dir)
        if type(plugins_dir) ~= "string" or plugins_dir == "" then
            return
        end
        local dir = fs.join(fs.join(plugins_dir, FOLDER), "backend")
        if not seen[dir] then
            seen[dir] = true
            dirs[#dirs + 1] = dir
        end
    end

    add(getenv("MILLENNIUM__PLUGINS_PATH"))
    add(fs.join(fs.join(millennium.steam_path(), "millennium"), "plugins"))
    local data_home = getenv("XDG_DATA_HOME")
    if type(data_home) == "string" and data_home ~= "" then
        add(fs.join(fs.join(data_home, "millennium"), "plugins"))
    end
    local home = getenv("HOME")
    if type(home) == "string" and home ~= "" then
        add(fs.join(fs.join(fs.join(fs.join(home, ".local"), "share"), "millennium"), "plugins"))
    end
    return dirs
end

-- Copies each named file that dir doesn't have yet from the first legacy folder that has it.
-- Nothing is overwritten or removed, so the old files stay as a spare copy. A file is copied
-- under a temporary name and renamed, so a copy cut short is never read as the real file.
-- Returns how many files were copied.
local function adopt_legacy_files(fs, logger, dir, legacy, filenames)
    local copied = 0
    for _, filename in ipairs(filenames) do
        local target = fs.join(dir, filename)
        if not fs.exists(target) then
            for _, legacy_dir in ipairs(legacy) do
                local source = fs.join(legacy_dir, filename)
                if fs.exists(source) then
                    local temp = target .. ".copying"
                    local ok, err = fs.copy(source, temp, false)
                    if ok then
                        ok, err = fs.rename(temp, target, false)
                    end
                    if ok then
                        copied = copied + 1
                        logger:info("Copied " .. filename .. " from " .. legacy_dir)
                    else
                        fs.remove(temp, false)
                        logger:error("Couldn't copy " .. filename .. " from " .. legacy_dir .. ": " .. tostring(err))
                    end
                    break
                end
            end
        end
    end
    return copied
end

return {
    path = path,
    legacy_dirs = legacy_dirs,
    adopt_legacy_files = adopt_legacy_files,
}
