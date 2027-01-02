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
import { resolveDragDestination, applyDragDestination, setActionPersonSprite, actionPersonId, isPlacementAction } from '#/lib/scene/drag-binding.js';
import { buildStageSnapshot } from '#/lib/scene/stage-state.js';
import { createSceneSaveQueue } from '#/detail/scene-save-queue.js';
import { orderedSceneKeys } from '#/lib/scene/scene-order.js';
import { buildEditorContext } from '#/editor-context.js';
import { buildFlowGraph, resolveEdgeAction } from '#/lib/flow/flow-graph.js';
import { FlowGraphView } from '#/editor-graph.js';
import { validateScriptModule } from '#/scripts/script-module.js';
import { EditorAssistant } from '#/editor-assistant.js';
import { GameBrowser } from '#/editor-files.js';
import {
    tierPlayUrl, versionActionsHtml, bindVersionActions, runVersionAction, confirmDialog,
} from '#/game-versions.js';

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

        this.authUser = null;
        this.authRole = null;
        this.$editorContainer = document.getElementById('editorContainer');
        this.$gameSelect = document.getElementById('gameSelect');
        this.$sceneSelect = document.getElementById('sceneSelect');
        this.$exportBtn = document.getElementById('exportBtn');
        this.$downloadMenu = document.getElementById('downloadMenu');
        this.$createGameBtn = document.getElementById('createGameBtn');
        this.$importGameBtn = document.getElementById('importGameBtn');
        this.$createSceneBtn = document.getElementById('createSceneBtn');
        this.$renameSceneBtn = document.getElementById('renameSceneBtn');
        this.$deleteSceneBtn = document.getElementById('deleteSceneBtn');
        this.$filesBtn = document.getElementById('filesBtn');
        this.$editInfoBtn = document.getElementById('editInfoBtn');
        this.$duplicateGameBtn = document.getElementById('duplicateGameBtn');
        this.$archiveGameBtn = document.getElementById('archiveGameBtn');
        this.$deleteGameBtn = document.getElementById('deleteGameBtn');
        this.$assistantToggleBtn = document.getElementById('assistantToggleBtn');
        this.$uploadBgBtn = document.getElementById('uploadBgBtn');
        this.$uploadSpriteBtn = document.getElementById('uploadSpriteBtn');
        this.$statusBar = document.getElementById('statusBar');
        this.$editorNoDevBanner = document.getElementById('editorNoDevBanner');
        this.$startDevBtn = document.getElementById('startDevBtn');
        this.$versionActionsBar = document.getElementById('versionActionsBar');
        this.$versionTierLabel = document.getElementById('versionTierLabel');
        this.$versionButtons = document.getElementById('versionButtons');
        this.$versionPlayDevLink = document.getElementById('versionPlayDevLink');
        this.$versionPlaySketchLink = document.getElementById('versionPlaySketchLink');
        this.$stageWrap = document.getElementById('stageWrap');
        this.$stageBox = document.getElementById('stageBox');
        this.$stageToolbarBg = document.getElementById('stageBgPalette');
        this.$stageToolbarPersons = document.getElementById('stagePersonPalette');
        this.$stageInspector = document.getElementById('stageInspector');
        this.$stageTimeline = document.getElementById('stageTimeline');
        this.$stageGraphToggleBtn = document.getElementById('stageGraphToggleBtn');
        this.$stageAddActionBtn = document.getElementById('stageAddActionBtn');
        this.$stageGraphPanel = document.getElementById('stageGraphPanel');
        this.$stageGraphCloseBtn = document.getElementById('stageGraphCloseBtn');
        this.$panelFlowCanvas = document.getElementById('panelFlowCanvas');
        this.$panelFlowInfo = document.getElementById('panelFlowInfo');
        this.stageCursor = { groupIndex: 0, actionIndex: -1 };
        this._undoStack = [];
        this._redoStack = [];
        this._sceneSaveQueue = createSceneSaveQueue({
            save: (fileName, text) => this.postSceneText(fileName, text),
            beacon: (fileName, text) => this.beaconSceneText(fileName, text),
            onSaved: (fileName, text) => {
                if (this.sceneFileName === fileName) {
                    this._savedSceneText = text;
                    this.setStatus('Сохранено', 'success');
                }
            },
            onError: (error, fileName) => {
                if (this.sceneFileName === fileName)
                    this.setStatus(`Не удалось сохранить сцену "${this.sceneKey}": ${error.message}`, 'error');
            },
        });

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
                contextKey: `${this.workResource()}|${this.sceneFileName}`,
                cursor: this.stageCursor,
            }),
            onCursorChange: (g, a) => this.onStageCursorChange(g, a),
            onDragEnd: (...args) => this.onStageDragEnd(...args),
            onInsertPerson: (...args) => this.onStageInsertPerson(...args),
            onSetBackground: bg => this.onStageSetBackground(bg),
            onHidePerson: personId => this.onStageHidePerson(personId),
            onRemovePerson: personId => this.removePersonFromScene(personId),
            onDeleteAction: (g, a) => this.deleteActionAt(g, a),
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
                const index = this.ast?.groups.findIndex(group => String(group.key) === String(key));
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
                const index = this.ast?.groups.findIndex(group => String(group.key) === String(key));
                if (index === undefined || index === -1) return;
                this.stageCursor = { groupIndex: index, actionIndex };
                this.selectedGroupIdx = index;
                this.stageView.render();
                this.panelFlowView.setActiveGroup(key);
            },
            onDeleteAction: (g, a) => this.deleteActionAt(g, a),
            onInsertAction: (g, name) => this.insertActionInGroup(g, name),
            onApplyActionArgs: (g, a, args) => this.onApplyActionArgs(g, a, args),
            onRenameGroup: i => this.renameGroup(i),
            onDeleteGroup: i => this.deleteGroup(i),
            onStatusMessage: message => this.setStatus(message),
        });

        this.assistant = new EditorAssistant({
            getGameId: () => this.currentGameId(),
            hasUnsavedChanges: () => this.hasUnsavedSceneChanges(),
            onFilesChanged: () => this.reloadAfterAssistant(),
            canRun: () => !this.game?.tiers || !!this.game.tiers.dev,
        });

        const filesHost = {
            getGameId: () => this.currentGameId(),
            getGameResource: () => this.workResource(),
            getDescriptor: () => this.descriptor,
            isAssistantActive: () => this.assistant.isRunActive(),
            setAssistantBlocked: blocked => this.assistant.setBlocked(blocked),
            confirmDiscardUnsaved: () => this.confirmDiscardUnsaved(),
            onMutated: () => this.reloadAfterAssistant(),
            openFormModal: (title, fields, submitLabel) => this.openFormModal(title, fields, submitLabel),
            onCreateScene: () => this.createSceneFlow(),
            onRenameScene: key => this.renameSceneByKey(key),
            onDeleteScene: key => this.deleteSceneByKey(key),
            onUploadAsset: kind => this.openAssetUpload(kind),
        };
        this.gameBrowser = new GameBrowser(filesHost);
    }

    confirmDiscardUnsaved() {
        return !this.hasUnsavedSceneChanges()
            || confirm('В редакторе есть несохранённые правки открытой сцены. После операции сцена будет перезагружена с сервера и правки потеряются. Продолжить?');
    }

    // The editor is a signed-in tool: anonymous visitors never see the
    // editor UI or the game picker — only the gate with a login form.
    async loadAuthGate() {
        try {
            const data = await Utils.fetchJSON('/api/auth/me');
            this.authUser = data.user ?? null;
            this.authRole = data.role ?? null;
        } catch {
            this.authUser = null;
            this.authRole = null;
        }
        if (!this.authUser) {
            // Anonymous visitors do not get an editor page at all.
            location.replace('/404');
            return false;
        }
        this.$editorContainer?.classList.remove('hidden');
        return true;
    }

    get isAdmin() {
        return this.authRole === 'admin';
    }

    async init() {
        if (!await this.loadAuthGate())
            return;
        this.$gameSelect.addEventListener('change', () => this.loadGame(this.$gameSelect.value).catch(e => this.setStatus(e.message, 'error')));
        window.addEventListener('beforeunload', event => {
            this.scheduleSceneSave();
            if (this._sceneSaveQueue.flushUnload())
                return;
            event.preventDefault();
            event.returnValue = '';
        });
        if (this.$versionButtons) {
            bindVersionActions(this.$versionButtons, () => this.game, {
                beforeRun: () => this._sceneSaveQueue.flush(),
                onDone: async () => {
                    await this.reloadCurrentGame();
                    this.setStatus('Версия игры обновлена', 'success');
                },
                onError: error => this.setStatus(error.message, 'error'),
            });
        }
        for (const link of [this.$versionPlayDevLink, this.$versionPlaySketchLink]) {
            link?.addEventListener('click', event => {
                event.preventDefault();
                const url = link.href;
                void this._sceneSaveQueue.flush().finally(() => { location.href = url; });
            });
        }
        this.$startDevBtn?.addEventListener('click', () => this.afterFlush(async () => {
            if (!this.game)
                return;
            this.$startDevBtn.disabled = true;
            try {
                await runVersionAction(this.game, 'start-dev');
                await this.reloadCurrentGame();
                this.setStatus('Дев-версия создана — теперь можно редактировать', 'success');
            } catch (error) {
                this.setStatus(error.message, 'error');
            } finally {
                this.$startDevBtn.disabled = false;
            }
        }));
        this.$sceneSelect.addEventListener('change', () => this.loadScene(this.$sceneSelect.value).catch(e => this.setStatus(e.message, 'error')));
        this.$exportBtn.addEventListener('click', event => {
            event.stopPropagation();
            void this.afterFlush(() => {
                // Without a chosen scene only the .act item is unavailable;
                // templates and whole-game archives need just the game.
                this.$downloadMenu.querySelector('[data-download="scene"]')
                    ?.toggleAttribute('disabled', !this.sceneKey);
                this.$downloadMenu.classList.toggle('hidden');
            });
        });
        document.addEventListener('click', event => {
            if (!event.target.closest('.download-menu-wrap'))
                this.$downloadMenu?.classList.add('hidden');
        });
        this.$downloadMenu.querySelectorAll('[data-download]').forEach(btn =>
            btn.addEventListener('click', () => this.afterFlush(() => this.downloadSource(btn.dataset.download))));
        this.$createGameBtn.addEventListener('click', () => this.afterFlush(() => this.createGameFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$importGameBtn.addEventListener('click', () => this.afterFlush(() => this.importGameFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$createSceneBtn?.addEventListener('click', () => this.afterFlush(() => this.createSceneFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$renameSceneBtn?.addEventListener('click', () => this.afterFlush(() => this.renameSceneFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$deleteSceneBtn?.addEventListener('click', () => this.afterFlush(() => this.deleteSceneFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$filesBtn?.addEventListener('click', () => this.afterFlush(() => this.gameBrowser.open()).catch(e => this.setStatus(e.message, 'error')));
        this.$editInfoBtn.addEventListener('click', () => this.afterFlush(() => this.editInfoFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$duplicateGameBtn.addEventListener('click', () => this.afterFlush(() => this.duplicateGameFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$archiveGameBtn.addEventListener('click', () => this.afterFlush(() => this.archiveGameFlow()));
        this.$deleteGameBtn.addEventListener('click', () => this.afterFlush(() => this.deleteGameFlow()).catch(e => this.setStatus(e.message, 'error')));
        this.$uploadBgBtn.addEventListener('click', () => this.openAssetUpload('background'));
        this.$uploadSpriteBtn.addEventListener('click', () => this.openAssetUpload('sprite'));

        // Panel graph starts lazily on first open: Drawflow measures its
        // canvas at start(), and starting it while hidden produced wires
        // piled at the top-left corner on first display.

        this.$stageGraphToggleBtn.addEventListener('click', () => this.toggleStageGraph());
        this.$stageGraphCloseBtn.addEventListener('click', () => this.toggleStageGraph(false));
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

    afterFlush(action) {
        return this._sceneSaveQueue.flush().then(() => action());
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

    async loadGames(selectResource = null) {
        const data = await Utils.fetchJSON('/api/games');
        // The editor picker lists only games the signed-in user may
        // manage: their own (the admin sees all). Other users' games
        // remain visible on the public games page for playing.
        this.games = this.isAdmin
            ? (data.games ?? [])
            : (data.games ?? []).filter(game => game.owner === this.authUser);

        this.$gameSelect.innerHTML = '';
        this.$gameSelect.appendChild(new Option('Выберите игру...', ''));
        for (const game of this.games) {
            const lang = game.langs?.[0];
            const label = game[lang]?.name || game.title
                || game.resource.split('/').filter(Boolean).pop();
            this.$gameSelect.appendChild(new Option(label, game.resource));
        }
        if (selectResource)
            this.$gameSelect.value = selectResource;
    }

    currentGameId() {
        return this.game ? this.game.resource.split('/').filter(Boolean).pop() : null;
    }

    // The editor reads and previews the working copy (sketch over dev
    // over prod); the picker and save URLs keep using the prod resource.
    workResource() {
        return this.game?.workResource ?? this.game?.resource ?? '';
    }

    workDescriptor() {
        return this.game?.workDescriptor ?? this.game?.descriptor ?? '';
    }

    // Without a dev version there is nothing to write to yet: the banner
    // offers the one way out (start-dev) and every write entry point is
    // pre-disabled (the stage itself is inert). The server enforces the
    // same rule with 409s as a safety net.
    get noDevVersion() {
        return !!this.game?.tiers && !this.game.tiers.dev;
    }

    updateVersionUi() {
        const game = this.game;
        const hasTiers = !!(game?.canManage && game.tiers);
        this.$editorNoDevBanner?.classList.toggle('hidden', !this.noDevVersion);
        this.$versionActionsBar?.classList.toggle('hidden', !hasTiers);
        if (hasTiers) {
            this.$versionButtons.innerHTML = versionActionsHtml(game, { withReset: true });
            this.$versionTierLabel.textContent = game.tiers.sketch
                ? 'Вы редактируете скетч — дев и прод не затронуты'
                : game.tiers.dev
                    ? 'Рабочая копия — дев-версия; правки сначала попадут в скетч'
                    : 'Опубликованная версия (дев ещё не создан)';
            this.$versionPlayDevLink?.classList.toggle('hidden', !game.tiers.dev);
            if (game.tiers.dev)
                this.$versionPlayDevLink.href = tierPlayUrl(game, 'dev');
            this.$versionPlaySketchLink?.classList.toggle('hidden', !game.tiers.sketch);
            if (game.tiers.sketch)
                this.$versionPlaySketchLink.href = tierPlayUrl(game, 'sketch');
        }
        if (this.$stageWrap && 'inert' in this.$stageWrap)
            this.$stageWrap.inert = this.noDevVersion;
        this.manageGameButtons();
    }

    async reloadCurrentGame() {
        if (!this.game)
            return;
        const resource = this.game.resource;
        await this.loadGames(resource);
        await this.loadGame(resource);
    }

    // Header/toolbar game-management buttons: create is always available,
    // the rest need a selected game (descriptor loaded for uploads).
    manageGameButtons() {
        const hasGame = !!this.game;
        // No game chosen: the whole stage block stays hidden. A game
        // without a scene shows palettes, but scene-editing actions
        // (+ Действие, Граф) need a loaded scene.
        this.$stageWrap?.classList.toggle('hidden', !hasGame);
        const noDev = this.noDevVersion;
        const hasScene = !!this.sceneKey && !noDev;
        if (this.$stageAddActionBtn)
            this.$stageAddActionBtn.disabled = !hasScene;
        this.$stageGraphToggleBtn.disabled = !hasScene;
        this.$editInfoBtn.disabled = !hasGame;
        this.$duplicateGameBtn.disabled = !hasGame;
        this.$archiveGameBtn.disabled = !hasGame;
        this.$deleteGameBtn.disabled = !hasGame;
        this.$exportBtn.disabled = !hasGame;
        this.$filesBtn.disabled = !hasGame;
        this.$createSceneBtn.disabled = !hasGame || !this.descriptor || noDev;
        this.$renameSceneBtn.disabled = !this.sceneKey || noDev;
        this.$deleteSceneBtn.disabled = !this.sceneKey || noDev;
        this.$assistantToggleBtn.disabled = !hasGame || noDev;
        const canUpload = hasGame && !!this.descriptor && !noDev;
        this.$uploadBgBtn.disabled = !canUpload;
        this.$uploadSpriteBtn.disabled = !canUpload;
    }

    // Native <dialog> form modal. fields: [{name,label,type:'text'|'textarea'|
    // 'select'|'radio'|'file'|'checkbox',options?,value?,accept?,required?,hint?,
    // showWhen?:{field,values:[...]},onChange?:(value,controls)=>void}].
    // 'file' renders a button backed by a body-level input for mobile pickers.
    // Resolves values object or null.
    openFormModal(title, fields, submitLabel = 'OK') {
        return new Promise(resolve => {
            const dlg = document.createElement('dialog');
            dlg.className = 'editor-form-dialog';

            const form = document.createElement('form');
            form.method = 'dialog';
            const head = document.createElement('h3');
            head.textContent = title;
            form.appendChild(head);

            const body = document.createElement('div');
            body.className = 'editor-form-body';
            form.appendChild(body);

            const controls = {};
            const rows = {};
            const externalInputs = [];
            for (const field of fields) {
                const row = document.createElement('div');
                row.className = 'field-row';
                if (field.showWhen)
                    row.dataset.showWhenField = field.showWhen.field;
                const label = document.createElement('span');
                label.className = 'field-label';
                label.textContent = field.label;
                row.appendChild(label);

                let input;
                if (field.type === 'select') {
                    input = document.createElement('select');
                    for (const opt of field.options ?? []) {
                        const option = new Option(opt.label, opt.value);
                        if (opt.disabled)
                            option.disabled = true;
                        input.appendChild(option);
                    }
                    input.value = field.value ?? '';
                } else if (field.type === 'radio') {
                    input = document.createElement('div');
                    input.className = 'editor-radio-group';
                    for (const opt of field.options ?? []) {
                        const option = document.createElement('label');
                        option.className = 'editor-radio-option';
                        const radio = document.createElement('input');
                        radio.type = 'radio';
                        radio.name = `editor-modal-${field.name}`;
                        radio.value = opt.value;
                        radio.checked = opt.value === field.value;
                        radio.disabled = !!opt.disabled;
                        option.append(radio, document.createTextNode(opt.label));
                        input.appendChild(option);
                    }
                    Object.defineProperty(input, 'value', {
                        get: () => input.querySelector('input[type="radio"]:checked')?.value ?? '',
                        set: value => {
                            const radio = [...input.querySelectorAll('input[type="radio"]')]
                                .find(r => r.value === value);
                            if (radio)
                                radio.checked = true;
                        },
                    });
                } else if (field.type === 'textarea') {
                    input = document.createElement('textarea');
                    input.rows = field.rows ?? 3;
                    input.value = field.value ?? '';
                    if (field.readonly)
                        input.readOnly = true;
                } else if (field.type === 'file') {
                    const picker = document.createElement('input');
                    picker.type = 'file';
                    picker.hidden = true;
                    if (field.accept)
                        picker.accept = field.accept;
                    document.body.appendChild(picker);
                    externalInputs.push(picker);

                    input = document.createElement('button');
                    input.type = 'button';
                    input.className = 'editor-file-button';
                    input.textContent = 'Выбрать файл';
                    input.dataset.pickedFile = '';
                    picker.addEventListener('change', () => {
                        const file = picker.files?.[0] ?? null;
                        input.dataset.pickedFile = file ? '1' : '';
                        input.textContent = file ? file.name : 'Выбрать файл';
                    });
                    input.addEventListener('click', () => picker.click());
                    input.pickedFile = () => picker.files?.[0] ?? null;
                } else if (field.type === 'checkbox') {
                    input = document.createElement('input');
                    input.type = 'checkbox';
                    input.checked = !!field.value;
                } else {
                    input = document.createElement('input');
                    input.type = 'text';
                    input.value = field.value ?? '';
                    if (field.placeholder)
                        input.placeholder = field.placeholder;
                }
                if (field.hint)
                    input.title = field.hint;
                row.appendChild(input);
                body.appendChild(row);
                controls[field.name] = input;
                rows[field.name] = row;
            }

            const syncVisibility = () => {
                for (const field of fields) {
                    if (!field.showWhen)
                        continue;
                    const ref = controls[field.showWhen.field];
                    const refValue = ref?.type === 'checkbox' ? ref.checked : ref?.value;
                    rows[field.name].style.display =
                        field.showWhen.values.includes(refValue) ? '' : 'none';
                }
            };
            for (const field of fields) {
                if (field.type === 'select' || field.type === 'radio')
                    controls[field.name]?.addEventListener('change', () => {
                        syncVisibility();
                        field.onChange?.(controls[field.name].value, controls);
                    });
            }
            syncVisibility();

            const buttons = document.createElement('div');
            buttons.className = 'editor-form-buttons';
            const submitBtn = document.createElement('button');
            submitBtn.type = 'submit';
            submitBtn.textContent = submitLabel;
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.textContent = 'Отмена';
            buttons.append(submitBtn, cancelBtn);
            form.appendChild(buttons);
            dlg.appendChild(form);
            document.body.appendChild(dlg);

            let settled = false;
            const settle = value => {
                if (settled)
                    return;
                settled = true;
                for (const picker of externalInputs)
                    picker.remove();
                dlg.close();
                resolve(value);
            };
            cancelBtn.addEventListener('click', () => settle(null));
            dlg.addEventListener('cancel', () => settle(null));
            dlg.addEventListener('close', () => dlg.remove());
            form.addEventListener('submit', event => {
                event.preventDefault();
                const values = {};
                for (const field of fields) {
                    const input = controls[field.name];
                    values[field.name] = field.type === 'file'
                        ? input.pickedFile()
                        : field.type === 'checkbox'
                            ? input.checked
                            : input.value;
                }
                settle(values);
            });
            dlg.showModal();
            body.querySelector('input,textarea,select')?.focus();
        });
    }

    async importGameFlow() {
        const values = await this.openFormModal('Импорт игры из архива', [
            { name: 'id', label: 'ID игры', placeholder: 'необязательно — по имени папки или игры', hint: 'Латиница, цифры, - и _' },
            { name: 'file', label: 'Архив (.zip или .tar.gz)', type: 'file', accept: '.zip,.tar.gz,.tgz', required: true },
        ], 'Импортировать');
        if (!values?.file)
            return;

        const form = new FormData();
        form.append('file', values.file);
        if (values.id)
            form.append('id', values.id);

        const response = await fetch('/api/games/import', { method: 'POST', body: form });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            const errors = Array.isArray(data.errors) && data.errors.length
                ? data.errors
                : [data.error || `Импорт не удался (HTTP ${response.status})`];
            await this.openFormModal('Не удалось импортировать игру', [
                { name: 'errors', label: 'Ошибки проверки', type: 'textarea', value: errors.join('\n'), readonly: true, rows: 8 },
            ], 'Закрыть');
            return;
        }

        await this.loadGames(data.game.resource);
        await this.loadGame(data.game.resource);
        const lang = data.game.langs?.[0];
        this.setStatus(`Игра «${data.game[lang]?.name || data.game.resource}» импортирована`, 'success');
    }

    async createGameFlow() {
        const values = await this.openFormModal('Новая игра', [
            { name: 'id', label: 'ID игры', placeholder: 'moja_igra', hint: 'Латиница, цифры, - и _; с неё начинается путь папки игры' },
            { name: 'title', label: 'Название' },
            { name: 'description', label: 'Описание', type: 'textarea' },
        ], 'Создать игру');
        if (!values)
            return;
        const data = await Utils.fetchJSON('/api/games', {
            method: 'POST',
            body: { id: values.id, title: values.title, description: values.description },
        });
        await this.loadGames(data.game.resource);
        await this.loadGame(data.game.resource);
        this.setStatus(`Игра «${values.title}» создана`, 'success');
    }

    async editInfoFlow() {
        if (!this.game)
            return;
        const resource = this.game.resource;
        await this.loadGames(resource);
        this.game = this.games.find(game => game.resource === resource) ?? this.game;
        const lang = this.game.langs?.[0] ?? 'RU';
        const hasDev = !!this.game.tiers?.dev;
        const prod = this.game[lang] ?? {};
        const work = hasDev ? (this.game.devInfo?.[lang] ?? prod) : prod;
        const initialTarget = hasDev ? 'dev' : 'prod';
        const initialInfo = initialTarget === 'dev' ? work : prod;
        const values = await this.openFormModal('Описание игры', [
            {
                name: 'target', label: 'Версия', type: 'radio', value: initialTarget,
                options: [
                    { value: 'prod', label: 'Прод' },
                    { value: 'dev', label: 'Дев', disabled: !hasDev },
                ],
                onChange: (target, controls) => {
                    const info = target === 'dev' ? work : prod;
                    controls.title.value = info.name ?? '';
                    controls.description.value = info.description ?? '';
                },
            },
            { name: 'title', label: 'Название', value: initialInfo.name ?? '' },
            { name: 'description', label: 'Описание', type: 'textarea', value: initialInfo.description ?? '' },
            {
                name: 'prodWarning', label: '⚠ Внимание', type: 'textarea', readonly: true, rows: 2,
                value: 'Название и описание на главной странице изменятся немедленно, до публикации новой версии.',
                showWhen: { field: 'target', values: ['prod'] },
            },
        ], 'Сохранить');
        if (!values)
            return;
        const target = values.target === 'dev' && hasDev ? 'dev' : 'prod';
        if (target === 'prod' && !(await confirmDialog({
            title: 'Сохранить сразу в опубликованную версию?',
            text: 'Название и описание на главной странице изменятся немедленно, до публикации новой версии.',
            confirmLabel: 'Сохранить в прод',
            danger: true,
        })))
            return;
        await Utils.fetchJSON(`/api/games/${this.currentGameId()}/info`, {
            method: 'POST',
            body: { title: values.title, description: values.description, target },
        });
        await this.loadGames(this.game.resource);
        // Saving to dev may have created a sketch: refresh the local game
        // object (and the version bar) without reloading the scene.
        this.game = this.games.find(game => game.resource === this.game.resource) ?? this.game;
        this.updateVersionUi();
        this.setStatus(target === 'prod'
            ? 'Описание обновлено в опубликованной версии'
            : 'Описание обновлено в дев-версии (на главной появится после публикации)', 'success');
    }

    async duplicateGameFlow() {
        if (!this.game)
            return;
        const lang = this.game.langs?.[0] ?? 'RU';
        const values = await this.openFormModal('Дублировать игру', [
            { name: 'newId', label: 'Новый ID', placeholder: 'moja_igra_copy' },
            { name: 'title', label: 'Название копии', value: `${this.game[lang]?.name ?? ''} (копия)` },
        ], 'Дублировать');
        if (!values)
            return;
        const data = await Utils.fetchJSON(`/api/games/${this.currentGameId()}/duplicate`, {
            method: 'POST',
            body: { newId: values.newId, title: values.title },
        });
        await this.loadGames(data.game.resource);
        await this.loadGame(data.game.resource);
        this.setStatus(`Игра продублирована: ${values.newId}`, 'success');
    }

    archiveGameFlow() {
        const id = this.currentGameId();
        if (id)
            window.open(`/api/games/${id}/archive`, '_blank');
    }

    async deleteGameFlow() {
        if (!this.game)
            return;
        const lang = this.game.langs?.[0] ?? 'RU';
        const name = this.game[lang]?.name || this.currentGameId();
        if (!confirm(`Удалить игру «${name}» безвозвратно? Все файлы игры будут удалены.`))
            return;
        await Utils.fetchJSON(`/api/games/${this.currentGameId()}`, { method: 'DELETE' });
        this.game = null;
        this.resetScene();
        await this.loadGames();
        this.setStatus(`Игра «${name}» удалена`, 'success');
    }

    async openAssetUpload(presetKind) {
        if (!this.game || !this.descriptor)
            return;
        const values = await this.openFormModal('Загрузить ассет', [
            {
                name: 'kind', label: 'Тип', type: 'select', value: presetKind,
                options: [
                    { value: 'background', label: 'Фон' },
                    { value: 'sprite', label: 'Спрайт персонажа' },
                    { value: 'template', label: 'Шаблон / стили' },
                    { value: 'script', label: 'JS скрипт' },
                    { value: 'misc', label: 'Прочее' },
                ],
            },
            {
                name: 'variant', label: 'Вариант фона', type: 'select', value: 'normal',
                options: [
                    { value: 'normal', label: 'Обычный' },
                    { value: 'portrait', label: 'Портретный (для вертикальных экранов)' },
                ],
                showWhen: { field: 'kind', values: ['background'] },
            },
            { name: 'person', label: 'Персонаж', placeholder: 'hero', showWhen: { field: 'kind', values: ['sprite'] } },
            { name: 'name', label: 'Имя / эмоция', placeholder: 'happy', hint: 'Для спрайта — эмоция; для фона — id фона; для скрипта — id скрипта (по умолчанию имя файла)', showWhen: { field: 'kind', values: ['sprite', 'background', 'script'] } },
            {
                name: 'slot', label: 'Шаблон', type: 'select', value: 'dialog',
                options: [
                    { value: 'dialog', label: 'Диалог (dialog)' },
                    { value: 'choices', label: 'Выборы (choices)' },
                    { value: 'sceneTitle', label: 'Заголовок сцены (sceneTitle)' },
                    { value: 'styles', label: 'Стили (styles)' },
                ],
                showWhen: { field: 'kind', values: ['template'] },
            },
            { name: 'replace', label: 'Заменить существующий', type: 'checkbox', showWhen: { field: 'kind', values: ['background', 'sprite', 'script', 'misc'] } },
            { name: 'file', label: 'Файл', type: 'file', required: true },
        ], 'Загрузить');
        if (!values?.file)
            return;

        // Scripts are validated before upload: exactly the up/down/run
        // exports. Importing the blob executes the file's top level in
        // this page, so script authors must keep the top level pure.
        if (values.kind === 'script') {
            const objectUrl = URL.createObjectURL(values.file);
            try {
                validateScriptModule(await import(objectUrl), values.file.name);
            } catch (error) {
                throw new Error(`Скрипт не прошёл проверку перед загрузкой: ${error.message}`);
            } finally {
                URL.revokeObjectURL(objectUrl);
            }
        }

        const form = new FormData();
        form.append('kind', values.kind);
        form.append('file', values.file);
        if (values.person)
            form.append('person', values.person);
        if (values.name)
            form.append('name', values.name);
        if (values.slot)
            form.append('slot', values.slot);
        if (values.variant)
            form.append('variant', values.variant);
        if (values.replace)
            form.append('replace', '1');

        const response = await fetch(`/api/games/${this.currentGameId()}/assets`, {
            method: 'POST',
            body: form,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success)
            throw new Error(data.error || `Загрузка не удалась (HTTP ${response.status})`);

        // Descriptor may have gained a background/person/sprite/template/script:
        // reload it and rebuild the editor context before rerendering.
        this.descriptor = await Utils.fetchTOML(this.workDescriptor());
        this.editorContext = null;
        this._stageRerender();
        this.setStatus(`Загружено: ${values.file.name}`, 'success');
    }

    async loadGame(gameResource) {
        await this._sceneSaveQueue.flush();
        this.game = this.games.find(game => game.resource === gameResource) ?? null;
        this.editorContext = null;
        this.descriptor = null;
        this.resetScene();

        if (!this.game) return;

        this.descriptor = await Utils.fetchTOML(this.workDescriptor());
        this.updateVersionUi();
        this.assistant.bindGame(this.currentGameId());

        this.rebuildSceneSelect();
        this.stageView.render();
    }

    // Rebuilds the scene dropdown from the current descriptor. Clearing
    // the scene (placeholder choice) must keep the game context: the
    // dropdown stays populated and enabled, only the scene unloads.
    rebuildSceneSelect() {
        const sceneKeys = orderedSceneKeys(this.descriptor?.scenes);
        this.$sceneSelect.innerHTML = '';
        if (!this.game) {
            this.$sceneSelect.appendChild(new Option('Сначала выберите игру', ''));
            this.$sceneSelect.disabled = true;
            return;
        }
        this.$sceneSelect.appendChild(new Option('Выберите сцену...', ''));
        for (const key of sceneKeys)
            this.$sceneSelect.appendChild(new Option(`Сцена "${key}"`, key));
        this.$sceneSelect.disabled = sceneKeys.length === 0;
    }

    ensureEditorContext() {
        if (!this.editorContext)
            this.editorContext = buildEditorContext(this.descriptor, this.workResource());
        return this.editorContext;
    }

    resetScene() {
        void this._sceneSaveQueue.flush();
        this.ast = null;
        this._savedSceneText = null;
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
        this.rebuildSceneSelect();
        this.$exportBtn.disabled = !this.game;
        this.manageGameButtons();
        this.stageView.render();
    }

    async loadScene(sceneKey) {
        await this._sceneSaveQueue.flush();
        if (!this.descriptor?.scenes?.[sceneKey]) {
            this.resetScene();
            return;
        }

        const langPath = this.descriptor.scenes[sceneKey].RU;
        this.sceneKey = sceneKey;
        this.sceneFileName = langPath.split('/').pop();

        const response = await Utils.fetch(`${this.workResource()}/${langPath}`);
        const content = await response.text();
        this.ast = new ActParser({ content }).parse();
        try {
            this._savedSceneText = this.buildSceneText();
        } catch {
            this._savedSceneText = null;
        }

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
        this.setStatus(`Сцена "${sceneKey}" загружена`, 'success');
        this.manageGameButtons();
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
        if (this.panelFlowView.visible)
            this.panelFlowView.showNodeInfo(key.trim());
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
        this.scheduleSceneSave();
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
            this.panelFlowView.show(`${this.workResource()}|${this.sceneFileName}`);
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
            const key = this.ast?.groups[groupIndex]?.key;
            this.panelFlowView.fitToKey(key);
            // Transitions open their edge inspector; any other action
            // opens its group node with the action selected.
            if (!this.panelFlowView.selectEdgeBySourceAction(groupIndex, actionIndex)
                && key !== undefined)
                this.panelFlowView.showNodeInfo(key, actionIndex);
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
            ++this.stageCursor.actionIndex;
        this._stageRerender();
        this.setStatus(`Позиция ${personId}: X ${dest.args[dest.args.length - 2]}, Y ${dest.args[dest.args.length - 1]}`);
    }

    onStageInsertPerson(personSprite, x, y) {
        if (!this.ast) return this.setStatus('Сначала выберите сцену', 'error');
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
        if (!this.ast) return this.setStatus('Сначала выберите сцену', 'error');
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

    deleteActionAt(groupIndex, actionIndex) {
        const group = this.ast?.groups[groupIndex];
        const action = group?.actions[actionIndex];
        if (!group || !action)
            return;

        this.pushHistory();
        removeAction(group, actionIndex);
        if (this.stageCursor.groupIndex === groupIndex) {
            if (actionIndex < this.stageCursor.actionIndex)
                --this.stageCursor.actionIndex;
            else if (actionIndex === this.stageCursor.actionIndex)
                this.stageCursor.actionIndex = Math.min(
                    actionIndex, group.actions.length - 1);
        }
        this._stageRerender();
        this.setStatus(`Действие ${describeAction(action.name)?.title ?? action.name} удалено`);
    }

    // Direct removal from the scene at the cursor (inspector button,
    // sprite context menu, drag past the edge, Delete key): delete the
    // person's placement actions in the cursor group up to the cursor,
    // and if the person still shows up from an earlier group, insert
    // hidePerson in one click instead of making the user add it by hand.
    // Append an action to a group from the graph node inspector and
    // select it, so its form opens there right away. Returns its index.
    insertActionInGroup(groupIndex, name) {
        const group = this.ast?.groups[groupIndex];
        if (!group || !describeAction(name))
            return -1;

        this.pushHistory();
        insertAction(group, group.actions.length, createAction(name));
        const actionIndex = group.actions.length - 1;
        this.stageCursor = { groupIndex, actionIndex };
        this.selectedGroupIdx = groupIndex;
        this._stageRerender();
        this.setStatus(`В группу [${group.key}] добавлено действие: ${describeAction(name)?.title ?? name}`);
        return actionIndex;
    }

    removePersonFromScene(personId) {
        if (!this.ast)
            return;
        const group = this.ast.groups[this.stageCursor.groupIndex];
        if (!group)
            return this.setStatus('Сначала выберите группу', 'error');

        this.pushHistory();
        const upTo = this.stageCursor.actionIndex >= 0
            ? Math.min(this.stageCursor.actionIndex, group.actions.length - 1)
            : -1;
        for (let ai = upTo; ai >= 0; --ai) {
            if (!isPlacementAction(group.actions[ai], personId))
                continue;
            removeAction(group, ai);
            if (ai <= this.stageCursor.actionIndex)
                --this.stageCursor.actionIndex;
        }

        const snap = buildStageSnapshot(this.ast.groups, this.stageCursor, {});
        if (snap.persons[personId]?.visible) {
            const pos = this.stageCursor.actionIndex >= 0
                ? Math.min(this.stageCursor.actionIndex, group.actions.length)
                : 0;
            insertAction(group, pos, createAction('hidePerson', [personId]));
            this.stageCursor.actionIndex = pos;
        } else if (this.stageCursor.actionIndex >= group.actions.length) {
            this.stageCursor.actionIndex = group.actions.length - 1;
        }

        this._stageRerender();
        this.setStatus(`Персонаж ${personId} убран со сцены`);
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
            descriptor: this.descriptor,
            cursor: this.stageCursor,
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
        const index = this.ast?.groups.findIndex(group => String(group.key) === String(key));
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

    async downloadBlobUrl(url, filename, options = {}) {
        const response = await fetch(url, options);
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || `Скачивание не удалось (HTTP ${response.status})`);
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
    }

    async downloadSource(kind) {
        this.$downloadMenu.classList.add('hidden');
        const id = this.currentGameId();
        if (!id)
            return;
        try {
            switch (kind) {
                case 'scene':
                    if (!this.sceneKey)
                        return this.setStatus('Сначала выберите сцену', 'error');
                    this.exportScene();
                    break;
                case 'templates':
                    await this.downloadTemplatesFlow(id);
                    break;
                case 'game-zip':
                    await this.downloadBlobUrl(`/api/games/${id}/archive?format=zip&scope=all`, `${id}.zip`);
                    break;
                case 'game-tar':
                    await this.downloadBlobUrl(`/api/games/${id}/archive?format=tar.gz&scope=all`, `${id}.tar.gz`);
                    break;
                case 'assets-zip':
                    await this.downloadBlobUrl(`/api/games/${id}/archive?format=zip&scope=assets`, `${id}-assets.zip`);
                    break;
                case 'assets-tar':
                    await this.downloadBlobUrl(`/api/games/${id}/archive?format=tar.gz&scope=assets`, `${id}-assets.tar.gz`);
                    break;
            }
        } catch (error) {
            this.setStatus(error.message, 'error');
        }
    }

    async downloadTemplatesFlow(id) {
        const labels = {
            dialog: 'Диалог',
            choices: 'Выборы',
            sceneTitle: 'Заголовок сцены',
            styles: 'Стили',
        };
        const entries = Object.entries(this.descriptor?.templates ?? {});
        if (!entries.length)
            return this.setStatus('У игры нет шаблонов', 'error');

        const fields = entries.map(([slot, file]) => ({
            name: file,
            label: labels[slot] ?? slot,
            type: 'checkbox',
            value: true,
        }));
        const values = await this.openFormModal('Скачать шаблоны', fields, 'Скачать');
        if (!values)
            return;
        const files = entries.map(([, file]) => file).filter(file => values[file]);
        if (!files.length)
            return this.setStatus('Ничего не выбрано', 'error');

        await this.downloadBlobUrl(`/api/games/${id}/download-templates`, `${id}-templates.zip`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files }),
        });
        this.setStatus(`Скачено шаблонов: ${files.length}`, 'success');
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

    scheduleSceneSave() {
        if (!this.ast || !this.sceneFileName || this.noDevVersion)
            return;
        let text;
        try {
            text = this.buildSceneText();
        } catch {
            return;
        }
        if (text !== this._savedSceneText) {
            this._sceneSaveQueue.schedule(this.sceneFileName, text);
            this.setStatus('Сохраняем изменения…');
        }
    }

    async postSceneText(fileName, text) {
        try {
            return await Utils.fetchJSON(`/api/games/${encodeURIComponent(this.currentGameId())}/scenes/${encodeURIComponent(fileName)}`, {
                method: 'POST',
                keepalive: true,
                body: { content: text },
            });
        } catch (error) {
            if (error instanceof TypeError)
                throw new Error('нет связи с сервером или запрос слишком большой');
            throw error;
        }
    }

    beaconSceneText(fileName, text) {
        const url = `/api/games/${encodeURIComponent(this.currentGameId())}/scenes/${encodeURIComponent(fileName)}`;
        const body = new Blob([JSON.stringify({ content: text })], { type: 'application/json' });
        try {
            return !!navigator.sendBeacon?.(url, body);
        } catch {
            return false;
        }
    }

    hasUnsavedSceneChanges() {
        if (!this.ast)
            return false;
        if (this._sceneSaveQueue.isBusy() || this._sceneSaveQueue.hasFailed())
            return true;
        if (this._savedSceneText == null)
            return false;
        try {
            return this.buildSceneText() !== this._savedSceneText;
        } catch {
            return false;
        }
    }

    async sceneOp(payload) {
        return Utils.fetchJSON(`/api/games/${encodeURIComponent(this.currentGameId())}/scenes`, {
            method: 'POST',
            body: payload,
        });
    }

    async createSceneFlow() {
        const values = await this.openFormModal('Новая сцена', [
            { name: 'key', label: 'Ключ сцены (строчные буквы, цифры, _ и -)', type: 'text', required: true },
        ], 'Создать');
        if (!values?.key)
            return;
        const key = values.key.trim();
        await this.sceneOp({ op: 'create', key });
        await this.loadGame(this.game.resource);
        await this.loadScene(key);
        this.setStatus(`Сцена "${key}" создана`, 'success');
    }

    async renameSceneFlow() {
        if (this.sceneKey)
            return this.renameSceneByKey(this.sceneKey);
    }

    async renameSceneByKey(from) {
        const values = await this.openFormModal('Переименовать сцену', [
            { name: 'key', label: `Новый ключ сцены (было: ${from})`, type: 'text', required: true, value: from },
        ], 'Переименовать');
        const to = values?.key?.trim();
        if (!to || to === from)
            return null;
        if (!this.confirmDiscardUnsaved())
            return null;
        await this.sceneOp({ op: 'rename', from, to });
        await this.loadGame(this.game.resource);
        await this.loadScene(to);
        this.setStatus(`Сцена переименована: ${from} → ${to}`, 'success');
        return to;
    }

    async deleteSceneFlow() {
        if (this.sceneKey)
            return this.deleteSceneByKey(this.sceneKey);
    }

    async deleteSceneByKey(key) {
        if (!confirm(`Удалить сцену "${key}" и её файл?`))
            return false;
        if (!this.confirmDiscardUnsaved())
            return false;
        const current = this.sceneKey;
        await this.sceneOp({ op: 'delete', key });
        await this.loadGame(this.game.resource);
        const target = (current && current !== key && this.descriptor?.scenes?.[current])
            ? current
            : orderedSceneKeys(this.descriptor?.scenes)[0];
        if (target)
            await this.loadScene(target);
        this.setStatus(`Сцена "${key}" удалена`, 'success');
        return true;
    }

    // The assistant rewrites game files on disk behind the editor's back:
    // reload descriptor + current scene so the stage shows its changes.
    async reloadAfterAssistant() {
        if (!this.game)
            return;
        const sceneKey = this.sceneKey;
        const resource = this.game.resource;
        await this.loadGames(resource);
        await this.loadGame(resource);
        if (sceneKey && this.descriptor?.scenes?.[sceneKey])
            await this.loadScene(sceneKey);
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
