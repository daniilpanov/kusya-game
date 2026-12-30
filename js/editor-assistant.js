import { Utils } from '#/utils.js';

// AI assistant panel: chats with the server-side assistant API
// (/api/games/{id}/assistant/...), which drives an ephemeral OpenCode run
// scoped to the selected game's files. The panel is bound to the editor's
// current game; switching games resets the chat (and resumes tracking an
// already running assistant process for the new game, if any).

export class EditorAssistant {
    constructor({ getGameId, hasUnsavedChanges, onFilesChanged, canRun }) {
        this.getGameId = getGameId;
        this.hasUnsavedChanges = hasUnsavedChanges ?? (() => false);
        this.onFilesChanged = onFilesChanged ?? (async () => {});
        // Runs edit the sketch only, which needs a dev version first.
        this.canRun = canRun ?? (() => true);

        this.gameId = null;
        this.runId = null;
        this.cursor = 0;
        this.running = false;
        this.pollTimer = null;
        this.textBubbles = new Map();
        this.toolLines = new Map();
        this.sessions = [];
        this.activeSessionId = null;
        this.mode = 'general';
        this.blocked = false;

        this.$toggleBtn = document.getElementById('assistantToggleBtn');
        this.$panel = document.getElementById('assistantPanel');
        this.$closeBtn = document.getElementById('assistantCloseBtn');
        this.$gameLabel = document.getElementById('assistantGameLabel');
        this.$log = document.getElementById('assistantLog');
        this.$status = document.getElementById('assistantStatus');
        this.$input = document.getElementById('assistantInput');
        this.$sendBtn = document.getElementById('assistantSendBtn');
        this.$stopBtn = document.getElementById('assistantStopBtn');
        this.$rollbackBtn = document.getElementById('assistantRollbackBtn');
        this.$webToggle = document.getElementById('assistantWebToggle');
        this.$modeButtons = this.$panel?.querySelectorAll('#assistantModeGroup button') ?? [];
        this.$attachBtn = document.getElementById('assistantAttachBtn');
        this.$fileInput = document.getElementById('assistantFileInput');
        this.$tabs = document.getElementById('assistantTabs');
        this.$newTabBtn = document.getElementById('assistantNewTabBtn');

        this.$toggleBtn?.addEventListener('click', () => this.toggle());
        this.$closeBtn?.addEventListener('click', () => this.close());
        this.$sendBtn?.addEventListener('click', () => this.send().catch((e) => this.appendError(e.message)));
        this.$stopBtn?.addEventListener('click', () => this.stop().catch((e) => this.appendError(e.message)));
        this.$rollbackBtn?.addEventListener('click', () => this.rollback().catch((e) => this.appendError(e.message)));
        this.$newTabBtn?.addEventListener('click', () => this.createSession().catch((e) => this.appendError(e.message)));
        this.$modeButtons.forEach((btn) => btn.addEventListener('click', () => this.setMode(btn.dataset.mode)));
        this.$attachBtn?.addEventListener('click', () => this.$fileInput?.click());
        this.$fileInput?.addEventListener('change', () => {
            const file = this.$fileInput.files?.[0];
            this.$fileInput.value = '';
            if (file)
                this.uploadImport(file).catch((e) => this.appendError(e.message));
        });
        this.$input?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                this.send().catch((e) => this.appendError(e.message));
            }
        });
        this.updateButtons();
    }

    apiBase() {
        return `/api/games/${encodeURIComponent(this.gameId)}/assistant`;
    }

    bindGame(gameId) {
        if (gameId === this.gameId) {
            // Same game reloaded (editor reloads it after start-dev,
            // confirm, publish, ...): tier-dependent button states may
            // have changed — refresh them instead of staying stale
            // until the next page reload.
            this.updateButtons();
            return;
        }
        this.stopPolling();
        this.gameId = gameId || null;
        this.runId = null;
        this.cursor = 0;
        this.running = false;
        this.textBubbles.clear();
        this.toolLines.clear();
        if (this.$log)
            this.$log.innerHTML = '';
        if (this.$gameLabel)
            this.$gameLabel.textContent = this.gameId ? `· ${this.gameId}` : '';
        this.showStatus(null);
        this.sessions = [];
        this.activeSessionId = null;
        this.renderTabs();
        this.updateButtons();
        if (this.gameId)
            this.loadSessions().catch(() => {});
    }

    async loadSessions() {
        const data = await Utils.fetchJSON(`${this.apiBase()}/sessions`);
        this.sessions = data.sessions ?? [];
        const runningSession = this.sessions.find((s) => s.activeRunId);
        const initialId = runningSession?.id ?? data.activeSessionId ?? this.sessions[0]?.id;
        if (initialId)
            await this.switchSession(initialId, { activate: false });
        else
            this.renderTabs();
    }

    async switchSession(sessionId, { activate = true } = {}) {
        if (activate)
            await Utils.fetchJSON(`${this.apiBase()}/sessions/${encodeURIComponent(sessionId)}/activate`, { method: 'POST' });
        this.stopPolling();
        this.activeSessionId = sessionId;
        this.runId = null;
        this.cursor = 0;
        this.running = false;
        this.textBubbles.clear();
        this.toolLines.clear();
        if (this.$log)
            this.$log.innerHTML = '';
        this.$rollbackBtn?.classList.add('hidden');
        this.showStatus(null);
        this.renderTabs();
        this.updateButtons();

        const history = await Utils.fetchJSON(`${this.apiBase()}/sessions/${encodeURIComponent(sessionId)}/history`);
        for (const event of history.events ?? [])
            this.renderEvent(event);
        if (history.activeRunId) {
            this.runId = history.activeRunId;
            this.cursor = history.activeCursor ?? 0;
            this.running = true;
            this.appendSystem('Выполняется ранее запущенный ассистент — показываю его ход.');
            this.showStatus('Выполняется…');
            this.updateButtons();
            this.schedulePoll(0);
        }
    }

    async createSession() {
        const data = await Utils.fetchJSON(`${this.apiBase()}/sessions`, { method: 'POST', body: {} });
        this.sessions = data.sessions ?? this.sessions;
        if (data.activeSessionId)
            await this.switchSession(data.activeSessionId, { activate: false });
    }

    async renameSession(session) {
        const title = prompt('Название чата', session.title);
        if (!title?.trim())
            return;
        const data = await Utils.fetchJSON(`${this.apiBase()}/sessions/${encodeURIComponent(session.id)}/rename`, { method: 'POST', body: { title: title.trim() } });
        this.sessions = data.sessions ?? this.sessions;
        this.renderTabs();
    }

    async deleteSession(session) {
        if (!confirm(`Закрыть чат «${session.title}»?\nИстория чата будет удалена.`))
            return;
        const data = await Utils.fetchJSON(`${this.apiBase()}/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
        this.sessions = data.sessions ?? [];
        const nextId = data.activeSessionId ?? this.sessions[0]?.id;
        if (nextId)
            await this.switchSession(nextId, { activate: false });
        else {
            this.activeSessionId = null;
            this.renderTabs();
        }
    }

    renderTabs() {
        if (!this.$tabs)
            return;
        this.$tabs.innerHTML = '';
        for (const session of this.sessions) {
            const tab = document.createElement('div');
            tab.className = 'assistant-tab'
                + (session.id === this.activeSessionId ? ' active' : '')
                + (session.activeRunId ? ' running' : '');
            tab.title = session.title;
            const titleEl = document.createElement('span');
            titleEl.className = 'assistant-tab-title';
            titleEl.textContent = session.title;
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'assistant-tab-close';
            closeBtn.textContent = '✕';
            closeBtn.title = 'Закрыть чат';
            tab.append(titleEl, closeBtn);
            tab.addEventListener('click', () => {
                if (session.id !== this.activeSessionId)
                    this.switchSession(session.id).catch((e) => this.appendError(e.message));
            });
            tab.addEventListener('dblclick', () => this.renameSession(session).catch((e) => this.appendError(e.message)));
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deleteSession(session).catch((err) => this.appendError(err.message));
            });
            this.$tabs.appendChild(tab);
        }
    }

    isOpen() {
        return this.$panel && !this.$panel.classList.contains('hidden');
    }

    toggle() {
        if (this.isOpen())
            this.close();
        else
            this.open();
    }

    open() {
        this.$panel?.classList.remove('hidden');
        this.$toggleBtn?.classList.add('active');
        this.$input?.focus();
    }

    close() {
        this.$panel?.classList.add('hidden');
        this.$toggleBtn?.classList.remove('active');
    }

    stopPolling() {
        if (this.pollTimer)
            clearTimeout(this.pollTimer);
        this.pollTimer = null;
    }

    schedulePoll(delay = 700) {
        this.stopPolling();
        this.pollTimer = setTimeout(() => this.poll().catch((e) => {
            this.running = false;
            this.appendError(e.message);
            this.showStatus(null);
            this.updateButtons();
        }), delay);
    }

    setMode(mode) {
        this.mode = mode;
        this.$modeButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.mode === mode));
    }

    async uploadImport(file) {
        if (!this.gameId)
            return;
        this.appendSystem(`Импортирую ${file.name}…`);
        const form = new FormData();
        form.append('file', file);
        const response = await fetch(`${this.apiBase()}/import`, { method: 'POST', body: form });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data?.success)
            throw new Error(data?.error || `Import failed: HTTP ${response.status}`);

        this.setMode('import');
        const isDocx = data.kind === 'docx';
        this.appendSystem(isDocx
            ? `Импортировано из docx: ${data.sourcePath} (картинок: ${(data.images ?? []).length}), манифест: ${data.manifestPath}. Текст запроса подставлен ниже — отредактируйте при необходимости и нажмите «Отправить».`
            : `Импортирован текст: ${data.sourcePath}. Текст запроса подставлен ниже — отредактируйте при необходимости и нажмите «Отправить».`);
        if (this.$input) {
            this.$input.value = isDocx
                ? 'Реализуй игру по импортированному документу: прочитай misc/source.md целиком и misc/import-manifest.json. Картинки уже извлечены в misc/imported/, плейсхолдеры [IMAGE n] в source.md — места вставки. Сравни импортированные картинки с уже существующими ассетами игры (имена и контекст): где та же — используй существующий файл, где новая — зарегистрируй импортированную в bg/ или sprites/ через descriptor. Построй сцены по структуре текста, сохранив порядок картинок. В финале перечисли переиспользованные и новые картинки.'
                : 'Реализуй игру по прикреплённому тексту misc/source.txt: прочитай его целиком, сравни с уже существующими ассетами игры (где картинка уже есть — используй существующий файл, где нужна новая — скажи об этом или скачай в интернет-режиме) и построй сцены по структуре текста. В финале опиши, что сделано.';
            this.$input.focus();
        }
    }

    isRunActive() {
        return !!this.running;
    }

    // File-manager/structure editing mode disables the whole panel:
    // while a modal owns editing, nothing can be sent to the assistant.
    setBlocked(blocked) {
        if (blocked === this.blocked)
            return;
        this.blocked = blocked;
        const controls = this.$panel?.querySelectorAll('button, input, select, textarea') ?? [];
        controls.forEach(el => {
            if (blocked) {
                el.dataset.prevDisabled = el.disabled ? '1' : '';
                el.disabled = true;
            } else {
                el.disabled = el.dataset.prevDisabled === '1';
                delete el.dataset.prevDisabled;
            }
        });
    }

    async send() {
        const text = this.$input?.value.trim() ?? '';
        if (!text || this.running || !this.gameId || this.blocked)
            return;
        if (this.hasUnsavedChanges()
            && !confirm('В редакторе есть несохранённые правки сцены. Ассистент работает с файлами на сервере и может их перезаписать. Продолжить без сохранения?'))
            return;

        this.appendUser(text);
        this.$input.value = '';
        this.running = true;
        this.$rollbackBtn?.classList.add('hidden');
        this.showStatus('Запуск ассистента…');
        this.updateButtons();

        try {
            const data = await Utils.fetchJSON(`${this.apiBase()}/runs`, { method: 'POST', body: { text, web: !!this.$webToggle?.checked, sessionId: this.activeSessionId, mode: this.mode } });
            this.runId = data.run.runId;
            this.cursor = 0;
            this.schedulePoll(300);
        } catch (error) {
            this.running = false;
            this.showStatus(null);
            this.appendError(error.message);
            this.updateButtons();
        }
    }

    async stop() {
        if (!this.runId || !this.running)
            return;
        this.showStatus('Останавливается…');
        await Utils.fetchJSON(`${this.apiBase()}/runs/${encodeURIComponent(this.runId)}/stop`, { method: 'POST' });
    }

    async rollback() {
        if (!this.runId)
            return;
        if (!confirm('Откатить изменения этого запуска ассистента? Файлы игры будут восстановлены из снапшота, сделанного перед запуском.'))
            return;
        await Utils.fetchJSON(`${this.apiBase()}/runs/${encodeURIComponent(this.runId)}/rollback`, { method: 'POST' });
        this.appendSystem('Изменения ассистента откачены (файлы восстановлены из снапшота).');
        this.$rollbackBtn?.classList.add('hidden');
        await this.notifyFilesChanged();
    }

    async poll() {
        if (!this.runId || !this.running)
            return;
        const data = await Utils.fetchJSON(`${this.apiBase()}/runs/${encodeURIComponent(this.runId)}/events?after=${this.cursor}`);
        for (const event of data.events ?? [])
            this.renderEvent(event);
        this.cursor = data.nextCursor ?? this.cursor;
        if (data.nextRunId && data.nextRunId !== this.runId) {
            // Validation errors spawned an automatic fix follow-up run
            // in the same chat session: keep following the chain.
            this.appendSystem('Автопроверка нашла ошибки — агент исправляет автоматически…');
            this.runId = data.nextRunId;
            this.cursor = 0;
            this.showStatus('Автопочинка…');
            this.updateButtons();
            this.schedulePoll(300);
            return;
        }
        if (data.done)
            await this.finish(data);
        else
            this.schedulePoll();
    }

    async finish(data) {
        this.running = false;
        this.updateButtons();

        // Final status + validation from the run resource.
        let run = null;
        try {
            run = (await Utils.fetchJSON(`${this.apiBase()}/runs/${encodeURIComponent(this.runId)}`)).run;
        } catch { /* events payload still carries the status */ }

        const status = run?.status ?? data.status;
        if (status === 'failed' || status === 'stopped') {
            if (data.errorNote && !this.$log?.textContent.includes(data.errorNote))
                this.appendError(data.errorNote);
            this.showStatus(status === 'stopped' ? 'Остановлено' : 'Запуск завершился с ошибкой');
        } else if (run?.validation && run.validation.valid === false) {
            const first = run.validation.errors?.[0];
            this.showStatus(first
                ? `Готово, но есть ошибки валидации: ${first.file ? `${first.file}: ` : ''}${first.message}`
                : 'Готово, но есть ошибки валидации игры');
        } else if (run?.validation?.warnings?.length) {
            const first = run.validation.warnings[0];
            const rest = run.validation.warnings.length - 1;
            this.showStatus(`Готово. Предупреждения валидатора (${run.validation.warnings.length}): ${first.file ? `${first.file}: ` : ''}${first.message}${rest > 0 ? ` и ещё ${rest}` : ''}`);
        } else {
            this.showStatus('Готово');
        }

        if (run?.snapshot === 'full')
            this.$rollbackBtn?.classList.remove('hidden');

        // A successful run edited the sketch: offer to play the result.
        if (status !== 'failed' && status !== 'stopped' && this.gameId) {
            const line = this.appendMessage('assistant-msg-system', '');
            line.append('Результат работы ассистента — в скетч-версии: ');
            const link = document.createElement('a');
            link.href = `/game/${encodeURIComponent(this.gameId)}/sketch`;
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'Посмотреть результат';
            line.appendChild(link);
        }

        // Files on disk may have changed under the editor: reload them.
        await this.notifyFilesChanged();
    }

    async notifyFilesChanged() {
        try {
            await this.onFilesChanged();
        } catch (error) {
            this.appendError(`Не удалось перечитать файлы игры: ${error.message}`);
        }
    }

    renderEvent(event) {
        if (event.kind === 'system') {
            this.appendSystem(event.text);
        } else if (event.kind === 'text') {
            let el = event.partId ? this.textBubbles.get(event.partId) : null;
            if (!el) {
                el = this.appendMessage('assistant-msg-text', '');
                if (event.partId)
                    this.textBubbles.set(event.partId, el);
            }
            const current = el.textContent;
            // Events carry either cumulative snapshots or deltas — handle both.
            el.textContent = !current || event.text.startsWith(current) ? event.text : current + event.text;
            this.scrollLog();
        } else if (event.kind === 'tool') {
            let el = event.partId ? this.toolLines.get(event.partId) : null;
            if (!el) {
                el = this.appendMessage('assistant-tool', '');
                if (event.partId)
                    this.toolLines.set(event.partId, el);
            }
            const failed = event.status === 'error';
            el.classList.toggle('assistant-tool-error', failed);
            el.textContent = `⚙ ${event.name}${event.detail ? ` ${event.detail}` : ''}${failed ? ' — ошибка' : ''}`;
            this.scrollLog();
        } else if (event.kind === 'error') {
            this.appendError(event.text);
        }
    }

    appendMessage(className, text) {
        const el = document.createElement('div');
        el.className = `assistant-msg ${className}`;
        el.textContent = text;
        this.$log?.appendChild(el);
        this.scrollLog();
        return el;
    }

    appendUser(text) {
        this.appendMessage('assistant-msg-user', text);
    }

    appendSystem(text) {
        this.appendMessage('assistant-msg-system', text);
    }

    appendError(text) {
        if (text)
            this.appendMessage('assistant-msg-error', text);
    }

    scrollLog() {
        if (this.$log)
            this.$log.scrollTop = this.$log.scrollHeight;
    }

    showStatus(text) {
        if (!this.$status)
            return;
        this.$status.textContent = text ?? '';
        this.$status.classList.toggle('hidden', !text);
    }

    updateButtons() {
        const noDev = !!this.gameId && !this.canRun();
        const noDevHint = 'Сначала начните создавать новую версию игры';
        if (this.$sendBtn) {
            this.$sendBtn.disabled = this.running || !this.gameId || noDev;
            this.$sendBtn.title = noDev ? noDevHint : '';
        }
        this.$stopBtn?.classList.toggle('hidden', !this.running);
        this.$input?.toggleAttribute('disabled', this.running || !this.gameId);
        this.$webToggle?.toggleAttribute('disabled', this.running || !this.gameId);
        this.$attachBtn?.toggleAttribute('disabled', this.running || !this.gameId || noDev);
        if (this.$attachBtn)
            this.$attachBtn.title = noDev ? noDevHint : '';
        this.$toggleBtn?.classList.toggle('assistant-running', this.running);
        if (this.blocked)
            this.$panel?.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = true; });
    }
}
