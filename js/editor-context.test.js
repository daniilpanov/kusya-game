import { strict as assert } from 'assert';
import { buildEditorContext, assetURL } from '#/editor-context.js';

assert.equal(buildEditorContext(null, 'resources/games/game_1_demo'), null);
assert.equal(assetURL('g', ''), null);
assert.equal(assetURL('g', null), null);
assert.equal(assetURL('resources/games/game_1_demo', 'bg/bg1.png'), 'resources/games/game_1_demo/bg/bg1.png');

const descriptor = {
    templates: { styles: 'styles.css', dialog: 'dialog_template.html', choices: 'choices_template.html' },
    scenes: { 1: { RU: 'scenes/1.ru.act' }, 2: { RU: 'scenes/2.ru.act' } },
    backgrounds: { 1: { src: 'bg/bg1.png' }, 2: { src: 'bg/bg2.png', portrait_src: 'bg/bg2-portrait.png', fit: 'contain', focus_x: '0.25', focus_y: '0.75' } },
    scripts: { clicker: 'scripts/clicker.js' },
    persons: {
        vi: { name: 'Vi', sprites: { default: 'sprites/vi/def.png', smile: 'sprites/vi/smile.png' } },
        bob: { sprites: { default: 'sprites/bob.png' } },
    },
};

const context = buildEditorContext(descriptor, 'resources/games/game_1_demo');

assert.equal(context.gameResource, 'resources/games/game_1_demo');
assert.deepEqual(context.templates, {
    styles: 'resources/games/game_1_demo/styles.css',
    dialog: 'resources/games/game_1_demo/dialog_template.html',
    choices: 'resources/games/game_1_demo/choices_template.html',
});
assert.deepEqual(context.scenes, ['1', '2']);
assert.deepEqual(context.scripts, [
    { id: 'clicker', path: 'scripts/clicker.js', url: 'resources/games/game_1_demo/scripts/clicker.js' },
]);
assert.deepEqual(context.backgrounds, [
    { id: '1', url: 'resources/games/game_1_demo/bg/bg1.png', portraitUrl: null, fit: null, focusX: null, focusY: null },
    { id: '2', url: 'resources/games/game_1_demo/bg/bg2.png', portraitUrl: 'resources/games/game_1_demo/bg/bg2-portrait.png', fit: 'contain', focusX: '0.25', focusY: '0.75' },
]);
assert.deepEqual(context.persons, [
    {
        id: 'vi',
        name: 'Vi',
        sprites: [
            { id: 'default', url: 'resources/games/game_1_demo/sprites/vi/def.png' },
            { id: 'smile', url: 'resources/games/game_1_demo/sprites/vi/smile.png' },
        ],
    },
    {
        id: 'bob',
        name: 'bob',
        sprites: [
            { id: 'default', url: 'resources/games/game_1_demo/sprites/bob.png' },
        ],
    },
]);

console.log('All editor-context tests passed!');
