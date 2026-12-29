<?php
// Apache gateway for /game/<id>/dev and /game/<id>/sketch (see .htaccess).
// php -S handles the same routes inline in router.php. Tier pages are
// owner/admin-only; everyone else gets a real 404 page.
require_once __DIR__ . '/api/auth.php';
require_once __DIR__ . '/api/game-state.php';

$serve404 = static function (): void {
    http_response_code(404);
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . '404.html');
    exit;
};

$id = (string) ($_GET['id'] ?? '');
$tier = (string) ($_GET['tier'] ?? '');
if (!preg_match('/^[A-Za-z0-9_-]+$/', $id)
    || !in_array($tier, ['dev', 'sketch'], true)
    || !authCanManageGame(gameStateOwner($id)))
    $serve404();

$dir = __DIR__ . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games'
    . DIRECTORY_SEPARATOR . $id . ($tier === 'dev' ? '.dev' : '.sketch');
if (!is_dir($dir) || !is_file($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
    $serve404();

header('Content-Type: text/html; charset=utf-8');
readfile(__DIR__ . DIRECTORY_SEPARATOR . 'game.html');
