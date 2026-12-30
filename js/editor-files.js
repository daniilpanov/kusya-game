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

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function iconButton(icon, title, onClick) {
    const btn = el('button', 'fm-icon-btn', icon);
    btn.type = 'button';
    btn.title = title;
    btn.addEventListener('click', onClick);
    return btn;
}

async function postJSON(url, payload) {
    return Utils.fetchJSON(url, { method: 'POST', body: payload });
}

const PERSON_ACTIONS = ['showPhrasePerson', 'showChoicePerson', 'showPersonSprite', 'movePersonSprite', 'hidePerson'];

export class GameBrowser {
    constructor(host) {
        this.host = host;
        this.files = [];
        this.fileMap = new Map();
        this.selection = null;
        this.mode = 'view';
        this.content = null;
        this.contentPath = null;
        this.mutated = false;
        this.agentActive = false;
        this.pollTimer = null;
        this.cacheBust = 0;
        this.$dlg = null;
    }

    filesApi() {
        return `/api/games/${encodeURIComponent(this.host.getGameId())}/files`;
    }

    entitiesApi() {
        return `/api/games/${encodeURIComponent(this.host.getGameId())}/entities`;
    }

    resourceUrl(path) {
        return `${this.host.getGameResource()}/${path.split('/').map(encodeURIComponent).join('/')}`;
    }

    get readonly() {
        return this.host.isAssistantActive();
    }

    // --- selection helpers ---

    descriptor() {
        return this.host.getDescriptor() ?? {};
    }

    selectionPath(sel = this.selection) {
        if (!sel)
            return null;
        if (sel.kind === 'file')
            return sel.path;
        const d = this.descriptor();
        switch (sel.entity) {
            case 'scene': return d.scenes?.[sel.id]?.RU ?? null;
            case 'background': return d.backgrounds?.[sel.id]?.src ?? null;
            case 'emotion': return d.persons?.[sel.person]?.sprites?.[sel.id] ?? null;
            case 'script': return d.scripts?.[sel.id] ?? null;
            case 'template': return d.templates?.[sel.id] ?? null;
            default: return null;
        }
    }

    selectionLabel(sel = this.selection) {
        if (!sel)
            return null;
        if (sel.kind === 'file')
            return this.fileMap.get(sel.path)?.registered ?? null;
        switch (sel.entity) {
            case 'scene': return `scene:${sel.id}`;
            case 'background': return `background:${sel.id}`;
            case 'emotion': return `sprite:${sel.person}.${sel.id}`;
            case 'script': return `script:${sel.id}`;
            case 'template': return `template:${sel.id}`;
            case 'person': return `person:${sel.id}`;
            case 'stat': return `stat:${sel.id}`;
            default: return null;
        }
    }

    selectedFile() {
        const path = this.selectionPath();
        if (!path)
            return null;
        return this.fileMap.get(path) ?? {
            path,
            kind: classifyFile(path),
            size: 0,
            editable: classifyFile(path) === 'text' && path !== 'config/descriptor.toml',
            protected: this.selection?.entity === 'template',
            registered: this.selectionLabel(),
            missing: true,
        };
    }

    sameSelection(a, b) {
        return JSON.stringify(a) === JSON.stringify(b);
    }

    build() {
        if (this.$dlg)
            return;
        const dlg = el('dialog', 'editor-form-dialog fm-dialog');
        const shell = el('div', 'fm-shell');

        const head = el('div', 'fm-head');
        head.appendChild(el('span', 'fm-title', '🗂 Структура и файлы'));
        head.appendChild(iconButton('✕', 'Закрыть', () => this.close()));

        this.$banner = el('div', 'fm-banner hidden', 'Идёт запуск ассистента — только чтение');
        this.$status = el('div', 'fm-status');

        const body = el('div', 'fm-body');
        this.$sidebar = el('div', 'fm-sidebar');
        const main = el('div', 'fm-main');

        const toolbar = el('div', 'fm-toolbar');
        this.$viewBtn = iconButton('👁', 'Просмотр', () => this.setMode('view'));
        this.$editBtn = iconButton('✎', 'Редактировать', () => this.setMode('edit'));
        this.$saveBtn = iconButton('💾', 'Сохранить (Ctrl+S)', () => this.save().catch(e => this.showError(e.message)));
        this.$cancelBtn = iconButton('↩', 'Отменить правки', () => this.setMode('view', { force: true }));
        this.$downloadBtn = el('a', 'fm-icon-btn fm-download', '⤓');
        this.$downloadBtn.title = 'Скачать файл';
        this.$replaceInput = el('input');
        this.$replaceInput.type = 'file';
        this.$replaceInput.hidden = true;
        this.$replaceInput.addEventListener('change', () =>
            this.replaceWith(this.$replaceInput.files?.[0]).catch(e => this.showError(e.message))
                .finally(() => { this.$replaceInput.value = ''; }));
        this.$replaceBtn = iconButton('⇪', 'Загрузить с заменой', () => this.$replaceInput.click());
        this.$renameFileBtn = iconButton('✎ файл', 'Переименовать файл', () => this.renameFile().catch(e => this.showError(e.message)));
        this.$renameEntityBtn = iconButton('✎ сущность', 'Переименовать сущность', () => this.renameEntity().catch(e => this.showError(e.message)));
        this.$deleteBtn = iconButton('🗑', 'Удалить', () => this.remove().catch(e => this.showError(e.message)));
        toolbar.append(this.$viewBtn, this.$editBtn, this.$saveBtn, this.$cancelBtn,
            this.$downloadBtn, this.$replaceBtn, this.$replaceInput,
            this.$renameFileBtn, this.$renameEntityBtn, this.$deleteBtn);

        this.$meta = el('div', 'fm-meta');
        this.$viewer = el('div', 'fm-viewer');
        this.$contentBox = el('div', 'fm-content');
        this.$pre = el('pre', 'fm-pre hidden');
        this.$editArea = el('textarea', 'fm-edit hidden');
        this.$editArea.spellcheck = false;
        this.$editArea.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                this.save().catch(e => this.showError(e.message));
            }
            if (event.key === 'Escape')
                this.setMode('view');
        });
        this.$img = el('img', 'fm-img hidden');
        this.$img.alt = '';
        this.$img.addEventListener('dblclick', () => this.openLightbox());
        this.$img.addEventListener('load', () => {
            if (this.$img.naturalWidth)
                this.$meta.textContent = `${this.metaBase()} · ${this.$img.naturalWidth}×${this.$img.naturalHeight}`;
        });
        this.$card = el('div', 'fm-card hidden');
        this.$contentBox.append(this.$pre, this.$editArea, this.$img, this.$card);
        this.$viewer.append(this.$meta, this.$contentBox);

        main.append(toolbar, this.$viewer);
        body.append(this.$sidebar, main);
        shell.append(head, this.$banner, body, this.$status);
        dlg.appendChild(shell);
        dlg.addEventListener('close', () => this.onClosed());
        document.body.appendChild(dlg);
        this.$dlg = dlg;
    }

    metaBase() {
        const file = this.selectedFile();
        const parts = [];
        if (this.selection?.kind === 'entity')
            parts.push(this.selectionLabel());
        if (file) {
            parts.push(file.path, `${Math.max(1, Math.round(file.size / 1024))} КБ`);
            if (file.registered && file.registered !== this.selectionLabel())
                parts.push(`зарегистрирован: ${file.registered}`);
            if (file.protected)
                parts.push('🔒 защищённый шаблон/стиль — удаление запрещено');
            if (file.missing)
                parts.push('файл не найден в игре');
        }
        return parts.filter(Boolean).join(' · ');
    }

    showError(message) {
        this.$status.textContent = message;
        this.$status.className = 'fm-status error';
    }

    showStatus(message) {
        this.$status.textContent = message;
        this.$status.className = 'fm-status';
    }

    openLightbox() {
        const file = this.selectedFile();
        if (!file || file.kind !== 'image')
            return;
        let box = document.getElementById('fmLightbox');
        if (!box) {
            box = el('div', 'fm-lightbox hidden');
            box.id = 'fmLightbox';
            box.appendChild(el('img', 'fm-lightbox-img'));
            box.addEventListener('click', () => box.classList.add('hidden'));
            this.$dlg.appendChild(box);
        }
        box.querySelector('img').src = this.$img.src;
        box.classList.remove('hidden');
    }

    async open() {
        if (!this.host.getGameId())
            return;
        this.build();
        this.agentActive = this.host.isAssistantActive();
        this.host.setAssistantBlocked(true);
        if (!this.$dlg.open)
            this.$dlg.showModal();
        this.pollTimer = setInterval(() => {
            const active = this.host.isAssistantActive();
            if (active !== this.agentActive) {
                this.agentActive = active;
                this.renderSidebar();
                this.updateChrome();
                if (active && this.mode === 'edit')
                    this.$editArea.readOnly = true;
            }
        }, 2500);
        await this.refresh();
    }

    close() {
        this.$dlg?.close();
    }

    onClosed() {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
        this.host.setAssistantBlocked(false);
        document.getElementById('fmLightbox')?.classList.add('hidden');
        if (this.mutated) {
            this.mutated = false;
            this.host.onMutated().catch(() => {});
        }
    }

    async refresh() {
        const data = await postJSON(this.filesApi(), { op: 'list' });
        this.files = data.files ?? [];
        this.fileMap = new Map(this.files.map(f => [f.path, f]));
        this.renderSidebar();
        await this.renderPreview();
    }

    // --- sidebar (structure navigation) ---

    sidebarSection(title, createLabel, onCreate) {
        const section = el('div', 'structure-section');
        const head = el('div', 'structure-head');
        head.appendChild(el('h4', '', title));
        if (createLabel) {
            const btn = el('button', 'fm-mini-btn', createLabel);
            btn.type = 'button';
            btn.disabled = this.readonly;
            btn.addEventListener('click', onCreate);
            head.appendChild(btn);
        }
        section.appendChild(head);
        return section;
    }

    sidebarRow(sel, label, sub, actions = []) {
        const row = el('div', 'structure-row' + (this.sameSelection(sel, this.selection) ? ' active' : ''));
        row.dataset.entity = sel.entity ?? '';
        row.dataset.id = sel.id ?? '';
        if (sel.kind === 'file')
            row.dataset.path = sel.path;
        const main = el('button', 'structure-main', '');
        main.type = 'button';
        const texts = el('span', 'structure-texts');
        texts.appendChild(el('span', 'structure-label', label));
        if (sub)
            texts.appendChild(el('span', 'structure-sub', sub));
        main.appendChild(texts);
        main.addEventListener('click', () => this.select(sel, 'view').catch(e => this.showError(e.message)));
        main.addEventListener('dblclick', () => {
            const file = this.fileForSelection(sel);
            this.select(sel, resolveOpenMode(file, this.host.isAssistantActive()))
                .catch(e => this.showError(e.message));
        });
        row.appendChild(main);
        for (const [icon, title, fn] of actions) {
            const btn = iconButton(icon, title, event => { event.stopPropagation(); fn(); });
            btn.classList.add('fm-row-action');
            btn.disabled = this.readonly;
            row.appendChild(btn);
        }
        return row;
    }

    fileForSelection(sel) {
        const path = this.selectionPath(sel);
        if (!path)
            return null;
        return this.fileMap.get(path) ?? {
            path, kind: classifyFile(path), size: 0,
            editable: classifyFile(path) === 'text' && path !== 'config/descriptor.toml',
            registered: this.selectionLabel(sel),
        };
    }

    promptName(title, current) {
        const value = prompt(title, current ?? '');
        return value === null ? null : value.trim();
    }

    renderSidebar() {
        if (!this.$sidebar)
            return;
        const d = this.descriptor();
        this.$sidebar.innerHTML = '';

        const scenes = this.sidebarSection('Сцены', '+ Сцена', () => this.host.onCreateScene());
        for (const [id, scene] of Object.entries(d.scenes ?? {})) {
            const sel = { kind: 'entity', entity: 'scene', id };
            scenes.appendChild(this.sidebarRow(sel, `Сцена ${id}`, scene.RU, [
                ['✎', 'Переименовать сцену', async () => {
                    const to = await this.host.onRenameScene(id);
                    if (to)
                        this.selection = { ...sel, id: to };
                }],
                ['🗑', 'Удалить сцену', async () => {
                    if (await this.host.onDeleteScene(id))
                        this.selection = null;
                }],
            ]));
        }
        this.$sidebar.appendChild(scenes);

        const bgs = this.sidebarSection('Фоны', '+ Фон', () => this.host.onUploadAsset('background'));
        for (const [id, bg] of Object.entries(d.backgrounds ?? {})) {
            const sel = { kind: 'entity', entity: 'background', id };
            bgs.appendChild(this.sidebarRow(sel, id, bg.src ?? '', [
                ['✎', 'Переименовать фон', () => this.renameEntityPrompt(sel)],
                ['🗑', 'Удалить фон', () => this.deleteEntityPrompt(sel)],
            ]));
            if (bg.portrait_src) {
                const prow = this.sidebarRow({ kind: 'file', path: bg.portrait_src }, '— портретный', bg.portrait_src, []);
                prow.classList.add('structure-row-sub');
                bgs.appendChild(prow);
            }
        }
        this.$sidebar.appendChild(bgs);

        const persons = this.sidebarSection('Персонажи', '+ Персонаж', async () => {
            const values = await this.host.openFormModal('Новый персонаж', [
                { name: 'id', label: 'Идентификатор (id)', type: 'text', required: true },
                { name: 'name', label: 'Имя', type: 'text' },
            ], 'Создать');
            if (values?.id)
                await this.entityMutate({ entity: 'person', op: 'create', id: values.id, name: values.name }, `Персонаж создан: ${values.id}`);
        });
        for (const [id, person] of Object.entries(d.persons ?? {})) {
            const sel = { kind: 'entity', entity: 'person', id };
            persons.appendChild(this.sidebarRow(sel, `${person.name ?? id} (${id})`, '', [
                ['🏷', 'Изменить имя', () => this.editPersonName(sel)],
                ['✎', 'Переименовать id персонажа', () => this.renameEntityPrompt(sel)],
                ['🗑', 'Удалить персонажа', () => this.deleteEntityPrompt(sel)],
            ]));
            for (const [emotion, src] of Object.entries(person.sprites ?? {})) {
                const esel = { kind: 'entity', entity: 'emotion', person: id, id: emotion };
                const row = this.sidebarRow(esel, `— ${emotion}`, src, [
                    ['✎', 'Переименовать эмоцию', () => this.renameEntityPrompt(esel)],
                    ['🗑', 'Удалить эмоцию', () => this.deleteEntityPrompt(esel)],
                ]);
                row.classList.add('structure-row-sub');
                persons.appendChild(row);
            }
        }
        this.$sidebar.appendChild(persons);

        const scripts = this.sidebarSection('Скрипты', '+ Скрипт', () => this.host.onUploadAsset('script'));
        for (const [id, src] of Object.entries(d.scripts ?? {})) {
            const sel = { kind: 'entity', entity: 'script', id };
            scripts.appendChild(this.sidebarRow(sel, id, src, [
                ['✎', 'Переименовать скрипт', () => this.renameEntityPrompt(sel)],
                ['🗑', 'Удалить скрипт', () => this.deleteEntityPrompt(sel)],
            ]));
        }
        this.$sidebar.appendChild(scripts);

        const stats = this.sidebarSection('Характеристики', '+ Характеристика', async () => {
            const values = await this.host.openFormModal('Новая характеристика', [
                { name: 'id', label: 'Идентификатор (id)', type: 'text', required: true },
                { name: 'name', label: 'Название', type: 'text' },
                { name: 'description', label: 'Описание', type: 'textarea' },
            ], 'Создать');
            if (values?.id)
                await this.entityMutate({ entity: 'stat', op: 'create', id: values.id, name: values.name, description: values.description }, `Характеристика создана: ${values.id}`);
        });
        for (const [id, stat] of Object.entries(d.stats ?? {})) {
            const sel = { kind: 'entity', entity: 'stat', id };
            stats.appendChild(this.sidebarRow(sel, `${stat.name ?? id} (${id})`, stat.description ?? '', [
                ['✎', 'Изменить название и описание', () => this.editStatMeta(sel)],
                ['✎✎', 'Переименовать id характеристики', () => this.renameEntityPrompt(sel)],
                ['🗑', 'Удалить характеристику', () => this.deleteEntityPrompt(sel)],
            ]));
        }
        this.$sidebar.appendChild(stats);

        const templates = this.sidebarSection('Шаблоны и стили', null, null);
        for (const [slot, label] of [['dialog', 'Диалог'], ['choices', 'Выборы'], ['sceneTitle', 'Заголовок'], ['styles', 'Стили']]) {
            if (!d.templates?.[slot])
                continue;
            const sel = { kind: 'entity', entity: 'template', id: slot };
            templates.appendChild(this.sidebarRow(sel, label, d.templates[slot], []));
        }
        this.$sidebar.appendChild(templates);

        const others = this.files.filter(f => !f.registered);
        const otherSection = this.sidebarSection('Прочие файлы', null, null);
        if (!others.length)
            otherSection.appendChild(el('div', 'structure-sub', '—'));
        const byDir = new Map();
        for (const file of others) {
            const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
            if (!byDir.has(dir)) byDir.set(dir, []);
            byDir.get(dir).push(file);
        }
        for (const [dir, dirFiles] of [...byDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (dir)
                otherSection.appendChild(el('div', 'fm-other-dir', dir));
            for (const file of dirFiles) {
                const sel = { kind: 'file', path: file.path };
                otherSection.appendChild(this.sidebarRow(sel,
                    `${file.kind === 'image' ? '🖼' : file.kind === 'text' ? '📄' : '•'} ${file.path.split('/').pop()}`,
                    `${Math.max(1, Math.round(file.size / 1024))} КБ`, []));
            }
        }
        this.$sidebar.appendChild(otherSection);
    }

    // --- entity mutations (server-side usage checks + cascades) ---

    async entityMutate(payload, successText, newSelection = undefined) {
        if (this.readonly) {
            this.showError('Редактирование недоступно при запущенном ассистенте');
            return false;
        }
        if (!await this.host.confirmDiscardUnsaved())
            return false;
        try {
            await postJSON(this.entitiesApi(), payload);
            this.mutated = true;
            await this.host.onMutated();
            if (newSelection !== undefined)
                this.selection = newSelection;
            this.showStatus(successText);
            await this.refresh();
            return true;
        } catch (error) {
            this.showError(error.message);
            return false;
        }
    }

    async renameEntityPrompt(sel) {
        const titles = {
            background: 'Новое имя фона (id):',
            person: 'Новый id персонажа:',
            emotion: 'Новое название эмоции:',
            script: 'Новое имя скрипта (id):',
            stat: 'Новый id характеристики:',
        };
        const to = this.promptName(titles[sel.entity] ?? 'Новое имя:', sel.id);
        if (!to || to === sel.id)
            return;
        const payload = sel.entity === 'emotion'
            ? { entity: 'emotion', op: 'rename', person: sel.person, from: sel.id, to }
            : { entity: sel.entity, op: 'rename', from: sel.id, to };
        const newSel = { ...sel, id: to };
        await this.entityMutate(payload, `Переименовано: ${this.selectionLabel(sel)} → ${this.selectionLabel(newSel)}`, newSel);
    }

    async deleteEntityPrompt(sel) {
        const label = this.selectionLabel(sel);
        if (!confirm(`Удалить сущность «${label}»?`))
            return;
        const payload = sel.entity === 'emotion'
            ? { entity: 'emotion', op: 'delete', person: sel.person, emotion: sel.id }
            : { entity: sel.entity, op: 'delete', id: sel.id };
        if (await this.entityMutate(payload, `Удалено: ${label}`, null))
            this.selection = null;
    }

    async editPersonName(sel) {
        const name = this.promptName('Имя персонажа:', this.descriptor().persons?.[sel.id]?.name ?? '');
        if (name)
            await this.entityMutate({ entity: 'person', op: 'update', id: sel.id, name }, `Имя персонажа обновлено: ${name}`);
    }

    async editStatMeta(sel) {
        const stat = this.descriptor().stats?.[sel.id] ?? {};
        const values = await this.host.openFormModal(`Характеристика ${sel.id}`, [
            { name: 'name', label: 'Название', type: 'text', value: stat.name ?? '' },
            { name: 'description', label: 'Описание', type: 'textarea', value: stat.description ?? '' },
        ], 'Сохранить');
        if (values)
            await this.entityMutate({ entity: 'stat', op: 'update', id: sel.id, name: values.name, description: values.description }, `Характеристика обновлена: ${sel.id}`);
    }

    async renameEntity() {
        const sel = this.selection;
        if (!sel || sel.kind !== 'entity' || this.readonly)
            return;
        if (sel.entity === 'template')
            return this.renameFile();
        if (sel.entity === 'scene') {
            const to = await this.host.onRenameScene(sel.id);
            if (to) {
                this.mutated = true;
                this.selection = { ...sel, id: to };
                await this.refresh();
            }
            return;
        }
        await this.renameEntityPrompt(sel);
    }

    async remove() {
        const sel = this.selection;
        if (!sel || this.readonly)
            return;
        if (sel.kind === 'entity' && sel.entity !== 'template') {
            if (sel.entity === 'scene') {
                if (await this.host.onDeleteScene(sel.id)) {
                    this.mutated = true;
                    this.selection = null;
                    await this.refresh();
                }
                return;
            }
            return this.deleteEntityPrompt(sel);
        }
        return this.removeFile();
    }

    // --- viewer ---

    isDirty() {
        return this.mode === 'edit' && this.selectedFile()
            && this.content !== null && this.$editArea.value !== this.content;
    }

    async select(sel, requestedMode = 'view') {
        if (sel && !this.sameSelection(sel, this.selection) && this.isDirty()
            && !confirm('Есть несохранённые правки. Переключиться и потерять их?'))
            return;
        this.selection = sel;
        const file = this.selectedFile();
        this.mode = requestedMode === 'edit' && isEditableFile(file) && !this.readonly ? 'edit' : 'view';
        this.renderSidebar();
        await this.renderPreview();
    }

    async setMode(mode, { force = false } = {}) {
        if (mode === 'edit') {
            if (!isEditableFile(this.selectedFile()))
                return;
            if (this.host.isAssistantActive()) {
                this.showError('Редактирование недоступно при запущенном ассистенте');
                return;
            }
        }
        if (mode === 'view' && this.mode === 'edit' && this.isDirty() && !force
            && !confirm('Есть несохранённые правки. Отбросить их?'))
            return;
        this.mode = mode;
        this.showStatus('');
        await this.renderPreview();
    }

    async loadContent(file) {
        if (this.contentPath === file.path && this.content !== null)
            return;
        const data = await postJSON(this.filesApi(), { op: 'read', path: file.path });
        this.content = data.content;
        this.contentPath = file.path;
    }

    renderCard() {
        const sel = this.selection;
        const d = this.descriptor();
        this.$card.innerHTML = '';
        if (sel?.entity === 'stat') {
            const stat = d.stats?.[sel.id] ?? {};
            this.$card.appendChild(el('h3', '', stat.name ?? sel.id));
            this.$card.appendChild(el('div', 'fm-card-line', `id: ${sel.id}`));
            this.$card.appendChild(el('div', 'fm-card-line', stat.description ?? ''));
            const edit = el('button', 'fm-mini-btn', '✎ Изменить название и описание');
            edit.type = 'button';
            edit.disabled = this.readonly;
            edit.addEventListener('click', () => this.editStatMeta(sel));
            this.$card.appendChild(edit);
        } else if (sel?.entity === 'person') {
            const person = d.persons?.[sel.id] ?? {};
            this.$card.appendChild(el('h3', '', person.name ?? sel.id));
            this.$card.appendChild(el('div', 'fm-card-line', `id: ${sel.id}`));
            const emotions = Object.keys(person.sprites ?? {});
            this.$card.appendChild(el('div', 'fm-card-line',
                emotions.length ? `Эмоции: ${emotions.join(', ')}` : 'Эмоций пока нет — загрузите спрайт кнопкой «+» у персонажа'));
            const edit = el('button', 'fm-mini-btn', '🏷 Изменить имя');
            edit.type = 'button';
            edit.disabled = this.readonly;
            edit.addEventListener('click', () => this.editPersonName(sel));
            this.$card.appendChild(edit);
        }
        this.$card.classList.remove('hidden');
    }

    async renderPreview() {
        const file = this.selectedFile();
        this.$pre.classList.add('hidden');
        this.$editArea.classList.add('hidden');
        this.$img.classList.add('hidden');
        this.$card.classList.add('hidden');
        this.$card.innerHTML = '';
        this.$meta.textContent = this.metaBase() || 'Выберите объект слева';
        if (!this.selection)
            return this.updateChrome();
        if (!file) {
            this.renderCard();
            return this.updateChrome();
        }
        if (file.missing) {
            this.$meta.textContent += ' · файл не найден в игре (скачайте или загрузите с заменой нельзя — файл отсутствует)';
            return this.updateChrome();
        }
        if (file.kind === 'image') {
            this.$img.src = `${this.resourceUrl(file.path)}?v=${this.cacheBust}`;
            this.$img.classList.remove('hidden');
        } else if (file.kind === 'text') {
            if (file.size > TEXT_CAP) {
                this.$meta.textContent += ' · слишком большой для просмотра — скачайте файл';
            } else {
                await this.loadContent(file);
                if (this.mode === 'edit' && isEditableFile(file)) {
                    this.$editArea.value = this.content ?? '';
                    this.$editArea.readOnly = this.host.isAssistantActive();
                    this.$editArea.classList.remove('hidden');
                } else {
                    this.mode = 'view';
                    this.$pre.textContent = this.content ?? '';
                    this.$pre.classList.remove('hidden');
                }
            }
        }
        this.updateChrome();
    }

    updateChrome() {
        const file = this.selectedFile();
        const sel = this.selection;
        const agentActive = this.host.isAssistantActive();
        this.agentActive = agentActive;
        this.$banner.classList.toggle('hidden', !agentActive);
        const editable = isEditableFile(file);
        this.$viewBtn.classList.toggle('active', this.mode === 'view');
        this.$editBtn.classList.toggle('active', this.mode === 'edit');
        this.$editBtn.disabled = !editable || agentActive || !file;
        this.$editBtn.title = !file || !editable
            ? 'Этот файл нельзя редактировать'
            : agentActive ? 'Редактирование недоступно при запущенном ассистенте' : 'Редактировать';
        const inEdit = this.mode === 'edit' && !!file;
        this.$saveBtn.hidden = !inEdit;
        this.$cancelBtn.hidden = !inEdit;
        this.$saveBtn.disabled = agentActive;
        this.$renameFileBtn.disabled = !file || agentActive;
        this.$replaceBtn.disabled = !file || agentActive;
        const canRenameEntity = sel?.kind === 'entity' && sel.entity !== 'template';
        this.$renameEntityBtn.disabled = !canRenameEntity || agentActive;
        this.$renameEntityBtn.hidden = !canRenameEntity;
        this.$deleteBtn.disabled = !sel || agentActive || !!file?.protected;
        this.$deleteBtn.title = file?.protected
            ? 'Защищённый файл шаблона/стиля удалить нельзя'
            : sel?.kind === 'entity' ? 'Удалить сущность' : 'Удалить файл';
        if (file) {
            this.$downloadBtn.href = this.resourceUrl(file.path);
            this.$downloadBtn.download = file.path.split('/').pop();
            this.$downloadBtn.classList.remove('hidden');
        } else {
            this.$downloadBtn.removeAttribute('href');
            this.$downloadBtn.classList.add('hidden');
        }
        if (this.$editArea)
            this.$editArea.readOnly = agentActive;
    }

    // --- file operations ---

    async validateForSave(path, content) {
        const file = this.fileMap.get(path) ?? this.selectedFile();
        const ext = (path.split('.').pop() ?? '').toLowerCase();
        if (ext === 'act') {
            const result = validateActText(content);
            if (!result.ok) return result.error;
        }
        if (file) {
            const slot = templateSlotOf(file);
            if (slot) {
                const result = validateTemplateText(content, slot);
                if (!result.ok) return result.error;
            }
        }
        if (ext === 'js') {
            const result = await validateScriptText(content);
            if (!result.ok) return result.error;
        }
        if (ext === 'json') {
            try { JSON.parse(content); } catch (error) { return `Некорректный JSON: ${error.message}`; }
        }
        return null;
    }

    async save() {
        const file = this.selectedFile();
        if (!file || this.mode !== 'edit')
            return;
        if (this.host.isAssistantActive()) {
            this.showError('Редактирование недоступно при запущенном ассистенте');
            return;
        }
        const content = this.$editArea.value;
        const error = await this.validateForSave(file.path, content);
        if (error) {
            this.showError(error);
            return;
        }
        if (file.path.endsWith('.act') && !await this.host.confirmDiscardUnsaved())
            return;
        await postJSON(this.filesApi(), { op: 'save', path: file.path, content });
        this.content = content;
        this.mutated = true;
        this.mode = 'view';
        this.showStatus(`Сохранено: ${file.path}`);
        await this.renderPreview();
    }

    async replaceWith(upload) {
        const file = this.selectedFile();
        if (!upload || !file || this.host.isAssistantActive())
            return;
        if (file.kind === 'text') {
            const content = await upload.text();
            const error = await this.validateForSave(file.path, content);
            if (error) {
                this.showError(error);
                return;
            }
        }
        if (file.path.endsWith('.act') && !await this.host.confirmDiscardUnsaved())
            return;
        const form = new FormData();
        form.append('op', 'replace');
        form.append('path', file.path);
        form.append('file', upload);
        const response = await fetch(this.filesApi(), { method: 'POST', body: form });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success)
            throw new Error(data.error || `Загрузка не удалась (HTTP ${response.status})`);
        this.mutated = true;
        this.cacheBust = Date.now();
        this.content = null;
        this.contentPath = null;
        this.showStatus(`Заменено: ${file.path}`);
        await this.refresh();
    }

    async renameFile() {
        const file = this.selectedFile();
        if (!file || file.missing || this.host.isAssistantActive())
            return;
        const current = file.path;
        const base = current.split('/').pop();
        const next = prompt('Новое имя файла (только имя, в той же папке):', base);
        if (next === null)
            return;
        const name = next.trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name))
            throw new Error('Недопустимое имя файла');
        const extOf = p => (p.split('.').pop() ?? '').toLowerCase();
        if (base.includes('.') && extOf(base) !== extOf(name))
            throw new Error('Расширение при переименовании не меняется');
        const prefix = current.includes('/') ? current.slice(0, current.lastIndexOf('/') + 1) : '';
        const to = prefix + name;
        if (to === current)
            return;
        if (!await this.host.confirmDiscardUnsaved())
            return;
        const data = await postJSON(this.filesApi(), { op: 'rename', from: current, to });
        this.mutated = true;
        if (this.selection?.kind === 'file')
            this.selection = { kind: 'file', path: to };
        this.content = null;
        this.contentPath = null;
        this.showStatus(`Файл переименован: ${current} → ${to}${data.textsUpdated?.length ? ` (обновлено в файлах: ${data.textsUpdated.join(', ')})` : ''}`);
        await this.refresh();
    }

    async removeFile() {
        const file = this.selectedFile();
        if (!file || file.protected || this.host.isAssistantActive())
            return;
        if (!confirm(`Удалить файл «${file.path}»?`))
            return;
        if (!await this.host.confirmDiscardUnsaved())
            return;
        await postJSON(this.filesApi(), { op: 'delete', path: file.path });
        this.mutated = true;
        this.selection = null;
        this.content = null;
        this.contentPath = null;
        this.showStatus(`Удалено: ${file.path}`);
        await this.refresh();
    }
}
