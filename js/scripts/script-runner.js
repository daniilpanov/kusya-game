// Embedded script lifecycle: up(ctx) -> run(ctx, yieldBack) -> down(ctx).
//
// While a script is active it owns the stage: the game must not advance
// (Game guards its click handling) and the script may place its own UI
// into ctx.root on the script layer above the background, under the
// persons. The script ends when it calls yieldBack() or when its run()
// promise settles — whichever comes first. down(ctx) runs exactly once
// per activation, then the abort signal fires, the root is removed and
// the saved script state slot is cleared.

import { validateScriptModule } from '#/scripts/script-module.js';

const cloneJsonState = state => {
    if (state === undefined)
        throw new Error('state is undefined');
    const text = JSON.stringify(state);
    if (text === undefined)
        throw new Error('state is not JSON-serializable');
    return JSON.parse(text);
};

const removeElement = el => {
    if (!el)
        return;
    if (typeof el.remove === 'function')
        el.remove();
    else if (el.parentNode?.removeChild)
        el.parentNode.removeChild(el);
};

export class ScriptRunner {
    constructor({
        game = null,
        resources = null,
        layerElement = null,
        resolveModule,
        getRestoredState = null,
        persistState = null,
        clearState = null,
        documentImpl = null,
    } = {}) {
        if (typeof resolveModule !== 'function')
            throw new Error('ScriptRunner requires a resolveModule(scriptId) function');

        this._game = game;
        this._resources = resources;
        this._layerElement = layerElement;
        this._resolveModule = resolveModule;
        this._getRestoredState = getRestoredState;
        this._persistState = persistState;
        this._clearState = clearState;
        this._document = documentImpl ?? (typeof document !== 'undefined' ? document : null);

        this._active = null;
        this._activePromise = null;
    }

    isActive() {
        return this._active !== null;
    }

    get activeScriptId() {
        return this._active?.scriptId ?? null;
    }

    // Force-finish the active script (scene replacement, end, restart).
    // Resolves once down() and cleanup are done.
    teardown() {
        const active = this._active;
        if (!active)
            return Promise.resolve();
        active.controller.abort();
        active.finish();
        return this._activePromise ?? Promise.resolve();
    }

    // Start a script and resolve when it yields/settles and down() ran.
    // Rejects when up()/run() fail (down() still ran).
    async start({ scriptId, runId, args = [] }) {
        if (this._active)
            throw new Error(
                `Script "${this._active.scriptId}" is already running (nested embedded scripts are not supported)`);

        const mod = validateScriptModule(await this._resolveModule(scriptId), scriptId);

        const root = this._document?.createElement('div') ?? null;
        if (root) {
            root.className = 'script-layer-root';
            this._layerElement?.appendChild?.(root);
        }

        const controller = new AbortController();
        let restoredState = null;
        try {
            const stored = this._getRestoredState?.(runId) ?? null;
            restoredState = stored === null ? null : cloneJsonState(stored);
        } catch (error) {
            console.error(`[script "${scriptId}"] restored state is unusable:`, error);
            restoredState = null;
        }

        let settled = false;
        let resolveDone;
        let rejectDone;
        const done = new Promise((resolve, reject) => {
            resolveDone = value => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            rejectDone = error => {
                if (settled) return;
                settled = true;
                reject(error);
            };
        });

        const ctx = {
            game: this._game,
            resources: this._resources,
            scriptId,
            runId,
            args,
            restoredState,
            root,
            signal: controller.signal,
            save: state => {
                try {
                    const cloned = cloneJsonState(state);
                    this._persistState?.(runId, scriptId, cloned);
                    return true;
                } catch (error) {
                    console.error(`[script "${scriptId}"] save() rejected the state:`, error);
                    return false;
                }
            },
        };

        const yieldBack = () => {
            if (settled) {
                console.warn(`[script "${scriptId}"] yieldBack() called after the script already finished`);
                return;
            }
            resolveDone('yield');
        };

        const active = { scriptId, runId, controller, root, ctx, finish: () => resolveDone('teardown') };
        this._active = active;

        let upStarted = false;
        const lifecycle = (async () => {
            upStarted = true;
            await mod.up(ctx);
            await mod.run(ctx, yieldBack);
            resolveDone('run');
        })();
        lifecycle.catch(error => {
            if (!settled)
                rejectDone(error);
            else
                console.error(`[script "${scriptId}"] failed after it had already finished:`, error);
        });

        const completion = (async () => {
            try {
                await done;
            } finally {
                controller.abort();
                if (upStarted) {
                    try {
                        await mod.down(ctx);
                    } catch (error) {
                        console.error(`[script "${scriptId}"] down() failed:`, error);
                    }
                }
                removeElement(root);
                if (this._active === active)
                    this._active = null;
                try {
                    this._clearState?.(runId);
                } catch (error) {
                    console.error(`[script "${scriptId}"] clearing saved state failed:`, error);
                }
            }
        })();
        this._activePromise = completion;
        return completion;
    }
}
