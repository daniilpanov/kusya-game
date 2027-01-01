import { strict as assert } from 'node:assert';
import { createSceneSaveQueue } from '#/lib/scene/scene-save-queue.js';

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

// Rapid edits collapse into a single save with the latest text.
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
    assert.equal(queue.isBusy(), false);
}

// Cancel drops the scheduled save; an in-flight save still settles.
{
    const timers = fakeTimers();
    const calls = [];
    const first = deferred();
    const queue = createSceneSaveQueue({
        save: async (key, text) => {
            calls.push(text);
            await first.promise;
        },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'A');
    timers.fire();
    await tick();
    queue.cancel();
    queue.schedule('1.ru.act', 'B');
    queue.cancel();
    assert.equal(timers.pending(), 0);
    first.resolve();
    await tick();
    assert.deepEqual(calls, ['A']);
}

// Errors are reported to auto-saves without blocking later jobs.
{
    const timers = fakeTimers();
    const calls = [];
    const errors = [];
    const queue = createSceneSaveQueue({
        save: async (key, text) => {
            calls.push(text);
            if (text === 'bad')
                throw new Error('write failed');
        },
        onSaved: (key, text) => calls.push('saved:' + text),
        onError: (error, key, text) => errors.push(`${text}:${error.message}`),
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    queue.schedule('0.ru.act', 'bad');
    timers.fire();
    await tick();
    queue.schedule('0.ru.act', 'good');
    timers.fire();
    await tick();
    assert.deepEqual(errors, ['bad:write failed']);
    assert.ok(calls.includes('saved:good'));
}

// Explicit save runs after any in-flight save and reports its own outcome.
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
    const manual = queue.saveNow('0.ru.act', 'B');
    first.resolve();
    assert.deepEqual(await manual, { ok: true });
    assert.deepEqual(calls, ['A', 'B']);
    const failing = createSceneSaveQueue({
        save: async () => { throw new Error('denied'); },
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
    });
    const result = await failing.saveNow('0.ru.act', 'C');
    assert.equal(result.ok, false);
    assert.equal(result.error.message, 'denied');
}

console.log('OK: scene save queue coalescing, serialization, cancel and outcomes');
