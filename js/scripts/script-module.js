// Embedded game scripts: module contract validation and loading.
//
// A game script is an ES module exporting exactly three functions:
// up(ctx), down(ctx) and run(ctx, yieldBack). Everything else (extra
// exports, a default export, non-function members) is rejected so a
// broken script fails loudly at load time instead of mid-game.

export const SCRIPT_EXPORTS = ['up', 'down', 'run'];

export function validateScriptModule(mod, label = 'script') {
    if (!mod || (typeof mod !== 'object' && typeof mod !== 'function'))
        throw new Error(`Script "${label}" must be a module object`);

    const actual = Object.keys(mod).sort();
    const expected = [...SCRIPT_EXPORTS].sort();
    if (actual.length !== expected.length || actual.some((name, i) => name !== expected[i]))
        throw new Error(
            `Script "${label}" must export exactly ${expected.join(', ')} (got: ${actual.join(', ') || 'none'})`);

    for (const name of expected)
        if (typeof mod[name] !== 'function')
            throw new Error(`Script "${label}" export "${name}" must be a function`);

    return mod;
}

// Dynamic import of a game-relative URL. In the browser relative
// specifiers resolve against the importing module, so game paths are
// absolutized against the page URL first; in Node (tests) a
// repo-relative path resolves against the repository root.
const ABSOLUTE_OR_SCHEME = /^(https?:|data:|blob:|file:|\/)/;
const EXPLICITLY_RELATIVE = /^\.\.?(\/|$)/;

const defaultImportFn = url => {
    if (typeof window === 'undefined'
        && !ABSOLUTE_OR_SCHEME.test(url) && !EXPLICITLY_RELATIVE.test(url))
        return import(new URL(`../../${url}`, import.meta.url).href);

    if (ABSOLUTE_OR_SCHEME.test(url) || EXPLICITLY_RELATIVE.test(url))
        return import(url);

    const base = typeof document !== 'undefined' ? document.baseURI : undefined;
    return import(base ? new URL(url, base).href : url);
};

export class ScriptModuleLoader {
    constructor(importFn = defaultImportFn) {
        this._importFn = importFn;
        this._cache = new Map();
    }

    // Load and validate a script module by URL. Successful loads are
    // cached (one module instance per URL); failures are evicted so a
    // retry after fixing the file can succeed.
    load(url, label = url) {
        const cached = this._cache.get(url);
        if (cached)
            return cached;

        const promise = Promise.resolve()
            .then(() => this._importFn(url))
            .then(mod => validateScriptModule(mod, label));
        promise.catch(() => {
            if (this._cache.get(url) === promise)
                this._cache.delete(url);
        });
        this._cache.set(url, promise);
        return promise;
    }
}
