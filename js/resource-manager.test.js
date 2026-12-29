import { strict as assert } from 'assert';
import { ResourceManager, normalizeAssetPath } from '#/resource-manager.js';

const descriptor = {
    backgrounds: { 1: { src: 'bg/bg1.png' }, 2: { src: 'bg/bg2.png', portrait_src: 'bg/bg2-portrait.png' } },
    persons: {
        vi: { name: 'Vi', sprites: { default: 'sprites/vi/def.png', smile: 'sprites/vi/smile.png' } },
    },
    scripts: { clicker: 'scripts/clicker.js' },
    scenes: { 1: { RU: 'scenes/1.ru.act' }, 2: { RU: 'scenes/2.ru.act' } },
    templates: { dialog: 'dialog_template.html', styles: 'styles.css' },
};

const makeManager = (overrides = {}) => {
    const calls = { images: [], scripts: [] };
    const manager = new ResourceManager({
        gameResource: 'resources/games/game_1_demo/',
        descriptor,
        lang: 'RU',
        loadImageFn: async url => {
            calls.images.push(url);
            return {
                kind: 'image',
                url,
                cloneNode() { return { kind: 'image-clone', url }; },
            };
        },
        createAudio: url => ({ kind: 'audio', url, cloneNode() { return { kind: 'audio-clone', url }; } }),
        createVideo: url => ({ kind: 'video', url, cloneNode() { return { kind: 'video-clone', url }; } }),
        fetchTextFn: async url => {
            if (url.endsWith('.json'))
                return url.includes('broken') ? 'not json' : '{"coins":5}';
            return `text:${url}`;
        },
        scriptLoader: {
            load: async url => {
                calls.scripts.push(url);
                return { url, up() {}, down() {}, run() {} };
            },
        },
        ...overrides,
    });
    return { manager, calls };
};

{
    // path normalization / validation
    assert.equal(normalizeAssetPath('bg/bg1.png'), 'bg/bg1.png');
    assert.equal(normalizeAssetPath('./bg/bg1.png'), 'bg/bg1.png');
    assert.equal(normalizeAssetPath('misc//coin.png'), 'misc/coin.png');
    for (const bad of ['', '   ', '/bg/bg1.png', 'https://x/y.png', '//x/y.png', '../secret', 'bg/../secret', 'bg\\bg1.png', 42, null])
        assert.throws(() => normalizeAssetPath(bad), /Invalid asset path/, String(bad));
}

{
    const { manager, calls } = makeManager();

    assert.equal(manager.url('bg/bg1.png'), 'resources/games/game_1_demo/bg/bg1.png');
    assert.equal(manager.urlByPath('bg/bg1.png'), manager.url('bg/bg1.png'));

    // ById and ByPath return the same cached instance
    const byPath = await manager.loadImageByPath('sprites/vi/smile.png');
    const byId = await manager.loadImageById('vi.smile');
    assert.equal(byId, byPath);
    assert.equal(byPath.url, 'resources/games/game_1_demo/sprites/vi/smile.png');
    assert.deepEqual(calls.images, ['resources/games/game_1_demo/sprites/vi/smile.png']);

    const bgById = await manager.loadImageById('1');
    const bgByPath = await manager.loadImageByPath('bg/bg1.png');
    assert.equal(bgById, bgByPath);

    // clone option returns a fresh element
    const cloned = await manager.loadImageByPath('bg/bg1.png', { clone: true });
    assert.notEqual(cloned, bgByPath);
    assert.equal(cloned.kind, 'image-clone');

    // unknown ids are clear errors
    assert.throws(() => manager.loadImageById('9'), /Background "9" not found/);
    assert.throws(() => manager.loadImageById('vi.angry'), /Sprite "angry" not found for person "vi"/);
    assert.throws(() => manager.loadImageById('bob.smile'), /Sprite "smile" not found for person "bob"/);
    assert.throws(() => manager.spriteUrlById('vi'), /must be "person\.emotion"/);
    assert.throws(() => manager.scriptUrlById('nope'), /Script "nope" not found/);
    assert.throws(() => manager.sceneUrlById('9'), /Scene "9" not found/);
    assert.throws(() => manager.templateUrlById('nope'), /Template "nope" not found/);

    // URL resolvers
    assert.equal(manager.backgroundUrlById('2'), 'resources/games/game_1_demo/bg/bg2.png');
    assert.equal(manager.backgroundUrlById('2', true), 'resources/games/game_1_demo/bg/bg2-portrait.png');
    assert.equal(manager.backgroundUrlById('1', true), 'resources/games/game_1_demo/bg/bg1.png');
    assert.equal(manager.urlById('background', '2', true), 'resources/games/game_1_demo/bg/bg2-portrait.png');
    assert.equal(manager.spriteUrlById('vi.default'), 'resources/games/game_1_demo/sprites/vi/def.png');
    assert.equal(manager.scriptUrlById('clicker'), 'resources/games/game_1_demo/scripts/clicker.js');
    assert.equal(manager.sceneUrlById('2'), 'resources/games/game_1_demo/scenes/2.ru.act');
    assert.equal(manager.templateUrlById('dialog'), 'resources/games/game_1_demo/dialog_template.html');
    assert.equal(manager.urlById('background', '1'), manager.backgroundUrlById('1'));
    assert.throws(() => manager.urlById('nope', '1'), /Unknown asset kind/);
}

{
    const { manager } = makeManager();

    // catalogs expose both id and path
    assert.deepEqual(manager.backgrounds(), [
        { id: '1', path: 'bg/bg1.png' },
        { id: '2', path: 'bg/bg2.png' },
    ]);
    assert.deepEqual(manager.persons(), [
        {
            id: 'vi',
            name: 'Vi',
            sprites: [
                { id: 'default', path: 'sprites/vi/def.png' },
                { id: 'smile', path: 'sprites/vi/smile.png' },
            ],
        },
    ]);
    assert.deepEqual(manager.scripts(), [{ id: 'clicker', path: 'scripts/clicker.js' }]);
    assert.deepEqual(manager.scenes(), [
        { id: '1', path: 'scenes/1.ru.act' },
        { id: '2', path: 'scenes/2.ru.act' },
    ]);
    assert.deepEqual(manager.templates(), [
        { id: 'dialog', path: 'dialog_template.html' },
        { id: 'styles', path: 'styles.css' },
    ]);
}

{
    const { manager, calls } = makeManager();

    const audio = await manager.loadAudioByPath('misc/click.mp3');
    assert.equal(audio.kind, 'audio');
    assert.equal(await manager.loadAudioByPath('misc/click.mp3'), audio);
    assert.equal((await manager.loadAudioByPath('misc/click.mp3', { clone: true })).kind, 'audio-clone');

    const video = await manager.loadVideoByPath('misc/intro.mp4');
    assert.equal(video.kind, 'video');
    assert.equal((await manager.loadVideoByPath('misc/intro.mp4', { clone: true })).kind, 'video-clone');

    assert.equal(await manager.loadTextByPath('misc/note.txt'), 'text:resources/games/game_1_demo/misc/note.txt');

    // JSON is parsed fresh per call: mutating one result does not poison the next
    const first = await manager.loadJSONByPath('misc/data.json');
    first.coins = 999;
    const second = await manager.loadJSONByPath('misc/data.json');
    assert.equal(second.coins, 5);
    await assert.rejects(manager.loadJSONByPath('misc/broken.json'), /Invalid JSON/);

    // script modules go through the shared loader by resolved URL
    const mod = await manager.loadScriptModuleById('clicker');
    assert.equal(mod.url, 'resources/games/game_1_demo/scripts/clicker.js');
    assert.deepEqual(calls.scripts, ['resources/games/game_1_demo/scripts/clicker.js']);
}

{
    // failed loads are evicted and can be retried
    let attempts = 0;
    const { manager } = makeManager({
        loadImageFn: async url => {
            attempts++;
            if (attempts === 1)
                throw new Error('flaky');
            return { kind: 'image', url };
        },
    });
    await assert.rejects(manager.loadImageByPath('bg/bg1.png'), /flaky/);
    const ok = await manager.loadImageByPath('bg/bg1.png');
    assert.equal(ok.kind, 'image');
    assert.equal(attempts, 2);
}

{
    // preloadByPath infers loaders by extension and never rejects as a whole
    const { manager } = makeManager();
    const results = await manager.preloadByPath(['bg/bg1.png', 'misc/a.mp3', 'misc/b.mp4', 'misc/d.json', 'misc/t.txt', '../bad.png']);
    assert.equal(results.length, 6);
    assert.deepEqual(results.map(r => r.status),
        ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
    assert.equal(results[0].value.kind, 'image');
    assert.equal(results[1].value.kind, 'audio');
    assert.equal(results[2].value.kind, 'video');
    assert.deepEqual(results[3].value, { coins: 5 });
}

console.log('All resource-manager tests passed!');
