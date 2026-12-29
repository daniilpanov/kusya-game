<?php
// Sketch (dev branch, issue #12): local accounts on PHP sessions with a
// JSON user store outside the web root (same state philosophy as the
// assistant: KUSYA_AUTH_STORE override, default sys temp). This is a
// thin slice for review — write APIs are intentionally NOT guarded yet,
// and games only gain an `owner` stamp in config/info.json.

function authStorePath(): string
{
    return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'db' . DIRECTORY_SEPARATOR . 'users.json';
}

function authLoadUsers(): array
{
    $path = authStorePath();
    if (!is_file($path))
        return ['users' => []];
    $data = json_decode((string) file_get_contents($path), true);
    return is_array($data) && isset($data['users']) && is_array($data['users'])
        ? $data
        : ['users' => []];
}

function authSaveUsers(array $data): void
{
    $path = authStorePath();
    $dir = dirname($path);
    if (!is_dir($dir) && !mkdir($dir, 0700, true))
        throw new Exception('Failed to create auth store', 500);
    if (file_put_contents($path, json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n", LOCK_EX) === false)
        throw new Exception('Failed to write auth store', 500);
}

function authStartSession(): void
{
    if (session_status() === PHP_SESSION_NONE) {
        $savePath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'db' . DIRECTORY_SEPARATOR . 'sessions';
        if (!is_dir($savePath))
            mkdir($savePath, 0700, true);
        session_start(['cookie_httponly' => true, 'cookie_samesite' => 'Lax', 'save_path' => $savePath]);
    }
}

// Seeds the admin account from the environment (never from the repo):
// KUSYA_ADMIN_USER (default "admin") + KUSYA_ADMIN_PASS (required).
// An existing account keeps its password; only the role is ensured.
function authEnsureSeedAdmin(): void
{
    $password = getenv('KUSYA_ADMIN_PASS');
    if ($password === false || $password === '')
        return;
    $name = strtolower(trim((string) (getenv('KUSYA_ADMIN_USER') ?: 'admin')));
    if (!preg_match('/^[a-z0-9_-]{3,32}$/', $name) || strlen($password) < 8)
        return;
    $data = authLoadUsers();
    foreach ($data['users'] as &$user) {
        if (($user['name'] ?? '') === $name) {
            if (($user['role'] ?? 'user') !== 'admin') {
                $user['role'] = 'admin';
                authSaveUsers($data);
            }
            return;
        }
    }
    $data['users'][] = [
        'name' => $name,
        'hash' => password_hash($password, PASSWORD_DEFAULT),
        'role' => 'admin',
        'active' => true,
        'created' => date('c'),
    ];
    authSaveUsers($data);
}

function authFindUser(array $data, string $name): ?array
{
    foreach ($data['users'] as $idx => $user) {
        if (($user['name'] ?? '') === $name)
            return [$idx, $user];
    }
    return null;
}

function authPublicUser(array $user): array
{
    return [
        'name' => $user['name'] ?? '',
        'role' => $user['role'] ?? 'user',
        'active' => ($user['active'] ?? true) !== false,
        'deactivatedBy' => $user['deactivatedBy'] ?? null,
    ];
}

// The session alone is not trusted: the account must still exist (and
// be active) in the store, otherwise the session is dropped. The reason
// is exposed for the /me notice (deleted / deactivated by admin|self).
function authCurrentUser(): ?string
{
    authStartSession();
    $name = isset($_SESSION['user']) && is_string($_SESSION['user']) ? $_SESSION['user'] : null;
    if ($name === null)
        return null;
    $found = authFindUser(authLoadUsers(), $name);
    if ($found === null || ($found[1]['active'] ?? true) === false) {
        $GLOBALS['authInvalidReason'] = $found === null
            ? 'deleted'
            : 'deactivated-' . (($found[1]['deactivatedBy'] ?? 'admin'));
        $_SESSION = [];
        session_destroy();
        return null;
    }
    return $name;
}

function authCurrentRole(): ?string
{
    $name = authCurrentUser();
    if ($name === null)
        return null;
    $found = authFindUser(authLoadUsers(), $name);
    return $found === null ? null : ($found[1]['role'] ?? 'user');
}

function authRequireAdmin(): void
{
    if (authCurrentRole() !== 'admin')
        throw new Exception('Требуется учётная запись администратора', 403);
}

function authCanManageGame(?string $owner): bool
{
    $me = authCurrentUser();
    return $me !== null && ($me === $owner || authCurrentRole() === 'admin');
}

function authRequireGameManager(?string $owner): void
{
    if (!authCanManageGame($owner))
        throw new Exception('Игрой может управлять её владелец или администратор', 403);
}

// Creating games requires a logged-in user (any role, admin included);
// the creator becomes the game's owner.
function authRequireGameCreator(): string
{
    $me = authCurrentUser();
    if ($me === null)
        throw new Exception('Нужно войти, чтобы создать игру', 401);
    return $me;
}

function authValidateName(string $name): string
{
    $name = strtolower(trim($name));
    if (!preg_match('/^[a-z0-9_-]{3,32}$/', $name))
        throw new Exception('Имя: 3–32 символа, строчные буквы, цифры, _ и -', 400);
    return $name;
}

function authJsonBody(): array
{
    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);
    return $payload;
}

function authDispatch(): void
{
    header('Content-Type: application/json');
    if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
        http_response_code(200);
        exit();
    }
    try {
        authEnsureSeedAdmin();
        $parts = explode('/', trim((string) parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), '/'));
        $action = $parts[2] ?? 'me';

        if ($action === 'me') {
            if ($_SERVER['REQUEST_METHOD'] !== 'GET')
                throw new Exception('Method not allowed', 405);
            $user = authCurrentUser();
            echo json_encode(['success' => true, 'user' => $user,
                              'role' => $user === null ? null : authCurrentRole(),
                              'notice' => $GLOBALS['authInvalidReason'] ?? null]);
            return;
        }

        if ($action === 'admin') {
            $sub = $parts[3] ?? '';
            authRequireAdmin();
            if ($sub === 'users') {
                if ($_SERVER['REQUEST_METHOD'] !== 'GET')
                    throw new Exception('Method not allowed', 405);
                $users = array_map('authPublicUser', authLoadUsers()['users']);
                echo json_encode(['success' => true, 'users' => $users]);
                return;
            }
            if ($_SERVER['REQUEST_METHOD'] !== 'POST')
                throw new Exception('Method not allowed', 405);
            $payload = authJsonBody();
            if ($sub === 'create') {
                $targetName = authValidateName((string) ($payload['name'] ?? ''));
                $targetPassword = (string) ($payload['password'] ?? '');
                if (strlen($targetPassword) < 8)
                    throw new Exception('Пароль должен быть не короче 8 символов', 400);
                $data = authLoadUsers();
                if (authFindUser($data, $targetName) !== null)
                    throw new Exception('Такое имя уже занято', 409);
                $newUser = [
                    'name' => $targetName,
                    'hash' => password_hash($targetPassword, PASSWORD_DEFAULT),
                    'role' => 'user',
                    'active' => true,
                    'created' => date('c'),
                ];
                $data['users'][] = $newUser;
                authSaveUsers($data);
                echo json_encode(['success' => true, 'user' => authPublicUser($newUser)]);
                return;
            }
            if ($sub === 'set-active') {
                $targetName = authValidateName((string) ($payload['name'] ?? ''));
                if (!isset($payload['active']) || !is_bool($payload['active']))
                    throw new Exception('active должно быть true или false', 400);
                if ($targetName === authCurrentUser())
                    throw new Exception('Нельзя деактивировать собственный аккаунт через админку', 400);
                $data = authLoadUsers();
                $found = authFindUser($data, $targetName);
                if ($found === null)
                    throw new Exception('Пользователь не найден', 404);
                if (($found[1]['role'] ?? 'user') === 'admin')
                    throw new Exception('Администраторов нельзя деактивировать через админку', 403);
                $data['users'][$found[0]]['active'] = $payload['active'];
                $data['users'][$found[0]]['deactivatedBy'] = $payload['active'] ? null : 'admin';
                authSaveUsers($data);
                echo json_encode(['success' => true, 'user' => authPublicUser($data['users'][$found[0]])]);
                return;
            }
            if ($sub === 'set-password') {
                $targetName = authValidateName((string) ($payload['name'] ?? ''));
                $newPassword = (string) ($payload['newPassword'] ?? '');
                if (strlen($newPassword) < 8)
                    throw new Exception('Пароль должен быть не короче 8 символов', 400);
                $data = authLoadUsers();
                $found = authFindUser($data, $targetName);
                if ($found === null)
                    throw new Exception('Пользователь не найден', 404);
                $data['users'][$found[0]]['hash'] = password_hash($newPassword, PASSWORD_DEFAULT);
                authSaveUsers($data);
                echo json_encode(['success' => true, 'user' => authPublicUser($data['users'][$found[0]])]);
                return;
            }
            if ($sub === 'delete') {
                $targetName = authValidateName((string) ($payload['name'] ?? ''));
                if ($targetName === authCurrentUser())
                    throw new Exception('Нельзя удалить собственный аккаунт', 400);
                $data = authLoadUsers();
                $found = authFindUser($data, $targetName);
                if ($found === null)
                    throw new Exception('Пользователь не найден', 404);
                if (($found[1]['role'] ?? 'user') === 'admin')
                    throw new Exception('Администраторов можно менять только через серверный стор', 403);
                array_splice($data['users'], $found[0], 1);
                authSaveUsers($data);
                echo json_encode(['success' => true, 'deleted' => $targetName]);
                return;
            }
            throw new Exception('Not found', 404);
        }

        if ($_SERVER['REQUEST_METHOD'] !== 'POST')
            throw new Exception('Method not allowed', 405);

        if ($action === 'logout') {
            authStartSession();
            $_SESSION = [];
            session_destroy();
            echo json_encode(['success' => true, 'user' => null]);
            return;
        }

        if ($action === 'deactivate-self') {
            $me = authCurrentUser();
            if ($me === null)
                throw new Exception('Нужно войти', 401);
            if (authCurrentRole() === 'admin')
                throw new Exception('Администратора нельзя деактивировать', 403);
            $data = authLoadUsers();
            $found = authFindUser($data, $me);
            if ($found === null)
                throw new Exception('Пользователь не найден', 404);
            $data['users'][$found[0]]['active'] = false;
            $data['users'][$found[0]]['deactivatedBy'] = 'self';
            authSaveUsers($data);
            $_SESSION = [];
            session_destroy();
            echo json_encode(['success' => true, 'user' => null, 'deactivatedBy' => 'self']);
            return;
        }

        if ($action === 'change-password') {
            $me = authCurrentUser();
            if ($me === null)
                throw new Exception('Нужно войти', 401);
            $payload = authJsonBody();
            $currentPassword = (string) ($payload['currentPassword'] ?? '');
            $newPassword = (string) ($payload['newPassword'] ?? '');
            if (strlen($newPassword) < 8)
                throw new Exception('Пароль должен быть не короче 8 символов', 400);
            $data = authLoadUsers();
            $found = authFindUser($data, $me);
            if ($found === null || !password_verify($currentPassword, (string) ($found[1]['hash'] ?? '')))
                throw new Exception('Неверный текущий пароль', 401);
            $data['users'][$found[0]]['hash'] = password_hash($newPassword, PASSWORD_DEFAULT);
            authSaveUsers($data);
            session_regenerate_id(true);
            echo json_encode(['success' => true, 'user' => $me]);
            return;
        }

        $payload = authJsonBody();
        $name = strtolower(trim((string) ($payload['name'] ?? '')));
        $password = (string) ($payload['password'] ?? '');

        if ($action !== 'register' && $action !== 'login')
            throw new Exception('Not found', 404);
        $name = authValidateName($name);
        if (strlen($password) < 8)
            throw new Exception('Пароль должен быть не короче 8 символов', 400);

        $data = authLoadUsers();
        $found = null;
        foreach ($data['users'] as $user) {
            if (($user['name'] ?? '') === $name) {
                $found = $user;
                break;
            }
        }

        if ($action === 'register') {
            if ($found !== null)
                throw new Exception('Такое имя уже занято', 409);
            $data['users'][] = [
                'name' => $name,
                'hash' => password_hash($password, PASSWORD_DEFAULT),
                'role' => 'user',
                'active' => true,
                'created' => date('c'),
            ];
            authSaveUsers($data);
            $found = ['role' => 'user'];
        } else {
            if ($found === null || !password_verify($password, (string) ($found['hash'] ?? '')))
                throw new Exception('Неверное имя или пароль', 401);
            if (($found['active'] ?? true) === false)
                throw new Exception(($found['deactivatedBy'] ?? null) === 'self'
                    ? 'Аккаунт деактивирован пользователем'
                    : 'Аккаунт деактивирован администратором', 403);
        }

        authStartSession();
        session_regenerate_id(true);
        $_SESSION['user'] = $name;
        echo json_encode(['success' => true, 'user' => $name, 'role' => $found['role'] ?? 'user']);
    } catch (Exception $e) {
        $code = $e->getCode() ?: 400;
        http_response_code((int) $code);
        echo json_encode(['success' => false, 'error' => $e->getMessage()]);
    }
}

// Dispatch only for /api/auth requests: games.php/game.php include this
// file for authCurrentUser() under their own routes (SCRIPT_FILENAME is
// the router under php -S, so it cannot distinguish the entry point).
$__authUriPath = trim((string) parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), '/');
if (str_starts_with($__authUriPath, 'api/auth'))
    authDispatch();
