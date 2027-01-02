import { strict as assert } from 'node:assert';
import { createSceneSaveQueue } from '#/detail/scene-save-queue.js';

function fakeTimers() {
    let nextId = 1;
    const timers = new Map();
    return {
        setTimer(fn) {
            const id = nextId++;
            timers.set(id, fn);
            return id;
        },
        clearTimer(id) {
            timers.delete(id);
        },
        fire() {
            const entries = [...timers.entries()];
            timers.clear();
            for (const [, fn] of entries)
                fn();
        },
        pending() {
            return timers.size;
        },
    };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
};

// Rapid edits collapse into one save with the latest text after the delay.
{
    const timers = fakeTimers();
    const calls = [];
    const queue = createSceneSaveQueue({
        save: async (key, text) => { calls.push([key, text]); },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'A');
    queue.schedule('0.ru.act', 'B');
    queue.schedule('0.ru.act', 'C');
    assert.equal(queue.isBusy(), true);
    assert.equal(calls.length, 0);
    timers.fire();
    await tick();
    assert.deepEqual(calls, [['0.ru.act', 'C']]);
    assert.equal(queue.isBusy(), false);
}

// Saves never overlap; edits made during an in-flight save replace the pending text.
{
    const timers = fakeTimers();
    const calls = [];
    const first = deferred();
    const queue = createSceneSaveQueue({
        save: async (key, text) => {
            calls.push([key, text]);
            if (text === 'A')
                await first.promise;
        },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'A');
    timers.fire();
    await tick();
    queue.schedule('0.ru.act', 'B');
    queue.schedule('0.ru.act', 'C');
    timers.fire();
    assert.equal(calls.length, 1);
    first.resolve();
    await tick();
    await tick();
    assert.deepEqual(calls, [['0.ru.act', 'A'], ['0.ru.act', 'C']]);
}

// flush sends the pending text immediately and waits for all writes.
{
    const timers = fakeTimers();
    const calls = [];
    const first = deferred();
    const queue = createSceneSaveQueue({
        save: async (key, text) => {
            calls.push(text);
            if (text === 'A')
                await first.promise;
        },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'A');
    timers.fire();
    await tick();
    queue.schedule('0.ru.act', 'B');
    const flushed = queue.flush();
    assert.equal(timers.pending(), 0);
    first.resolve();
    await flushed;
    assert.deepEqual(calls, ['A', 'B']);
    assert.equal(queue.isBusy(), false);
}

// flushUnload delivers pending text via beacon and reports whether a warning is needed.
{
    const timers = fakeTimers();
    const calls = [];
    const beacons = [];
    const queue = createSceneSaveQueue({
        save: async (key, text) => { calls.push(text); },
        beacon: (key, text) => { beacons.push(text); return true; },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'A');
    assert.equal(queue.flushUnload(), true);
    assert.deepEqual(beacons, ['A']);
    assert.deepEqual(calls, []);
    assert.equal(timers.pending(), 0);
}

// Failed saves are reported and require a warning on unload until a later save succeeds.
{
    const timers = fakeTimers();
    const errors = [];
    const beacons = [];
    const queue = createSceneSaveQueue({
        save: async (key, text) => {
            if (text === 'bad')
                throw new Error('write failed');
        },
        beacon: (key, text) => { beacons.push(text); return text !== 'too big'; },
        onError: (error, key, text) => errors.push(`${text}:${error.message}`),
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'bad');
    timers.fire();
    await tick();
    assert.deepEqual(errors, ['bad:write failed']);
    assert.equal(queue.hasFailed(), true);
    assert.equal(queue.flushUnload(), false);

    queue.schedule('0.ru.act', 'too big');
    assert.equal(queue.flushUnload(), false);

    queue.schedule('0.ru.act', 'good');
    timers.fire();
    await tick();
    assert.equal(queue.hasFailed(), false);
    assert.equal(queue.flushUnload(), true);
}

console.log('OK: scene save queue debounce, serialization, flush and unload beacon');
