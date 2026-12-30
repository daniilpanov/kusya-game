import { strict as assert } from 'assert';
import { SceneController } from '#/scene.js';
import { createHandlersMap } from '#/actions.js';
import { PersonController } from '#/person.js';
import { Game } from '#/game.js';
import { Utils } from '#/utils.js';
import { ExpressionsParser } from '#/lib/expressions/expressions.js';

const makeController = (content, actionsHandler, onActionError = undefined) =>
    new SceneController('test-scene', content, actionsHandler, onActionError);

// --- Successful nodes still execute within a group ---

{
    const executed = [];
    const ctrl = makeController('[0]\nfoo(1)\nbar(2)', action => { executed.push(action.name); });
    await ctrl.doActionsGroup(0);
    assert.deepEqual(executed, ['foo', 'bar']);
}

// --- Actions within a group run sequentially in written order ---

{
    const events = [];
    const ctrl = makeController('[0]\nslow()\nfast()', async action => {
        if (action.name === 'slow') {
            events.push('slow-start');
            // In parallel execution, "fast" would run (and finish) during this delay.
            await new Promise(resolve => setTimeout(resolve, 20));
            events.push('slow-end');
        } else {
            events.push(action.name);
        }
    });

    await ctrl.doActionsGroup(0);

    assert.deepEqual(events, ['slow-start', 'slow-end', 'fast']);
}

// --- Rejected async node does not prevent siblings and is reported with context ---

{
    const executed = [];
    const errors = [];
    const ctrl = makeController('[0]\nbad()\ngood()', action => {
        if (action.name === 'bad')
            return Promise.reject(new Error('boom'));

        executed.push(action.name);
    }, info => errors.push(info));

    await ctrl.doActionsGroup(0);

    assert.deepEqual(executed, ['good']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].sceneKey, 'test-scene');
    assert.equal(errors[0].groupKey, '0');
    assert.equal(errors[0].action.name, 'bad');
    assert.equal(errors[0].error.message, 'boom');
}

// --- Synchronous throw is isolated and reported, siblings still run ---

{
    const executed = [];
    const errors = [];
    const ctrl = makeController('[0]\nthrowing()\nafter()', action => {
        if (action.name === 'throwing')
            throw new Error('sync boom');

        executed.push(action.name);
    }, info => errors.push(info));

    await ctrl.doActionsGroup(0);

    assert.deepEqual(executed, ['after']);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].error.message, 'sync boom');
}

// --- Failed goto target is reported with the goto action as context ---

{
    const errors = [];

    const handleAction = ({ name, args }) => {
        if (name === 'goto')
            return ctrl.doActionsGroupByKey(String(args[0]));

        throw new Error(`Unknown action "${name}"`);
    };

    const ctrl = makeController('[0]\ngoto(nowhere)', handleAction, info => errors.push(info));

    await ctrl.doActionsGroup(0);

    assert.equal(errors.length, 1);
    assert.match(errors[0].error.message, /Group "nowhere" not found/);
    assert.equal(errors[0].action.name, 'goto');
    assert.equal(errors[0].groupKey, '0');
}

// --- Default error handler logs to console without breaking execution ---

{
    const originalError = console.error;
    let logged = '';
    console.error = (...args) => { logged += args.join(' '); };

    try {
        const ctrl = makeController('[0]\nbroken()', () => { throw new Error('x'); });
        await ctrl.doActionsGroup(0);
    } finally {
        console.error = originalError;
    }

    assert.match(logged, /\[scene "test-scene"\]/);
    assert.match(logged, /action "broken"/);
    assert.match(logged, /group \[0\]/);
}

// --- Group order stays sequential: next group runs after previous one ---

{
    const executed = [];
    const ctrl = makeController('[0]\na()\n[1]\nb()', action => {
        if (action.name === 'a')
            return Promise.reject(new Error('ignore me'));

        executed.push(action.name);
    });

    await ctrl.doNextActionsGroup();
    await ctrl.doNextActionsGroup();

    assert.deepEqual(executed, ['b']);
}

// --- Nested group failures are reported by their own group, not duplicated ---

{
    const errors = [];

    const handleAction = ({ name }) => {
        if (name === 'jump')
            return ctrl.doActionsGroupByKey('target');

        throw new Error('inner failure');
    };

    const ctrl = makeController('[0]\njump()\n[target]\nexploding()', handleAction, info => errors.push(info));

    await ctrl.doActionsGroup(0);

    assert.equal(errors.length, 1);
    assert.equal(errors[0].groupKey, 'target');
    assert.equal(errors[0].action.name, 'exploding');
}

// --- Handler guards produce descriptive errors instead of TypeErrors ---

{
    const handlers = createHandlersMap();
    const gameStub = {
        backgrounds: {},
        persons: {},
        stats: {},
        variables: {},
        expressionsParser: { evaluate: value => value },
        bgWrapper: { innerHTML: '', appendChild() {} },
    };

    assert.throws(
        () => handlers.action_setBackground.call(gameStub, ['unknown']),
        /Background "unknown" not found/
    );

    assert.throws(
        () => handlers.action_showPersonSprite.call(gameStub, ['vi.default']),
        /Person "vi" not found/
    );

    assert.throws(
        () => handlers.action_movePersonSprite.call(gameStub, ['vi.default', 0.5, 0.5]),
        /Person "vi" not found/
    );

    assert.throws(
        () => handlers.action_hidePerson.call(gameStub, ['vi.default']),
        /Person "vi" not found/
    );

    assert.throws(
        () => handlers.action_addStats.call(gameStub, ['alive', 1]),
        /Stat "alive" not found/
    );
}

// --- PersonController.show guard ---

{
    const person = new PersonController('Vi', {});
    assert.throws(() => person.show('smile'), /Sprite "smile" not found for person "Vi"/);
}

// --- Unknown action guard in Game.handleAction ---

{
    const gameLike = { handlersMap: {} };
    await assert.rejects(
        Game.prototype.handleAction.call(gameLike, { name: 'nope', args: [] }),
        /Unknown action "nope"/
    );
}

// --- Text interpolation + explicit person visibility semantics ---

{
    const variables = { bonus: 5, name: 'Ann' };
    const rendered = { dialog: [], choices: [], title: [] };
    const classListStub = () => {
        const classes = new Set();
        return {
            add: (name) => classes.add(name),
            remove: (name) => classes.delete(name),
            contains: (name) => classes.has(name),
        };
    };
    const makePerson = name => ({
        name,
        visible: false,
        sprite: null,
        show(sprite) { this.visible = true; this.sprite = sprite; },
        hide() { this.visible = false; },
        setAnchorPosition() {},
    });

    const gameStub = {
        backgrounds: {},
        stats: {},
        variables,
        persons: { vi: makePerson('Vi'), bob: makePerson('Bob') },
        activePersons: [],
        expressionsParser: new ExpressionsParser({
            getFromContextCallback: varName => variables[varName],
        }),
        templateWrappers: {
            dialog: { classList: classListStub(), appendChild() {} },
            choices: { classList: classListStub(), appendChild() {} },
            sceneTitle: { classList: classListStub(), appendChild() {} },
        },
        templates: {
            dialog: { render: data => { rendered.dialog.push(data); return {}; } },
            choices: { render: data => { rendered.choices.push(data); return {}; } },
            sceneTitle: { render: data => { rendered.title.push(data); return {}; } },
        },
        bgWrapper: { innerHTML: '', appendChild() {} },
        orderedSceneKeys: ['1', '2'],
        currentSceneKeyIndex: 0,
        loadSceneByKey(key) { this._loadedSceneKey = key; return Promise.resolve(); },
        doNextActionsGroup() { this._nextGroupCalls = (this._nextGroupCalls ?? 0) + 1; },
    };
    // Mirror Game's binding so delegated this.handlersMap.* calls keep `this`.
    gameStub.handlersMap = Object.fromEntries(
        Object.entries(createHandlersMap()).map(([key, func]) => [key, func.bind(gameStub)]),
    );
    const handlers = gameStub.handlersMap;

    // Interpolation in dialog text: known vars/expressions replaced (trimmed), unknown stays literal.
    handlers.action_showPersonSprite(['bob.default']);
    handlers.action_showPersonSprite(['vi.default']);
    handlers.action_showPhrasePerson([
        'vi.default', null,
        'Bonus is {bonus}, hi { name }, expr { bonus + 1 }, unknown {unknownVar}',
    ]);
    assert.equal(rendered.dialog.at(-1).text, 'Bonus is 5, hi Ann, expr 6, unknown {unknownVar}');
    assert.equal(rendered.dialog.at(-1).author, 'Vi');
    // v2 default: phrase does not hide other persons
    assert.equal(gameStub.persons.vi.visible, true);
    assert.equal(gameStub.persons.bob.visible, true);

    // Explicit hideAllOther=true in phrase hides others but not the speaker.
    handlers.action_showPhrasePerson(['vi.default', null, 'Alone', true]);
    assert.equal(gameStub.persons.vi.visible, true);
    assert.equal(gameStub.persons.bob.visible, false);

    // hidePerson hides exactly that person
    handlers.action_showPersonSprite(['bob.default']);
    handlers.action_hidePerson(['bob.default']);
    assert.equal(gameStub.persons.bob.visible, false);
    assert.equal(gameStub.persons.vi.visible, true);

    // Interpolation in choice text, NOT in variants; default does not hide others.
    handlers.action_showPersonSprite(['bob.default']);
    handlers.action_showChoicePerson(['k1', 'vi.default', 'Pick {bonus}?', '{bonus} variant', 'plain']);
    const choiceRender = rendered.choices.at(-1);
    assert.equal(choiceRender.text, 'Pick 5?');
    assert.deepEqual(choiceRender.choices, ['{bonus} variant', 'plain']);
    assert.equal(gameStub.persons.bob.visible, true);

    // Interpolation in title; showTitle renders and returns undefined (no timer promise).
    const titleResult = handlers.action_showTitle(['Chapter {bonus}']);
    assert.equal(titleResult, undefined);
    assert.deepEqual(rendered.title.at(-1), { title: 'Chapter 5' });

    // Overlays are exclusive (mirrors the stage-state reducer): showing a
    // title hides a live dialog/choices instead of rendering over it.
    gameStub.templateWrappers.dialog.classList.add('active');
    gameStub.templateWrappers.choices.classList.add('active');
    handlers.action_showTitle(['Next chapter']);
    assert.equal(gameStub.templateWrappers.dialog.classList.contains('active'), false);
    assert.equal(gameStub.templateWrappers.choices.classList.contains('active'), false);
    assert.equal(gameStub.templateWrappers.sceneTitle.classList.contains('inactive'), false);

    // gotoScene clears dialog/choices overlays, loads the scene and
    // starts its first group (shared _switchToScene with gotoNextScene),
    // so the previous scene's dialog cannot leak into the new scene and
    // the player is not left on a blank stage waiting for a click.
    gameStub.templateWrappers.dialog.classList.add('active');
    gameStub.templateWrappers.choices.classList.add('active');
    await handlers.action_gotoScene(['2']);
    assert.equal(gameStub._loadedSceneKey, '2');
    assert.equal(gameStub._nextGroupCalls, 1);
    assert.equal(gameStub.templateWrappers.dialog.classList.contains('active'), false);
    assert.equal(gameStub.templateWrappers.choices.classList.contains('active'), false);

    // gotoNextScene goes through the same switch with the next sorted key.
    gameStub.templateWrappers.dialog.classList.add('active');
    await handlers.action_gotoNextScene();
    assert.equal(gameStub._loadedSceneKey, '2');
    assert.equal(gameStub._nextGroupCalls, 2);
    assert.equal(gameStub.templateWrappers.dialog.classList.contains('active'), false);
}

// --- Group boundaries clear overlays: an overlay lives only within the ---
// --- group that rendered it, so a state-only (or script) group never   ---
// --- inherits the previous beat — matching checkpoint restore, which    ---
// --- also starts with empty overlays.                                   ---

{
    const makeElement = () => {
        const classes = new Set();
        return {
            innerHTML: 'stale',
            classList: {
                add: name => classes.add(name),
                remove: name => classes.delete(name),
                contains: name => classes.has(name),
            },
            appendChild() {},
        };
    };

    const wrappers = { dialog: makeElement(), choices: makeElement(), sceneTitle: makeElement() };
    const game = new Game('test-resource', 'descriptor.toml',
        { innerHTML: '', firstElementChild: null, appendChild() {} }, wrappers);
    game.stats = {};
    game.persons = {};
    game.backgrounds = {};
    game.templates = {
        dialog: { render: () => ({}) },
        choices: { render: () => ({}) },
        sceneTitle: { render: () => ({}) },
    };
    game.sceneDescriptors = { '1': 'scenes/1.ru.act' };

    const act = [
        '[0]', 'showPhrase("first beat")', '',
        '[1]', 'setVar(x, 1)', '',
        '[2]', 'showPhrase("third beat")',
    ].join('\n');
    const originalFetch = Utils.fetch;
    Utils.fetch = async () => ({ text: async () => act });
    try {
        await game._loadScene('1');

        // A visual group renders its own dialog; other overlays stay cleared.
        wrappers.choices.classList.add('active');
        wrappers.sceneTitle.classList.remove('inactive');
        await game.doActionsGroupByKey('0');
        assert.equal(wrappers.dialog.classList.contains('active'), true);
        assert.equal(wrappers.choices.classList.contains('active'), false);
        assert.equal(wrappers.choices.innerHTML, '');
        assert.equal(wrappers.sceneTitle.classList.contains('inactive'), true);

        // The next group has no visual: the previous beat must not linger
        // into it (this is what lets a following runScript own the stage).
        wrappers.dialog.innerHTML = 'rendered phrase';
        wrappers.sceneTitle.innerHTML = 'stale title';
        wrappers.sceneTitle.classList.remove('inactive');
        await game.doActionsGroupByKey('1');
        assert.equal(game.variables.x, 1);
        assert.equal(wrappers.dialog.classList.contains('active'), false);
        assert.equal(wrappers.dialog.innerHTML, '');
        assert.equal(wrappers.choices.innerHTML, '');
        assert.equal(wrappers.sceneTitle.classList.contains('inactive'), true);
        assert.equal(wrappers.sceneTitle.innerHTML, '');

        // A following visual group re-activates its own container.
        await game.doActionsGroupByKey('2');
        assert.equal(wrappers.dialog.classList.contains('active'), true);
    } finally {
        Utils.fetch = originalFetch;
    }
}

// --- movePersonSprite: never-shown person appears, hidden stays hidden ---

{
    const mover = {
        name: 'Mover',
        currentSprite: undefined,
        visible: false,
        pos: null,
        setAnchorPosition(x, y) { this.pos = [x, y]; },
        show(spriteId) { this.currentSprite = spriteId ?? 'default'; this.visible = true; },
        hide() { this.visible = false; },
    };
    const stub = {
        backgrounds: {},
        persons: { mover },
        stats: {},
        variables: {},
        activePersons: [],
        expressionsParser: { evaluate: value => value },
        templateWrappers: {},
        templates: {},
        bgWrapper: { innerHTML: '', appendChild() {} },
    };
    stub.handlersMap = Object.fromEntries(
        Object.entries(createHandlersMap()).map(([key, func]) => [key, func.bind(stub)]),
    );

    stub.handlersMap.action_movePersonSprite(['mover.smile', 0.3, 0.4]);
    assert.deepEqual(mover.pos, [0.3, 0.4]);
    assert.equal(mover.visible, true);
    assert.equal(mover.currentSprite, 'smile');

    stub.handlersMap.action_hidePerson(['mover.smile']);
    assert.equal(mover.visible, false);

    // moving a hidden person updates only the position
    stub.handlersMap.action_movePersonSprite(['mover.default', 0.1, 0.2]);
    assert.deepEqual(mover.pos, [0.1, 0.2]);
    assert.equal(mover.visible, false);
    assert.equal(mover.currentSprite, 'smile');
}

// --- Progress checkpoint: snapshot at group start + deferred visuals ---

{
    const makeSpriteEl = hidden => {
        const classes = new Set(hidden ? ['hidden'] : []);
        return {
            classList: {
                contains: name => classes.has(name),
                add: name => classes.add(name),
                remove: name => classes.delete(name),
            },
        };
    };
    const makePersonStub = spriteIds => {
        const spritesMap = {};
        for (const id of spriteIds)
            spritesMap[id] = makeSpriteEl(true);
        return {
            currentSprite: undefined,
            x: 0.5,
            y: 0.5,
            spritesMap,
            setAnchorPosition(x, y) { this.x = x; this.y = y; },
            show(spriteId) {
                if (this.currentSprite)
                    this.hide();
                this.currentSprite = spriteId;
                this.spritesMap[spriteId].classList.remove('hidden');
            },
            hide() {
                if (this.currentSprite)
                    this.spritesMap[this.currentSprite].classList.add('hidden');
            },
        };
    };

    const vi = makePersonStub(['default', 'smile']);
    const bob = makePersonStub(['default']);
    const bgImg = {};
    const stub = {
        gameResource: 'test-game',
        backgrounds: { hall: { img: bgImg } },
        bgWrapper: { firstElementChild: bgImg, appendChild() {} },
        persons: { vi, bob },
        variables: { score: 3 },
        stats: { alive: { value: 2 } },
        activePersons: [],
        _pendingProgressVisuals: null,
        _lastCheckpoint: null,
    };

    // Snapshot taken at the start of the choice group: result of the
    // previous groups (vi already showing smile), plus the group itself.
    vi.show('smile');
    vi.setAnchorPosition(0.2, 0.1);
    Game.prototype._captureCheckpoint.call(stub, '1', 14);
    assert.equal(stub._lastCheckpoint.sceneKey, '1');
    assert.equal(stub._lastCheckpoint.groupIndex, 14);
    assert.deepEqual(stub._lastCheckpoint.persons.vi,
        { spriteId: 'smile', x: 0.2, y: 0.1, visible: true });
    assert.equal(stub._lastCheckpoint.background, 'hall');

    // Fresh page state: every sprite starts hidden in the DOM, then the
    // deferred visuals are applied before the saved group re-executes.
    const saved = JSON.parse(JSON.stringify(stub._lastCheckpoint));
    const restored = {
        backgrounds: stub.backgrounds,
        bgWrapper: { firstElementChild: null, appendChild() {} },
        persons: { vi: makePersonStub(['default', 'smile']), bob: makePersonStub(['default']) },
        activePersons: [{}],
        _pendingProgressVisuals: saved,
    };
    Game.prototype.applyRestoredVisuals.call(restored);
    assert.equal(restored._pendingProgressVisuals, null);
    assert.equal(restored.persons.vi.spritesMap.smile.classList.contains('hidden'), false);
    assert.equal(restored.persons.vi.spritesMap.default.classList.contains('hidden'), true);
    assert.equal(restored.persons.vi.x, 0.2);
    assert.equal(restored.persons.bob.spritesMap.default.classList.contains('hidden'), true);
    assert.deepEqual(restored.activePersons, [restored.persons.vi]);

    // Second application is a no-op.
    Game.prototype.applyRestoredVisuals.call(restored);
    assert.equal(restored.persons.vi.spritesMap.smile.classList.contains('hidden'), false);
}

// --- Embedded script completion advances the checkpoint when it is the
// group's last action, so a reload while waiting for the next-group click
// does not replay the finished script ---

{
    const makeStub = ({ actionIndex = 1, groupActions = 2, groupCount = 7, cursor = 5, fail = false } = {}) => {
        const captured = [];
        const stub = {
            _generatedRunSeq: 0,
            _actionContext: { sceneKey: '1', groupKey: '31', actionIndex },
            scriptRunner: {
                start: async () => { if (fail) throw new Error('script boom'); },
            },
            sceneController: {
                sceneKey: '1',
                currentActionsGroupIndex: cursor,
                groupIndexMap: { 31: 5 },
                groups: Array.from({ length: groupCount }, (_, i) => ({
                    key: String(i),
                    actions: i === 5 ? Array.from({ length: groupActions }, () => ({})) : [{}],
                })),
            },
            _captureCheckpoint(sceneKey, groupIndex) { captured.push([sceneKey, groupIndex]); },
        };
        return { stub, captured };
    };

    // last action of the group, next group exists: checkpoint advances
    {
        const { stub, captured } = makeStub();
        await Game.prototype._runEmbeddedScript.call(stub, 'maze_escape', []);
        assert.deepEqual(captured, [['1', 6]]);
    }

    // script is not the group's last action: no advance (remaining
    // actions of the group must still run before the next boundary)
    {
        const { stub, captured } = makeStub({ actionIndex: 0 });
        await Game.prototype._runEmbeddedScript.call(stub, 'maze_escape', []);
        assert.deepEqual(captured, []);
    }

    // script group is the last group of the scene: nowhere to advance to
    {
        const { stub, captured } = makeStub({ groupCount: 6 });
        await Game.prototype._runEmbeddedScript.call(stub, 'maze_escape', []);
        assert.deepEqual(captured, []);
    }

    // the script itself jumped elsewhere meanwhile: no advance
    {
        const { stub, captured } = makeStub({ cursor: 0 });
        await Game.prototype._runEmbeddedScript.call(stub, 'maze_escape', []);
        assert.deepEqual(captured, []);
    }

    // a failing script propagates and does not advance the checkpoint
    {
        const { stub, captured } = makeStub({ fail: true });
        await assert.rejects(
            Game.prototype._runEmbeddedScript.call(stub, 'maze_escape', []),
            /script boom/);
        assert.deepEqual(captured, []);
    }
}

// --- Scene switch resets stage persons (no carry-over between scenes) ---

{
    const makePerson = (sprite) => ({
        currentSprite: sprite,
        x: 0.2,
        y: 0.8,
        hiddenSprite: null,
        hide() { this.hiddenSprite = this.currentSprite; },
    });
    const vi = makePerson('smile');
    const bob = makePerson('default');
    Game.prototype._resetStagePersons.call({ persons: { vi, bob } });
    assert.equal(vi.hiddenSprite, 'smile');
    assert.equal(bob.hiddenSprite, 'default');
    assert.equal(vi.currentSprite, undefined);
    assert.equal(bob.currentSprite, undefined);
    assert.equal(vi.x, 0.5);
    assert.equal(vi.y, 0.5);

    // Missing persons map is tolerated (early init / stubs).
    Game.prototype._resetStagePersons.call({});
}

// --- Choice click during typing is not swallowed ---

{
    const makeStub = ({ typerActive }) => {
        const calls = { interrupted: 0, advanced: 0 };
        const stub = {
            scriptRunner: null,
            needClickButton: true,
            variables: {},
            _isActiveBackgroundProcesses: () => typerActive,
            _interruptActiveBackgroundProcesses: () => { calls.interrupted++; },
            doNextActionsGroup: () => { calls.advanced++; },
        };
        return { stub, calls };
    };

    // Variant click while the question is still typing: stored + advances.
    {
        const { stub, calls } = makeStub({ typerActive: true });
        Game.prototype.tryDoNextActionsGroup.call(stub, true, { eventChoiceId: 'way', eventChoiceVariant: 'sea' });
        assert.equal(stub.variables.way, 'sea');
        assert.equal(calls.interrupted, 1);
        assert.equal(calls.advanced, 1);
    }

    // Plain click while typing: only finishes typing, no advance.
    {
        const { stub, calls } = makeStub({ typerActive: true });
        stub.needClickButton = false;
        Game.prototype.tryDoNextActionsGroup.call(stub, false);
        assert.equal(calls.interrupted, 1);
        assert.equal(calls.advanced, 0);
    }

    // Variant click after typing finished: stores + advances as before.
    {
        const { stub, calls } = makeStub({ typerActive: false });
        Game.prototype.tryDoNextActionsGroup.call(stub, true, { eventChoiceId: 'way', eventChoiceVariant: 'forest' });
        assert.equal(stub.variables.way, 'forest');
        assert.equal(calls.interrupted, 0);
        assert.equal(calls.advanced, 1);
    }
}

// --- Person appearance: positioned before unhide, fades in via opacity ---

{
    globalThis.window = { innerWidth: 1280, innerHeight: 720 };

    const ops = [];
    const spriteEl = {
        style: {},
        offsetWidth: 100,
        classList: {
            classes: new Set(['hidden']),
            add(name) { this.classes.add(name); ops.push(`add:${name}`); },
            remove(name) {
                this.classes.delete(name);
                const positioned = Boolean(
                    spriteEl.style.left || spriteEl.style.right
                    || spriteEl.style.top || spriteEl.style.bottom || spriteEl.style.transform);
                ops.push(`remove:${name}:positioned=${positioned}`);
            },
            contains(name) { return this.classes.has(name); },
        },
    };
    const person = new PersonController('Vi', { default: spriteEl });
    person.show('default');

    assert.equal(spriteEl.classList.contains('hidden'), false);
    assert.equal(spriteEl.classList.contains('no-transition'), false);
    assert.equal(person.currentSprite, 'default');
    // Unhide happened only after position styles were applied, with the
    // no-transition guard active around the placement (no fly-in from
    // the top-left corner; appearance is the opacity fade only).
    const unhideIndex = ops.findIndex(op => op.startsWith('remove:hidden'));
    assert.ok(unhideIndex >= 0 && ops[unhideIndex].endsWith('positioned=true'), `unhide op: ${ops[unhideIndex]}`);
    const noTransitionAdd = ops.indexOf('add:no-transition');
    const noTransitionRemove = ops.findIndex(op => op.startsWith('remove:no-transition'));
    assert.ok(noTransitionAdd >= 0 && noTransitionAdd < unhideIndex);
    assert.ok(noTransitionRemove >= 0 && noTransitionRemove < unhideIndex);
}

console.log('All runtime error tests passed!');
