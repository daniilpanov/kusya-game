import { strict as assert } from 'assert';
import {
    saveProgress,
    loadProgress,
    clearProgress,
    hasProgress,
    validateProgress,
} from '#/lib/save/progress-save.js';

const makeStorage = () => {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); },
        data,
    };
};

const baseState = () => ({
    sceneKey: '1',
    groupIndex: 3,
    variables: { ans1: '4', score: 7, flag: true, nothing: null },
    stats: { alive: 2 },
    background: 'hall',
    persons: {
        vi: { spriteId: 'smile', x: 0.2, y: 0.1, visible: true },
        bob: { spriteId: null, x: 0.8, y: 0.5, visible: false },
    },
});

{
    const storage = makeStorage();
    assert.equal(hasProgress('game_a', storage), false);
    assert.equal(saveProgress('game_a', baseState(), storage), true);
    assert.equal(hasProgress('game_a', storage), true);

    const loaded = loadProgress('game_a', storage);
    assert.equal(loaded.version, 2);
    assert.equal(loaded.gameResource, 'game_a');
    assert.equal(loaded.sceneKey, '1');
    assert.equal(loaded.groupIndex, 3);
    assert.deepEqual(loaded.variables, baseState().variables);
    assert.deepEqual(loaded.stats, { alive: 2 });
    assert.equal(loaded.background, 'hall');
    assert.deepEqual(loaded.persons.vi, { spriteId: 'smile', x: 0.2, y: 0.1, visible: true });
    assert.ok(loaded.savedAt > 0);

    // another game cannot read this checkpoint
    assert.equal(loadProgress('game_b', storage), null);

    clearProgress('game_a', storage);
    assert.equal(loadProgress('game_a', storage), null);
    assert.equal(hasProgress('game_a', storage), false);
}

{
    // malformed stored data is rejected wholesale, not crashed on
    const storage = makeStorage();
    const key = 'kusya-progress:v2:game_a';
    for (const raw of ['not json', '[]', '{"version":99}', '{"version":2,"gameResource":"game_a"}', '{"version":1,"gameResource":"game_a","sceneKey":"1","groupIndex":0}']) {
        storage.data.set(key, raw);
        assert.equal(loadProgress('game_a', storage), null, `rejects: ${raw}`);
    }
    storage.data.set(key, JSON.stringify({ ...baseState(), version: 2, gameResource: 'other' }));
    assert.equal(loadProgress('game_a', storage), null, 'gameResource mismatch rejected');
}

{
    // loose collections are sanitized entry by entry
    const cleaned = validateProgress({
        version: 2,
        gameResource: 'g',
        sceneKey: '1',
        groupIndex: 0,
        variables: { ok: 1, bad: { nested: true }, fn: () => 1 },
        stats: { alive: 3, broken: 'x' },
        background: 42,
        persons: {
            vi: { spriteId: 'default', x: 2, y: -1, visible: true },
            bob: { spriteId: 'default', x: 'left', y: 0.5, visible: true },
        },
    }, 'g');
    assert.deepEqual(cleaned.variables, { ok: 1 });
    assert.deepEqual(cleaned.stats, { alive: 3 });
    assert.equal(cleaned.background, null);
    assert.deepEqual(cleaned.persons, { vi: { spriteId: 'default', x: 1, y: 0, visible: true } });
}

{
    // throwing/unavailable storage degrades to no-save, never throws
    const broken = {
        getItem() { throw new Error('denied'); },
        setItem() { throw new Error('quota'); },
        removeItem() { throw new Error('denied'); },
    };
    assert.equal(saveProgress('game_a', baseState(), broken), false);
    assert.equal(loadProgress('game_a', broken), null);
    assert.equal(hasProgress('game_a', broken), false);
    clearProgress('game_a', broken);

    // no storage at all (e.g. Node without localStorage) is fine too
    assert.equal(saveProgress('game_a', baseState(), null), false);
    assert.equal(loadProgress('game_a', null), null);
}

{
    // embedded-script state slots round-trip; malformed slots drop out alone
    const storage = makeStorage();
    const state = {
        ...baseState(),
        scripts: {
            '1:4:0': { scriptId: 'clicker', state: { count: 3, flags: [true, null], nested: { ok: 1 } } },
            '1:5:0': { scriptId: 'other', state: null },
            'bad-id': { scriptId: 42, state: {} },
            'bad-state': { scriptId: 'x', state: { fn: () => 1 } },
            'no-state': { scriptId: 'x' },
            'not-object': 'clicker',
        },
    };
    assert.equal(saveProgress('game_a', state, storage), true);

    const loaded = loadProgress('game_a', storage);
    assert.deepEqual(loaded.scripts, {
        '1:4:0': { scriptId: 'clicker', state: { count: 3, flags: [true, null], nested: { ok: 1 } } },
        '1:5:0': { scriptId: 'other', state: null },
    });

    // a checkpoint without scripts normalizes to an empty slot map
    assert.deepEqual(validateProgress({ ...baseState(), version: 2, gameResource: 'g' }, 'g').scripts, {});
}

{
    // Resource spelling normalization: the API/index form
    // '/resources/games/x' and the direct-link form 'resources/games/x'
    // must share one checkpoint (they previously diverged, losing saves).
    const storage = makeStorage();
    assert.equal(saveProgress('/resources/games/game_a', baseState(), storage), true);
    assert.equal(hasProgress('resources/games/game_a', storage), true);
    assert.equal(hasProgress('/resources/games/game_a', storage), true);
    assert.equal(loadProgress('resources/games/game_a', storage).gameResource, 'resources/games/game_a');
    assert.equal(loadProgress('/resources/games/game_a', storage).gameResource, 'resources/games/game_a');

    // clearing under either spelling removes the checkpoint
    clearProgress('resources/games/game_a', storage);
    assert.equal(hasProgress('/resources/games/game_a', storage), false);

    // a legacy checkpoint under the un-normalized key migrates on load
    const legacyKey = 'kusya-progress:v2:/resources/games/game_a';
    storage.setItem(legacyKey, JSON.stringify({
        ...baseState(), version: 2, gameResource: '/resources/games/game_a', savedAt: 123,
    }));
    const migrated = loadProgress('resources/games/game_a', storage);
    assert.equal(migrated.sceneKey, '1');
    assert.equal(migrated.gameResource, 'resources/games/game_a');
    assert.equal(storage.getItem(legacyKey), null);
    assert.ok(storage.getItem('kusya-progress:v2:resources/games/game_a'));

    // clearing also removes a legacy-key checkpoint written directly
    const storage2 = makeStorage();
    storage2.setItem(legacyKey, JSON.stringify({
        ...baseState(), version: 2, gameResource: '/resources/games/game_a', savedAt: 123,
    }));
    clearProgress('resources/games/game_a', storage2);
    assert.equal(storage2.getItem(legacyKey), null);
}

console.log('All progress-save tests passed!');
