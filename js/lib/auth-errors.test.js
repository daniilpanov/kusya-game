import { strict as assert } from 'assert';
import { humanizeAuthError, validateCredentials, validateNewPassword } from '#/lib/auth-errors.js';

const err = (status, message) => Object.assign(new Error(message ?? ''), { status });

// Login failures never leak the raw code.
assert.equal(humanizeAuthError(err(401, 'Неверное имя или пароль'), 'login'), 'Неверный логин или пароль');
assert.equal(humanizeAuthError(err(401), 'register'), 'Неверный логин или пароль');
// Wrong current password keeps the specific server message.
assert.equal(humanizeAuthError(err(401, 'Неверный текущий пароль'), 'change-password'), 'Неверный текущий пароль');
assert.equal(humanizeAuthError(err(401), 'change-password'), 'Неверный текущий пароль');
assert.equal(humanizeAuthError(err(401), 'admin'), 'Сессия завершена — войдите снова');

// 400 validations pass the server's specific text through (format/length).
assert.equal(humanizeAuthError(err(400, 'Пароль должен быть не короче 8 символов'), 'register'),
    'Пароль должен быть не короче 8 символов');
assert.match(humanizeAuthError(err(400), 'register'), /не короче 8/);

// 403/409 keep server specifics (deactivated account, name taken).
assert.equal(humanizeAuthError(err(403, 'Аккаунт деактивирован администратором'), 'login'),
    'Аккаунт деактивирован администратором');
assert.equal(humanizeAuthError(err(403), 'login'), 'Доступ запрещён');
assert.equal(humanizeAuthError(err(409, 'Такое имя уже занято'), 'register'), 'Такое имя уже занято');
assert.equal(humanizeAuthError(err(409), 'register'), 'Такое имя уже занято');

// Transport/server failures collapse to one friendly message.
assert.equal(humanizeAuthError(err(500, 'Stack trace...'), 'login'), 'Неизвестная ошибка, попробуйте позже');
assert.equal(humanizeAuthError(err(503), 'login'), 'Неизвестная ошибка, попробуйте позже');
assert.equal(humanizeAuthError(err(404), 'login'), 'Сервер недоступен, попробуйте позже');
assert.equal(humanizeAuthError(err(429), 'login'), 'Слишком много попыток, попробуйте позже');
assert.equal(humanizeAuthError(new TypeError('Failed to fetch'), 'login'), 'Неизвестная ошибка, попробуйте позже');
assert.equal(humanizeAuthError(new Error('HTTP 500'), 'login'), 'Неизвестная ошибка, попробуйте позже');

// Client-side credential rules mirror the server.
assert.equal(validateCredentials('alice', 'secret123'), null);
assert.equal(validateCredentials('Al', 'secret123'), 'Имя: 3–32 символа, строчные буквы, цифры, _ и -');
assert.equal(validateCredentials('alice!', 'secret123'), 'Имя: 3–32 символа, строчные буквы, цифры, _ и -');
assert.equal(validateCredentials('alice', 'short'), 'Пароль должен быть не короче 8 символов');
assert.equal(validateNewPassword('1234567'), 'Пароль должен быть не короче 8 символов');
assert.equal(validateNewPassword('12345678'), null);

console.log('All auth-errors tests passed!');
