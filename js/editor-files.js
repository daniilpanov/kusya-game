import { Utils } from '#/utils.js';
import { ActParser } from '#/lib/act/act-parser.js';
import { getKnownActionNames } from '#/actions.js';
import { TemplateRenderer } from '#/lib/templater/template-renderer.js';
import { validateScriptModule } from '#/scripts/script-module.js';

// Unified game browser for the scene editor: one dialog, structure
// navigation on the left (scenes, backgrounds, persons, scripts, stats,
// templates, other files), one viewer pane on the right (image preview,
// text view/edit modes, entity cards). Editing is disabled while an
// assistant run is active; opening the dialog blocks the assistant panel.
//
// Pure helpers (classifyFile / resolveOpenMode / validateActText) are
// exported for unit tests; the dialog class is browser-only.

const TEXT_CAP = 262144;

export function classifyFile(path) {
    const ext = (path.split('.').pop() ?? '').toLowerCase();
    if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext))
        return 'image';
    if (['act', 'toml', 'css', 'html', 'js', 'json', 'txt', 'md'].includes(ext))
        return 'text';
    return 'other';
}

export function isEditableFile(file) {
    return !!file && file.kind === 'text' && file.editable !== false
        && file.path !== 'config/descriptor.toml'
        && (file.size === undefined || file.size <= TEXT_CAP);
}

// Double-click / open-mode decision: editing only when the file is
// editable and no assistant run is active; everything else opens to view.
export function resolveOpenMode(file, agentActive) {
    return isEditableFile(file) && !agentActive ? 'edit' : 'view';
}

// .act save gate: must parse as AST, contain at least one group and only
// known actions. Returns {ok} or {ok:false, error} with a line hint.
export function validateActText(text) {
    let groups;
    try {
        groups = new ActParser({ content: String(text ?? '') }).parse().groups;
    } catch (error) {
        const line = error.lineNumber ? ` (строка ${error.lineNumber})` : '';
        return { ok: false, error: `Сцена не проходит проверку парсера${line}: ${error.message}` };
    }
    if (!groups?.length)
        return { ok: false, error: 'Сцена не проходит проверку: нет ни одной группы действий' };
    const known = new Set(getKnownActionNames());
    for (const group of groups)
        for (const action of group.actions ?? [])
            if (!known.has(action.name))
                return { ok: false, error: `Сцена не проходит проверку: неизвестное действие «${action.name}»` };
    return { ok: true };
}

const TEMPLATE_SLOTS = { dialog: 'template:dialog', choices: 'template:choices', sceneTitle: 'template:sceneTitle' };

export function templateSlotOf(file) {
    const registered = file?.registered ?? '';
    for (const [slot, label] of Object.entries(TEMPLATE_SLOTS))
        if (registered === label)
            return slot;
    if (registered === 'template:styles')
        return 'styles';
    return null;
}

export function validateTemplateText(text, slot) {
    if (slot === 'styles')
        return String(text ?? '').trim() ? { ok: true } : { ok: false, error: 'Стили не могут быть пустыми' };
    if (typeof DOMParser === 'undefined')
        return { ok: true };
    const doc = new DOMParser().parseFromString(String(text ?? ''), 'text/html');
    if (!TemplateRenderer.isValid(doc))
        return { ok: false, error: 'Шаблон должен содержать <template data-template> со слотами data-slot' };
    const required = { dialog: ['text'], choices: ['items'], sceneTitle: ['title'] }[slot] ?? [];
    try {
        new TemplateRenderer(doc, { requiredSlots: required });
    } catch (error) {
        return { ok: false, error: error.message };
    }
    return { ok: true };
}

async function validateScriptText(text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    try {
        validateScriptModule(await import(/* @vite-ignore */ url), 'script.js');
        return { ok: true };
    } catch (error) {
        return { ok: false, error: `Скрипт не проходит проверку: ${error.message}` };
    } finally {
        URL.revokeObjectURL(url);
    }
}

