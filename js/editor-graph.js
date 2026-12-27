import Drawflow from '#/lib/drawflow/drawflow.js';
import { EDGE_KINDS, resolveEdgeAction } from '#/lib/flow/flow-graph.js';
import { layoutGraph } from '#/lib/flow/flow-layout.js';
import { ExpressionsParser } from '#/lib/expressions/expressions.js';
import { humanizeCondition } from '#/lib/expressions/humanize.js';
import { parseConstructorCondition, buildCondition, COMPARISON_OPS } from '#/lib/expressions/condition-builder.js';
import { renderActionForm } from '#/editor-action-form.js';
import { describeAction, paletteByCategory, ACTION_CATEGORIES } from '#/action-specs.js';

const TRANSITION_ACTIONS = new Set(['goto', 'if', 'gotoScene', 'gotoNextScene']);

const POSITIONS_STORAGE_KEY = 'kusya-flow-positions';
const KIND_TITLES = {
    [EDGE_KINDS.GOTO]: 'goto',
    [EDGE_KINDS.IF]: 'if',
    [EDGE_KINDS.SCENE]: 'gotoScene',
    [EDGE_KINDS.NEXT_SCENE]: 'gotoNextScene',
};
const SUMMARY_SOURCES = ['showPhrase', 'showPhrasePerson', 'showTitle', 'showChoice'];

const escapeHtml = value => String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export class FlowGraphView {
    constructor({
        canvas,
        info,
        getData,
        onSelectGroup = () => {},
        onOpenGroup = () => {},
        onCreateGoto = () => {},
        onCreateIf = () => {},
        onDeleteEdgeAction = () => {},
        onEditEdgeCondition = () => {},
        onRetargetEdge = () => {},
        onSelectAction = () => {},
        onDeleteAction = () => {},
        onInsertAction = () => -1,
        onApplyActionArgs = () => {},
        onRenameGroup = () => {},
        onDeleteGroup = () => {},
        onStatusMessage = () => {},
    }) {
        this.$canvas = canvas;
        this.$info = info;
        this.getData = getData;
        this.onSelectGroup = onSelectGroup;
        this.onOpenGroup = onOpenGroup;
        this.onCreateGoto = onCreateGoto;
        this.onCreateIf = onCreateIf;
        this.onDeleteEdgeAction = onDeleteEdgeAction;
        this.onEditEdgeCondition = onEditEdgeCondition;
        this.onRetargetEdge = onRetargetEdge;
        this.onSelectAction = onSelectAction;
        this.onDeleteAction = onDeleteAction;
        this.onInsertAction = onInsertAction;
        this.onApplyActionArgs = onApplyActionArgs;
        this.onRenameGroup = onRenameGroup;
        this.onDeleteGroup = onDeleteGroup;
        this.onStatusMessage = onStatusMessage;

        this.editor = null;
        this.visible = false;
        this.syncing = false;

        this.graph = { nodes: [], edges: [] };
        this.nodeIdToKey = new Map();
        this.nodeKeyToId = new Map();
        this.edgeByPort = new Map(); // "outNodeId|output_N" -> edge
        this.selectedEdge = null;
        this._infoMode = null; // 'node' | 'edge' — what the info bar shows
        this._openNodeInfo = null; // {key, actionIndex} for sync() to reopen
        this.pendingEdge = null; // {sourceKey, targetKey} while entering a new if-condition
        this.labels = [];
        this.positionsKey = '';
    }

    start() {
        if (this.editor)
            return;
        // Registered before editor.start(): swallow Delete so users cannot
        // desync the canvas from the AST; route it through the info bar instead.
        this.$canvas.addEventListener('keydown', event => {
            if (!['Delete', 'Backspace'].includes(event.key)) return;
            if (event.target.closest('input, textarea, [contenteditable]')) return;
            event.stopPropagation();
            if (this.selectedEdge)
                this.deleteSelectedEdge();
        }, true);

        this.editor = new Drawflow(this.$canvas);
        this.editor.start();

        this.editor.on('connectionCreated', payload => this.handleConnectionCreated(payload));
        this.editor.on('connectionRemoved', payload => this.handleConnectionRemoved(payload));
        this.editor.on('connectionSelected', payload => this.selectEdgeByPorts(payload));
        this.editor.on('connectionUnselected', () => this.selectEdge(null));
        this.editor.on('nodeSelected', nodeId => this.handleNodeSelected(nodeId));
        this.editor.on('nodeMoved', nodeId => this.saveNodePosition(nodeId));

        this.$canvas.addEventListener('dblclick', event => {
            const nodeEl = event.target.closest('.drawflow-node');
            if (!nodeEl) return;
            const key = this.nodeIdToKey.get(Number(nodeEl.id.slice(5)));
            if (key !== undefined) this.onOpenGroup(key);
        });
    }

    show(positionsKey) {
        this.visible = true;
        this.positionsKey = positionsKey;
        this.$canvas.classList.remove('hidden');
        this.sync();
    }

    hide() {
        this.visible = false;
        this.hideInfo();
        this.$canvas.classList.add('hidden');
    }

    syncIfVisible() {
        if (this.visible) this.sync();
    }

    loadSavedPositions() {
        try {
            const all = JSON.parse(localStorage.getItem(POSITIONS_STORAGE_KEY) ?? '{}');
            return all[this.positionsKey] ?? {};
        } catch {
            return {};
        }
    }

    savePositions(map) {
        try {
            const all = JSON.parse(localStorage.getItem(POSITIONS_STORAGE_KEY) ?? '{}');
            all[this.positionsKey] = map;
            localStorage.setItem(POSITIONS_STORAGE_KEY, JSON.stringify(all));
        } catch {
            /* storage unavailable: positions stay session-only */
        }
    }

    saveNodePosition(nodeId) {
        if (this.syncing || !this.positionsKey) return;
        const key = this.nodeIdToKey.get(Number(nodeId));
        if (key === undefined) return;

        const el = document.getElementById(`node-${nodeId}`);
        const saved = this.loadSavedPositions();
        saved[key] = { x: parseInt(el.style.left), y: parseInt(el.style.top) };
        this.savePositions(saved);
    }

    handleNodeSelected(nodeId) {
        if (this.syncing) return;
        const key = this.nodeIdToKey.get(Number(nodeId));
        if (key !== undefined) {
            this.onSelectGroup(key);
            this.showNodeInfo(key);
        }
    }

    humanize(label) {
        return humanizeCondition(label, { statNames: this.getData()?.statNames ?? {} });
    }

    // Validate an if-condition by evaluating it against a stub context
    // (mirrors Game's stats./variables resolution shape).
    validateCondition(condition) {
        if (!condition?.trim())
            return 'Пустое условие';
        try {
            new ExpressionsParser({
                expression: condition,
                getFromContextCallback: name => name.startsWith('stats.') ? { value: 0 } : 0,
            }).evaluate();
            return null;
        } catch (error) {
            return error.message;
        }
    }

    hideInfo() {
        this.selectedEdge = null;
        this.pendingEdge = null;
        this._infoMode = null;
        this._openNodeInfo = null;
        this.$info.classList.add('hidden');
        this.$info.innerHTML = '';
    }

    selectEdge(edge) {
        if (!edge) {
            // A pending wire draw fires connectionSelected/Unselected around
            // handleConnectionCreated; don't let it hide the condition editor.
            if (this.pendingEdge)
                return;
            this.hideInfo();
            return;
        }
        this.selectedEdge = edge;
        this.showEdgeInspector({ edge });
    }

    // Edge inspector: existing edge (edit condition / retarget / delete) or
    // a just-drawn pending if-wire (enter condition, then create).
    showEdgeInspector({ edge = null, pending = null } = {}) {
        this._infoMode = 'edge';
        this._openNodeInfo = null;
        const info = this.$info;
        info.innerHTML = '';
        const isIf = pending !== null || edge?.kind === EDGE_KINDS.IF;
        const fromKey = pending ? pending.sourceKey : this.groupKeyOfIndex(edge.from);
        // Edges carry the target as a KEY string (`to`/`targetKey`); scene
        // edges carry sceneKey; implicit fall-through has neither targetKey.
        const currentTarget = pending
            ? pending.targetKey
            : (edge.targetKey ?? edge.to ?? edge.sceneKey ?? '');
        const isSceneEdge = !pending && edge.kind === EDGE_KINDS.SCENE;
        const data = this.getData() ?? {};
        const targetOptions = isSceneEdge
            ? (data.sceneKeys ?? [])
            : (this.graph.nodes.map(node => String(node.key)));

        const targetDisplay = edge?.to === null && !pending
            ? (edge.kind === EDGE_KINDS.NEXT_SCENE
                ? 'следующая сцена'
                : `"${currentTarget}" ⚠ не найдена`)
            : `[${currentTarget}]`;
        const wireText = edge?.kind === EDGE_KINDS.IF
            ? `если ${this.humanize(edge.label)}`
            : edge?.kind === EDGE_KINDS.IMPLICIT
                ? '──▶'
                : (KIND_TITLES[edge?.kind] ?? edge?.kind ?? '');

        const head = document.createElement('span');
        head.className = 'flow-info-label';
        head.textContent = pending
            ? `[${fromKey}] -- if(…) --▶ [${currentTarget}] (новая связь)`
            : `[${fromKey}] -- ${wireText} --▶ ${targetDisplay}`;
        info.appendChild(head);

        if (edge?.kind === EDGE_KINDS.IMPLICIT) {
            const hint = document.createElement('span');
            hint.textContent = 'вычисляется из порядка групп';
            info.appendChild(hint);
            info.classList.remove('hidden');
            return;
        }

        let conditionInput = null;
        let condMode = 'raw';
        let ctorModel = null;
        if (isIf) {
            const parsed = pending ? { ok: false } : parseConstructorCondition(edge.label ?? '');
            const isComplex = !pending && !parsed.ok && (edge.label ?? '').trim() !== '';
            const firstVar = data.variableNames?.[0] ?? '';
            const firstStat = Object.keys(data.statNames ?? {})[0] ?? '';
            const defaultClause = () => ({
                left: firstStat && !firstVar
                    ? { type: 'source', source: 'stats', name: firstStat }
                    : { type: 'source', source: 'var', name: firstVar },
                op: '==',
                right: { type: 'literal', kind: 'string', value: '' },
            });
            ctorModel = parsed.ok
                ? { operator: parsed.operator ?? '&&', clauses: parsed.clauses }
                : { operator: '&&', clauses: [defaultClause()] };
            condMode = (pending || parsed.ok) ? 'constructor' : 'raw';

            const preview = document.createElement('span');
            preview.className = 'flow-condition-preview';
            const currentExpr = () => {
                try {
                    return condMode === 'constructor'
                        ? buildCondition(ctorModel)
                        : conditionInput.value.trim();
                } catch {
                    return '';
                }
            };
            const syncPreview = () => {
                const expr = currentExpr();
                preview.textContent = expr ? `— если ${this.humanize(expr)}` : '';
            };

            const toggle = document.createElement('span');
            toggle.className = 'flow-mode-toggle';
            const ctorBtn = document.createElement('button');
            ctorBtn.type = 'button';
            ctorBtn.className = 'flow-mode-btn';
            ctorBtn.textContent = 'Конструктор';
            const rawBtn = document.createElement('button');
            rawBtn.type = 'button';
            rawBtn.className = 'flow-mode-btn';
            rawBtn.textContent = 'Raw';
            toggle.append(ctorBtn, rawBtn);
            if (isComplex) {
                ctorBtn.disabled = true;
                ctorBtn.title = 'Сложное условие — только в Raw';
            }
            info.appendChild(toggle);

            if (isComplex) {
                const note = document.createElement('span');
                note.className = 'flow-complex-note';
                note.textContent = 'Сложное условие — только в Raw';
                info.appendChild(note);
            }

            const ctorPane = document.createElement('span');
            ctorPane.className = 'flow-constructor';
            const opRow = document.createElement('span');
            opRow.className = 'flow-clause-row';
            const opLabel = document.createElement('span');
            opLabel.textContent = 'Объединять условия:';
            const joinSelect = document.createElement('select');
            joinSelect.className = 'flow-join-select';
            joinSelect.title = 'Логический оператор между условиями';
            joinSelect.append(new Option('И (все сразу)', '&&'), new Option('ИЛИ (хотя бы одно)', '||'));
            joinSelect.value = ctorModel.operator;
            joinSelect.addEventListener('change', () => {
                ctorModel.operator = joinSelect.value;
                syncPreview();
            });
            opRow.append(opLabel, joinSelect);
            ctorPane.appendChild(opRow);

            const clausesBox = document.createElement('span');
            clausesBox.className = 'flow-clauses';
            ctorPane.appendChild(clausesBox);

            const nameOptionsFor = source => source === 'stats'
                ? Object.entries(data.statNames ?? {}).map(([id, name]) => new Option(name, id))
                : (data.variableNames ?? []).map(name => new Option(name, name));
            const makeNameSelect = (source, current) => {
                const sel = document.createElement('select');
                sel.className = 'flow-name-select';
                for (const opt of nameOptionsFor(source))
                    sel.appendChild(opt);
                if (current && ![...sel.options].some(o => o.value === current))
                    sel.appendChild(new Option(current, current));
                sel.value = current ?? '';
                return sel;
            };
            const OP_LABELS = { '==': 'равно', '!=': 'не равно', '>': 'больше', '<': 'меньше', '>=': 'больше или равно', '<=': 'меньше или равно' };

            // One operand editor for either side: a single type select
            // (Значение / Переменная / Стат) + the value control it implies.
            const makeOperandControls = (operand, assign) => {
                const box = document.createElement('span');
                box.className = 'flow-operand-controls';

                const typeSelect = document.createElement('select');
                typeSelect.className = 'flow-operand-type';
                typeSelect.append(
                    new Option('Значение', 'literal'),
                    new Option('Переменная', 'var'),
                    new Option('Стат', 'stats'));
                typeSelect.value = operand.source ?? 'literal';

                const defaultsFor = type => type === 'literal'
                    ? { type: 'literal', kind: 'string', value: '' }
                    : {
                        type: 'source', source: type,
                        name: type === 'stats'
                            ? (Object.keys(data.statNames ?? {})[0] ?? '')
                            : (data.variableNames?.[0] ?? ''),
                    };

                typeSelect.addEventListener('change', () => {
                    assign(defaultsFor(typeSelect.value));
                    renderClauses();
                    syncPreview();
                });
                box.appendChild(typeSelect);

                if (operand.source) {
                    const nameSelect = makeNameSelect(operand.source, operand.name);
                    nameSelect.addEventListener('change', () => {
                        operand.name = nameSelect.value;
                        syncPreview();
                    });
                    box.appendChild(nameSelect);
                } else {
                    const valueInput = document.createElement('input');
                    valueInput.type = 'text';
                    valueInput.className = 'flow-condition-input';
                    valueInput.placeholder = 'значение, напр. 5 или "да"';
                    valueInput.value = operand.value ?? '';
                    valueInput.addEventListener('input', () => {
                        operand.value = valueInput.value;
                        const v = valueInput.value.trim();
                        operand.kind = /^-?\d+(\.\d+)?$/.test(v)
                            ? 'number'
                            : (v === 'true' || v === 'false' ? 'bool' : 'string');
                        syncPreview();
                    });
                    box.appendChild(valueInput);
                }
                return box;
            };

            const renderClauses = () => {
                clausesBox.innerHTML = '';
                ctorModel.clauses.forEach((clause, index) => {
                    const row = document.createElement('span');
                    row.className = 'flow-clause-row';

                    const opSelect = document.createElement('select');
                    opSelect.className = 'flow-op-select';
                    opSelect.title = 'Действие (сравнение)';
                    for (const op of COMPARISON_OPS)
                        opSelect.appendChild(new Option(OP_LABELS[op], op));
                    opSelect.value = clause.op;
                    opSelect.addEventListener('change', () => {
                        clause.op = opSelect.value;
                        syncPreview();
                    });

                    row.append(
                        makeOperandControls(clause.left, next => { clause.left = next; }),
                        opSelect,
                        makeOperandControls(clause.right, next => { clause.right = next; }),
                    );

                    if (ctorModel.clauses.length > 1) {
                        const delBtn = document.createElement('button');
                        delBtn.type = 'button';
                        delBtn.className = 'danger';
                        delBtn.textContent = '✕';
                        delBtn.title = 'Убрать условие';
                        delBtn.addEventListener('click', () => {
                            ctorModel.clauses.splice(index, 1);
                            renderClauses();
                            syncPreview();
                        });
                        row.appendChild(delBtn);
                    }

                    clausesBox.appendChild(row);
                });
            };

            const addClauseBtn = document.createElement('button');
            addClauseBtn.type = 'button';
            addClauseBtn.textContent = '+ Условие';
            addClauseBtn.addEventListener('click', () => {
                ctorModel.clauses.push(defaultClause());
                renderClauses();
                syncPreview();
            });
            ctorPane.appendChild(addClauseBtn);
            info.appendChild(ctorPane);

            const rawPane = document.createElement('span');
            rawPane.className = 'flow-raw-pane';
            conditionInput = document.createElement('textarea');
            conditionInput.rows = 3;
            conditionInput.className = 'flow-condition-input';
            conditionInput.setAttribute('list', 'varsList');
            conditionInput.value = pending ? '' : (edge.label ?? '');
            conditionInput.title = 'Условие перехода (выражение)';
            conditionInput.addEventListener('input', syncPreview);
            rawPane.appendChild(conditionInput);
            info.appendChild(rawPane);
            info.appendChild(preview);

            const setCondMode = mode => {
                condMode = mode;
                ctorPane.hidden = mode !== 'constructor';
                rawPane.hidden = mode !== 'raw';
                ctorBtn.classList.toggle('active', mode === 'constructor');
                rawBtn.classList.toggle('active', mode === 'raw');
                syncPreview();
            };
            ctorBtn.addEventListener('click', () => setCondMode('constructor'));
            rawBtn.addEventListener('click', () => setCondMode('raw'));
            renderClauses();
            setCondMode(condMode);
        }

        const targetSelect = document.createElement('select');
        targetSelect.className = 'flow-target-select';
        targetSelect.title = isSceneEdge ? 'Целевая сцена' : 'Целевая группа';
        for (const key of targetOptions)
            targetSelect.appendChild(new Option(key, key));
        if (currentTarget && ![...targetSelect.options].some(o => o.value === String(currentTarget)))
            targetSelect.appendChild(new Option(`${currentTarget} ⚠`, String(currentTarget)));
        targetSelect.value = String(currentTarget ?? '');
        info.appendChild(targetSelect);

        const errorEl = document.createElement('span');
        errorEl.className = 'flow-info-error';
        errorEl.hidden = true;
        info.appendChild(errorEl);

        const fail = message => {
            errorEl.textContent = message;
            errorEl.hidden = false;
        };

        const apply = () => {
            const newTarget = targetSelect.value;
            if (isIf) {
                let condition = null;
                if (condMode === 'constructor') {
                    if (ctorModel.clauses.some(c => !c.right.source && String(c.right.value ?? '').trim() === '')) {
                        fail('Укажите значение справа в каждом условии конструктора');
                        return;
                    }
                    try {
                        condition = buildCondition(ctorModel);
                    } catch (error) {
                        fail(error.message);
                        return;
                    }
                } else {
                    condition = conditionInput.value.trim();
                }
                const problem = this.validateCondition(condition);
                if (problem) {
                    fail(`Некорректное условие: ${problem}`);
                    if (condMode === 'raw')
                        conditionInput.focus();
                    return;
                }
                if (pending) {
                    this.pendingEdge = null;
                    this.hideInfo();
                    this.onCreateIf(fromKey, newTarget, condition);
                } else {
                    this.onEditEdgeCondition(edge, condition);
                    if (String(newTarget) !== String(currentTarget))
                        this.onRetargetEdge(edge, newTarget);
                }
            } else if (String(newTarget) !== String(currentTarget)) {
                this.onRetargetEdge(edge, newTarget);
            }
        };

        const applyBtn = document.createElement('button');
        applyBtn.textContent = pending ? 'Создать связь' : 'Применить';
        applyBtn.addEventListener('click', apply);
        info.appendChild(applyBtn);

        if (pending) {
            const cancelBtn = document.createElement('button');
            cancelBtn.textContent = 'Отмена';
            cancelBtn.addEventListener('click', () => {
                this.hideInfo();
                this.sync();
            });
            info.appendChild(cancelBtn);
        } else {
            const openBtn = document.createElement('button');
            openBtn.textContent = 'Открыть карточку';
            openBtn.addEventListener('click', () => this.onOpenGroup(fromKey));
            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'danger';
            deleteBtn.textContent = 'Удалить действие';
            deleteBtn.addEventListener('click', () => this.deleteSelectedEdge());
            info.append(openBtn, deleteBtn);
        }

        const closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        closeBtn.title = 'Закрыть';
        closeBtn.addEventListener('click', () => {
            this.hideInfo();
            if (pending)
                this.sync();
        });
        info.appendChild(closeBtn);

        info.classList.remove('hidden');
        if (condMode === 'raw') {
            conditionInput?.focus();
            conditionInput?.select?.();
        }
        conditionInput?.addEventListener('keydown', event => {
            // Textarea: plain Enter is a newline; Ctrl/Cmd+Enter applies.
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                apply();
            }
        });
    }

    // Node inspector, split into explicit sections:
    // - «Название»: group key, rename/delete group
    // - «Действия»: action list (click selects and shows the form here,
    //   transitions open the edge inspector), per-action delete, and
    //   adding a new action to the group
    // - «Автоматический переход»: the implicit fall-through to the next
    //   group as a link opening that group in the graph, plus explicit
    //   transitions and creation of new ones (target group select +
    //   «+ goto» / «+ if…» buttons)
    showNodeInfo(key, selectedActionIndex = -1) {
        if (this.pendingEdge)
            return;

        const data = this.getData() ?? {};
        const node = this.graph.nodes.find(candidate => String(candidate.key) === String(key));
        if (!node) {
            this.hideInfo();
            return;
        }
        const groupIndex = node.index;
        const group = data.groups?.[groupIndex] ?? null;

        let effectiveIndex = selectedActionIndex;
        if ((effectiveIndex === undefined || effectiveIndex < 0)
            && data.cursor?.groupIndex === groupIndex)
            effectiveIndex = data.cursor.actionIndex ?? -1;
        if (group && effectiveIndex >= group.actions.length)
            effectiveIndex = group.actions.length - 1;

        this._infoMode = 'node';
        this._openNodeInfo = { key: String(key), actionIndex: effectiveIndex };

        const info = this.$info;
        info.innerHTML = '';
        this.selectedEdge = null;

        const makeSection = title => {
            const section = document.createElement('span');
            section.className = 'flow-node-section';
            const heading = document.createElement('span');
            heading.className = 'flow-node-section-title';
            heading.textContent = title;
            section.appendChild(heading);
            info.appendChild(section);
            return section;
        };

        // --- Название ---
        const nameSection = makeSection('Название');
        const head = document.createElement('span');
        head.className = 'flow-info-label';
        head.textContent = `Группа [${key}]`;
        nameSection.appendChild(head);

        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'mini-btn';
        renameBtn.textContent = 'Переименовать';
        renameBtn.title = 'Переименовать группу';
        renameBtn.addEventListener('click', () => this.onRenameGroup(groupIndex));
        const deleteGroupBtn = document.createElement('button');
        deleteGroupBtn.type = 'button';
        deleteGroupBtn.className = 'mini-btn danger';
        deleteGroupBtn.textContent = 'Удалить группу';
        deleteGroupBtn.title = 'Удалить группу со всеми действиями';
        deleteGroupBtn.addEventListener('click', () => this.onDeleteGroup(groupIndex));
        nameSection.append(renameBtn, deleteGroupBtn);

        // --- Действия ---
        const actionsSection = makeSection('Действия');
        if (group?.actions?.length) {
            group.actions.forEach((action, actionIndex) => {
                const row = document.createElement('span');
                row.className = 'flow-node-action-row';

                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'stage-chip'
                    + (actionIndex === effectiveIndex ? ' active' : '');
                chip.textContent = `${actionIndex + 1}. ${action.name}`;
                chip.title = action.name === 'if'
                    ? `если ${this.humanize(action.args[0])}`
                    : action.name;
                chip.addEventListener('click', () => {
                    this.onSelectAction(key, actionIndex);
                    if (TRANSITION_ACTIONS.has(action.name)) {
                        if (!this.selectEdgeBySourceAction(groupIndex, actionIndex))
                            this.onStatusMessage('Переход для этого действия не найден в графе');
                    } else {
                        this.showNodeInfo(key, actionIndex);
                    }
                });

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'mini-btn flow-node-action-delete danger';
                delBtn.textContent = '✕';
                delBtn.title = `Удалить действие "${action.name}"`;
                delBtn.addEventListener('click', () =>
                    this.onDeleteAction(groupIndex, actionIndex));

                row.append(chip, delBtn);
                actionsSection.appendChild(row);
            });

            const selected = effectiveIndex >= 0 ? group.actions[effectiveIndex] : null;
            if (selected && TRANSITION_ACTIONS.has(selected.name)) {
                const hintEl = document.createElement('span');
                hintEl.className = 'flow-node-action-hint';
                hintEl.textContent = 'Переход правится в инспекторе ребра (клик по действию открывает его).';
                actionsSection.appendChild(hintEl);
            } else if (selected) {
                const formBox = document.createElement('span');
                formBox.className = 'flow-node-action-form';
                const formHead = document.createElement('span');
                formHead.className = 'flow-info-label';
                formHead.textContent = `Действие: ${selected.name}`;
                const formInner = document.createElement('span');
                formBox.append(formHead, formInner);
                renderActionForm(formInner, {
                    action: selected,
                    descriptor: data.descriptor,
                    ast: { groups: data.groups ?? [] },
                    onChange: args => this.onApplyActionArgs(groupIndex, effectiveIndex, args),
                });
                actionsSection.appendChild(formBox);
            }
        } else {
            const emptyHint = document.createElement('span');
            emptyHint.className = 'flow-node-action-hint';
            emptyHint.textContent = 'В группе пока нет действий';
            actionsSection.appendChild(emptyHint);
        }

        // Add a new action to this group (appended at the end, then
        // selected so its form opens right away).
        const addRow = document.createElement('span');
        addRow.className = 'flow-node-add-action-row';
        const addSelect = document.createElement('select');
        addSelect.className = 'flow-node-add-action-select';
        addSelect.title = 'Действие для добавления в группу';
        const byCategory = paletteByCategory();
        for (const category of ACTION_CATEGORIES) {
            const names = byCategory[category] ?? [];
            if (!names.length)
                continue;
            const optgroup = document.createElement('optgroup');
            optgroup.label = category;
            for (const name of names)
                optgroup.appendChild(new Option(describeAction(name)?.title ?? name, name));
            addSelect.appendChild(optgroup);
        }
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'mini-btn';
        addBtn.textContent = '+ Действие';
        addBtn.title = 'Добавить действие в конец группы';
        addBtn.addEventListener('click', () => {
            if (!addSelect.value)
                return;
            const insertedIndex = this.onInsertAction(groupIndex, addSelect.value);
            if (typeof insertedIndex === 'number' && insertedIndex >= 0)
                this.showNodeInfo(key, insertedIndex);
        });
        const addLabel = document.createElement('span');
        addLabel.textContent = 'Добавить в группу:';
        addRow.append(addLabel, addSelect, addBtn);
        actionsSection.appendChild(addRow);

        // --- Автоматический переход ---
        const transitionSection = makeSection('Автоматический переход');
        const implicit = this.graph.edges.find(edge =>
            edge.from === groupIndex && edge.kind === EDGE_KINDS.IMPLICIT);
        if (implicit) {
            const nextKey = String(implicit.to);
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'mini-btn flow-implicit-open-btn';
            openBtn.textContent = `Следующая группа: [${nextKey}]`;
            openBtn.title = 'Открыть следующую группу в графе';
            openBtn.addEventListener('click', () => {
                this.onSelectGroup(nextKey);
                this.showNodeInfo(nextKey);
                this.fitToKey(nextKey);
            });
            const autoLabel = document.createElement('span');
            autoLabel.textContent = 'Без явного перехода выполнение само идёт в:';
            transitionSection.append(autoLabel, openBtn);
        } else {
            const noAuto = document.createElement('span');
            noAuto.className = 'flow-node-action-hint';
            noAuto.textContent = groupIndex >= this.graph.nodes.length - 1
                ? 'Нет: это последняя группа сцены'
                : 'Нет: группа завершается явным переходом или end()';
            transitionSection.appendChild(noAuto);
        }

        const explicitLabel = document.createElement('span');
        explicitLabel.className = 'flow-node-subsection-label';
        explicitLabel.textContent = 'Явные переходы:';
        transitionSection.appendChild(explicitLabel);

        const outgoing = this.graph.edges.filter(edge =>
            String(this.groupKeyOfIndex(edge.from)) === String(key)
            && edge.kind !== EDGE_KINDS.IMPLICIT);

        if (!outgoing.length) {
            const noExplicit = document.createElement('span');
            noExplicit.className = 'flow-node-action-hint';
            noExplicit.textContent = 'нет';
            transitionSection.appendChild(noExplicit);
        }
        for (const edge of outgoing) {
            const row = document.createElement('span');
            row.className = 'flow-node-edge-row';

            // Single edit path for transitions: the caption is a button
            // opening the edge inspector (condition, target, delete there).
            const caption = document.createElement('button');
            caption.type = 'button';
            caption.className = 'mini-btn flow-edge-open-btn';
            const edgeTarget = edge.targetKey ?? edge.sceneKey ?? edge.to ?? '';
            caption.textContent = edge.kind === EDGE_KINDS.IF
                ? `если ${this.humanize(edge.label)} → [${edgeTarget}]`
                : `${KIND_TITLES[edge.kind] ?? edge.kind} → [${edgeTarget}]`;
            caption.title = 'Открыть переход';
            caption.addEventListener('click', () => this.selectEdge(edge));
            row.appendChild(caption);
            transitionSection.appendChild(row);
        }

        // New explicit transition: the select picks the TARGET group the
        // «+ goto» / «+ if…» buttons will point at.
        const createRow = document.createElement('span');
        createRow.className = 'flow-node-create-transition-row';
        const targetLabel = document.createElement('span');
        targetLabel.textContent = 'Новая связь в группу:';
        const targetSelect = document.createElement('select');
        targetSelect.className = 'flow-target-select';
        targetSelect.title = 'Целевая группа нового перехода';
        for (const candidate of this.graph.nodes) {
            if (String(candidate.key) !== String(key))
                targetSelect.appendChild(new Option(String(candidate.key), String(candidate.key)));
        }
        const gotoBtn = document.createElement('button');
        gotoBtn.textContent = '+ goto';
        gotoBtn.title = 'Добавить безусловный переход в выбранную группу';
        gotoBtn.addEventListener('click', () => {
            if (targetSelect.value)
                this.onCreateGoto(key, targetSelect.value);
        });
        const ifBtn = document.createElement('button');
        ifBtn.textContent = '+ if…';
        ifBtn.title = 'Добавить условный переход в выбранную группу';
        ifBtn.addEventListener('click', () => {
            if (!targetSelect.value)
                return;
            this.pendingEdge = { sourceKey: key, targetKey: targetSelect.value };
            this.showEdgeInspector({ pending: this.pendingEdge });
        });
        createRow.append(targetLabel, targetSelect, gotoBtn, ifBtn);
        transitionSection.appendChild(createRow);

        info.classList.remove('hidden');
    }

    // Highlight the node of the group currently selected on the stage,
    // without rebuilding the graph (pan/zoom survive cursor moves).
    setActiveGroup(key) {
        for (const [nodeKey, nodeId] of this.nodeKeyToId) {
            const el = document.getElementById(`node-${nodeId}`);
            el?.classList.toggle('flow-active', String(nodeKey) === String(key));
        }
    }

    // Fit all nodes into the canvas (fallback when the target node is missing).
    fit() {
        if (!this.editor)
            return;
        const canvas = this.$canvas;
        const nodes = [...canvas.querySelectorAll('.drawflow-node')];
        if (!nodes.length || !canvas.clientWidth)
            return;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const el of nodes) {
            minX = Math.min(minX, el.offsetLeft);
            minY = Math.min(minY, el.offsetTop);
            maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth);
            maxY = Math.max(maxY, el.offsetTop + el.offsetHeight);
        }
        if (!Number.isFinite(minX))
            return;

        const bw = Math.max(maxX - minX, 1);
        const bh = Math.max(maxY - minY, 1);
        const scale = Math.min(canvas.clientWidth / bw, canvas.clientHeight / bh, 1);
        const editor = this.editor;
        editor.zoom = scale;
        editor.zoom_last_value = scale;
        editor.canvas_x = 16 - minX * scale;
        editor.canvas_y = 16 - minY * scale;
        editor.precanvas.style.transform =
            `translate(${editor.canvas_x}px, ${editor.canvas_y}px) scale(${scale})`;
    }

    // Center one node at a readable scale (docked panel: fitting ALL
    // groups would shrink them to dots — show the cursor's neighbourhood
    // and let the user pan from there).
    fitToKey(key) {
        if (!this.editor || !this.$canvas.clientWidth)
            return;
        const nodeId = this.nodeKeyToId.get(String(key));
        const el = nodeId !== undefined ? document.getElementById(`node-${nodeId}`) : null;
        if (!el)
            return this.fit();

        const scale = Math.min(1, (this.$canvas.clientWidth - 32) / Math.max(el.offsetWidth, 1));
        const editor = this.editor;
        editor.zoom = scale;
        editor.zoom_last_value = scale;
        editor.canvas_x = this.$canvas.clientWidth / 2 - (el.offsetLeft + el.offsetWidth / 2) * scale;
        editor.canvas_y = this.$canvas.clientHeight / 2 - (el.offsetTop + el.offsetHeight / 2) * scale;
        editor.precanvas.style.transform =
            `translate(${editor.canvas_x}px, ${editor.canvas_y}px) scale(${scale})`;
    }

    // Open the inspector for the edge produced by a specific source action
    // (timeline transition badges call this).
    selectEdgeBySourceAction(groupIndex, actionIndex) {
        const data = this.getData();
        if (!data)
            return false;
        const group = data.groups?.[groupIndex];
        if (!group)
            return false;
        const edge = this.graph.edges.find(candidate =>
            candidate.from === groupIndex
            && candidate.kind !== EDGE_KINDS.IMPLICIT
            && resolveEdgeAction(group, candidate) === actionIndex);
        if (!edge)
            return false;
        this.setActiveGroup(this.groupKeyOfIndex(groupIndex));
        this.selectEdge(edge);
        return true;
    }

    deleteSelectedEdge() {
        const edge = this.selectedEdge;
        if (!edge || edge.kind === EDGE_KINDS.IMPLICIT) return;
        this.selectEdge(null);
        this.onDeleteEdgeAction(edge);
    }

    selectEdgeByPorts({ output_id, output_class }) {
        const edge = this.edgeByPort.get(`${output_id}|${output_class}`);
        if (edge) this.selectEdge(edge);
    }

    groupKeyOfIndex(index) {
        return this.graph.nodes[index]?.key ?? String(index);
    }

    handleConnectionCreated({ output_id, output_class, input_id }) {
        if (this.syncing) return;

        const sourceKey = this.nodeIdToKey.get(Number(output_id));
        const targetKey = this.nodeIdToKey.get(Number(input_id));
        if (sourceKey === undefined || targetKey === undefined) {
            this.onStatusMessage('Переходы рисуются между группами сцены');
            this.sync();
            return;
        }
        if (sourceKey === targetKey) {
            this.onStatusMessage('Петля внутри группы не создаётся');
            this.sync();
            return;
        }
        if (output_class !== 'output_1' && !/^output_\d+$/.test(output_class)) {
            this.sync();
            return;
        }

        const portIndex = Number(output_class.slice('output_'.length));
        if (portIndex > 1) {
            // No prompt(): open the edge inspector to enter the condition
            // (works the same on touch, keeps the scene/graph in view).
            this.pendingEdge = { sourceKey, targetKey };
            this.showEdgeInspector({ pending: this.pendingEdge });
        } else {
            this.onCreateGoto(sourceKey, targetKey);
        }
    }

    handleConnectionRemoved({ output_id, output_class }) {
        if (this.syncing) return;
        const edge = this.edgeByPort.get(`${output_id}|${output_class}`);
        if (!edge) return;
        if (edge.kind === EDGE_KINDS.IMPLICIT) {
            this.sync(); // derived edge: put the wire back
            return;
        }
        this.onDeleteEdgeAction(edge);
    }

    renderNodeHtml({ node, summary, brokenTargets, ifCount }) {
        const badges = [];
        if (node.hasEnd) badges.push('<span class="flow-badge end">end</span>');
        for (const broken of brokenTargets)
            badges.push(`<span class="flow-badge broken">⚠ ${escapeHtml(broken)}</span>`);

        return `<div class="flow-node${node.hasEnd ? ' flow-node-exit' : ''}">
            <div class="flow-node-key">[${escapeHtml(node.key)}]</div>
            <div class="flow-node-summary">${escapeHtml(summary)}</div>
            <div class="flow-node-badges">${badges.join('')}${ifCount
                ? `<span class="flow-badge if">×${ifCount} if</span>` : ''}</div>
        </div>`;
    }

    buildSummary(group) {
        const source = group.actions.find(action => SUMMARY_SOURCES.includes(action.name));
        if (!source)
            return group.actions.length ? `${group.actions.length} экшн(ов)` : 'пусто';
        const text = source.args.find(arg => typeof arg === 'string' && arg.length > 0)
            ?? source.args[1] ?? '';
        return String(text).length > 42 ? `${String(text).slice(0, 39)}…` : String(text);
    }

    placeLabels() {
        for (const span of this.labels) span.remove();
        this.labels = [];

        for (const edge of this.graph.edges) {
            if (edge.kind !== EDGE_KINDS.IF || edge.dfOut === undefined) continue;
            // Scope to this canvas: a document-wide query could hit
            // paths of a different graph instance.
            const path = this.$canvas.querySelector(
                `.connection.node_out_node-${edge.dfOut}.output_${edge.port} path.main-path`);
            if (!path) continue;
            const box = path.getBBox();

            const span = document.createElement('span');
            span.className = 'flow-edge-label';
            span.textContent = this.humanize(edge.label);
            span.title = `${edge.label} — кликните, чтобы изменить условие`;
            span.style.left = `${box.x + box.width / 2}px`;
            span.style.top = `${box.y + box.height / 2}px`;
            span.style.cursor = 'pointer';
            span.addEventListener('pointerdown', event => event.stopPropagation());
            span.addEventListener('click', event => {
                event.stopPropagation();
                this.selectEdge(edge);
            });
            this.editor.precanvas.appendChild(span);
            this.labels.push(span);
        }
    }

    sync() {
        if (!this.editor) return;

        this.syncing = true;
        try {
            this.editor.clear();
            this.nodeIdToKey.clear();
            this.nodeKeyToId.clear();
            this.edgeByPort.clear();
            for (const span of this.labels) span.remove();
            this.labels = [];
            // Rebuilds happen after every AST edit; reopen the node
            // inspector afterwards so an action form being edited in it
            // survives the sync instead of vanishing on first change.
            const preserveNode = this._infoMode === 'node' ? this._openNodeInfo : null;
            this.selectEdge(null);

            const data = this.getData();
            if (!data) return;
            const { graph, groups } = data;
            this.graph = graph;

            const layout = layoutGraph(graph);
            const saved = this.loadSavedPositions();
            const ifCounts = new Map();
            for (const edge of graph.edges) {
                if (edge.kind !== EDGE_KINDS.IF) continue;
                const key = this.groupKeyOfIndex(edge.from);
                ifCountSet(ifCounts, key);
            }

            for (let i = 0; i < graph.nodes.length; ++i) {
                const node = graph.nodes[i];
                const position = saved[node.key] ?? layout.positions[node.key];
                const brokenTargets = graph.edges
                    .filter(edge => edge.from === i && edge.broken && edge.targetKey)
                    .map(edge => edge.targetKey);
                const html = this.renderNodeHtml({
                    node,
                    summary: groups[i] ? this.buildSummary(groups[i]) : '',
                    brokenTargets,
                    ifCount: ifCounts.get(node.key) ?? 0,
                });
                const nodeId = this.editor.addNode(
                    'group', 1, 1 + (ifCounts.get(node.key) ?? 0),
                    position.x, position.y, 'flow-group-node',
                    { key: node.key }, html);
                this.nodeIdToKey.set(Number(nodeId), node.key);
                this.nodeKeyToId.set(String(node.key), Number(nodeId));
            }

            if (data.selectedGroupKey !== undefined)
                this.setActiveGroup(data.selectedGroupKey);

            const nextIfPort = new Map(); // source key -> next free if port (from 2)
            const idByKey = new Map([...this.nodeIdToKey].map(([id, key]) => [key, id]));
            for (const edge of graph.edges) {
                if (edge.to === null) continue;
                const outKey = this.groupKeyOfIndex(edge.from);
                const outId = idByKey.get(outKey);
                const inId = idByKey.get(edge.to);
                if (outId === undefined || inId === undefined) continue;

                let port = 1;
                if (edge.kind === EDGE_KINDS.IF) {
                    port = nextIfPort.get(outKey) ?? 2;
                    nextIfPort.set(outKey, port + 1);
                }
                this.editor.addConnection(outId, inId, `output_${port}`, 'input_1');
                this.edgeByPort.set(`${outId}|output_${port}`, edge);
                edge.dfOut = outId;
                edge.port = port;
            }

            if (preserveNode?.key)
                this.showNodeInfo(preserveNode.key, preserveNode.actionIndex);
        } finally {
            this.syncing = false;
        }

        requestAnimationFrame(() => this.placeLabels());
    }
}

function ifCountSet(map, key) {
    map.set(key, (map.get(key) ?? 0) + 1);
}
