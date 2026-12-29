import { Utils } from '#/utils.js';

// Standalone sign-in page (sketch): the games index stays uncluttered.
// Successful login redirects to ?next= (same-origin path only, default /).

const statusEl = document.getElementById('authStatus');
const formBox = document.getElementById('authFormBox');
const accountBox = document.getElementById('authAccountBox');
const accountName = document.getElementById('authAccountName');

let authUser = null;

function setStatus(text) {
    if (statusEl)
        statusEl.textContent = text;
}

// Human-readable auth errors: raw HTTP codes must not leak to the UI.
function humanizeAuthError(error, action) {
    if (error?.status === 401)
        return action === 'change-password'
            ? error.message || 'Неверный текущий пароль'
            : 'Неверный логин или пароль';
    if (error?.status >= 500)
        return 'Неизвестная ошибка, попробуйте позже';
    if (typeof navigator !== 'undefined' && !navigator.onLine)
        return 'Нет соединения с сервером';
    return error?.message || 'Неизвестная ошибка, попробуйте позже';
}

function render() {
    formBox?.classList.toggle('hidden', !!authUser);
    accountBox?.classList.toggle('hidden', !authUser);
    if (accountName)
        accountName.textContent = authUser ? `Вы вошли как: ${authUser}` : '';
}

function safeNext() {
    const next = new URLSearchParams(location.search).get('next') ?? '/';
    return next.startsWith('/') && !next.startsWith('//') && next !== '/auth.html' ? next : '/';
}

async function submit(action) {
    const name = document.getElementById('authName')?.value.trim() ?? '';
    const password = document.getElementById('authPass')?.value ?? '';
    try {
        const data = await Utils.fetchJSON(`/api/auth/${action}`, {
            method: 'POST',
            body: { name, password },
        });
        authUser = data.user ?? null;
        if (authUser)
            location.replace(safeNext());
    } catch (error) {
        setStatus(humanizeAuthError(error, action));
    }
}

document.getElementById('authLoginBtn')?.addEventListener('click', () => submit('login'));
document.getElementById('authRegisterBtn')?.addEventListener('click', () => submit('register'));
document.getElementById('authPass')?.addEventListener('keydown', event => {
    if (event.key === 'Enter')
        submit('login');
});
document.getElementById('authLogoutBtn')?.addEventListener('click', async () => {
    try {
        await Utils.fetchJSON('/api/auth/logout', { method: 'POST' });
    } catch { /* already logged out */ }
    authUser = null;
    render();
});
document.getElementById('changePassBtn')?.addEventListener('click', async () => {
    const currentPassword = document.getElementById('currentPass')?.value ?? '';
    const newPassword = document.getElementById('newPass')?.value ?? '';
    try {
        await Utils.fetchJSON('/api/auth/change-password', {
            method: 'POST',
            body: { currentPassword, newPassword },
        });
        setStatus('Пароль изменён');
        const currentEl = document.getElementById('currentPass');
        const newEl = document.getElementById('newPass');
        if (currentEl) currentEl.value = '';
        if (newEl) newEl.value = '';
    } catch (error) {
        setStatus(humanizeAuthError(error, 'change-password'));
    }
});
document.getElementById('deactivateSelfBtn')?.addEventListener('click', async () => {
    if (!confirm('Деактивировать аккаунт? Вход будет невозможен до восстановления администратором.'))
        return;
    try {
        await Utils.fetchJSON('/api/auth/deactivate-self', { method: 'POST' });
    } catch (error) {
        setStatus(error.message);
        return;
    }
    authUser = null;
    render();
    setStatus('Аккаунт деактивирован пользователем. Чтобы восстановить доступ, обратитесь к администратору.');
});

try {
    const data = await Utils.fetchJSON('/api/auth/me');
    authUser = data.user ?? null;
    if (data.notice) {
        const notices = {
            'deleted': 'Аккаунт удалён администратором',
            'deactivated-admin': 'Аккаунт деактивирован администратором',
            'deactivated-self': 'Аккаунт деактивирован пользователем',
        };
        setStatus(notices[data.notice] ?? 'Сессия завершена');
    }
} catch {
    authUser = null;
}
render();
