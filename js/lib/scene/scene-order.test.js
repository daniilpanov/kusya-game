import { strict as assert } from 'assert';
import { orderedSceneKeys } from './scene-order.js';

// Declaration order is preserved (this is what renaming a scene keeps).
assert.deepEqual(orderedSceneKeys({ b_scene: {}, a_scene: {}, middle: {} }),
    ['b_scene', 'a_scene', 'middle']);

// Renaming a key in place does not move the scene.
const renamed = { b_scene: {}, renamed_scene: {}, middle: {} };
assert.deepEqual(orderedSceneKeys(renamed), ['b_scene', 'renamed_scene', 'middle']);

// Integer-like keys come out ascending (JS object semantics), not lexical.
assert.deepEqual(orderedSceneKeys({ 2: {}, 10: {}, 1: {} }), ['1', '2', '10']);

assert.deepEqual(orderedSceneKeys({}), []);
assert.deepEqual(orderedSceneKeys(null), []);
assert.deepEqual(orderedSceneKeys(undefined), []);

console.log('All scene-order tests passed!');
