// Live stage view: a 16:9 stage built from the real game preview
// (createStagePreview at 1280x720, scaled to fit), driven by the pure
// stage-state snapshot for the editor cursor. Supports sprite dragging,
// background/person palettes, a group/action timeline, an inspector for
// the selected person and click-to-edit inline overlay editing.

import { createStagePreview } from '#/editor-preview.js';
import { buildStageSnapshot } from '#/lib/scene/stage-state.js';
import { pointerToAnchor, snapAnchor } from '#/lib/scene/drag-binding.js';
import { computeAnchorStyles } from '#/lib/layout/anchor.js';
import { describeAction, paletteByCategory, ACTION_CATEGORIES } from '#/action-specs.js';
import { renderActionForm } from '#/editor-action-form.js';

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;
const EDIT_HINT = 'Кликните, чтобы редактировать';

export class LiveStageView {
    constructor({
        els,
        getData,
        onCursorChange = () => {},
        onDragEnd = () => {},
        onInsertPerson = () => {},
        onSetBackground = () => {},
        onHidePerson = () => {},
        onApplyOverlayEdit = () => {},
        onChangePersonSprite = () => {},
        onOpenGraphEdge = () => {},
        onApplyActionArgs = () => {},
        onInsertAction = () => {},
        onAddGroup = () => {},
        onRenameGroup = () => {},
        onDeleteGroup = () => {},
        onStatus = () => {},
    }) {
        this.els = els;
        this.getData = getData;
        this.onCursorChange = onCursorChange;
        this.onDragEnd = onDragEnd;
        this.onInsertPerson = onInsertPerson;
        this.onSetBackground = onSetBackground;
        this.onHidePerson = onHidePerson;
        this.onApplyOverlayEdit = onApplyOverlayEdit;
        this.onChangePersonSprite = onChangePersonSprite;
        this.onOpenGraphEdge = onOpenGraphEdge;
        this.onApplyActionArgs = onApplyActionArgs;
        this.onInsertAction = onInsertAction;
        this.onAddGroup = onAddGroup;
        this.onRenameGroup = onRenameGroup;
        this.onDeleteGroup = onDeleteGroup;
        this.onStatus = onStatus;

        this.visible = false;
        this._preview = null;
        this._previewContextKey = null;
        this._previewPromise = null;
        this._previewPendingKey = null;
        this._previewRootEl = null;
        this._observer = null;
        this._outer = null;
        this._inner = null;
        this._guideV = null;
        this._guideH = null;
        this._snapshot = null;
        this._cursor = { groupIndex: 0, actionIndex: -1 };
        this.selectedPersonId = null;
        this._inlineEdit = null;
        this._renderSeq = 0;

        this._onRootPointerDown = event => this._handleSpritePointerDown(event);
        this._onRootClick = event => this._handleRootClick(event);

        els.stageBox.addEventListener('dragover', event => {
            event.preventDefault();
        });
        els.stageBox.addEventListener('drop', event => {
            event.preventDefault();
            let data = null;
            try {
                data = JSON.parse(event.dataTransfer.getData('text/plain'));
            } catch {
                return;
            }
            if (data?.type !== 'person' || !data.personSprite || !this._preview?.root)
                return;
            const anchor = pointerToAnchor(
                event.clientX, event.clientY,
                this._preview.root.getBoundingClientRect());
            if (!anchor)
                return;
            const snapped = snapAnchor(anchor.x, anchor.y);
            this.onInsertPerson(data.personSprite, snapped.x, snapped.y);
        });

        // "+ Действие" picker (replaces the cards palette): pick an action
        // by category, it gets inserted at the cursor by the editor.
        if (els.actionAddBtn && els.actionPicker) {
            els.actionAddBtn.addEventListener('click', event => {
                event.stopPropagation();
                els.actionPicker.classList.toggle('hidden');
            });
            document.addEventListener('click', event => {
                if (!els.actionPicker.contains(event.target)
                    && event.target !== els.actionAddBtn)
                    els.actionPicker.classList.add('hidden');
            });
            this._renderActionPicker();
        }
    }

    _renderActionPicker() {
        const picker = this.els.actionPicker;
        if (!picker)
            return;
        picker.innerHTML = '';

        const byCategory = paletteByCategory();
        for (const category of ACTION_CATEGORIES) {
            const names = byCategory[category] ?? [];
            if (!names.length)
                continue;

            const title = document.createElement('div');
            title.className = 'stage-picker-category';
            title.textContent = category;
            picker.appendChild(title);

            for (const name of names) {
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'stage-picker-item';
                item.textContent = describeAction(name)?.title ?? name;
                item.title = name;
                item.addEventListener('click', () => {
                    picker.classList.add('hidden');
                    this.onInsertAction(name);
                });
                picker.appendChild(item);
            }
        }
    }

    show() {
        this.visible = true;
        this._ensureScaler();
        if (!this._observer && typeof ResizeObserver !== 'undefined') {
            this._observer = new ResizeObserver(() => this._applyScale());
            this._observer.observe(this._outer);
        }
        this._applyScale();
        this.render();
    }

    hide() {
        this.visible = false;
        this._observer?.disconnect();
        this._observer = null;
        this.cancelInlineEdit();
    }

    _ensureScaler() {
        if (!this._outer) {
            const outer = document.createElement('div');
            outer.className = 'stage-scale-box';

            const inner = document.createElement('div');
            inner.className = 'stage-scale-inner';
            inner.style.width = `${STAGE_WIDTH}px`;
            inner.style.height = `${STAGE_HEIGHT}px`;

            const guideV = document.createElement('div');
            guideV.className = 'snap-guide-v';
            guideV.style.display = 'none';
            const guideH = document.createElement('div');
            guideH.className = 'snap-guide-h';
            guideH.style.display = 'none';

            inner.append(guideV, guideH);
            outer.appendChild(inner);

            this._outer = outer;
            this._inner = inner;
            this._guideV = guideV;
            this._guideH = guideH;
        }
        if (this._outer.parentElement !== this.els.stageBox) {
            this.els.stageBox.innerHTML = '';
            this.els.stageBox.appendChild(this._outer);
        }
    }

    _applyScale() {
        if (!this._outer || !this._inner)
            return;
        const scale = this._outer.clientWidth / STAGE_WIDTH;
        this._inner.style.transform = `scale(${scale})`;
    }

    async _ensurePreview(editorContext, contextKey) {
        const key = contextKey ?? '';
        if (this._preview && this._previewContextKey === key)
            return this._preview;
        if (this._previewPromise && this._previewPendingKey === key)
            return this._previewPromise;

        this._previewPendingKey = key;
        this._previewPromise = (async () => {
            if (this._previewRootEl) {
                this._previewRootEl.removeEventListener('pointerdown', this._onRootPointerDown);
                this._previewRootEl.removeEventListener('click', this._onRootClick);
                this._previewRootEl.remove();
                this._previewRootEl = null;
            }
            this._preview = null;
            this._previewContextKey = null;

            const preview = await createStagePreview(editorContext, { width: STAGE_WIDTH });
            this._preview = preview;
            this._previewContextKey = key;
            this._previewRootEl = preview.root;
            preview.root.addEventListener('pointerdown', this._onRootPointerDown);
            preview.root.addEventListener('click', this._onRootClick);
            this._inner.appendChild(preview.root);
            return preview;
        })();

        try {
            return await this._previewPromise;
        } finally {
            if (this._previewPendingKey === key) {
                this._previewPromise = null;
                this._previewPendingKey = null;
            }
        }
    }

    async render() {
        const seq = ++this._renderSeq;
        const data = this.getData?.() ?? {};
        const { ast, editorContext, contextKey, cursor } = data;
        this._cursor = cursor ?? { groupIndex: 0, actionIndex: -1 };

        if (!ast || !editorContext) {
            this._snapshot = null;
            this.cancelInlineEdit();
            this._outer?.remove();
            this.els.stageBox.innerHTML = '';
            const hint = document.createElement('div');
            hint.className = 'empty-hint stage-hint';
            hint.textContent = 'Загрузите сцену, чтобы увидеть живой превью-этап';
            this.els.stageBox.appendChild(hint);
            this.els.timeline.innerHTML = '';
            this.els.inspector.innerHTML = '';
            this.els.toolbarBg.innerHTML = '';
            this.els.toolbarPersons.innerHTML = '';
            return;
        }

        this._ensureScaler();
        const preview = await this._ensurePreview(editorContext, contextKey);
        if (seq !== this._renderSeq)
            return;

        this.cancelInlineEdit();

        const snapshot = buildStageSnapshot(ast.groups, this._cursor, {
            personNames: Object.fromEntries(
                (editorContext.persons ?? []).map(person => [person.id, person.name])),
        });
        this._snapshot = snapshot;

        const personOf = personId =>
            (editorContext.persons ?? []).find(person => person.id === personId) ?? null;
        const resolve = {
            backgroundUrl: key => key == null
                ? null
                : (editorContext.backgrounds ?? []).find(bg => bg.id === String(key))?.url ?? null,
            spriteUrl: (personId, spriteId) => {
                const person = personOf(personId);
                if (!person)
                    return null;
                return person.sprites.find(sprite => sprite.id === spriteId)?.url
                    ?? person.sprites.find(sprite => sprite.id === 'default')?.url
                    ?? person.sprites[0]?.url
                    ?? null;
            },
            personName: personId => personOf(personId)?.name ?? personId,
        };

        await preview.renderSnapshot(snapshot, resolve);
        if (seq !== this._renderSeq)
            return;

        this._tagEditable(snapshot);
        this._markSelectedSprite();
        this._renderPalettes(snapshot, editorContext);
        this._renderTimeline(ast, this._cursor);
        this._renderInspector(snapshot, editorContext, ast);
    }


    _tagEditable(snapshot) {
        const root = this._preview?.root;
        if (!root)
            return;
        for (const el of root.querySelectorAll('[data-live-edit]')) {
            el.removeAttribute('data-live-edit');
            el.removeAttribute('title');
        }

        const overlay = snapshot?.overlay;
        if (!overlay)
            return;

        const tag = (el, kind) => {
            if (!el)
                return;
            el.dataset.liveEdit = kind;
            el.title = EDIT_HINT;
        };
        const findText = container =>
            container.querySelector('[data-slot="text"]')
            ?? container.querySelector('[data-bs-injection-key="text"]');

        if (overlay.kind === 'dialog') {
            const container = root.querySelector('.dialogue-container') ?? root;
            tag(findText(container), 'text');
            if (overlay.personSprite) {
                tag(container.querySelector('[data-slot="author"]')
                    ?? container.querySelector('[data-bs-injection-key="author"]'), 'author');
            }
        } else if (overlay.kind === 'choice') {
            const container = root.querySelector('.choices-container') ?? root;
            tag(container.querySelector('[data-slot="text"]')
                ?? container.querySelector('[data-slot="question"]')
                ?? container.querySelector('[data-bs-injection-key="text"]'), 'question');

            let variants = [];
            const items = container.querySelector('[data-slot="items"]');
            if (items)
                variants = [...items.children];
            else {
                const box = container.querySelector('[data-bs-injection-key="choicesList"]');
                if (box)
                    variants = [...box.children];
            }
            variants.forEach((el, index) => tag(el, `variant:${index}`));
        } else if (overlay.kind === 'title') {
            tag(root.querySelector('[data-slot="title"]')
                ?? root.querySelector('[data-bs-injection-key="title"]'), 'title');
        }
    }

    _markSelectedSprite() {
        const root = this._preview?.root;
        if (!root)
            return;
        for (const el of root.querySelectorAll('.live-sprite'))
            el.classList.toggle('selected', el.dataset.personId === this.selectedPersonId);
    }


    _handleSpritePointerDown(event) {
        const spriteEl = event.target.closest?.('.live-sprite');
        if (!spriteEl)
            return;
        const personId = spriteEl.dataset.personId;
        const entry = personId ? this._snapshot?.persons?.[personId] : null;
        if (!personId || !entry || !this._preview?.root)
            return;

        event.preventDefault();
        this.selectedPersonId = personId;
        this._markSelectedSprite();
        const { editorContext, ast } = this.getData?.() ?? {};
        if (editorContext && this._snapshot)
            this._renderInspector(this._snapshot, editorContext, ast);

        try {
            spriteEl.setPointerCapture?.(event.pointerId);
        } catch {
            /* synthetic events may reject capture; window listeners still track */
        }

        const startEntry = { x: entry.x ?? 0.5, y: entry.y ?? 0.5 };
        const startPointer = pointerToAnchor(
            event.clientX, event.clientY,
            this._preview.root.getBoundingClientRect());
        const startClient = { x: event.clientX, y: event.clientY };
        let last = { ...startEntry };
        let moved = false;
        let finished = false;

        const hideGuides = () => {
            if (this._guideV) this._guideV.style.display = 'none';
            if (this._guideH) this._guideH.style.display = 'none';
        };

        const onMove = moveEvent => {
            // Below a few px this is a click-to-select, not a drag: don't
            // move the sprite and don't write anything to the AST on release.
            if (!moved
                && Math.hypot(moveEvent.clientX - startClient.x, moveEvent.clientY - startClient.y) < 4)
                return;
            moved = true;

            const anchor = pointerToAnchor(
                moveEvent.clientX, moveEvent.clientY,
                this._preview.root.getBoundingClientRect());
            if (!anchor || !startPointer)
                return;
            // Keep the grab offset: the anchor follows the pointer DELTA
            // from the grab point instead of teleporting to the pointer.
            const snapped = snapAnchor(
                startEntry.x + (anchor.x - startPointer.x),
                startEntry.y + (anchor.y - startPointer.y));
            last = { x: snapped.x, y: snapped.y };

            const styles = computeAnchorStyles(snapped.x, snapped.y,
                { width: STAGE_WIDTH, height: STAGE_HEIGHT });
            if (styles)
                Object.assign(spriteEl.style, styles);

            if (this._guideV) {
                this._guideV.style.display = snapped.snappedX !== null ? '' : 'none';
                if (snapped.snappedX !== null)
                    this._guideV.style.left = `${snapped.x * STAGE_WIDTH}px`;
            }
            if (this._guideH) {
                this._guideH.style.display = snapped.snappedY !== null ? '' : 'none';
                if (snapped.snappedY !== null)
                    this._guideH.style.top = `${snapped.y * STAGE_HEIGHT}px`;
            }
        };

        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
        };
        const onUp = () => {
            if (finished)
                return;
            finished = true;
            cleanup();
            hideGuides();
            if (moved)
                this.onDragEnd(personId, entry.spriteId, last.x, last.y);
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp, { once: true });
        window.addEventListener('pointercancel', onUp, { once: true });
    }


    _handleRootClick(event) {
        const el = event.target.closest?.('[data-live-edit]');
        if (!el || !this._snapshot?.overlaySource)
            return;
        this._startInlineEdit(el);
    }

    cancelInlineEdit() {
        this._inlineEdit?.cancel();
    }

    _startInlineEdit(el) {
        this.cancelInlineEdit();

        const root = this._preview?.root;
        const snapshot = this._snapshot;
        if (!root || !snapshot?.overlay)
            return;

        const kind = el.dataset.liveEdit;
        const overlay = snapshot.overlay;
        let current = '';
        if (kind === 'text' || kind === 'question')
            current = overlay.text ?? '';
        else if (kind === 'author')
            current = overlay.author ?? '';
        else if (kind === 'title')
            current = overlay.title ?? overlay.text ?? '';
        else if (kind.startsWith('variant:'))
            current = overlay.choices?.[Number(kind.slice('variant:'.length))] ?? '';

        const isTextarea = kind === 'text' || kind === 'question';
        const widget = document.createElement(isTextarea ? 'textarea' : 'input');
        if (!isTextarea)
            widget.type = 'text';
        widget.className = 'live-inline-editor';
        widget.value = String(current);

        const rootRect = root.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const scale = rootRect.width > 0 ? rootRect.width / STAGE_WIDTH : 1;
        const left = elRect.width || scale !== 1
            ? (elRect.left - rootRect.left) / (scale || 1)
            : el.offsetLeft;
        const top = elRect.height || scale !== 1
            ? (elRect.top - rootRect.top) / (scale || 1)
            : el.offsetTop;
        widget.style.left = `${Math.max(0, left)}px`;
        widget.style.top = `${Math.max(0, top)}px`;
        // Compensate the stage scale: the widget lives inside the scaled
        // 1280x720 root, so on a narrow screen (scale ~0.25) a design-size
        // box would render ~10px tall with ~4px text. Size it in VISUAL px
        // (min 280x44, font 16px) converted back to design coordinates.
        const safeScale = scale || 1;
        const minW = 280 / safeScale;
        const minH = (isTextarea ? 72 : 44) / safeScale;
        widget.style.width = `${Math.min(
            Math.max(elRect.width / safeScale || el.offsetWidth, minW),
            Math.max(STAGE_WIDTH - Math.max(0, left), minW))}px`;
        widget.style.height = `${Math.max(elRect.height / safeScale || el.offsetHeight, minH)}px`;
        widget.style.fontSize = `${16 / safeScale}px`;

        root.appendChild(widget);
        el.style.visibility = 'hidden';
        widget.focus();
        widget.select?.();

        let done = false;
        const finish = commit => {
            if (done)
                return;
            done = true;
            const value = widget.value;
            widget.remove();
            el.style.visibility = '';
            this._inlineEdit = null;
            if (!commit)
                return;

            let patch = null;
            if (kind === 'text' || kind === 'question')
                patch = { text: value };
            else if (kind === 'author')
                patch = { pseudo: value };
            else if (kind === 'title')
                patch = { title: value };
            else if (kind.startsWith('variant:')) {
                const index = Number(kind.slice('variant:'.length));
                patch = {
                    choices: (overlay.choices ?? []).map((choice, j) => j === index ? value : choice),
                };
            }
            if (patch)
                this.onApplyOverlayEdit(snapshot.overlaySource, patch);
        };

        widget.addEventListener('blur', () => finish(true));
        widget.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                finish(false);
            } else if (event.key === 'Enter') {
                if (isTextarea) {
                    if (event.ctrlKey || event.metaKey) {
                        event.preventDefault();
                        finish(true);
                    }
                } else {
                    event.preventDefault();
                    finish(true);
                }
            }
        });
        widget.addEventListener('click', event => event.stopPropagation());
        widget.addEventListener('pointerdown', event => event.stopPropagation());

        this._inlineEdit = { el, widget, cancel: () => finish(false) };
    }


    _renderPalettes(snapshot, editorContext) {
        const bgBox = this.els.toolbarBg;
        const personBox = this.els.toolbarPersons;
        bgBox.innerHTML = '';
        personBox.innerHTML = '';

        for (const bg of editorContext.backgrounds ?? []) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'stage-palette-btn' + (snapshot?.background === bg.id ? ' active' : '');
            btn.title = bg.id;
            if (bg.url) {
                const img = document.createElement('img');
                img.src = bg.url;
                img.alt = '';
                btn.appendChild(img);
            }
            const label = document.createElement('span');
            label.textContent = bg.id;
            btn.appendChild(label);
            btn.addEventListener('click', () => this.onSetBackground(bg.id));
            bgBox.appendChild(btn);
        }

        for (const person of editorContext.persons ?? []) {
            const sprite = person.sprites.find(entry => entry.id === 'default')
                ?? person.sprites[0];
            if (!sprite)
                continue;
            const personSprite = `${person.id}.${sprite.id}`;

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'stage-palette-btn';
            btn.draggable = true;
            btn.title = personSprite;
            if (sprite.url) {
                const img = document.createElement('img');
                img.src = sprite.url;
                img.alt = '';
                img.draggable = false;
                btn.appendChild(img);
            }
            const label = document.createElement('span');
            label.textContent = person.name ?? person.id;
            btn.appendChild(label);
            btn.addEventListener('dragstart', event => {
                event.dataTransfer.setData('text/plain',
                    JSON.stringify({ type: 'person', personSprite }));
                event.dataTransfer.effectAllowed = 'copy';
            });
            btn.addEventListener('click', () => {
                // Already on stage at the cursor: select it instead of
                // inserting a duplicate showPersonSprite that teleports it
                // to the center. Hidden/absent persons get inserted.
                if (snapshot?.persons?.[person.id]?.visible) {
                    this.selectedPersonId = person.id;
                    this._markSelectedSprite();
                    const { editorContext, ast } = this.getData?.() ?? {};
                    if (editorContext && snapshot)
                        this._renderInspector(snapshot, editorContext, ast);
                    return;
                }
                this.onInsertPerson(personSprite, 0.5, 0.5);
            });
            personBox.appendChild(btn);
        }
    }


    _renderTimeline(ast, cursor) {
        const timeline = this.els.timeline;
        timeline.innerHTML = '';

        (ast?.groups ?? []).forEach((group, groupIndex) => {
            const wrap = document.createElement('span');
            wrap.className = 'stage-group';

            const groupBtn = document.createElement('button');
            groupBtn.type = 'button';
            groupBtn.className = 'stage-chip stage-group-chip'
                + (cursor.groupIndex === groupIndex ? ' active' : '');
            groupBtn.textContent = String(group.key);
            groupBtn.title = `Группа ${group.key}`;
            groupBtn.addEventListener('click', () =>
                this.onCursorChange(groupIndex, group.actions.length ? 0 : -1));
            wrap.appendChild(groupBtn);

            const renameBtn = document.createElement('button');
            renameBtn.type = 'button';
            renameBtn.className = 'stage-chip stage-group-mini';
            renameBtn.textContent = '✎';
            renameBtn.title = 'Переименовать группу';
            renameBtn.addEventListener('click', event => {
                event.stopPropagation();
                this.onRenameGroup(groupIndex);
            });
            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'stage-chip stage-group-mini';
            deleteBtn.textContent = '✕';
            deleteBtn.title = 'Удалить группу';
            deleteBtn.addEventListener('click', event => {
                event.stopPropagation();
                this.onDeleteGroup(groupIndex);
            });
            wrap.append(renameBtn, deleteBtn);

            group.actions.forEach((action, actionIndex) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'stage-chip'
                    + (cursor.groupIndex === groupIndex && cursor.actionIndex === actionIndex
                        ? ' active' : '');
                const title = describeAction(action.name)?.title ?? action.name;
                chip.textContent = `${actionIndex + 1}. ${title}`;

                let badgeText = null;
                if (action.name === 'goto')
                    badgeText = `→[${action.args?.[0]}]`;
                else if (action.name === 'if')
                    badgeText = `if→[${action.args?.[1]}]`;
                else if (action.name === 'gotoScene')
                    badgeText = `→"${action.args?.[0]}"`;
                else if (action.name === 'gotoNextScene')
                    badgeText = '→след. сцена';

                chip.title = badgeText
                    ? `${action.name} ${badgeText} — кликните бейдж, чтобы открыть граф`
                    : action.name;
                if (badgeText) {
                    chip.classList.add('has-edge');
                    const badge = document.createElement('span');
                    badge.className = 'edge-badge';
                    badge.textContent = badgeText;
                    badge.title = 'Открыть граф перехода';
                    badge.addEventListener('click', event => {
                        event.stopPropagation();
                        this.onOpenGraphEdge(groupIndex, actionIndex);
                    });
                    chip.appendChild(badge);
                }
                chip.addEventListener('click', () =>
                    this.onCursorChange(groupIndex, actionIndex));
                wrap.appendChild(chip);
            });

            timeline.appendChild(wrap);
        });

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'stage-chip stage-add-group';
        addBtn.textContent = '+ Группа';
        addBtn.title = 'Добавить группу в конец сцены';
        addBtn.addEventListener('click', () => this.onAddGroup());
        timeline.appendChild(addBtn);
    }


    _renderInspector(snapshot, editorContext, ast) {
        const box = this.els.inspector;
        box.innerHTML = '';

        const hint = text => {
            const el = document.createElement('div');
            el.className = 'empty-hint';
            el.textContent = text;
            box.appendChild(el);
        };

        const selectedId = this.selectedPersonId;
        const entry = selectedId ? snapshot?.persons?.[selectedId] : null;
        if (selectedId && entry) {
            const person = (editorContext.persons ?? [])
                .find(candidate => candidate.id === selectedId);
            const heading = document.createElement('h3');
            heading.className = 'stage-inspector-title';
            heading.textContent = person?.name ?? selectedId;
            box.appendChild(heading);

            const spriteRow = document.createElement('div');
            spriteRow.className = 'field-row';
            const spriteLabel = document.createElement('label');
            spriteLabel.className = 'field-label';
            spriteLabel.textContent = 'Спрайт';
            const spriteSelect = document.createElement('select');
            const currentSprite = `${selectedId}.${entry.spriteId}`;
            for (const sprite of person?.sprites ?? [])
                spriteSelect.appendChild(new Option(sprite.id, `${selectedId}.${sprite.id}`));
            if (![...spriteSelect.options].some(option => option.value === currentSprite))
                spriteSelect.appendChild(new Option(entry.spriteId, currentSprite));
            spriteSelect.value = currentSprite;
            spriteSelect.addEventListener('change', () =>
                this.onChangePersonSprite(selectedId, spriteSelect.value));
            spriteRow.append(spriteLabel, spriteSelect);
            box.appendChild(spriteRow);

            const xyRow = document.createElement('div');
            xyRow.className = 'field-row';
            const makeCoord = (label, value) => {
                const coordLabel = document.createElement('label');
                coordLabel.className = 'field-label';
                coordLabel.textContent = label;
                const input = document.createElement('input');
                input.type = 'number';
                input.step = '0.01';
                input.min = '0';
                input.max = '1';
                input.value = String(value ?? '');
                input.addEventListener('change', () => {
                    const x = Number(xInput.value);
                    const y = Number(yInput.value);
                    if (Number.isNaN(x) || Number.isNaN(y))
                        return;
                    this.onDragEnd(selectedId, entry.spriteId, x, y);
                });
                coordLabel.appendChild(input);
                return coordLabel;
            };
            const xInputLabel = makeCoord('X', entry.x);
            const yInputLabel = makeCoord('Y', entry.y);
            const xInput = xInputLabel.querySelector('input');
            const yInput = yInputLabel.querySelector('input');
            xyRow.append(xInputLabel, yInputLabel);
            box.appendChild(xyRow);

            const presetsRow = document.createElement('div');
            presetsRow.className = 'adapter-presets';
            for (const [label, preset] of [['Слева', 0.2], ['Центр', 0.5], ['Справа', 0.8]]) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'mini-btn stage-preset-btn';
                btn.textContent = label;
                btn.addEventListener('click', () =>
                    this.onDragEnd(selectedId, entry.spriteId, preset, entry.y));
                presetsRow.appendChild(btn);
            }
            box.appendChild(presetsRow);

            const hideBtn = document.createElement('button');
            hideBtn.type = 'button';
            hideBtn.className = 'mini-btn stage-hide-btn';
            hideBtn.textContent = 'Скрыть персонажа';
            hideBtn.addEventListener('click', () => this.onHidePerson(selectedId));
            box.appendChild(hideBtn);
        }

        // Overlay text fields: fallback for narrow screens where the
        // inline-on-stage targets are tiny (and a plain way to edit text).
        const overlay = snapshot?.overlay;
        if (snapshot?.overlaySource && overlay) {
            const source = snapshot.overlaySource;
            const actionName = ast?.groups?.[source.groupIndex]?.actions?.[source.actionIndex]?.name ?? '';
            const heading = document.createElement('div');
            heading.className = 'field-label';
            heading.textContent = `Текст (${actionName}):`;
            box.appendChild(heading);

            const addField = (label, value, commit, textarea = false) => {
                const row = document.createElement('div');
                row.className = 'field-row';
                const nameEl = document.createElement('label');
                nameEl.className = 'field-label';
                nameEl.textContent = label;
                const input = document.createElement(textarea ? 'textarea' : 'input');
                if (!textarea)
                    input.type = 'text';
                else
                    input.rows = 3;
                input.value = value ?? '';
                input.addEventListener('change', () => commit(input.value));
                row.append(nameEl, input);
                box.appendChild(row);
            };

            if (overlay.kind === 'dialog') {
                if (overlay.personSprite)
                    addField('Автор', overlay.author, value => this.onApplyOverlayEdit(source, { pseudo: value }));
                addField('Реплика', overlay.text, value => this.onApplyOverlayEdit(source, { text: value }), true);
            } else if (overlay.kind === 'choice') {
                addField('Вопрос', overlay.text, value => this.onApplyOverlayEdit(source, { text: value }), true);
                (overlay.choices ?? []).forEach((choice, index) => {
                    addField(`Вариант ${index + 1}`, choice, value => this.onApplyOverlayEdit(source, {
                        choices: (overlay.choices ?? []).map((c, j) => j === index ? value : c),
                    }));
                });
            } else if (overlay.kind === 'title') {
                addField('Заголовок', overlay.title, value => this.onApplyOverlayEdit(source, { title: value }));
            }
        }

        // Action form for the cursor action (all action types, incl.
        // non-visual setVar/if/goto): spec-driven fields, same converters
        // the inspector text fields above use via onApplyOverlayEdit.
        const dataNow = this.getData?.() ?? {};
        const cursorAction = dataNow.cursor && dataNow.cursor.actionIndex >= 0
            ? dataNow.ast?.groups?.[dataNow.cursor.groupIndex]?.actions?.[dataNow.cursor.actionIndex]
            : null;
        if (cursorAction) {
            const spec = describeAction(cursorAction.name);
            const formHeading = document.createElement('div');
            formHeading.className = 'field-label';
            formHeading.textContent = `Действие: ${spec?.title ?? cursorAction.name}`;
            const formBox = document.createElement('div');
            formBox.className = 'stage-action-form';
            box.append(formHeading, formBox);
            renderActionForm(formBox, {
                action: cursorAction,
                descriptor: dataNow.descriptor,
                ast: dataNow.ast,
                onChange: args => this.onApplyActionArgs(
                    dataNow.cursor.groupIndex, dataNow.cursor.actionIndex, args),
            });
        } else if (!entry) {
            hint('Кликните персонажа на сцене или выберите действие на таймлайне');
        }
    }
}
