import { Utils } from '#/utils.js';
import { clearProgress } from '#/lib/save/progress-save.js';

// Game versions (prod / dev / sketch): shared helpers for the games index
// and the editor. The server is the source of truth — the client only
// mirrors tier availability from the /api/games payload (canManage +
// tiers, present only for the game's owner/admin) and pre-disables the
// actions that cannot run yet; the endpoints still validate server-side.

export const TIER_LABELS = { prod: 'Прод', dev: 'Дев', sketch: 'Скетч' };

export function gameIdOf(game) {
    return game.resource.split('/').filter(Boolean).pop();
}

export function tierResource(game, tier) {
    const id = gameIdOf(game);
    return `/resources/games/${id}${tier === 'prod' ? '' : '.' + tier}`;
}

export function tierPlayUrl(game, tier = 'prod') {
    const id = encodeURIComponent(gameIdOf(game));
    return tier === 'prod' ? `/game/${id}` : `/game/${id}/${tier}`;
}

export function tierAvailable(game, tier) {
    return tier === 'prod' ? true : !!game.tiers?.[tier];
}

// Dev and sketch share the dev description; prod uses the published one.
export function gameDisplayInfo(game, tier, lang) {
    const base = game[lang] ?? {};
    const dev = tier !== 'prod' ? game.devInfo?.[lang] : null;
    return dev
        ? { name: dev.name ?? base.name ?? '', description: dev.description ?? base.description ?? '' }
        : base;
}

// One entry per promotion op: label, what it does (button title) and why
// it may be pre-disabled for the current tier state.
const VERSION_OPS = [
    { op: 'start-dev', label: 'Начать создавать новую версию', title: 'Создать дев-версию — копию опубликованной игры' },
    { op: 'confirm', label: 'Подтвердить изменения', title: 'Заменить дев-версию скетчем и удалить скетч' },
    { op: 'discard', label: 'Отбросить скетч', title: 'Удалить неподтверждённые изменения скетча' },
    { op: 'publish', label: 'Опубликовать', title: 'Опубликовать дев-версию для всех игроков (дев после этого будет удалён)' },
    { op: 'rollback', label: 'Откатить прод', title: 'Вернуть предыдущую опубликованную версию из резервной копии' },
    { op: 'reset-dev', label: 'Сбросить дев к проду', title: 'Заменить дев-версию копией опубликованной и удалить скетч' },
];

const NO_DEV_HINT = 'Сначала нажмите «Начать создавать новую версию»';
const NO_SKETCH_HINT = 'Скетча пока нет — он появится при первой правке';

export function versionOpState(game, op) {
    const tiers = game.tiers ?? {};
    switch (op) {
        case 'start-dev':
            return tiers.dev ? { disabled: true, hint: 'Дев-версия уже создана' } : { disabled: false, hint: null };
        case 'confirm':
        case 'discard':
            return tiers.sketch ? { disabled: false, hint: null } : { disabled: true, hint: NO_SKETCH_HINT };
        case 'publish':
            if (!tiers.dev)
                return { disabled: true, hint: NO_DEV_HINT };
            if (tiers.sketch)
                return { disabled: true, hint: 'Сначала подтвердите или отбросьте скетч' };
            return { disabled: false, hint: null };
        case 'rollback':
            return tiers.prev ? { disabled: false, hint: null } : { disabled: true, hint: 'Нет резервной копии предыдущей версии' };
        case 'reset-dev':
            return tiers.dev ? { disabled: false, hint: null } : { disabled: true, hint: NO_DEV_HINT };
        default:
            return { disabled: true, hint: null };
    }
}

export function versionActionsHtml(game, { withReset = false } = {}) {
    return VERSION_OPS
        .filter(({ op }) => withReset || op !== 'reset-dev')
        .map(({ op, label, title }) => {
            const state = versionOpState(game, op);
            const tip = state.disabled && state.hint ? state.hint : title;
            return `<button type="button" class="btn btn-secondary game-version-btn" data-vop="${op}" data-version-op="${op}"${state.disabled ? ' disabled' : ''} title="${Utils.escapeHtml(tip)}">${label}</button>`;
        })
        .join('');
}

export async function postVersionOp(game, op, body = {}) {
    const data = await Utils.fetchJSON(`/api/games/${encodeURIComponent(gameIdOf(game))}/versions/${op}`, {
        method: 'POST',
        body,
    });
    if (data.tiers)
        game.tiers = data.tiers;
    return data;
}

// --- Modal dialogs (shared by the index and the editor) ---------------------

function choiceDialog({ title, text, buttons }) {
    return new Promise(resolve => {
        const backdrop = document.createElement('div');
        backdrop.className = 'confirm-backdrop';
        const box = document.createElement('div');
        box.className = 'confirm-box';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');

        const head = document.createElement('h3');
        head.textContent = title;
        const body = document.createElement('p');
        body.textContent = text;
        const actions = document.createElement('div');
        actions.className = 'confirm-actions';
        for (const { label, value, className = 'btn btn-secondary' } of buttons) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = className;
            btn.textContent = label;
            btn.addEventListener('click', () => done(value));
            actions.appendChild(btn);
        }

        const done = value => {
            document.removeEventListener('keydown', onKey, true);
            backdrop.remove();
            resolve(value);
        };
        const onKey = event => {
            if (event.key === 'Escape')
                done(null);
        };
        document.addEventListener('keydown', onKey, true);
        backdrop.addEventListener('click', event => {
            if (event.target === backdrop)
                done(null);
        });

        box.append(head, body, actions);
        backdrop.appendChild(box);
        document.body.appendChild(backdrop);
        actions.querySelector('button')?.focus();
    });
}

export function confirmDialog({ title, text, confirmLabel = 'Подтвердить', cancelLabel = 'Отмена', danger = false }) {
    return choiceDialog({
        title, text,
        buttons: [
            { label: cancelLabel, value: false },
            { label: confirmLabel, value: true, className: 'btn ' + (danger ? 'btn-danger' : 'btn-primary') },
        ],
    }).then(value => value === true);
}

// Rollback is three-way when a dev version exists: replace it with the
// version being rolled back, keep it untouched, or cancel entirely.
export async function rollbackDialog(hasDev) {
    const base = 'Сейчас игроки видят последнюю опубликованную версию. Откат вернёт предыдущую. '
        + 'Резервная копия после отката будет удалена — сделать откат ещё раз не получится.';
    if (!hasDev) {
        const ok = await confirmDialog({
            title: 'Откатить опубликованную игру?',
            text: base + '\nТекущая опубликованная версия будет сохранена как дев-версия — её можно будет поправить и переопубликовать.',
            confirmLabel: 'Откатить',
            danger: true,
        });
        return ok ? 'replace' : null;
    }
    return choiceDialog({
        title: 'Откатить опубликованную игру?',
        text: base + '\nУ вас уже есть дев-версия. Откат заменит её текущей опубликованной версией (скетч поверх неё будет отброшен), либо оставит дев-версию как есть.',
        buttons: [
            { label: 'Отмена', value: null },
            { label: 'Откатить, не трогая дев', value: 'keep', className: 'btn btn-primary' },
            { label: 'Заменить дев и откатить', value: 'replace', className: 'btn btn-danger' },
        ],
    });
}

// Saves live in the acting browser's localStorage, keyed by tier. When an
// op replaces or deletes a tier, its stale save must not revive on the
// next play of that tier — clear sketch/dev saves after successful ops
// (the prod save is never auto-cleared). Only the acting browser's saves
// are affected; other players' prod saves are guarded by the engine's
// scene/group checks on restore.
function clearTierSavesAfterOp(game, op, rollbackChoice) {
    const clears = {
        'start-dev': ['dev'],
        'confirm': ['sketch', 'dev'],
        'discard': ['sketch'],
        'publish': ['dev'],
        'reset-dev': ['sketch', 'dev'],
    }[op] ?? (op === 'rollback' && rollbackChoice === 'replace' ? ['sketch', 'dev'] : []);
    for (const tier of clears)
        clearProgress(tierResource(game, tier));
}

// Runs one promotion op with its confirmation dialog. Resolves the server
// response (game.tiers already updated), or null when the user cancelled.
export async function runVersionAction(game, op) {
    switch (op) {
        case 'start-dev': {
            const data = await postVersionOp(game, op);
            clearTierSavesAfterOp(game, op);
            return data;
        }
        case 'confirm': {
            const ok = await confirmDialog({
                title: 'Подтвердить изменения?',
                text: 'Скетч заменит дев-версию, а сам скетч будет удалён. Опубликованная версия не изменится.',
                confirmLabel: 'Подтвердить изменения',
            });
            if (!ok)
                return null;
            const data = await postVersionOp(game, op);
            clearTierSavesAfterOp(game, op);
            return data;
        }
        case 'discard': {
            const ok = await confirmDialog({
                title: 'Отбросить скетч?',
                text: 'Неподтверждённые изменения будут потеряны. Дев-версия останется такой, какой была до скетча.',
                confirmLabel: 'Отбросить скетч',
                danger: true,
            });
            if (!ok)
                return null;
            const data = await postVersionOp(game, op);
            clearTierSavesAfterOp(game, op);
            return data;
        }
        case 'publish': {
            const ok = await confirmDialog({
                title: 'Опубликовать дев-версию?',
                text: 'Игроки сразу увидят эту версию вместо текущей опубликованной. Предыдущая версия сохранится в резервную копию — её можно будет вернуть кнопкой «Откатить прод». После публикации дев-версия будет удалена: следующую версию начнёте кнопкой «Начать создавать новую версию».',
                confirmLabel: 'Опубликовать',
            });
            if (!ok)
                return null;
            const data = await postVersionOp(game, op);
            clearTierSavesAfterOp(game, op);
            return data;
        }
        case 'rollback': {
            const choice = await rollbackDialog(!!game.tiers?.dev);
            if (!choice)
                return null;
            const data = await postVersionOp(game, op, { replaceDev: choice === 'replace' });
            clearTierSavesAfterOp(game, op, choice);
            return data;
        }
        case 'reset-dev': {
            const ok = await confirmDialog({
                title: 'Сбросить дев-версию к проду?',
                text: 'Дев-версия будет заменена копией опубликованной, а скетч — отброшен. Неподтверждённые изменения пропадут.',
                confirmLabel: 'Сбросить дев',
                danger: true,
            });
            if (!ok)
                return null;
            const data = await postVersionOp(game, op);
            clearTierSavesAfterOp(game, op);
            return data;
        }
        default:
            throw new Error(`Unknown version op "${op}"`);
    }
}

// Delegated clicks for [data-vop] buttons inside `root`. All version
// buttons are disabled while an op (or its dialog) is in flight and
// re-synced from the fresh tier state afterwards.
export function bindVersionActions(root, getGame, { onDone, onError, beforeRun } = {}) {
    root.addEventListener('click', async event => {
        const btn = event.target.closest('[data-vop]');
        if (!btn || btn.disabled)
            return;
        const game = getGame();
        if (!game)
            return;
        const buttons = [...root.querySelectorAll('[data-vop]')];
        buttons.forEach(b => { b.disabled = true; });
        try {
            await beforeRun?.();
            const data = await runVersionAction(game, btn.dataset.vop);
            if (data)
                await onDone?.(data);
        } catch (error) {
            onError?.(error);
        } finally {
            for (const b of buttons) {
                const state = versionOpState(game, b.dataset.vop);
                b.disabled = state.disabled;
                if (state.hint)
                    b.title = state.hint;
            }
        }
    });
}
