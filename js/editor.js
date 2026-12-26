import { Utils } from '#/utils.js';
import { ActParser } from '#/lib/act/act-parser.js';
import { ActSerializer } from '#/lib/act/act-serializer.js';
import { describeAction } from '#/action-specs.js';
import { argsToFormValues, formValuesToArgs } from '#/editor-fields.js';
import {
    createGroup,
    createAction,
    insertGroup,
    removeGroup,
    renameGroupKey,
    insertAction,
    removeAction,
    findGroupKeyError,
} from '#/lib/act/ast-editor.js';
import { LiveStageView } from '#/editor-stage.js';
import { resolveDragDestination, applyDragDestination, setActionPersonSprite, actionPersonId } from '#/lib/scene/drag-binding.js';
import { buildStageSnapshot } from '#/lib/scene/stage-state.js';
import { buildEditorContext } from '#/editor-context.js';
import { buildFlowGraph, resolveEdgeAction } from '#/lib/flow/flow-graph.js';
import { FlowGraphView } from '#/editor-graph.js';

export class ScenesEditor {
    constructor() {
        this.argFormatter = new ActSerializer();

        this.games = [];
        this.game = null;
        this.descriptor = null;
        this.sceneKey = null;
        this.sceneFileName = '';
        this.ast = null;
        this.selectedGroupIdx = -1;
        this.editorContext = null;

        this.$gameSelect = document.getElementById('gameSelect');
        this.$sceneSelect = document.getElementById('sceneSelect');
        this.$exportBtn = document.getElementById('exportBtn');
        this.$saveBtn = document.getElementById('saveBtn');
        this.$statusBar = document.getElementById('statusBar');
        this.$stageWrap = document.getElementById('stageWrap');
        this.$stageBox = document.getElementById('stageBox');
        this.$stageToolbarBg = document.getElementById('stageBgPalette');
        this.$stageToolbarPersons = document.getElementById('stagePersonPalette');
        this.$stageInspector = document.getElementById('stageInspector');
        this.$stageTimeline = document.getElementById('stageTimeline');
        this.$stageGraphToggleBtn = document.getElementById('stageGraphToggleBtn');
        this.$stageGraphPanel = document.getElementById('stageGraphPanel');
        this.$stageGraphCloseBtn = document.getElementById('stageGraphCloseBtn');
        this.$stageGraphFitBtn = document.getElementById('stageGraphFitBtn');
        this.$panelFlowCanvas = document.getElementById('panelFlowCanvas');
        this.$panelFlowInfo = document.getElementById('panelFlowInfo');
        this.stageCursor = { groupIndex: 0, actionIndex: -1 };
        this._undoStack = [];
        this._redoStack = [];

        this.stageView = new LiveStageView({
            els: {
                toolbarBg: this.$stageToolbarBg,
                toolbarPersons: this.$stageToolbarPersons,
                stageBox: this.$stageBox,
                inspector: this.$stageInspector,
                timeline: this.$stageTimeline,
                actionAddBtn: document.getElementById('stageAddActionBtn'),
                actionPicker: document.getElementById('stageActionPicker'),
            },
            getData: () => ({
                ast: this.ast,
                descriptor: this.descriptor,
                editorContext: this.ensureEditorContext(),
                contextKey: `${this.game?.resource ?? ''}|${this.sceneFileName}`,
                cursor: this.stageCursor,
            }),
            onCursorChange: (g, a) => this.onStageCursorChange(g, a),
            onDragEnd: (...args) => this.onStageDragEnd(...args),
            onInsertPerson: (...args) => this.onStageInsertPerson(...args),
            onSetBackground: bg => this.onStageSetBackground(bg),
            onHidePerson: personId => this.onStageHidePerson(personId),
            onApplyOverlayEdit: (source, patch) => this.onStageApplyOverlayEdit(source, patch),
            onChangePersonSprite: (personId, sprite) => this.onStageChangePersonSprite(personId, sprite),
            onOpenGraphEdge: (g, a) => this.openStageGraphEdge(g, a),
            onApplyActionArgs: (g, a, args) => this.onApplyActionArgs(g, a, args),
            onInsertAction: name => this.onStageInsertAction(name),
            onAddGroup: () => this.addGroup(),
            onRenameGroup: i => this.renameGroup(i),
            onDeleteGroup: i => this.deleteGroup(i),
            onStatus: message => this.setStatus(message),
        });

        this.$stageGraphBackdrop = document.getElementById('stageGraphBackdrop');

        // Graph panel inside the stage: node selection drives the
        // stage cursor and opening a group stays in stage mode.
        this.panelFlowView = new FlowGraphView({
            canvas: this.$panelFlowCanvas,
            info: this.$panelFlowInfo,
            getData: () => this.currentFlowData(),
            onSelectGroup: key => this.selectGroupFromGraph(key),
            onOpenGroup: key => {
                const index = this.ast?.groups.findIndex(group => String(group.key) === key);
                if (index === undefined || index === -1) return;
                this.stageCursor = {
                    groupIndex: index,
                    actionIndex: this.ast.groups[index].actions.length ? 0 : -1,
                };
                this.selectedGroupIdx = index;
                this._stageRerender();
                this.stageView.render();
                this.panelFlowView.setActiveGroup(key);
            },
            onCreateGoto: (src, dst) => this.createGotoFromGraph(src, dst),
            onCreateIf: (src, dst, condition) => this.createIfFromGraph(src, dst, condition),
            onDeleteEdgeAction: edge => this.deleteEdgeAction(edge),
            onEditEdgeCondition: (edge, condition) => this.editEdgeCondition(edge, condition),
            onRetargetEdge: (edge, newTarget) => this.retargetEdge(edge, newTarget),
            onSelectAction: (key, actionIndex) => {
                const index = this.ast?.groups.findIndex(group => String(group.key) === key);
                if (index === undefined || index === -1) return;
                this.stageCursor = { groupIndex: index, actionIndex };
                this.selectedGroupIdx = index;
                this.stageView.render();
                this.panelFlowView.setActiveGroup(key);
            },
            onStatusMessage: message => this.setStatus(message),
        });
    }

    async init() {
        this.$gameSelect.addEventListener('change', () => this.loadGame(this.$gameSelect.value).catch(e => this.setStatus(e.message, 'error')));
        this.$sceneSelect.addEventListener('change', () => this.loadScene(this.$sceneSelect.value).catch(e => this.setStatus(e.message, 'error')));
        this.$exportBtn.addEventListener('click', () => this.exportScene());
        this.$saveBtn.addEventListener('click', () => this.saveScene().catch(e => this.setStatus(e.message, 'error')));

        // Panel graph starts lazily on first open: Drawflow measures its
        // canvas at start(), and starting it while hidden produced wires
        // piled at the top-left corner on first display.

        this.$stageGraphToggleBtn.addEventListener('click', () => this.toggleStageGraph());
        this.$stageGraphCloseBtn.addEventListener('click', () => this.toggleStageGraph(false));
        this.$stageGraphFitBtn.addEventListener('click', () =>
            this.panelFlowView.fitToKey(this.currentFlowData()?.selectedGroupKey));
        this.$stageGraphBackdrop.addEventListener('click', () => this.toggleStageGraph(false));

        document.addEventListener('keydown', event => {
            const isUndo = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey;
            const isRedo = (event.ctrlKey || event.metaKey)
                && ((event.key.toLowerCase() === 'z' && event.shiftKey) || event.key.toLowerCase() === 'y');
            if (!isUndo && !isRedo) return;
            const target = event.target;
            if (target?.closest?.('input,textarea,select,[contenteditable]') || target?.isContentEditable) return;
            if (isRedo ? this.redo() : this.undo())
                event.preventDefault();
        });

        await this.loadGames();
    }

    setStatus(message, type = '') {
        this.$statusBar.textContent = message;
        this.$statusBar.className = 'status-bar' + (message ? ' ' + type : '');
        if (type === 'success')
            setTimeout(() => {
                if (this.$statusBar.classList.contains('success'))
                    this.setStatus('');
            }, 4000);
    }

    async loadGames() {
        const data = await Utils.fetchJSON('/api/games');
        this.games = data.games;

        this.$gameSelect.innerHTML = '';
        this.$gameSelect.appendChild(new Option('Выберите игру...', ''));
        for (const game of this.games)
            this.$gameSelect.appendChild(new Option(game.title || game.resource, game.resource));
    }

    async loadGame(gameResource) {
        this.game = this.games.find(game => game.resource === gameResource) ?? null;
        this.editorContext = null;
        this.resetScene();

        if (!this.game) return;

        this.descriptor = await Utils.fetchTOML(this.game.descriptor);

        const sceneKeys = Object.keys(this.descriptor.scenes ?? {}).sort();
        this.$sceneSelect.innerHTML = '';
        this.$sceneSelect.appendChild(new Option('Выберите сцену...', ''));
        for (const key of sceneKeys)
            this.$sceneSelect.appendChild(new Option(`Сцена "${key}"`, key));

        this.$sceneSelect.disabled = sceneKeys.length === 0;
    }

    ensureEditorContext() {
        if (!this.editorContext)
            this.editorContext = buildEditorContext(this.descriptor, this.game?.resource);
        return this.editorContext;
    }

    resetScene() {
        this.ast = null;
        this.sceneKey = null;
        this.selectedGroupIdx = -1;
        this.stageCursor = { groupIndex: 0, actionIndex: -1 };
        this._undoStack = [];
        this._redoStack = [];
        this.stageView.selectedPersonId = null;
        this.$stageGraphPanel.classList.add('hidden');
        this.$stageGraphBackdrop.classList.add('hidden');
        this.$stageWrap.classList.remove('graph-open');
        this.$stageGraphToggleBtn.classList.remove('active');
        this.panelFlowView.hide();
        this.$sceneSelect.innerHTML = '<option value="">Сначала выберите игру</option>';
        this.$sceneSelect.disabled = true;
        this.$exportBtn.disabled = true;
        this.$saveBtn.disabled = true;
        this.stageView.render();
    }

    async loadScene(sceneKey) {
        if (!this.descriptor?.scenes?.[sceneKey]) {
            this.resetScene();
            return;
        }

        const langPath = this.descriptor.scenes[sceneKey].RU;
        this.sceneKey = sceneKey;
        this.sceneFileName = langPath.split('/').pop();

        const response = await Utils.fetch(`${this.game.resource}/${langPath}`);
        const content = await response.text();
        this.ast = new ActParser({ content }).parse();

        this.selectedGroupIdx = this.ast.groups.length ? 0 : -1;
        this.stageCursor = {
            groupIndex: 0,
            actionIndex: this.ast.groups[0]?.actions.length ? 0 : -1,
        };
        this._undoStack = [];
        this._redoStack = [];
        this.stageView.selectedPersonId = null;
        this.$sceneSelect.value = sceneKey;
        this.$exportBtn.disabled = false;
        this.$saveBtn.disabled = false;
        this.setStatus(`Сцена "${sceneKey}" загружена`, 'success');
        this.stageView.show();
    }

    requireAst() {
        if (!this.ast)
            throw new Error('Сцена не загружена');
        return this.ast;
    }

    addGroup() {
        const ast = this.requireAst();
        const key = prompt('Ключ новой группы:');
        if (key === null) return;

        const error = findGroupKeyError(ast, key.trim());
        if (error)
            return this.setStatus(error, 'error');

        this.pushHistory();
        insertGroup(ast, ast.groups.length, createGroup(key.trim()));
        this.stageCursor = { groupIndex: ast.groups.length - 1, actionIndex: -1 };
        this.selectedGroupIdx = this.stageCursor.groupIndex;
        this._stageRerender();
        this.setStatus(`Группа [${key.trim()}] добавлена`);
    }

    renameGroup(index) {
        const ast = this.requireAst();
        const current = ast.groups[index].key;
        const key = prompt('Новый ключ группы:', current);
        if (key === null) return;

        const error = findGroupKeyError(ast, key.trim(), index);
        if (error)
            return this.setStatus(error, 'error');

        this.pushHistory();
        renameGroupKey(ast.groups[index], key.trim());
        this._stageRerender();
        this.setStatus(`Группа переименована в [${key.trim()}]`);
    }

    deleteGroup(index) {
        const ast = this.requireAst();
        if (!confirm(`Удалить группу "${ast.groups[index].key}" со всеми экшнами?`))
            return;

        this.pushHistory();
        removeGroup(ast, index);
        if (this.stageCursor.groupIndex >= ast.groups.length)
            this.stageCursor = {
                groupIndex: Math.max(0, ast.groups.length - 1),
                actionIndex: -1,
            };
        this.selectedGroupIdx = this.stageCursor.groupIndex;
        this._stageRerender();
        this.setStatus('Группа удалена');
    }


    pushHistory() {
        if (!this.ast) return;
        this._undoStack.push(JSON.stringify(this.ast.groups));
        if (this._undoStack.length > 50)
            this._undoStack.shift();
        this._redoStack = [];
    }

    _clampStageCursor() {
        const groups = this.ast?.groups ?? [];
        if (this.stageCursor.groupIndex >= groups.length)
            this.stageCursor.groupIndex = groups.length - 1;
        if (this.stageCursor.groupIndex < 0) {
            this.stageCursor.groupIndex = 0;
            this.stageCursor.actionIndex = -1;
            return;
        }
        const group = groups[this.stageCursor.groupIndex];
        if (!group || this.stageCursor.actionIndex >= group.actions.length)
            this.stageCursor.actionIndex = group ? group.actions.length - 1 : -1;
    }

    undo() {
        if (!this.ast || !this._undoStack.length) return false;
        this._redoStack.push(JSON.stringify(this.ast.groups));
        this.ast.groups = JSON.parse(this._undoStack.pop());
        if (this.selectedGroupIdx >= this.ast.groups.length)
            this.selectedGroupIdx = this.ast.groups.length - 1;
        this._clampStageCursor();
        this._stageRerender();
        this.stageView.render();
        this.setStatus('Отменено');
        return true;
    }

    redo() {
        if (!this.ast || !this._redoStack.length) return false;
        this._undoStack.push(JSON.stringify(this.ast.groups));
        this.ast.groups = JSON.parse(this._redoStack.pop());
        if (this.selectedGroupIdx >= this.ast.groups.length)
            this.selectedGroupIdx = this.ast.groups.length - 1;
        this._clampStageCursor();
        this._stageRerender();
        this.stageView.render();
        this.setStatus('Повторено');
        return true;
    }

    _stageRerender() {
        this.refreshVarsDatalist();
        this.stageView.render();
        this.panelFlowView.syncIfVisible();
    }

    onStageCursorChange(groupIndex, actionIndex) {
        this.stageCursor = { groupIndex, actionIndex };
        this.selectedGroupIdx = groupIndex;
        this._stageRerender();
        const key = this.ast?.groups[groupIndex]?.key;
        if (key !== undefined) {
            this.panelFlowView.setActiveGroup(key);
        }
    }

    toggleStageGraph(open = this.$stageGraphPanel.classList.contains('hidden')) {
        this.$stageGraphPanel.classList.toggle('hidden', !open);
        this.$stageGraphBackdrop.classList.toggle('hidden', !open);
        this.$stageWrap.classList.toggle('graph-open', open);
        this.$stageGraphToggleBtn.classList.toggle('active', open);
        if (open) {
            if (!this.panelFlowView.editor)
                this.panelFlowView.start();
            this.panelFlowView.show(`${this.game.resource}|${this.sceneFileName}`);
            requestAnimationFrame(() =>
                this.panelFlowView.fitToKey(this.currentFlowData()?.selectedGroupKey));
            // Mobile: the panel is a bottom sheet — bring the (sticky)
            // stage to the top so both stay visible at once.
            if (window.matchMedia('(max-width: 900px)').matches)
                this.$stageBox.scrollIntoView({ block: 'start' });
        } else {
            this.panelFlowView.hide();
        }
    }

    openStageGraphEdge(groupIndex, actionIndex) {
        if (this.$stageGraphPanel.classList.contains('hidden'))
            this.toggleStageGraph(true);
        requestAnimationFrame(() => {
            this.panelFlowView.fitToKey(this.ast?.groups[groupIndex]?.key);
            if (!this.panelFlowView.selectEdgeBySourceAction(groupIndex, actionIndex))
                this.setStatus('Переход для этого действия не найден в графе', 'error');
        });
    }

    onStageDragEnd(personId, spriteId, x, y) {
        if (!this.ast) return;
        this.pushHistory();
        const dest = resolveDragDestination(this.ast.groups, this.stageCursor, personId, spriteId, x, y);
        if (!applyDragDestination(this.ast.groups, dest)) {
            this._undoStack.pop();
            this.setStatus('Не удалось применить позицию', 'error');
            return;
        }
        if (dest.type === 'insert-move' && this.stageCursor.actionIndex >= 0)
            this.stageCursor.actionIndex++;
        this._stageRerender();
        this.setStatus(`Позиция ${personId}: X ${dest.args[dest.args.length - 2]}, Y ${dest.args[dest.args.length - 1]}`);
    }

    onStageInsertPerson(personSprite, x, y) {
        if (!this.ast) return;
        const group = this.ast.groups[this.stageCursor.groupIndex];
        if (!group)
            return this.setStatus('Сначала выберите группу', 'error');
        this.pushHistory();
        const pos = this.stageCursor.actionIndex >= 0
            ? Math.min(this.stageCursor.actionIndex, group.actions.length)
            : group.actions.length;
        insertAction(group, pos, createAction('showPersonSprite',
            [personSprite, false, Number(x), Number(y)]));
        this.stageCursor = { groupIndex: this.stageCursor.groupIndex, actionIndex: pos };
        this._stageRerender();
        this.setStatus(`Персонаж ${personSprite} добавлен на сцену`);
    }

    onStageSetBackground(bgKey) {
        if (!this.ast) return;
        this.pushHistory();
        const snap = buildStageSnapshot(this.ast.groups, this.stageCursor, {});
        const src = snap.backgroundSource;
        if (src) {
            this.ast.groups[src.groupIndex].actions[src.actionIndex].args[0] = bgKey;
        } else {
            const group = this.ast.groups[this.stageCursor.groupIndex];
            if (!group) {
                this._undoStack.pop();
                this.setStatus('Сначала выберите группу', 'error');
                return;
            }
            insertAction(group, 0, createAction('setBackground', [bgKey]));
        }
        this._stageRerender();
        this.setStatus(`Фон: ${bgKey}`);
    }

    onStageHidePerson(personId) {
        if (!this.ast) return;
        const group = this.ast.groups[this.stageCursor.groupIndex];
        if (!group)
            return this.setStatus('Сначала выберите группу', 'error');
        this.pushHistory();
        // Insert BEFORE the cursor action and move the cursor onto the
        // hidePerson, so the snapshot at the cursor actually hides the
        // person (inserting after would keep them visible here).
        const pos = this.stageCursor.actionIndex >= 0
            ? Math.min(this.stageCursor.actionIndex, group.actions.length)
            : 0;
        insertAction(group, pos, createAction('hidePerson', [personId]));
        this.stageCursor = { groupIndex: this.stageCursor.groupIndex, actionIndex: pos };
        this._stageRerender();
        this.setStatus(`Персонаж ${personId} скрыт`);
    }

    onStageChangePersonSprite(personId, newPersonSprite) {
        if (!this.ast) return;
        this.pushHistory();
        const g = this.stageCursor.groupIndex;
        const a = this.stageCursor.actionIndex;
        const cur = this.ast.groups[g]?.actions[a];
        const rewritten = cur && actionPersonId(cur) === personId
            ? setActionPersonSprite(cur, newPersonSprite)
            : null;
        if (rewritten) {
            cur.args = rewritten;
        } else {
            const snap = buildStageSnapshot(this.ast.groups, this.stageCursor, {});
            const entry = snap.persons[personId];
            const group = this.ast.groups[g];
            if (!group) {
                this._undoStack.pop();
                return;
            }
            const pos = a >= 0 ? Math.min(a, group.actions.length) : group.actions.length;
            insertAction(group, pos, createAction('showPersonSprite',
                [newPersonSprite, false, entry?.x ?? 0.5, entry?.y ?? 0.5]));
            if (a >= 0)
                this.stageCursor.actionIndex = a + 1;
        }
        this._stageRerender();
        this.setStatus(`Спрайт персонажа ${personId}: ${newPersonSprite}`);
    }

    onApplyActionArgs(groupIndex, actionIndex, args) {
        const action = this.ast?.groups[groupIndex]?.actions[actionIndex];
        if (!action)
            return;
        this.pushHistory();
        action.args = args;
        this._stageRerender();
    }

    onStageInsertAction(name) {
        if (!this.ast) return;
        const group = this.ast.groups[this.stageCursor.groupIndex];
        if (!group)
            return this.setStatus('Сначала выберите группу на таймлайне', 'error');
        this.pushHistory();
        const pos = this.stageCursor.actionIndex >= 0
            ? Math.min(this.stageCursor.actionIndex, group.actions.length)
            : group.actions.length;
        insertAction(group, pos, createAction(name));
        this.stageCursor = { groupIndex: this.stageCursor.groupIndex, actionIndex: pos };
        this._stageRerender();
        this.setStatus(`Добавлено действие: ${describeAction(name)?.title ?? name}`);
    }

    onStageApplyOverlayEdit(source, patch) {
        if (!this.ast || !source) return;
        const action = this.ast.groups[source.groupIndex]?.actions[source.actionIndex];
        if (!action) return;
        const spec = describeAction(action.name);
        if (!spec)
            return this.setStatus(`Неизвестный экшн "${action.name}"`, 'error');
        const conv = argsToFormValues(spec, action.args);
        if (!conv.ok)
            return this.setStatus(`Нельзя редактировать: ${conv.error ?? 'неподдерживаемый экшн'}`, 'error');
        this.pushHistory();
        try {
            const values = { ...conv.values };
            let restValues = [];
            if (spec.rest) {
                const restKey = spec.rest.key;
                restValues = patch[restKey] !== undefined ? [...patch[restKey]] : (values[restKey] ?? []);
                delete values[restKey];
            }
            for (const [key, value] of Object.entries(patch))
                if (!(spec.rest && key === spec.rest.key))
                    values[key] = value;
            action.args = formValuesToArgs(spec, values, restValues);
        } catch (error) {
            this._undoStack.pop();
            this.setStatus(`Не удалось применить правку: ${error.message}`, 'error');
            return;
        }
        this._stageRerender();
        this.setStatus('Изменения применены');
    }

    currentFlowData() {
        if (!this.ast || !this.descriptor) return null;
        return {
            groups: this.ast.groups,
            sceneKeys: Object.keys(this.descriptor.scenes ?? {}),
            statNames: Object.fromEntries(
                Object.entries(this.descriptor.stats ?? {})
                    .map(([key, stat]) => [key, stat.name ?? key])),
            variableNames: [...new Set(
                this.ast.groups.flatMap(group => group.actions.flatMap(action => {
                    if (['setVar', 'addVar'].includes(action.name) && typeof action.args[0] === 'string')
                        return [action.args[0]];
                    if (action.name === 'showChoice' || action.name === 'showChoicePerson')
                        return typeof action.args[0] === 'string' ? [action.args[0]] : [];
                    return [];
                })))],
            selectedGroupKey: this.ast.groups[this.stageCursor.groupIndex]?.key ?? null,
            graph: buildFlowGraph({
                groups: this.ast.groups,
                sceneKeys: Object.keys(this.descriptor.scenes ?? {}),
            }),
        };
    }

    groupByKey(key) {
        return this.ast?.groups.find(group => String(group.key) === String(key)) ?? null;
    }

    selectGroupFromGraph(key) {
        const index = this.ast?.groups.findIndex(group => String(group.key) === key);
        if (index === undefined || index === -1) return;

        // Graph node selection drives the stage: cursor follows the group
        // so the scene snapshot updates without leaving stage mode.
        this.selectedGroupIdx = index;
        this.stageCursor = {
            groupIndex: index,
            actionIndex: this.ast.groups[index].actions.length ? 0 : -1,
        };
        this.stageView.render();
        this.panelFlowView.setActiveGroup(key);
    }

    createGotoFromGraph(sourceKey, targetKey) {
        const group = this.groupByKey(sourceKey);
        if (!group) return;

        insertAction(group, group.actions.length, createAction('goto', [targetKey]));
        this._stageRerender();
        this.setStatus(`[${sourceKey}] → goto(${targetKey}) добавлен`);
    }

    createIfFromGraph(sourceKey, targetKey, condition) {
        const group = this.groupByKey(sourceKey);
        if (!group) return;

        insertAction(group, group.actions.length, createAction('if', [condition, targetKey]));
        this._stageRerender();
        this.setStatus(`[${sourceKey}] → if(${condition}): ${targetKey} добавлен`);
    }

    deleteEdgeAction(edge) {
        const group = this.ast?.groups[edge.from];
        if (!group) return;

        const index = resolveEdgeAction(group, edge);
        if (index === -1)
            return this.setStatus('Действие перехода не найдено в группе', 'error');

        this.pushHistory();
        removeAction(group, index);
        this._stageRerender();
        this.setStatus(`Переход из [${group.key}] удалён`);
    }

    editEdgeCondition(edge, condition) {
        const group = this.ast?.groups[edge.from];
        if (!group) return;

        const index = resolveEdgeAction(group, edge);
        if (index === -1 || group.actions[index].name !== 'if')
            return this.setStatus('Действие перехода не найдено в группе', 'error');

        this.pushHistory();
        group.actions[index].args[0] = condition;
        this._stageRerender();
        this.setStatus(`Условие перехода из [${group.key}]: ${condition}`);
    }

    retargetEdge(edge, newTarget) {
        const group = this.ast?.groups[edge.from];
        if (!group) return;

        const index = resolveEdgeAction(group, edge);
        if (index === -1)
            return this.setStatus('Действие перехода не найдено в группе', 'error');

        this.pushHistory();
        const args = group.actions[index].args;
        args[args.length - 1] = newTarget;
        this._stageRerender();
        this.setStatus(`Переход из [${group.key}] теперь в [${newTarget}]`);
    }

    buildSceneText() {
        const ast = this.requireAst();
        const text = new ActSerializer().serialize(ast);

        // Safety net: serialized text must reparse into the same AST
        const reparsed = new ActParser({ content: text }).parse().groups;
        if (JSON.stringify(reparsed) !== JSON.stringify(ast.groups))
            throw new Error('round-trip проверка не совпала');

        return text;
    }

    exportScene() {
        let text;
        try {
            text = this.buildSceneText();
        } catch (error) {
            return this.setStatus(`Экспорт невозможен: ${error.message}`, 'error');
        }

        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = this.sceneFileName || 'scene.act';
        link.click();
        URL.revokeObjectURL(link.href);
        this.setStatus(`Файл ${link.download} сохранён`, 'success');
    }

    async saveScene() {
        let text;
        try {
            text = this.buildSceneText();
        } catch (error) {
            return this.setStatus(`Сохранение невозможно: ${error.message}`, 'error');
        }

        this.$saveBtn.disabled = true;
        try {
            await Utils.fetchJSON(`/api/games/${this.game.resource.split('/').pop()}/scenes/${encodeURIComponent(this.sceneFileName)}`, {
                method: 'POST',
                body: { content: text },
            });
            this.setStatus(`Сцена "${this.sceneKey}" сохранена на сервер`, 'success');
        } catch (error) {
            this.setStatus(`Не удалось сохранить: ${error.message}`, 'error');
        } finally {
            this.$saveBtn.disabled = false;
        }
    }

    refreshVarsDatalist() {
        const names = new Set();
        for (const group of this.ast?.groups ?? [])
            for (const action of group.actions)
                if (['setVar', 'addVar'].includes(action.name) && typeof action.args[0] === 'string')
                    names.add(action.args[0]);

        const datalist = document.getElementById('varsList');
        if (!datalist) return;
        datalist.innerHTML = '';
        for (const name of names)
            datalist.appendChild(new Option(name));
    }

}

const editor = new ScenesEditor();


const varsDatalist = document.createElement('datalist');
varsDatalist.id = 'varsList';
document.body.appendChild(varsDatalist);

editor.init().catch(error => editor.setStatus(error.message, 'error'));
