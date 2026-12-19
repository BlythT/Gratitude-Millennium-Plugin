# Backend AGENTS

## Scope

This directory owns Lua backend persistence and Millennium callables.

Primary file:

- `main.lua`

Runtime data files, kept in `<Steam>/millennium/data/gratitude/` (see `lib/data_dir.lua`):

- `gratitude_cache.json`
- `gratitude_consent.json`
- `gratitude_friends.json`
- `gratitude_givers.json`
- `gratitude_gift_history.json`
- `gratitude_settings.json`

These JSON files are runtime state, not source files. Avoid editing or deleting them unless the task explicitly requires it. The plugin is packed into one `.star` file, so it has no backend folder at runtime and `utils.get_backend_path()` is empty.

## Responsibilities

- Persist per-account license cache
- Persist per-account consent state
- Persist per-account giver records
- Persist per-account friends cache
- Expose callable methods used by `frontend/` and `webkit/`

## Important Backend Rules

- Keep storage keyed by Steam Account ID at the top level.
- Keep license cache shape compatible with frontend expectations:
  - input from webkit: `{ item, date, acquisition }`
  - stored cache: `{ [gameName]: { date, acquisition } }`
- Keep giver and friends data isolated per Steam account.
- Native file access belongs here, not in `frontend/` or `webkit/`.

## Functions Called From The Frontend And Webkit

- Mark each one `---@ffi`, with a `---@param` line per parameter and a `---@return` line. The compiler fails the build when the frontend or webkit calls a function that isn't marked, and writes the TypeScript types for `backend` from these lines.
- A returned string of JSON reaches the caller already parsed. Callers read it with `fromBackendJson` (`lib/backend-json.ts`).
- Arguments arrive in the order the Lua function declares them. Most are strings, so the type check won't catch two of them swapped.

## Working Safely

- Prefer additive changes and preserve existing on-disk formats unless a migration is intentional.
- If you change persistence format, update all readers and writers together.
- Keep logging useful and concise with the existing Gratitude prefix style.
- Do not move persistence into another runtime surface.

## Verification

- Run `npm run build` and `npm run type-check` after changing a function the frontend or webkit calls.
- Run `npm run test:lua` for the modules in `lib/`.
- For backend behavior, verify through manual plugin flows in Steam:
  - consent save/load
  - cache clear and repopulate
  - giver add/edit/delete
  - friends cache save/load
