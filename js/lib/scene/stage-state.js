// Pure stage-state model: folds scene actions into a snapshot of what the
// stage looks like (background, persons, overlay) without any DOM access.
// Used by the live editor preview; the game runtime keeps its own rendering.

export function parsePersonSprite(value) {
    if (value === null || value === undefined)
        return null;

    const str = String(value);
    if (str === '')
        return null;

    const [personId, spriteId] = str.split('.');
    return { personId, spriteId: spriteId || 'default' };
}

export function createStageState() {
    return { background: null, persons: {}, overlay: null, overlaySource: null, backgroundSource: null };
}

export function cloneStageState(state) {
    if (state === null || state === undefined)
        return state;

    if (typeof structuredClone === 'function')
        return structuredClone(state);

    return JSON.parse(JSON.stringify(state));
}

const ensurePersons = state => {
    if (!state.persons || typeof state.persons !== 'object')
        state.persons = {};
    return state.persons;
};

const hideAllPersons = (state, exceptPersonId = null) => {
    const persons = ensurePersons(state);
    for (const personId of Object.keys(persons)) {
        if (personId !== exceptPersonId)
            persons[personId].visible = false;
    }
};

const ensurePerson = (state, parsed) => {
    const persons = ensurePersons(state);
    const existing = persons[parsed.personId];

    if (!existing) {
        const entry = { spriteId: parsed.spriteId, x: 0.5, y: 0.5, visible: true };
        persons[parsed.personId] = entry;
        return entry;
    }

    existing.spriteId = parsed.spriteId;
    existing.visible = true;
    // position: keep existing (entries from createStageState always carry x/y)
    if (existing.x === undefined || existing.x === null)
        existing.x = 0.5;
    if (existing.y === undefined || existing.y === null)
        existing.y = 0.5;
    return existing;
};

export function applyActionToStage(state, action, context = {}) {
    if (!state || typeof state !== 'object')
        return state;
    if (!action || !action.name)
        return state;

    ensurePersons(state);
    if (!('background' in state))
        state.background = null;
    if (!('overlay' in state))
        state.overlay = null;

    const args = action.args ?? [];

    switch (action.name) {
        case 'setBackground': {
            const [bg] = args;
            state.background = String(bg);
            break;
        }
        case 'showPersonSprite': {
            const [personSprite, hideAllOther = false, x = undefined, y = undefined] = args;
            if (hideAllOther)
                hideAllPersons(state);

            if (!personSprite)
                break;

            const parsed = parsePersonSprite(personSprite);
            if (!parsed)
                break;

            const entry = ensurePerson(state, parsed);
            if (x !== undefined && y !== undefined) {
                entry.x = Number(x);
                entry.y = Number(y);
            }
            break;
        }
        case 'movePersonSprite': {
            const [personSprite, x, y] = args;
            const parsed = parsePersonSprite(personSprite);
            if (!parsed)
                break;

            const persons = ensurePersons(state);
            const existing = persons[parsed.personId];
            if (!existing) {
                // A move of a never-shown person places them on stage
                // (mirrors the runtime handler); moving a known hidden
                // person below keeps them hidden.
                persons[parsed.personId] = {
                    spriteId: parsed.spriteId,
                    x: Number(x),
                    y: Number(y),
                    visible: true,
                };
            } else {
                existing.x = Number(x);
                existing.y = Number(y);
            }
            break;
        }
        case 'hidePerson': {
            const [personSprite] = args;
            const parsed = parsePersonSprite(personSprite);
            if (!parsed)
                break;

            const existing = ensurePersons(state)[parsed.personId];
            if (existing)
                existing.visible = false;
            break;
        }
        case 'showPhrase': {
            const [text] = args;
            state.overlay = {
                kind: 'dialog',
                personSprite: null,
                author: '...',
                text: String(text ?? ''),
            };
            break;
        }
        case 'showPhrasePerson': {
            const [personSprite, pseudo = null, text, hideAllOther = false] = args;
            const parsed = parsePersonSprite(personSprite);

            if (hideAllOther && parsed)
                hideAllPersons(state, parsed.personId);

            let author;
            if (parsed) {
                ensurePerson(state, parsed);
                author = pseudo ?? context?.personNames?.[parsed.personId] ?? parsed.personId ?? '...';
            } else {
                author = pseudo ?? '...';
            }

            state.overlay = {
                kind: 'dialog',
                personSprite: parsed ? personSprite : null,
                author,
                text: String(text ?? ''),
            };
            break;
        }
        case 'showChoice': {
            const [choiceKey, text, ...choices] = args;
            let hideAllOther = false;
            if (choices.length > 0 && typeof choices[choices.length - 1] === 'boolean')
                hideAllOther = choices.pop();

            if (hideAllOther)
                hideAllPersons(state);

            state.overlay = {
                kind: 'choice',
                choiceKey,
                personSprite: null,
                text,
                choices,
            };
            break;
        }
        case 'showChoicePerson': {
            const [choiceKey, personSprite, text, ...choices] = args;
            let hideAllOther = false;
            if (choices.length > 0 && typeof choices[choices.length - 1] === 'boolean')
                hideAllOther = choices.pop();

            const parsed = parsePersonSprite(personSprite);

            if (hideAllOther)
                hideAllPersons(state, parsed?.personId ?? null);

            if (parsed)
                ensurePerson(state, parsed);

            state.overlay = {
                kind: 'choice',
                choiceKey,
                personSprite: parsed ? personSprite : null,
                text,
                choices,
            };
            break;
        }
        case 'showTitle': {
            const [title] = args;
            state.overlay = { kind: 'title', title: String(title ?? '') };
            break;
        }
        case 'runScript':
            // Embedded scripts are opaque to the stage snapshot: they are
            // not executed in the editor preview and model no visuals.
            break;
        default:
            break;
    }

    return state;
}

const OVERLAY_ACTIONS = new Set(['showPhrase', 'showPhrasePerson', 'showChoice', 'showChoicePerson', 'showTitle']);

export function buildStageSnapshot(groups, cursor, context = {}) {
    const state = createStageState();
    const list = groups ?? [];

    // Track which action produced the current overlay/background so the
    // live editor can edit that action in place (inline overlay editing,
    // smart background replacement) instead of guessing by cursor.
    const applyTracked = (action, groupIndex, actionIndex) => {
        applyActionToStage(state, action, context);
        if (OVERLAY_ACTIONS.has(action?.name))
            state.overlaySource = { groupIndex, actionIndex };
        if (action?.name === 'setBackground')
            state.backgroundSource = { groupIndex, actionIndex };
    };

    if (!cursor) {
        list.forEach((group, gi) => {
            (group?.actions ?? []).forEach((action, ai) => applyTracked(action, gi, ai));
        });
        return cloneStageState(state);
    }

    const { groupIndex, actionIndex } = cursor;
    for (let gi = 0; gi <= groupIndex && gi < list.length; ++gi) {
        const group = list[gi];
        const actions = group?.actions ?? [];
        const limit = gi === groupIndex ? actionIndex : actions.length - 1;
        for (let ai = 0; ai <= limit && ai < actions.length; ++ai)
            applyTracked(actions[ai], gi, ai);
    }

    return cloneStageState(state);
}
