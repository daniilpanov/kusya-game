import { Utils } from '#/utils.js';
import { humanizeAuthError, validateCredentials, validateNewPassword } from '#/lib/auth-errors.js';

// Admin panel (sketch): separate page with a sidebar (games / users /
// password reset). The games index never carries admin controls; the
// API endpoints themselves enforce the admin role server-side.

const $ = id => document.getElementById(id);
let authUser = null;
let games = [];

function setStatus(text, isError = false) {
    const el = $('adminStatus');
    if (!el)
        return;
    el.textContent = text;
    el.classList.toggle('error', isError);
}

function showError(error) {
    setStatus(humanizeAuthError(error, 'admin'), true);
}

function setSection(name) {
    document.querySelectorAll('.admin-nav-btn').forEach(btn =>
        btn.classList.toggle('active', btn.dataset.section === name));
    document.querySelectorAll('.admin-section').forEach(section =>
        section.classList.toggle('hidden', section.id !== `section-${name}`));
    $('adminLayout')?.classList.remove('sidebar-open');
}

document.querySelectorAll('.admin-nav-btn').forEach(btn =>
    btn.addEventListener('click', () => setSection(btn.dataset.section)));
$('adminSidebarToggle')?.addEventListener('click', () =>
    $('adminLayout')?.classList.toggle('sidebar-open'));

function rowButton(text, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = text;
    btn.addEventListener('click', onClick);
    return btn;
}

async function reloadGames() {
    const data = await Utils.fetchJSON('/api/games');
    games = data.games ?? [];
    renderGames();
}

function renderGames() {
    const box = $('adminGames');
    box.innerHTML = '';
    for (const game of games) {
        const id = game.resource.split('/').filter(Boolean).pop();
        const lang = game.langs?.[0] ?? 'RU';
        const name = game[lang]?.name ?? id;
        const row = document.createElement('div');
        row.className = 'admin-row';

        const label = document.createElement('span');
        label.className = 'admin-row-label';
        const tierText = game.tiers
            ? ` · дев: ${game.tiers.dev ? 'есть' : 'нет'}, скетч: ${game.tiers.sketch ? 'есть' : 'нет'}${game.tiers.prev ? ', откат доступен' : ''}${game.tiers.publishedAt ? ` · опубликован ${new Date(game.tiers.publishedAt).toLocaleDateString()}` : ''}`
            : '';
        label.textContent = (game.active === false
            ? `${name} · владелец: ${game.owner ?? '—'} — деактивирована (${game.deactivatedBy === 'admin' ? 'администратором' : 'автором'})`
            : `${name} · владелец: ${game.owner ?? '—'}`) + tierText;
        row.appendChild(label);

        row.appendChild(rowButton('Название/описание', async () => {
            const title = prompt('Новое название игры:', name);
            if (title === null)
                return;
            const description = prompt('Новое описание:', game[lang]?.description ?? '');
            if (description === null)
                return;
            if (!confirm('Название и описание изменятся сразу в опубликованной версии игры. Продолжить?'))
                return;
            try {
                await Utils.fetchJSON(`/api/games/${encodeURIComponent(id)}/info`, {
                    method: 'POST',
                    body: { title, description, target: 'prod' },
                });
                await reloadGames();
                setStatus('Сохранено');
            } catch (error) {
                showError(error);
            }
        }));

        row.appendChild(rowButton(game.active === false ? 'Активировать' : 'Деактивировать', async () => {
            try {
                await Utils.fetchJSON(`/api/games/${encodeURIComponent(id)}/deactivate`, {
                    method: 'POST',
                    body: { active: game.active === false },
                });
                await reloadGames();
                setStatus(game.active === false ? 'Игра активирована' : 'Игра деактивирована');
            } catch (error) {
                showError(error);
            }
        }));

        row.appendChild(rowButton('Удалить', async () => {
            if (!confirm(`Удалить игру «${name}» безвозвратно?`))
                return;
            try {
                await Utils.fetchJSON(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE' });
                await reloadGames();
                setStatus('Игра удалена');
            } catch (error) {
                showError(error);
            }
        }));

        box.appendChild(row);
    }
}

async function reloadUsers() {
    const data = await Utils.fetchJSON('/api/auth/admin/users');
    const users = data.users ?? [];

    const box = $('adminUsers');
    box.innerHTML = '';
    const select = $('resetUserSelect');
    select.innerHTML = '';
    for (const user of users) {
        select.appendChild(new Option(user.name, user.name));

        const row = document.createElement('div');
        row.className = 'admin-row';
        const label = document.createElement('span');
        label.className = 'admin-row-label';
        label.textContent = `${user.name} (${user.role})${user.active ? '' : ' — деактивирован'}`;
        row.appendChild(label);

        if (user.role !== 'admin' && user.name !== authUser) {
            row.appendChild(rowButton(user.active ? 'Деактивировать' : 'Активировать', async () => {
                try {
                    await Utils.fetchJSON('/api/auth/admin/set-active', {
                        method: 'POST',
                        body: { name: user.name, active: !user.active },
                    });
                    await reloadUsers();
                    setStatus(user.active ? `Пользователь ${user.name} деактивирован` : `Пользователь ${user.name} активирован`);
                } catch (error) {
                    showError(error);
                }
            }));
            row.appendChild(rowButton('Удалить', async () => {
                if (!confirm(`Удалить пользователя «${user.name}»?`))
                    return;
                try {
                    await Utils.fetchJSON('/api/auth/admin/delete', {
                        method: 'POST',
                        body: { name: user.name },
                    });
                    await reloadUsers();
                    setStatus(`Пользователь ${user.name} удалён`);
                } catch (error) {
                    showError(error);
                }
            }));
        }
        box.appendChild(row);
    }
}

$('adminCreateUserBtn')?.addEventListener('click', async () => {
    const name = $('adminNewName')?.value.trim() ?? '';
    const password = $('adminNewPass')?.value ?? '';
    const invalid = validateCredentials(name, password);
    if (invalid) {
        showError(new Error(invalid));
        return;
    }
    try {
        await Utils.fetchJSON('/api/auth/admin/create', {
            method: 'POST',
            body: { name, password },
        });
        const passEl = $('adminNewPass');
        if (passEl) passEl.value = '';
        await reloadUsers();
        setStatus(`Пользователь ${name} создан`);
    } catch (error) {
        showError(error);
    }
});

$('resetPassBtn')?.addEventListener('click', async () => {
    const name = $('resetUserSelect')?.value ?? '';
    const newPassword = $('resetNewPass')?.value ?? '';
    const invalidNew = validateNewPassword(newPassword);
    if (invalidNew) {
        showError(new Error(invalidNew));
        return;
    }
    try {
        await Utils.fetchJSON('/api/auth/admin/set-password', {
            method: 'POST',
            body: { name, newPassword },
        });
        const passEl = $('resetNewPass');
        if (passEl) passEl.value = '';
        setStatus(`Пароль пользователя ${name} сброшен`);
    } catch (error) {
        showError(error);
    }
});

$('adminLogoutBtn')?.addEventListener('click', async () => {
    try {
        await Utils.fetchJSON('/api/auth/logout', { method: 'POST' });
    } catch { /* already logged out */ }
    location.href = '/auth?next=/admin';
});

try {
    const me = await Utils.fetchJSON('/api/auth/me');
    authUser = me.user ?? null;
    if (!authUser || me.role !== 'admin') {
        // Non-admins (and anonymous visitors) get the 404 page, as if
        // this page did not exist.
        location.replace('/404');
    } else {
        $('adminWho').textContent = `Вы: ${authUser}`;
        $('adminLayout').classList.remove('hidden');
        await reloadGames();
        await reloadUsers();
        setSection('games');
    }
} catch (error) {
    location.replace('/404');
}
