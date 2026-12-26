-- Where Gratitude keeps its files.
--
-- They are in Millennium's data folder, which isn't removed when the plugin is uninstalled or
-- replaced. Up to v1.4.3 they were in the plugin's own backend folder; adopt_legacy_files copies
-- those across once.

local FOLDER = "gratitude"

local function path(millennium, fs)
    return fs.join(fs.join(fs.join(millennium.steam_path(), "millennium"), "data"), FOLDER)
end

-- The data folder, made if it isn't there yet. When it can't be made, or this Millennium can't
-- say where Steam is, the fallback folder: the files stay where they always were.
local function ensure(millennium, fs, logger, fallback)
    local ok, dir = pcall(path, millennium, fs)
    if ok and type(dir) == "string" and dir ~= "" then
        if fs.exists(dir) then
            return dir
        end
        local made, result = pcall(fs.create_directories, dir)
        if made and fs.exists(dir) then
            return dir
        end
        logger:error("Couldn't make the data folder " .. dir .. ": " .. tostring(result))
    else
        logger:error("Couldn't find Millennium's data folder: " .. tostring(dir))
    end
    return fallback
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
    ensure = ensure,
    adopt_legacy_files = adopt_legacy_files,
}
