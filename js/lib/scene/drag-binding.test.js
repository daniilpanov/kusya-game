import { strict as assert } from 'assert';
import {
    SNAP_POINTS_X, SNAP_POINTS_Y, SNAP_THRESHOLD, formatAnchor,
    snapValue, snapAnchor, pointerToAnchor, parsePersonSprite,
    actionPersonId, isPlacementAction, resolveDragDestination,
    applyDragDestination, setActionPersonSprite,
} from '#/lib/scene/drag-binding.js';

{
    // formatAnchor: round to 3 decimals, clamp to 0..1, number out
    assert.equal(formatAnchor(0.12345), 0.123);
    assert.equal(formatAnchor(0.9999), 1);
    assert.equal(formatAnchor(-0.5), 0);
    assert.equal(formatAnchor(1.5), 1);
    assert.equal(formatAnchor(0.5), 0.5);
    assert.equal(typeof formatAnchor(0.5), 'number');
}

{
    assert.deepEqual(SNAP_POINTS_X, [0, 0.2, 0.5, 0.8, 1]);
    assert.deepEqual(SNAP_POINTS_Y, [0, 0.5, 1]);
    assert.equal(SNAP_THRESHOLD, 0.03);

    // within threshold snaps to the nearest point
    assert.deepEqual(snapValue(0.51, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0.5, snappedTo: 0.5 });
    assert.deepEqual(snapValue(0.21, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0.2, snappedTo: 0.2 });
    // beyond threshold keeps the (clamped) value
    assert.deepEqual(snapValue(0.35, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0.35, snappedTo: null });
    assert.deepEqual(snapValue(0.54, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0.54, snappedTo: null });
    // edges
    assert.deepEqual(snapValue(0, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0, snappedTo: 0 });
    assert.deepEqual(snapValue(1, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 1, snappedTo: 1 });
    assert.deepEqual(snapValue(0.02, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0, snappedTo: 0 });
    assert.deepEqual(snapValue(0.98, SNAP_POINTS_Y, SNAP_THRESHOLD),
        { value: 1, snappedTo: 1 });
    assert.deepEqual(snapValue(-3, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 0, snappedTo: 0 });
    assert.deepEqual(snapValue(2, SNAP_POINTS_X, SNAP_THRESHOLD),
        { value: 1, snappedTo: 1 });
    // a custom threshold is honoured
    assert.deepEqual(snapValue(0.35, SNAP_POINTS_X, 0.2),
        { value: 0.2, snappedTo: 0.2 });
}

{
    assert.deepEqual(snapAnchor(0.51, 0.49),
        { x: 0.5, y: 0.5, snappedX: 0.5, snappedY: 0.5 });
    assert.deepEqual(snapAnchor(0.35, 0.1),
        { x: 0.35, y: 0.1, snappedX: null, snappedY: null });
    assert.deepEqual(snapAnchor(0.81, 0.98),
        { x: 0.8, y: 1, snappedX: 0.8, snappedY: 1 });
}

{
    // pointer -> anchor: y is inverted (anchor 0=bottom, 1=top)
    const rect = { left: 100, top: 50, width: 400, height: 200 };
    assert.deepEqual(pointerToAnchor(100, 50, rect), { x: 0, y: 1 }); // top-left
    assert.deepEqual(pointerToAnchor(500, 250, rect), { x: 1, y: 0 }); // bottom-right
    assert.deepEqual(pointerToAnchor(300, 150, rect), { x: 0.5, y: 0.5 }); // center
    assert.deepEqual(pointerToAnchor(100, 250, rect), { x: 0, y: 0 }); // bottom-left
    assert.deepEqual(pointerToAnchor(500, 50, rect), { x: 1, y: 1 }); // top-right
    // outside the rect clamps to the edges
    assert.deepEqual(pointerToAnchor(0, 0, rect), { x: 0, y: 1 });
    assert.deepEqual(pointerToAnchor(9999, 9999, rect), { x: 1, y: 0 });
    // missing / zero-size rect
    assert.equal(pointerToAnchor(10, 10, null), null);
    assert.equal(pointerToAnchor(10, 10, undefined), null);
    assert.equal(pointerToAnchor(10, 10, { left: 0, top: 0, width: 0, height: 100 }), null);
    assert.equal(pointerToAnchor(10, 10, { left: 0, top: 0, width: 100, height: 0 }), null);
}

{
    assert.equal(parsePersonSprite(null), null);
    assert.equal(parsePersonSprite(undefined), null);
    assert.equal(parsePersonSprite(''), null);
    assert.deepEqual(parsePersonSprite('vi'), { personId: 'vi', spriteId: 'default' });
    assert.deepEqual(parsePersonSprite('vi.smile'), { personId: 'vi', spriteId: 'smile' });
}

{
    assert.equal(actionPersonId({ name: 'showPersonSprite', args: ['vi.smile'] }), 'vi');
    assert.equal(actionPersonId({ name: 'movePersonSprite', args: ['vi', 0.2, 0.5] }), 'vi');
    assert.equal(actionPersonId({ name: 'hidePerson', args: ['vi.default'] }), 'vi');
    assert.equal(actionPersonId({ name: 'showPhrasePerson', args: ['vi.default', null, 'hi'] }), 'vi');
    assert.equal(actionPersonId({ name: 'showChoicePerson', args: ['k', 'vi.smile', 'q'] }), 'vi');
    assert.equal(actionPersonId({ name: 'showChoicePerson', args: ['k', null, 'q'] }), null);
    assert.equal(actionPersonId({ name: 'setVar', args: ['score', 1] }), null);
    assert.equal(actionPersonId(null), null);

    assert.equal(isPlacementAction({ name: 'showPersonSprite', args: ['vi'] }, 'vi'), true);
    assert.equal(isPlacementAction({ name: 'movePersonSprite', args: ['vi.smile', 0, 0] }, 'vi'), true);
    assert.equal(isPlacementAction({ name: 'showPersonSprite', args: ['bob'] }, 'vi'), false);
    assert.equal(isPlacementAction({ name: 'showPhrasePerson', args: ['vi', null, 'hi'] }, 'vi'), false);
    assert.equal(isPlacementAction({ name: 'showPersonSprite', args: ['vi'] }, null), false);
}

const makeGroups = () => ([
    { key: '0', actions: [
        { name: 'setBackground', args: [1] },
        { name: 'showPersonSprite', args: ['vi.default', true, 0.2, 0.5] },
    ] },
    { key: '1', actions: [
        { name: 'showPhrasePerson', args: ['vi.default', 'Голос', 'Где я???'] },
        { name: 'setVar', args: ['score', 1] },
    ] },
]);

{
    // cursor sits on the placement itself: update it, preserving hideAll=true
    const dest = resolveDragDestination(makeGroups(), { groupIndex: 0, actionIndex: 1 }, 'vi', 'smile', 0.8004, 0.12345);
    assert.deepEqual(dest, {
        type: 'update', groupIndex: 0, actionIndex: 1,
        args: ['vi.default', true, 0.8, 0.123],
    });
}

{
    // cursor is a phrase for the same person: the earlier placement is updated
    const groups = makeGroups();
    groups[1].actions.splice(1, 0, { name: 'movePersonSprite', args: ['vi.default', 0.3, 0.4] });
    const dest = resolveDragDestination(groups, { groupIndex: 1, actionIndex: 2 }, 'vi', 'default', 0.5, 0.25);
    // nearest preceding placement is the move at [1][1], not the show in group 0
    assert.deepEqual(dest, {
        type: 'update', groupIndex: 1, actionIndex: 1,
        args: ['vi.default', 0.5, 0.25],
    });
}

{
    // phrase-only person (no placement anywhere): insert a move at the cursor
    const groups = [
        { key: '0', actions: [{ name: 'setBackground', args: [1] }] },
        { key: '1', actions: [
            { name: 'showPhrasePerson', args: ['vi.default', 'Голос', 'Где я???'] },
            { name: 'setVar', args: ['score', 1] },
        ] },
    ];
    const dest = resolveDragDestination(groups, { groupIndex: 1, actionIndex: 0 }, 'vi', 'smile', 0.2, 0.5);
    assert.deepEqual(dest, {
        type: 'insert-move', groupIndex: 1, actionIndex: 0,
        args: ['vi.smile', 0.2, 0.5],
    });
}

{
    // no sprite id: bare person id; insert position follows the cursor action
    const groups = [
        { key: '0', actions: [
            { name: 'showPhrasePerson', args: ['bob.default', null, 'hi'] },
            { name: 'setVar', args: ['x', 1] },
        ] },
    ];
    const dest = resolveDragDestination(groups, { groupIndex: 0, actionIndex: 1 }, 'bob', null, 0.1, 0.9);
    assert.deepEqual(dest, {
        type: 'insert-move', groupIndex: 0, actionIndex: 1,
        args: ['bob', 0.1, 0.9],
    });

    // actionIndex -1 (nothing selected in the group): insert at 0,
    // and placements in the same group do not count as at-or-before
    const destNone = resolveDragDestination(makeGroups(), { groupIndex: 0, actionIndex: -1 }, 'vi', 'default', 0.5, 0.5);
    assert.deepEqual(destNone, {
        type: 'insert-move', groupIndex: 0, actionIndex: 0,
        args: ['vi.default', 0.5, 0.5],
    });

    // ...but a placement in an earlier group is still found from actionIndex -1
    const destEarlier = resolveDragDestination(makeGroups(), { groupIndex: 1, actionIndex: -1 }, 'vi', 'default', 0.5, 0.5);
    assert.deepEqual(destEarlier, {
        type: 'update', groupIndex: 0, actionIndex: 1,
        args: ['vi.default', true, 0.5, 0.5],
    });
}

{
    // show without an explicit hideAll gets false in the rewritten args
    const groups = [
        { key: '0', actions: [{ name: 'showPersonSprite', args: ['vi.smile'] }] },
    ];
    const dest = resolveDragDestination(groups, { groupIndex: 0, actionIndex: 0 }, 'vi', 'smile', 0.2, 0.3);
    assert.deepEqual(dest.args, ['vi.smile', false, 0.2, 0.3]);
}

{
    // apply: update rewrites args in place
    const groups = makeGroups();
    const dest = resolveDragDestination(groups, { groupIndex: 0, actionIndex: 1 }, 'vi', 'default', 0.8, 0.5);
    assert.equal(applyDragDestination(groups, dest), true);
    assert.deepEqual(groups[0].actions[1].args, ['vi.default', true, 0.8, 0.5]);

    // apply: insert-move splices a new movePersonSprite at the cursor index
    const groups2 = [
        { key: '0', actions: [{ name: 'setBackground', args: [1] }] },
        { key: '1', actions: [
            { name: 'showPhrasePerson', args: ['vi.default', 'Голос', 'Где я???'] },
            { name: 'setVar', args: ['score', 1] },
        ] },
    ];
    const dest2 = resolveDragDestination(groups2, { groupIndex: 1, actionIndex: 0 }, 'vi', 'smile', 0.2, 0.5);
    assert.equal(applyDragDestination(groups2, dest2), true);
    assert.deepEqual(groups2[1].actions[0], { name: 'movePersonSprite', args: ['vi.smile', 0.2, 0.5] });
    assert.equal(groups2[1].actions[1].name, 'showPhrasePerson');

    // apply: index is clamped into the group
    const groups3 = makeGroups();
    assert.equal(applyDragDestination(groups3,
        { type: 'insert-move', groupIndex: 1, actionIndex: 99, args: ['vi', 0, 0] }), true);
    assert.equal(groups3[1].actions.at(-1).name, 'movePersonSprite');

    // apply: bogus destinations report false and change nothing
    const groups4 = makeGroups();
    assert.equal(applyDragDestination(groups4, null), false);
    assert.equal(applyDragDestination(groups4, { type: 'nope', groupIndex: 0, actionIndex: 0, args: [] }), false);
    assert.equal(applyDragDestination(groups4, { type: 'update', groupIndex: 9, actionIndex: 0, args: [] }), false);
    assert.equal(applyDragDestination(groups4, { type: 'update', groupIndex: 0, actionIndex: 9, args: [] }), false);
    assert.equal(groups4[0].actions[1].args[2], 0.2);
}

{
    // setActionPersonSprite replaces the mapped arg, original untouched
    const phrase = { name: 'showPhrasePerson', args: ['vi.default', 'Голос', 'hi'] };
    assert.deepEqual(setActionPersonSprite(phrase, 'bob.smile'), ['bob.smile', 'Голос', 'hi']);
    assert.deepEqual(phrase.args, ['vi.default', 'Голос', 'hi']);

    const choice = { name: 'showChoicePerson', args: ['k', 'vi.default', 'q', 'a'] };
    assert.deepEqual(setActionPersonSprite(choice, 'bob'), ['k', 'bob', 'q', 'a']);
    assert.deepEqual(setActionPersonSprite(choice, null), ['k', null, 'q', 'a']);

    assert.equal(setActionPersonSprite({ name: 'setVar', args: ['x', 1] }, 'vi'), null);
    assert.equal(setActionPersonSprite({ name: 'showPhrasePerson', args: [] }, 'vi'), null);
    assert.equal(setActionPersonSprite({ name: 'showChoicePerson', args: ['k'] }, 'vi'), null);
    assert.equal(setActionPersonSprite(null, 'vi'), null);
}

console.log('All drag-binding tests passed!');
