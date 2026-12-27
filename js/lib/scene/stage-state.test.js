import { strict as assert } from 'assert';
import {
    parsePersonSprite,
    createStageState,
    cloneStageState,
    applyActionToStage,
    buildStageSnapshot,
} from '#/lib/scene/stage-state.js';

const act = (name, ...args) => ({ name, args });
const ctx = { personNames: { vi: 'Vi', bob: 'Bob' } };

// --- parsePersonSprite ---

{
    assert.equal(parsePersonSprite(null), null);
    assert.equal(parsePersonSprite(undefined), null);
    assert.equal(parsePersonSprite(''), null);
    assert.deepEqual(parsePersonSprite('vi'), { personId: 'vi', spriteId: 'default' });
    assert.deepEqual(parsePersonSprite('vi.smile'), { personId: 'vi', spriteId: 'smile' });
    assert.deepEqual(parsePersonSprite(123), { personId: '123', spriteId: 'default' });
}

// --- createStageState / clone independence ---

{
    const state = createStageState();
    assert.deepEqual(state, { background: null, persons: {}, overlay: null, overlaySource: null, backgroundSource: null });

    applyActionToStage(state, act('setBackground', 'bg1'));
    applyActionToStage(state, act('showChoice', 'k', 'Q?', 'a', 'b'));
    const clone = cloneStageState(state);
    assert.deepEqual(clone, state);
    assert.notEqual(clone, state);
    assert.notEqual(clone.persons, state.persons);
    assert.notEqual(clone.overlay, state.overlay);
    assert.notEqual(clone.overlay.choices, state.overlay.choices);

    clone.background = 'other';
    clone.overlay.choices.push('c');
    clone.persons.vi = { spriteId: 'default', x: 0, y: 0, visible: false };
    assert.equal(state.background, 'bg1');
    assert.deepEqual(state.overlay.choices, ['a', 'b']);
    assert.equal(state.persons.vi, undefined);
}

// --- setBackground ---

{
    const state = createStageState();
    const returned = applyActionToStage(state, act('setBackground', 1));
    assert.equal(returned, state);
    assert.equal(state.background, '1');
    applyActionToStage(state, act('setBackground', 'hall'));
    assert.equal(state.background, 'hall');
}

// --- showPersonSprite: defaults, coords, sprite update, move persistence ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPersonSprite', 'vi'));
    assert.deepEqual(state.persons.vi, { spriteId: 'default', x: 0.5, y: 0.5, visible: true });

    // move keeps spriteId and visible, updates only position
    applyActionToStage(state, act('movePersonSprite', 'vi.smile', 0.2, 0.8));
    assert.deepEqual(state.persons.vi, { spriteId: 'default', x: 0.2, y: 0.8, visible: true });

    // re-show updates sprite, keeps moved position
    applyActionToStage(state, act('showPersonSprite', 'vi.smile'));
    assert.deepEqual(state.persons.vi, { spriteId: 'smile', x: 0.2, y: 0.8, visible: true });

    // show with coords (numeric strings from .act)
    applyActionToStage(state, act('showPersonSprite', 'bob.happy', false, '0.25', '0.75'));
    assert.deepEqual(state.persons.bob, { spriteId: 'happy', x: 0.25, y: 0.75, visible: true });

    // only x without y: position pair is not applied
    applyActionToStage(state, act('showPersonSprite', 'bob.sad', false, 0.9, undefined));
    assert.deepEqual(state.persons.bob, { spriteId: 'sad', x: 0.25, y: 0.75, visible: true });
}

// --- movePersonSprite: never-shown appears, hidden stays hidden ---

{
    const state = createStageState();
    // moving a never-shown person places them on stage with that sprite
    applyActionToStage(state, act('movePersonSprite', 'vi.smile', '0.3', '0.4'));
    assert.deepEqual(state.persons.vi, { spriteId: 'smile', x: 0.3, y: 0.4, visible: true });

    // moving again keeps sprite/visibility, updates only position
    applyActionToStage(state, act('movePersonSprite', 'vi.default', 0.1, 0.1));
    assert.deepEqual(state.persons.vi, { spriteId: 'smile', x: 0.1, y: 0.1, visible: true });

    // moving a person hidden earlier keeps it hidden
    applyActionToStage(state, act('hidePerson', 'vi'));
    applyActionToStage(state, act('movePersonSprite', 'vi.default', 0.2, 0.2));
    assert.deepEqual(state.persons.vi, { spriteId: 'smile', x: 0.2, y: 0.2, visible: false });
}

// --- showPersonSprite hideAllOther (explicit) ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPersonSprite', 'vi'));
    applyActionToStage(state, act('showPersonSprite', 'bob'));
    assert.equal(state.persons.vi.visible, true);
    assert.equal(state.persons.bob.visible, true);

    applyActionToStage(state, act('showPersonSprite', 'vi.smile', true));
    assert.equal(state.persons.vi.visible, true);
    assert.equal(state.persons.vi.spriteId, 'smile');
    assert.equal(state.persons.bob.visible, false);

    // falsy person + hideAllOther hides everyone
    applyActionToStage(state, act('showPersonSprite', 'bob'));
    applyActionToStage(state, act('showPersonSprite', null, true));
    assert.equal(state.persons.vi.visible, false);
    assert.equal(state.persons.bob.visible, false);
}

// --- hidePerson ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPersonSprite', 'vi'));
    applyActionToStage(state, act('hidePerson', 'vi.smile'));
    assert.equal(state.persons.vi.visible, false);

    // no entry -> no creation
    applyActionToStage(state, act('hidePerson', 'ghost'));
    assert.equal(state.persons.ghost, undefined);
}

// --- showPhrase / showPhrasePerson (v2: speaker visible, others NOT hidden by default) ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPersonSprite', 'vi'));
    applyActionToStage(state, act('showPersonSprite', 'bob'));

    applyActionToStage(state, act('showPhrasePerson', 'bob.happy', null, 'Hi!'), ctx);
    assert.deepEqual(state.overlay, {
        kind: 'dialog', personSprite: 'bob.happy', author: 'Bob', text: 'Hi!',
    });
    assert.equal(state.persons.bob.visible, true);
    assert.equal(state.persons.bob.spriteId, 'happy');
    // v2 default: others stay visible
    assert.equal(state.persons.vi.visible, true);

    // pseudo overrides personNames; hidden speaker becomes visible again
    applyActionToStage(state, act('hidePerson', 'bob'));
    applyActionToStage(state, act('showPhrasePerson', 'bob', 'Stranger', 'Who?'), ctx);
    assert.equal(state.overlay.author, 'Stranger');
    assert.equal(state.persons.bob.visible, true);

    // no context: author falls back to personId
    const bare = createStageState();
    applyActionToStage(bare, act('showPhrasePerson', 'vi.default', null, 'Yo'));
    assert.equal(bare.overlay.author, 'vi');

    // explicit hideAllOther=true in phrase hides others (but not speaker)
    applyActionToStage(state, act('showPhrasePerson', 'vi', null, 'Alone now', true), ctx);
    assert.equal(state.persons.vi.visible, true);
    assert.equal(state.persons.bob.visible, false);

    // phrase creates a missing speaker entry at centre
    const fresh = createStageState();
    applyActionToStage(fresh, act('showPhrasePerson', 'vi.smile', null, 'New'), ctx);
    assert.deepEqual(fresh.persons.vi, { spriteId: 'smile', x: 0.5, y: 0.5, visible: true });
}

{
    const state = createStageState();
    applyActionToStage(state, act('showPhrase', 'Narrator text'));
    assert.deepEqual(state.overlay, {
        kind: 'dialog', personSprite: null, author: '...', text: 'Narrator text',
    });

    applyActionToStage(state, act('showPhrase'));
    assert.equal(state.overlay.text, '');

    applyActionToStage(state, act('showPhrasePerson', null, null, 'No one'));
    assert.deepEqual(state.overlay, {
        kind: 'dialog', personSprite: null, author: '...', text: 'No one',
    });
    applyActionToStage(state, act('showPhrasePerson', null, 'Ghost', 'Boo'));
    assert.equal(state.overlay.author, 'Ghost');
}

// --- showChoice / showChoicePerson: trailing bool pop, defaults, author not stored ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPersonSprite', 'vi'));
    applyActionToStage(state, act('showPersonSprite', 'bob'));

    // no trailing bool: all variants kept, others stay visible (default false)
    applyActionToStage(state, act('showChoicePerson', 'k1', 'vi.default', 'Pick?', 'a', 'b'));
    assert.deepEqual(state.overlay, {
        kind: 'choice', choiceKey: 'k1', personSprite: 'vi.default', text: 'Pick?', choices: ['a', 'b'],
    });
    assert.equal('author' in state.overlay, false);
    assert.equal(state.persons.bob.visible, true);
    assert.equal(state.persons.vi.visible, true);

    // trailing true: popped from choices, others hidden
    applyActionToStage(state, act('showChoicePerson', 'k2', 'vi.smile', 'Pick2?', 'x', 'y', true));
    assert.deepEqual(state.overlay.choices, ['x', 'y']);
    assert.equal(state.persons.vi.visible, true);
    assert.equal(state.persons.vi.spriteId, 'smile');
    assert.equal(state.persons.bob.visible, false);

    // trailing false: popped, others not hidden
    applyActionToStage(state, act('showChoicePerson', 'k3', 'vi', 'Pick3?', 'x', false));
    assert.deepEqual(state.overlay.choices, ['x']);
    assert.equal(state.persons.bob.visible, false); // unchanged from previous step

    // a string "true" variant is not a bool and stays a variant
    applyActionToStage(state, act('showChoice', 'k4', 'Pick4?', 'true', 'false'));
    assert.deepEqual(state.overlay, {
        kind: 'choice', choiceKey: 'k4', personSprite: null, text: 'Pick4?', choices: ['true', 'false'],
    });

    // showChoice with trailing true pops it too
    applyActionToStage(state, act('showChoice', 'k5', 'Pick5?', 'only', true));
    assert.deepEqual(state.overlay.choices, ['only']);
    assert.equal(state.overlay.personSprite, null);

    // original args are not mutated by the pop
    const action = act('showChoicePerson', 'k6', 'vi', 'Q?', 'a', true);
    applyActionToStage(createStageState(), action);
    assert.deepEqual(action.args, ['k6', 'vi', 'Q?', 'a', true]);

    // choice creates a missing speaker
    const fresh = createStageState();
    applyActionToStage(fresh, act('showChoicePerson', 'k7', 'bob.happy', 'Q?', 'a'));
    assert.deepEqual(fresh.persons.bob, { spriteId: 'happy', x: 0.5, y: 0.5, visible: true });
}

// --- showTitle replaces overlay; other overlays replace it ---

{
    const state = createStageState();
    applyActionToStage(state, act('showPhrase', 'hello'));
    applyActionToStage(state, act('showTitle', 'Chapter 1'));
    assert.deepEqual(state.overlay, { kind: 'title', title: 'Chapter 1' });

    applyActionToStage(state, act('showTitle'));
    assert.deepEqual(state.overlay, { kind: 'title', title: '' });

    applyActionToStage(state, act('showPhrase', 'back to dialog'));
    assert.equal(state.overlay.kind, 'dialog');
}

// --- unrelated actions are no-ops ---

{
    const state = createStageState();
    applyActionToStage(state, act('setVar', 'score', 1));
    applyActionToStage(state, act('goto', '2'));
    applyActionToStage(state, act('unknownAction', 'x'));
    applyActionToStage(state, act('end'));
    assert.deepEqual(state, { background: null, persons: {}, overlay: null, overlaySource: null, backgroundSource: null });
}

// --- buildStageSnapshot: no cursor, cursor -1, mid-group, all ---

{
    const groups = [
        { key: '0', actions: [act('setBackground', 'bg1'), act('showPersonSprite', 'vi')] },
        { key: '1', actions: [act('showPhrasePerson', 'vi', null, 'one'), act('setBackground', 'bg2')] },
        { key: '2', actions: [act('showTitle', 'End')] },
    ];

    const all = buildStageSnapshot(groups);
    assert.equal(all.background, 'bg2');
    assert.equal(all.overlay.kind, 'title');
    assert.equal(all.persons.vi.visible, true);

    // cursor inside the first group, before its first action
    const before0 = buildStageSnapshot(groups, { groupIndex: 0, actionIndex: -1 });
    assert.deepEqual(before0, { background: null, persons: {}, overlay: null, overlaySource: null, backgroundSource: null });

    // cursor at last action of first group
    const at0 = buildStageSnapshot(groups, { groupIndex: 0, actionIndex: 1 });
    assert.equal(at0.background, 'bg1');
    assert.deepEqual(at0.persons.vi, { spriteId: 'default', x: 0.5, y: 0.5, visible: true });
    assert.equal(at0.overlay, null);

    // mid-group cursor in second group
    const mid = buildStageSnapshot(groups, { groupIndex: 1, actionIndex: 0 });
    assert.equal(mid.background, 'bg1');
    assert.equal(mid.overlay.text, 'one');
    assert.equal(mid.overlay.author, 'vi');

    // cursor -1 in a later group keeps earlier groups
    const before1 = buildStageSnapshot(groups, { groupIndex: 1, actionIndex: -1 });
    assert.equal(before1.background, 'bg1');
    assert.equal(before1.overlay, null);
    assert.equal(before1.persons.vi.visible, true);

    // end of all groups == no cursor
    assert.deepEqual(buildStageSnapshot(groups, { groupIndex: 2, actionIndex: 0 }), all);

    // context flows through the snapshot builder
    const withNames = buildStageSnapshot(groups, { groupIndex: 1, actionIndex: 0 }, ctx);
    assert.equal(withNames.overlay.author, 'Vi');

    // snapshot is a clone: mutating it does not poison a rebuild
    all.persons.vi.visible = false;
    assert.equal(buildStageSnapshot(groups).persons.vi.visible, true);
}

// --- overlay/background source tracking for live editor inline editing ---

{
    const groups = [
        { key: '0', actions: [act('setBackground', 'bg1'), act('showTitle', 'Start')] },
        { key: '1', actions: [act('showPhrasePerson', 'vi.default', null, 'hi'), act('showChoice', 'k', 'Q?', 'a')] },
    ];

    const atTitle = buildStageSnapshot(groups, { groupIndex: 0, actionIndex: 1 });
    assert.deepEqual(atTitle.backgroundSource, { groupIndex: 0, actionIndex: 0 });
    assert.deepEqual(atTitle.overlaySource, { groupIndex: 0, actionIndex: 1 });

    const atChoice = buildStageSnapshot(groups, { groupIndex: 1, actionIndex: 1 });
    assert.deepEqual(atChoice.overlaySource, { groupIndex: 1, actionIndex: 1 });
    assert.deepEqual(atChoice.backgroundSource, { groupIndex: 0, actionIndex: 0 });

    // cursor before any overlay in its group keeps the earlier source
    const before = buildStageSnapshot(groups, { groupIndex: 1, actionIndex: -1 });
    assert.deepEqual(before.overlaySource, { groupIndex: 0, actionIndex: 1 });

    // no-cursor fold tracks the last producer too
    const allSnap = buildStageSnapshot(groups);
    assert.deepEqual(allSnap.overlaySource, { groupIndex: 1, actionIndex: 1 });
}

console.log('All stage-state tests passed!');
