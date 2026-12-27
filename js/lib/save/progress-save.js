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

export const PROGRESS_VERSION = 1;

const storageKeyFor = gameResource => `kusya-progress:v${PROGRESS_VERSION}:${gameResource}`;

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

// Validate/sanitize an untrusted stored shape. Structural fields must be
// present and sane (otherwise the whole checkpoint is rejected); loose
// collections keep only their well-formed entries.
export function validateProgress(state, gameResource) {
    if (!isPlainObject(state) || state.version !== PROGRESS_VERSION)
        return null;
    if (typeof state.gameResource !== 'string' || !state.gameResource)
        return null;
    if (gameResource !== undefined && state.gameResource !== gameResource)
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

    return {
        version: PROGRESS_VERSION,
        gameResource: state.gameResource,
        sceneKey: state.sceneKey,
        groupIndex: state.groupIndex,
        variables,
        stats,
        background: typeof state.background === 'string' ? state.background : null,
        persons,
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
        const raw = store.getItem(storageKeyFor(gameResource));
        if (!raw)
            return null;
        return validateProgress(JSON.parse(raw), gameResource);
    } catch {
        return null;
    }
}

export function clearProgress(gameResource, storage = null) {
    const store = storage ?? defaultStorage();
    if (!store || !gameResource)
        return;

    try {
        store.removeItem(storageKeyFor(gameResource));
    } catch {
        /* best-effort */
    }
}

export function hasProgress(gameResource, storage = null) {
    return loadProgress(gameResource, storage) !== null;
}
