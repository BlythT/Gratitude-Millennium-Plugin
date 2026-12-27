-- Where Gratitude keeps its files.
--
-- They are in a data folder of Millennium's, which isn't removed when the plugin is uninstalled
-- or replaced. It doesn't depend on the plugin's backend folder, which a single-file (.star)
-- plugin doesn't have. Up to v1.4.3 the files were in that backend folder; adopt_legacy_files
-- copies them across.

local FOLDER = "gratitude"

-- Where the data folder should be. os_name is LuaJIT's jit.os. On macOS steam_path() points inside
-- the Steam app bundle, so Millennium's own folder is used instead. Raises when Millennium gives
-- no folder: an empty one would make a relative path.
local function path(millennium, fs, os_name)
    local root
    if os_name == "OSX" then
        root = millennium.get_install_path()
        if type(root) ~= "string" or root == "" then
            error("Millennium gave no folder of its own")
        end
    else
        local steam = millennium.steam_path()
        if type(steam) ~= "string" or steam == "" then
            error("Millennium gave no Steam folder")
        end
        root = fs.join(steam, "millennium")
    end
    return fs.join(fs.join(root, "data"), FOLDER)
end

-- Whether a file can be made in dir, tried with a small one that is removed again. A folder can
-- exist and still refuse writes, and a plain file in its place passes fs.exists. files has open
-- and remove, so tests can stand in for io.open and os.remove.
local function writable(fs, dir, files)
    local probe = fs.join(dir, ".write-test")
    local file = files.open(probe, "wb")
    if not file then
        return false
    end
    file:close()
    files.remove(probe)
    return true
end

-- The data folder, made if it isn't there yet. When it can't be found, made or written to, the
-- fallback folder: the files stay where they always were. files and os_name are only passed by
-- tests.
local function ensure(millennium, fs, logger, fallback, files, os_name)
    files = files or { open = io.open, remove = os.remove }
    os_name = os_name or (jit and jit.os)
    local ok, dir = pcall(path, millennium, fs, os_name)
    if ok and type(dir) == "string" and dir ~= "" then
        local result
        if not fs.exists(dir) then
            ok, result = pcall(fs.create_directories, dir)
        end
        if fs.exists(dir) then
            if writable(fs, dir, files) then
                return dir
            end
            logger:error("Can't write to the data folder " .. dir)
        else
            logger:error("Couldn't make the data folder " .. dir .. ": " .. tostring(result))
        end
    else
        logger:error("Couldn't find Millennium's data folder: " .. tostring(dir))
    end
    return fallback
end

-- Copies source to target under a temporary name and renames it, so a copy cut short is never
-- read as the real file. Returns true, or false and a reason. fs.copy can fail by returning
-- nothing at all.
local function copy_one(fs, source, target)
    local temp = target .. ".copying"
    local ok, err = fs.copy(source, temp, false)
    if ok then
        ok, err = fs.rename(temp, target, false)
    end
    if not ok then
        pcall(fs.remove, temp, false)
        return false, err or "no reason given"
    end
    return true
end

-- Copies each named file that dir doesn't have yet from the first legacy folder that has it. The
-- old files are never changed or removed, so they stay as a spare copy. Each file is copied under
-- its own pcall, so one failure doesn't stop the rest.
-- Returns how many files were copied, and a table of those that couldn't be: file name to the old
-- path, which the caller keeps using so that no new file is made in dir. A file in dir is never
-- copied over, so making one would leave the old contents behind for good.
local function adopt_legacy_files(fs, logger, dir, legacy, filenames)
    local copied = 0
    local left_behind = {}
    for _, filename in ipairs(filenames) do
        local target = fs.join(dir, filename)
        if not fs.exists(target) then
            for _, legacy_dir in ipairs(legacy) do
                -- A .star plugin has no backend folder, and its name comes through as ""
                local source = legacy_dir ~= "" and fs.join(legacy_dir, filename)
                if source and fs.exists(source) then
                    local ran, ok, err = pcall(copy_one, fs, source, target)
                    if ran and ok then
                        copied = copied + 1
                        logger:info("Copied " .. filename .. " from " .. legacy_dir)
                    else
                        left_behind[filename] = source
                        logger:error("Couldn't copy " .. filename .. " from " .. legacy_dir .. ": " .. tostring(ran and err or ok))
                    end
                    break
                end
            end
        end
    end
    return copied, left_behind
end

return {
    path = path,
    ensure = ensure,
    adopt_legacy_files = adopt_legacy_files,
}
