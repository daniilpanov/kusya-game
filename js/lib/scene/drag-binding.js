// Pure snap / drag-to-scene binding logic for the live editor stage.
// DOM-free: pointer coordinates and scene groups (AST) go in, plain
// destinations / args come out. Anchor coordinates follow
// js/lib/layout/anchor.js: x 0=left..1=right, y 0=bottom..1=top.

export const clamp01 = value => {
    const n = Number(value);
    if (Number.isNaN(n))
        return null;
    return Math.min(1, Math.max(0, n));
};

export const formatAnchor = value => {
    const clamped = clamp01(value);
    if (clamped === null)
        return NaN;
    return Math.round(clamped * 1000) / 1000;
};

export const SNAP_POINTS_X = [0, 0.2, 0.5, 0.8, 1];
export const SNAP_POINTS_Y = [0, 0.5, 1];
export const SNAP_THRESHOLD = 0.03;

export function snapValue(value, points = SNAP_POINTS_X, threshold = SNAP_THRESHOLD) {
    const clamped = clamp01(value);
    if (clamped === null)
        return { value: clamped, snappedTo: null };

    let nearest = null;
    let nearestDistance = Infinity;
    for (const point of points ?? []) {
        const distance = Math.abs(clamped - point);
        if (distance < nearestDistance) {
            nearestDistance = distance;
            nearest = point;
        }
    }

    // small epsilon so a distance meant to be exactly the threshold still snaps
    if (nearest !== null && nearestDistance <= threshold + 1e-9)
        return { value: nearest, snappedTo: nearest };

    return { value: clamped, snappedTo: null };
}

export function snapAnchor(x, y) {
    const sx = snapValue(x, SNAP_POINTS_X, SNAP_THRESHOLD);
    const sy = snapValue(y, SNAP_POINTS_Y, SNAP_THRESHOLD);
    return { x: sx.value, y: sy.value, snappedX: sx.snappedTo, snappedY: sy.snappedTo };
}

export function pointerToAnchor(clientX, clientY, rect) {
    if (!rect || !rect.width || !rect.height)
        return null;

    const x = clamp01((clientX - rect.left) / rect.width);
    // anchor y is inverted vs screen coordinates: 0=bottom, 1=top
    const y = clamp01(1 - (clientY - rect.top) / rect.height);
    if (x === null || y === null)
        return null;

    return { x, y };
}

export function parsePersonSprite(value) {
    if (value === null || value === undefined)
        return null;

    const str = String(value).trim();
    if (str === '')
        return null;

    const dot = str.indexOf('.');
    const personId = (dot === -1 ? str : str.slice(0, dot)).trim();
    if (personId === '')
        return null;

    const sprite = dot === -1 ? '' : str.slice(dot + 1).trim();
    return { personId, spriteId: sprite === '' ? 'default' : sprite };
}

// Arg index holding the personSprite per action name.
const PERSON_ARG_INDEX = {
    showPersonSprite: 0,
    movePersonSprite: 0,
    hidePerson: 0,
    showPhrasePerson: 0,
    showChoicePerson: 1,
};

export function actionPersonId(action) {
    if (!action || typeof action !== 'object')
        return null;

    const index = PERSON_ARG_INDEX[action.name];
    if (index === undefined)
        return null;

    return parsePersonSprite(action.args?.[index])?.personId ?? null;
}

export function isPlacementAction(action, personId) {
    if (!personId || !action || typeof action !== 'object')
        return false;
    if (action.name !== 'showPersonSprite' && action.name !== 'movePersonSprite')
        return false;
    return actionPersonId(action) === personId;
}

const groupList = groups => {
    if (Array.isArray(groups))
        return groups;
    if (groups && Array.isArray(groups.groups))
        return groups.groups;
    return [];
};

export function resolveDragDestination(groups, cursor, personId, spriteId, x, y) {
    const list = groupList(groups);
    const groupIndex = cursor?.groupIndex ?? 0;
    const actionIndex = cursor?.actionIndex ?? -1;
    const fx = formatAnchor(x);
    const fy = formatAnchor(y);

    // placements at-or-before the cursor, nearest first (cursor action,
    // then walking backwards through the linear group/action order)
    for (let gi = Math.min(groupIndex, list.length - 1); gi >= 0; gi--) {
        const actions = list[gi]?.actions ?? [];
        const start = gi === groupIndex
            ? Math.min(actionIndex, actions.length - 1)
            : actions.length - 1;
        for (let ai = start; ai >= 0; ai--) {
            const action = actions[ai];
            if (!isPlacementAction(action, personId))
                continue;

            const personArg = action.args?.[0];
            const args = action.name === 'showPersonSprite'
                ? [personArg, action.args?.[1] ?? false, fx, fy]
                : [personArg, fx, fy];
            return { type: 'update', groupIndex: gi, actionIndex: ai, args };
        }
    }

    const personSprite = spriteId ? `${personId}.${spriteId}` : personId;
    return {
        type: 'insert-move',
        groupIndex,
        actionIndex: Math.max(0, actionIndex),
        args: [personSprite, fx, fy],
    };
}

export function applyDragDestination(groups, dest) {
    if (!dest || (dest.type !== 'update' && dest.type !== 'insert-move'))
        return false;

    const list = groupList(groups);
    const group = list[dest.groupIndex];
    if (!group || !Array.isArray(group.actions))
        return false;

    if (dest.type === 'update') {
        const action = group.actions[dest.actionIndex];
        if (!action || !Array.isArray(dest.args))
            return false;
        action.args = [...dest.args];
        return true;
    }

    if (!Array.isArray(dest.args))
        return false;
    const raw = Number(dest.actionIndex);
    const index = Number.isNaN(raw)
        ? 0
        : Math.min(group.actions.length, Math.max(0, Math.trunc(raw)));
    group.actions.splice(index, 0, { name: 'movePersonSprite', args: [...dest.args] });
    return true;
}

export function setActionPersonSprite(action, personSprite) {
    if (!action || typeof action !== 'object')
        return null;

    const index = PERSON_ARG_INDEX[action.name];
    if (index === undefined || !Array.isArray(action.args) || action.args.length <= index)
        return null;

    const args = [...action.args];
    args[index] = personSprite;
    return args;
}
