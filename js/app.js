import { Utils } from '#/utils.js';
import { hasProgress, clearProgress } from '#/lib/save/progress-save.js';

export class NovelPlatformApp {
    lang = "RU";

    constructor() {
        this.games = [];
        this.mappedGames = {};
        this.isLoading = false;
        this.authUser = null;
        this.authRole = null;
        this.onlyMine = false;
    }

    async init() {
        try {
            this.wireAuth();
            await this.loadGames();
            await this.loadAuth();
            this.renderGames();
        } catch (error) {
            console.error('App initialization failed:', error);
            this.showError('Не удалось инициализировать приложение');
        }
    }

    // Sketch (dev branch, issues #12/#11): session login via /api/auth
    // and a "only mine" filter over the owner stamp in games list.
    // Write APIs are not guarded yet — this is UI/flow scaffolding.
    wireAuth() {
        document.getElementById('editorBtn')?.addEventListener('click', () => {
            window.location.href = '/editor.html';
        });
        document.getElementById('authLogoutBtn')?.addEventListener('click', async () => {
            try {
                await Utils.fetchJSON('/api/auth/logout', { method: 'POST' });
            } catch { /* already logged out */ }
            this.authUser = null;
            this.authRole = null;
            this.onlyMine = false;
            this.renderAuth();
            await this.loadGames();
            this.renderGames();
        });
        document.getElementById('onlyMine')?.addEventListener('change', event => {
            this.onlyMine = !!event.target.checked;
            this.renderGames();
        });
    }

    async loadAuth() {
        try {
            const data = await Utils.fetchJSON('/api/auth/me');
            this.authUser = data.user ?? null;
            this.authRole = data.role ?? null;
            if (data.notice) {
                const notices = {
                    'deleted': 'Аккаунт удалён администратором',
                    'deactivated-admin': 'Аккаунт деактивирован администратором',
                    'deactivated-self': 'Аккаунт деактивирован пользователем',
                };
                this.showError(notices[data.notice] ?? 'Сессия завершена');
            }
        } catch {
            this.authUser = null;
            this.authRole = null;
        }
        this.renderAuth();
    }

    get isAdmin() {
        return this.authRole === 'admin';
    }

    renderAuth() {
        const userBox = document.getElementById('authUser');
        if (!userBox)
            return;
        // Sign-in itself lives on /auth.html; the index only shows a
        // compact entry point (or the signed-in chip).
        document.getElementById('authLoginLink')?.classList.toggle('hidden', !!this.authUser);
        userBox.classList.toggle('hidden', !this.authUser);
        const nameEl = document.getElementById('authUserName');
        if (nameEl)
            nameEl.textContent = this.authUser ? `Вы: ${this.authUser}` : '';
        const onlyMine = document.getElementById('onlyMine');
        if (onlyMine)
            onlyMine.checked = this.onlyMine;
        // The standard editor entry point exists only for signed-in users.
        document.getElementById('editorBtn')?.classList.toggle('hidden', !this.authUser);
        document.getElementById('adminLink')?.classList.toggle('hidden', !this.isAdmin);
    }

    async loadGames() {
        if (this.isLoading) return;

        this.isLoading = true;
        this.showLoading(true);

        try {
            const data = await Utils.fetchJSON('/api/games');
            this.games = data.games || [];
        } catch (error) {
            console.error('Error loading games:', error);
            this.showError('Не удалось загрузить список игр');
            this.games = [];
        } finally {
            this.isLoading = false;
            this.showLoading(false);
        }
    }

    renderGames() {
        const gamesGrid = document.getElementById('gamesGrid');

        if (!gamesGrid) {
            console.error('Games grid element not found');
            return;
        }

        if (this.games.length === 0) {
            gamesGrid.innerHTML = `
                <div class="no-games">
                    <div class="no-games-icon">🎮</div>
                    <h3>Игры не найдены</h3>
                    <p>Пока нет доступных игр</p>
                </div>
            `;
            return;
        }

        gamesGrid.innerHTML = this.games
            .filter(game => game.langs.indexOf(this.lang) > -1)
            .filter(game => !this.onlyMine || game.owner === this.authUser)
            .map(game => {
            this.mappedGames[game.resource] = game;
            const hasSave = hasProgress(game.resource);
            return `
                <div class="game-card" data-game-id="${game.resource}">
                    <div class="game-image">
                        ${game.cover_image
                            ? `<img src="assets/covers/${game.cover_image}" alt="📖">`
                            : '<div class="game-image-placeholder">📖</div>'}
                    </div>
                    <div class="game-info">
                        <h3>${Utils.escapeHtml(game[this.lang].name)}</h3>
                        <p class="game-description">${Utils.escapeHtml(game[this.lang].description || '')}</p>
                        ${game.owner ? `<p class="game-owner">Владелец: ${Utils.escapeHtml(game.owner)}</p>` : ''}
                        ${game.active === false ? `<p class="game-deactivated">Деактивирована ${game.deactivatedBy === 'admin' ? 'администратором' : 'автором'} — видна только вам</p>` : ''}
                    </div>
                    <div class="game-actions">
                        <button class="act-start-game btn btn-primary">
                            <span class="btn-icon">🎮</span>
                            ${hasSave ? 'Продолжить' : 'Начать игру'}
                        </button>
                        ${hasSave ? '<button class="act-restart-game btn btn-secondary">Начать заново</button>' : ''}
                    </div>
                </div>
            `;
        }).join('');

        // Добавляем обработчики событий
        this.attachGameCardListeners();
    }

    attachGameCardListeners() {
        document.querySelectorAll('.game-card').forEach(card => {
            // Эффекты при наведении
            card.addEventListener('mouseenter', () =>
                card.style.transform = 'translateY(-5px)');
            card.addEventListener('mouseleave', () =>
                card.style.transform = 'translateY(0)');

            const gameResource = card.getAttribute('data-game-id');
            const [ playBtn ] = card.getElementsByClassName('act-start-game');
            if (playBtn && gameResource) {
                playBtn.addEventListener('click', async e => {
                    if (e.target.closest('.game-card'))
                        await this.startGame(gameResource);
                });
            }

            const [ restartBtn ] = card.getElementsByClassName('act-restart-game');
            if (restartBtn && gameResource) {
                restartBtn.addEventListener('click', async e => {
                    e.stopPropagation();
                    if (!confirm('Начать заново? Весь сохранённый прогресс будет потерян.'))
                        return;
                    clearProgress(gameResource);
                    await this.startGame(gameResource);
                });
            }
        });
    }

    async startGame(gameResource) {
        this.showLoading(true, 'Запуск игры...');

        try {
            const game = this.mappedGames[gameResource];
            if (!game.descriptor) {
                console.error(`Error starting game ${gameResource}: no descriptor found!`);
                this.showError('Не удалось начать игру');
                return;
            }

            const params = new URLSearchParams({
                game_resource: gameResource,
                game_descriptor_uri: game.descriptor,
            });

            window.location.href = `game.html?${params.toString()}`;
        } finally {
            this.showLoading(false);
        }
    }

    showLoading(show, message = 'Загрузка...') {
        let loadingElement = document.getElementById('loadingOverlay');

        if (!loadingElement) {
            loadingElement = document.createElement('div');
            loadingElement.id = 'loadingOverlay';
            loadingElement.className = 'loading-overlay';
            loadingElement.innerHTML = `
                <div class="loading-content">
                    <div class="loading-spinner"></div>
                    <div class="loading-text">${message}</div>
                </div>
            `;
            document.body.appendChild(loadingElement);
        }

        if (show) {
            loadingElement.style.display = 'flex';
            loadingElement.querySelector('.loading-text').textContent = message;
        } else
            loadingElement.style.display = 'none';
    }

    showError(message, duration = 5000) {
        // Создаем или находим контейнер для ошибок
        let errorContainer = document.getElementById('errorContainer');

        if (!errorContainer) {
            errorContainer = document.createElement('div');
            errorContainer.id = 'errorContainer';
            errorContainer.className = 'error-container';
            document.body.appendChild(errorContainer);
        }

        // Создаем элемент ошибки
        const errorElement = document.createElement('div');
        errorElement.className = 'error-message';
        errorElement.innerHTML = `
            <span class="error-icon">⚠️</span>
            <span class="error-text">${Utils.escapeHtml(message)}</span>
            <button class="error-close">&times;</button>
        `;

        errorContainer.appendChild(errorElement);

        // Показываем с анимацией
        setTimeout(() => errorElement.classList.add('show'), 10);

        // Обработчики закрытия
        const closeBtn = errorElement.querySelector('.error-close');
        closeBtn.addEventListener('click', () => this.removeError(errorElement));

        // Автоматическое закрытие
        if (duration > 0)
            setTimeout(() => this.removeError(errorElement), duration);

        return errorElement;
    }

    removeError(errorElement) {
        if (errorElement && errorElement.parentNode) {
            errorElement.classList.remove('show');
            setTimeout(() => {
                if (errorElement.parentNode)
                    errorElement.parentNode.removeChild(errorElement);
            }, 300);
        }
    }
}

// Инициализация приложения когда DOM загружен
document.addEventListener('DOMContentLoaded', async () => {
    window.novelApp = new NovelPlatformApp();
    await window.novelApp.init();
    window.novelApp.showLoading(false);
});