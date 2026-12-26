import Drawflow from '#/lib/drawflow/drawflow.js';
import { EDGE_KINDS, resolveEdgeAction } from '#/lib/flow/flow-graph.js';
import { layoutGraph } from '#/lib/flow/flow-layout.js';
import { ExpressionsParser } from '#/lib/expressions/expressions.js';
import { humanizeCondition } from '#/lib/expressions/humanize.js';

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
        this.onStatusMessage = onStatusMessage;

        this.editor = null;
        this.visible = false;
        this.syncing = false;

        this.graph = { nodes: [], edges: [] };
        this.nodeIdToKey = new Map();
        this.nodeKeyToId = new Map();
        this.edgeByPort = new Map(); // "outNodeId|output_N" -> edge
        this.selectedEdge = null;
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
        if (isIf) {
            conditionInput = document.createElement('input');
            conditionInput.type = 'text';
            conditionInput.className = 'flow-condition-input';
            conditionInput.placeholder = 'ans1 == "4"';
            conditionInput.setAttribute('list', 'varsList');
            conditionInput.value = pending ? '' : (edge.label ?? '');
            conditionInput.title = 'Условие перехода (выражение)';
            info.appendChild(conditionInput);

            const preview = document.createElement('span');
            preview.className = 'flow-condition-preview';
            const updatePreview = () =>
                preview.textContent = conditionInput.value
                    ? `— если ${this.humanize(conditionInput.value)}`
                    : '';
            updatePreview();
            conditionInput.addEventListener('input', updatePreview);
            info.appendChild(preview);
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
                const condition = conditionInput.value.trim();
                const problem = this.validateCondition(condition);
                if (problem) {
                    fail(`Некорректное условие: ${problem}`);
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
        conditionInput?.focus();
        conditionInput?.select?.();
        conditionInput?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                apply();
            }
        });
    }

    // Node inspector: outgoing transitions (click opens the edge
    // inspector) and group actions (click moves the stage cursor).
    showNodeInfo(key) {
        if (this.pendingEdge)
            return;
        const info = this.$info;
        info.innerHTML = '';
        this.selectedEdge = null;

        const head = document.createElement('span');
        head.className = 'flow-info-label';
        head.textContent = `Группа [${key}]`;
        info.appendChild(head);

        const outgoing = this.graph.edges.filter(edge =>
            String(this.groupKeyOfIndex(edge.from)) === String(key)
            && edge.kind !== EDGE_KINDS.IMPLICIT);

        for (const edge of outgoing) {
            const row = document.createElement('span');
            row.className = 'flow-node-edge-row';

            const caption = document.createElement('span');
            const edgeTarget = edge.targetKey ?? edge.sceneKey ?? edge.to ?? '';
            caption.textContent = edge.kind === EDGE_KINDS.IF
                ? `если ${this.humanize(edge.label)} → [${edgeTarget}]`
                : `${KIND_TITLES[edge.kind] ?? edge.kind} → [${edgeTarget}]`;
            row.appendChild(caption);

            if (edge.kind === EDGE_KINDS.IF) {
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'flow-condition-input';
                input.setAttribute('list', 'varsList');
                input.value = edge.label ?? '';
                input.title = 'Условие перехода';
                const applyBtn = document.createElement('button');
                applyBtn.textContent = 'OK';
                applyBtn.title = 'Применить условие';
                applyBtn.addEventListener('click', () => {
                    const problem = this.validateCondition(input.value);
                    if (problem) {
                        this.onStatusMessage(`Некорректное условие: ${problem}`);
                        return;
                    }
                    this.onEditEdgeCondition(edge, input.value.trim());
                });
                row.append(input, applyBtn);
            }

            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'danger';
            deleteBtn.textContent = '✕';
            deleteBtn.title = 'Удалить переход';
            deleteBtn.addEventListener('click', () => {
                this.onDeleteEdgeAction(edge);
                this.hideInfo();
            });
            row.appendChild(deleteBtn);
            info.appendChild(row);
        }

        // Group actions: clicking one moves the stage cursor there, where
        // the scene inspector shows its full form (incl. setVar & co).
        const node = this.graph.nodes.find(candidate => String(candidate.key) === String(key));
        const group = node ? (this.getData()?.groups?.[node.index] ?? null) : null;
        if (group?.actions?.length) {
            const listLabel = document.createElement('span');
            listLabel.textContent = 'Действия группы:';
            info.appendChild(listLabel);
            group.actions.forEach((action, actionIndex) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'stage-chip';
                chip.textContent = `${actionIndex + 1}. ${action.name}`;
                chip.title = action.name === 'if'
                    ? `если ${this.humanize(action.args[0])}`
                    : action.name;
                chip.addEventListener('click', () => this.onSelectAction(key, actionIndex));
                info.appendChild(chip);
            });
        }

        const targetSelect = document.createElement('select');
        targetSelect.className = 'flow-target-select';
        targetSelect.title = 'Целевая группа нового перехода';
        for (const node of this.graph.nodes) {
            if (String(node.key) !== String(key))
                targetSelect.appendChild(new Option(String(node.key), String(node.key)));
        }
        info.appendChild(targetSelect);

        const gotoBtn = document.createElement('button');
        gotoBtn.textContent = '+ goto';
        gotoBtn.addEventListener('click', () => {
            if (targetSelect.value)
                this.onCreateGoto(key, targetSelect.value);
        });
        const ifBtn = document.createElement('button');
        ifBtn.textContent = '+ if…';
        ifBtn.addEventListener('click', () => {
            if (!targetSelect.value)
                return;
            this.pendingEdge = { sourceKey: key, targetKey: targetSelect.value };
            this.showEdgeInspector({ pending: this.pendingEdge });
        });
        info.append(gotoBtn, ifBtn);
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

            for (let i = 0; i < graph.nodes.length; i++) {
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
        } finally {
            this.syncing = false;
        }

        requestAnimationFrame(() => this.placeLabels());
    }
}

function ifCountSet(map, key) {
    map.set(key, (map.get(key) ?? 0) + 1);
}
