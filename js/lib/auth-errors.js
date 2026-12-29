// Human-readable auth error decoding shared by the sign-in page and
// the admin page. Server messages (already Russian) win for 4xx where
// they carry specifics (name format, password length, name taken,
// deactivated account); raw HTTP codes never reach the UI.

export function humanizeAuthError(error, action = 'login') {
    const status = error?.status;
    const serverMsg = typeof error?.message === 'string' && error.message
        && !error.message.startsWith('HTTP ')
        ? error.message
        : null;

    if (status === 401) {
        if (action === 'change-password')
            return serverMsg || 'Неверный текущий пароль';
        if (action === 'admin')
            return 'Сессия завершена — войдите снова';
        return 'Неверный логин или пароль';
    }
    if (status === 403)
        return serverMsg || 'Доступ запрещён';
    if (status === 409)
        return serverMsg || 'Такое имя уже занято';
    if (status === 400)
        return serverMsg || 'Проверьте имя и пароль: имя — 3–32 символа (строчные буквы, цифры, _ и -), пароль — не короче 8 символов';
    if (status === 404)
        return 'Сервер недоступен, попробуйте позже';
    if (status === 429)
        return 'Слишком много попыток, попробуйте позже';
    if (typeof status === 'number' && status >= 500)
        return 'Неизвестная ошибка, попробуйте позже';
    if (typeof navigator !== 'undefined' && navigator.onLine === false)
        return 'Нет соединения с сервером';
    if (error instanceof TypeError || /fetch|network/i.test(error?.message ?? ''))
        return 'Неизвестная ошибка, попробуйте позже';
    return serverMsg || 'Неизвестная ошибка, попробуйте позже';
}

// Client-side mirrors of the server rules (api/auth.php): same limits,
// reported before any request is made.
export function validateCredentials(name, password) {
    if (!/^[a-z0-9_-]{3,32}$/i.test(String(name ?? '').trim()))
        return 'Имя: 3–32 символа, строчные буквы, цифры, _ и -';
    return validateNewPassword(password);
}

export function validateNewPassword(password) {
    return String(password ?? '').length >= 8
        ? null
        : 'Пароль должен быть не короче 8 символов';
}
