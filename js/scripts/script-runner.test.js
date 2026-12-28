import { strict as assert } from 'assert';
import { ScriptRunner } from '#/scripts/script-runner.js';

const makeEl = tag => ({
    tagName: tag,
    className: '',
    style: {},
    children: [],
    parentNode: null,
    removed: false,
    appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
    },
    remove() {
        this.removed = true;
        if (this.parentNode) {
            const index = this.parentNode.children.indexOf(this);
            if (index >= 0)
                this.parentNode.children.splice(index, 1);
            this.parentNode = null;
        }
    },
});

const makeRunner = (module, extra = {}) => {
    const layer = makeEl('div');
    const persisted = [];
    const cleared = [];
    const runner = new ScriptRunner({
        game: { marker: 'fake-game' },
        resources: { marker: 'fake-resources' },
        layerElement: layer,
        documentImpl: { createElement: tag => makeEl(tag) },
        resolveModule: async () => module,
        getRestoredState: () => extra.restoredState ?? null,
        persistState: (runId, scriptId, state) => persisted.push({ runId, scriptId, state }),
        clearState: runId => cleared.push(runId),
        ...extra.options,
    });
    return { runner, layer, persisted, cleared };
};

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

{
    // yieldBack path: up -> run -> yield -> down exactly once, full cleanup
    const calls = [];
    let yieldBackRef;
    let downSignalAborted;
    const mod = {
        up(ctx) { calls.push(['up', ctx.game.marker, ctx.resources.marker, ctx.restoredState]); },
        run(ctx, yieldBack) {
            calls.push(['run', ctx.args]);
            yieldBackRef = yieldBack;
            return new Promise(() => {}); // waits for external events; yieldBack ends it
        },
        down(ctx) { calls.push(['down']); downSignalAborted = ctx.signal.aborted; },
    };
    const { runner, layer, cleared } = makeRunner(mod);
    const started = runner.start({ scriptId: 's1', runId: 'r1', args: ['a', 2] });
    await tick();
    assert.equal(runner.isActive(), true);
    assert.equal(runner.activeScriptId, 's1');
    assert.equal(layer.children.length, 1);
    assert.equal(layer.children[0].className, 'script-layer-root');

    const root = layer.children[0];
    yieldBackRef();
    yieldBackRef(); // second call is only a warning
    await started;

    assert.deepEqual(calls, [
        ['up', 'fake-game', 'fake-resources', null],
        ['run', ['a', 2]],
        ['down'],
    ]);
    assert.equal(downSignalAborted, true);
    assert.equal(root.removed, true);
    assert.equal(layer.children.length, 0);
    assert.deepEqual(cleared, ['r1']);
    assert.equal(runner.isActive(), false);
    assert.equal(runner.activeScriptId, null);
}

{
    // run() resolving without yieldBack also completes the script
    const calls = [];
    const mod = {
        async up() { calls.push('up'); },
        async run() { calls.push('run'); },
        down() { calls.push('down'); },
    };
    const { runner } = makeRunner(mod);
    await runner.start({ scriptId: 's2', runId: 'r2' });
    assert.deepEqual(calls, ['up', 'run', 'down']);
}

{
    // a throwing run() rejects start() but down() still runs and cleans up
    const calls = [];
    const mod = {
        up() { calls.push('up'); },
        run() { throw new Error('run boom'); },
        down() { calls.push('down'); },
    };
    const { runner, layer } = makeRunner(mod);
    await assert.rejects(runner.start({ scriptId: 's3', runId: 'r3' }), /run boom/);
    assert.deepEqual(calls, ['up', 'down']);
    assert.equal(layer.children.length, 0);
    assert.equal(runner.isActive(), false);
}

{
    // a throwing up() rejects, run() never happens, down() still attempted
    const calls = [];
    const mod = {
        up() { throw new Error('up boom'); },
        run() { calls.push('run'); },
        down() { calls.push('down'); },
    };
    const { runner } = makeRunner(mod);
    await assert.rejects(runner.start({ scriptId: 's4', runId: 'r4' }), /up boom/);
    assert.deepEqual(calls, ['down']);
}

{
    // down() failure is logged, not propagated
    const mod = {
        up() {},
        run(ctx, yieldBack) { yieldBack(); },
        down() { throw new Error('down boom'); },
    };
    const { runner } = makeRunner(mod);
    await runner.start({ scriptId: 's5', runId: 'r5' });
    assert.equal(runner.isActive(), false);
}

{
    // nested start is rejected while a script is active; teardown finishes it
    let releaseRun;
    const gate = new Promise(resolve => { releaseRun = resolve; });
    const calls = [];
    const mod = {
        up() { calls.push('up'); },
        async run() { await gate; calls.push('run-done'); },
        down() { calls.push('down'); },
    };
    const { runner } = makeRunner(mod);
    const started = runner.start({ scriptId: 'outer', runId: 'r6' });
    await tick();

    await assert.rejects(
        runner.start({ scriptId: 'inner', runId: 'r6b' }),
        /already running/);

    await runner.teardown();
    await started;
    releaseRun();
    await tick();
    // down already ran at teardown; the abandoned run() body may still finish after it
    assert.deepEqual(calls, ['up', 'down', 'run-done']);
    assert.equal(runner.isActive(), false);
}

{
    // restored state reaches ctx.restoredState as a deep clone
    const stored = { count: 3, nested: { flag: true } };
    let seenInUp;
    const mod = {
        up(ctx) {
            seenInUp = ctx.restoredState;
            ctx.restoredState.count = 99;
            ctx.restoredState.nested.flag = false;
        },
        run(ctx, yieldBack) { yieldBack(); },
        down() {},
    };
    const { runner } = makeRunner(mod, { restoredState: stored });
    await runner.start({ scriptId: 's7', runId: 'r7' });
    assert.equal(seenInUp.count, 99);
    assert.deepEqual(stored, { count: 3, nested: { flag: true } });
}

{
    // ctx.save clones and persists serializable state, rejects the rest
    const cyclic = {};
    cyclic.self = cyclic;
    let saveResults;
    const mod = {
        up(ctx) {
            saveResults = [
                ctx.save({ count: 1 }),
                ctx.save(cyclic),
                ctx.save(undefined),
                ctx.save(() => 1),
            ];
        },
        run(ctx, yieldBack) { yieldBack(); },
        down() {},
    };
    const originalError = console.error;
    console.error = () => {};
    try {
        const { runner, persisted } = makeRunner(mod);
        await runner.start({ scriptId: 's8', runId: 'r8' });
        assert.deepEqual(saveResults, [true, false, false, false]);
        assert.deepEqual(persisted, [{ runId: 'r8', scriptId: 's8', state: { count: 1 } }]);
    } finally {
        console.error = originalError;
    }
}

{
    // unknown script: resolveModule error propagates, nothing starts
    const { runner, layer } = makeRunner(null, {
        options: {
            resolveModule: async id => { throw new Error(`Script "${id}" not found`); },
        },
    });
    await assert.rejects(runner.start({ scriptId: 'ghost', runId: 'r9' }), /Script "ghost" not found/);
    assert.equal(runner.isActive(), false);
    assert.equal(layer.children.length, 0);
}

console.log('All script-runner tests passed!');
