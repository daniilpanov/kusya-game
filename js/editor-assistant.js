import { Utils } from '#/utils.js';

// AI assistant panel: chats with the server-side assistant API
// (/api/games/{id}/assistant/...), which drives an ephemeral OpenCode run
// scoped to the selected game's files. The panel is bound to the editor's
// current game; switching games resets the chat (and resumes tracking an
// already running assistant process for the new game, if any).

export class EditorAssistant {
    constructor({ getGameId, hasUnsavedChanges, onFilesChanged }) {
        this.getGameId = getGameId;
        this.hasUnsavedChanges = hasUnsavedChanges ?? (() => false);
        this.onFilesChanged = onFilesChanged ?? (async () => {});

        this.gameId = null;
        this.runId = null;
        this.cursor = 0;
        this.running = false;
        this.pollTimer = null;
        this.textBubbles = new Map();
        this.toolLines = new Map();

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

        this.$toggleBtn?.addEventListener('click', () => this.toggle());
        this.$closeBtn?.addEventListener('click', () => this.close());
        this.$sendBtn?.addEventListener('click', () => this.send().catch((e) => this.appendError(e.message)));
        this.$stopBtn?.addEventListener('click', () => this.stop().catch((e) => this.appendError(e.message)));
        this.$rollbackBtn?.addEventListener('click', () => this.rollback().catch((e) => this.appendError(e.message)));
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
        if (gameId === this.gameId)
            return;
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
        this.updateButtons();
        if (this.gameId)
            this.resumeActiveRun().catch(() => {});
    }

    async resumeActiveRun() {
        const data = await Utils.fetchJSON(`${this.apiBase()}/session`);
        if (data.activeRunId && this.gameId) {
            this.runId = data.activeRunId;
            this.cursor = 0;
            this.running = true;
            this.appendSystem('Выполняется ранее запущенный ассистент — показываю его ход с начала.');
            this.showStatus('Выполняется…');
            this.updateButtons();
            this.schedulePoll(0);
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

    async send() {
        const text = this.$input?.value.trim() ?? '';
        if (!text || this.running || !this.gameId)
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
            const data = await Utils.fetchJSON(`${this.apiBase()}/runs`, { method: 'POST', body: { text, web: !!this.$webToggle?.checked } });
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
        } else {
            this.showStatus('Готово');
        }

        if (run?.snapshot === 'full')
            this.$rollbackBtn?.classList.remove('hidden');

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
        if (event.kind === 'text') {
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
        if (this.$sendBtn)
            this.$sendBtn.disabled = this.running || !this.gameId;
        this.$stopBtn?.classList.toggle('hidden', !this.running);
        this.$input?.toggleAttribute('disabled', this.running || !this.gameId);
        this.$webToggle?.toggleAttribute('disabled', this.running || !this.gameId);
        this.$toggleBtn?.classList.toggle('assistant-running', this.running);
    }
}
