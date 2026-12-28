// Game progress checkpoints in localStorage.
//
// localStorage (not cookies) is the safe choice here: progress never
// leaves the browser, needs no encoding, has no ~4KB cookie size cap,
// and holds no credentials — just scene position, variables, stats and
// the visible stage. Storage is best-effort: private-mode/quota errors
// degrade to "no save" instead of breaking the game.
//
// A checkpoint is captured at the START of each action group (before the
// group runs): restoring it reapplies the visuals and variables exactly
// as they were and re-executes that group, so no action is applied twice.
//
// v2 adds embedded-script state slots: scripts: { [runId]: { scriptId,
// state } } where state is a JSON value the script saved via ctx.save().
// Restoring replays the group and hands the slot back to the script's
// up() as restoredState; a script that finished clears its slot.

export const PROGRESS_VERSION = 2;

// The same game is referenced with and without a leading slash
// ('/resources/games/x' from the API/index, 'resources/games/x' from
// direct links) — normalize so both spellings share one checkpoint.
// Saves written before normalization live under the raw key and are
// migrated to the canonical key on first load.
const normalizeGameResource = value => (typeof value === 'string'
    ? value.replace(/^\/+/, '').replace(/\/+$/, '')
    : value);

const storageKeyFor = gameResource => `kusya-progress:v${PROGRESS_VERSION}:${normalizeGameResource(gameResource)}`;
const legacyStorageKeyFor = gameResource => `kusya-progress:v${PROGRESS_VERSION}:${gameResource}`;

// Canonical key first, then the pre-normalization spellings a checkpoint
// may still live under (as passed by the caller, or slash-prefixed).
const storageKeysFor = gameResource => [
    storageKeyFor(gameResource),
    legacyStorageKeyFor(gameResource),
    legacyStorageKeyFor(`/${normalizeGameResource(gameResource)}`),
].filter((key, index, keys) => keys.indexOf(key) === index);

function defaultStorage() {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

const isPlainObject = value =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

const isScalar = value =>
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));

const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);

const clamp01 = value => Math.min(1, Math.max(0, value));

const JSON_INVALID = Symbol('json-invalid');

// Deep-clone a JSON value (null/string/boolean/finite number/array/plain
// object). Anything else — functions, undefined, cycles are impossible
// after JSON.parse but possible pre-save — makes the whole value invalid.
function sanitizeJsonValue(value, depth = 0) {
    if (depth > 100)
        return JSON_INVALID;
    if (isScalar(value))
        return value;
    if (Array.isArray(value)) {
        const out = [];
        for (const item of value) {
            const clean = sanitizeJsonValue(item, depth + 1);
            if (clean === JSON_INVALID)
                return JSON_INVALID;
            out.push(clean);
        }
        return out;
    }
    if (isPlainObject(value)) {
        const out = {};
        for (const [key, item] of Object.entries(value)) {
            const clean = sanitizeJsonValue(item, depth + 1);
            if (clean === JSON_INVALID)
                return JSON_INVALID;
            out[key] = clean;
        }
        return out;
    }
    return JSON_INVALID;
}

// Validate/sanitize an untrusted stored shape. Structural fields must be
// present and sane (otherwise the whole checkpoint is rejected); loose
// collections keep only their well-formed entries.
export function validateProgress(state, gameResource) {
    if (!isPlainObject(state) || state.version !== PROGRESS_VERSION)
        return null;
    if (typeof state.gameResource !== 'string' || !state.gameResource)
        return null;
    if (gameResource !== undefined
        && normalizeGameResource(state.gameResource) !== normalizeGameResource(gameResource))
        return null;
    if (typeof state.sceneKey !== 'string' || !state.sceneKey)
        return null;
    if (!Number.isInteger(state.groupIndex) || state.groupIndex < 0)
        return null;

    const variables = {};
    if (isPlainObject(state.variables)) {
        for (const [key, value] of Object.entries(state.variables))
            if (isScalar(value))
                variables[key] = value;
    }

    const stats = {};
    if (isPlainObject(state.stats)) {
        for (const [key, value] of Object.entries(state.stats))
            if (isFiniteNumber(value))
                stats[key] = value;
    }

    const persons = {};
    if (isPlainObject(state.persons)) {
        for (const [personId, entry] of Object.entries(state.persons)) {
            if (!isPlainObject(entry)
                || !(entry.spriteId === null || typeof entry.spriteId === 'string')
                || !isFiniteNumber(entry.x)
                || !isFiniteNumber(entry.y)
                || typeof entry.visible !== 'boolean')
                continue;
            persons[personId] = {
                spriteId: entry.spriteId,
                x: clamp01(entry.x),
                y: clamp01(entry.y),
                visible: entry.visible,
            };
        }
    }

    const scripts = {};
    if (isPlainObject(state.scripts)) {
        for (const [runId, entry] of Object.entries(state.scripts)) {
            if (!isPlainObject(entry)
                || typeof entry.scriptId !== 'string' || !entry.scriptId
                || !('state' in entry))
                continue;
            const cleanState = sanitizeJsonValue(entry.state);
            if (cleanState !== JSON_INVALID)
                scripts[runId] = { scriptId: entry.scriptId, state: cleanState };
        }
    }

    return {
        version: PROGRESS_VERSION,
        gameResource: normalizeGameResource(state.gameResource),
        sceneKey: state.sceneKey,
        groupIndex: state.groupIndex,
        variables,
        stats,
        background: typeof state.background === 'string' ? state.background : null,
        persons,
        scripts,
        savedAt: isFiniteNumber(state.savedAt) ? state.savedAt : 0,
    };
}

export function saveProgress(gameResource, state, storage = null) {
    const store = storage ?? defaultStorage();
    if (!store || !gameResource || !isPlainObject(state))
        return false;

    const normalized = validateProgress(
        { ...state, version: PROGRESS_VERSION, gameResource, savedAt: Date.now() },
        gameResource,
    );
    if (!normalized)
        return false;

    try {
        store.setItem(storageKeyFor(gameResource), JSON.stringify(normalized));
        return true;
    } catch {
        return false;
    }
}

export function loadProgress(gameResource, storage = null) {
    const store = storage ?? defaultStorage();
    if (!store || !gameResource)
        return null;

    try {
        const keys = storageKeysFor(gameResource);
        let raw = null;
        let foundKey = null;
        for (const key of keys) {
            raw = store.getItem(key);
            if (raw) {
                foundKey = key;
                break;
            }
        }
        if (!raw)
            return null;
        const loaded = validateProgress(JSON.parse(raw), gameResource);
        if (loaded && foundKey !== keys[0]) {
            // Migrate the pre-normalization checkpoint to the canonical key.
            try {
                store.setItem(keys[0], JSON.stringify(loaded));
                store.removeItem(foundKey);
            } catch { /* migration is best-effort */ }
        }
        return loaded;
    } catch {
        return null;
    }
}

export function clearProgress(gameResource, storage = null) {
    const store = storage ?? defaultStorage();
    if (!store || !gameResource)
        return;

    try {
        for (const key of storageKeysFor(gameResource))
            store.removeItem(key);
    } catch {
        /* best-effort */
    }
}

export function hasProgress(gameResource, storage = null) {
    return loadProgress(gameResource, storage) !== null;
}
