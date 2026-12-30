<?php
// Apache gateway for tier assets (/resources/games/<id>.dev/... and
// <id>.sketch/..., see .htaccess). php -S guards the same paths inline
// in router.php. Only the signed-in game owner or an admin may fetch
// tier files; the path is confined to the tier directory.
require_once __DIR__ . '/api/auth.php';
require_once __DIR__ . '/api/game-state.php';

function tierAsset404(): void
{
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Not Found';
    exit;
}

$id = (string) ($_GET['id'] ?? '');
$tier = (string) ($_GET['tier'] ?? '');
$rel = ltrim(str_replace('\\', '/', (string) ($_GET['path'] ?? '')), '/');
if (!preg_match('/^[A-Za-z0-9_-]+$/', $id)
    || !in_array($tier, ['dev', 'sketch'], true)
    || $rel === '' || str_contains($rel, "\0")
    || !authCanManageGame(gameStateOwner($id)))
    tierAsset404();

$tierDir = realpath(__DIR__ . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games'
    . DIRECTORY_SEPARATOR . $id . ($tier === 'dev' ? '.dev' : '.sketch'));
if ($tierDir === false)
    tierAsset404();

$abs = realpath($tierDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel));
if ($abs === false || strpos($abs, $tierDir . DIRECTORY_SEPARATOR) !== 0 || !is_file($abs))
    tierAsset404();

$ext = strtolower(pathinfo($abs, PATHINFO_EXTENSION));
$mimeByExt = [
    'toml' => 'text/plain; charset=utf-8',
    'act' => 'text/plain; charset=utf-8',
    'txt' => 'text/plain; charset=utf-8',
    'md' => 'text/markdown; charset=utf-8',
    'json' => 'application/json',
    'html' => 'text/html; charset=utf-8',
    'css' => 'text/css; charset=utf-8',
    'js' => 'text/javascript; charset=utf-8',
    'mjs' => 'text/javascript; charset=utf-8',
    'png' => 'image/png',
    'jpg' => 'image/jpeg',
    'jpeg' => 'image/jpeg',
    'gif' => 'image/gif',
    'webp' => 'image/webp',
    'svg' => 'image/svg+xml',
    'mp3' => 'audio/mpeg',
    'ogg' => 'audio/ogg',
    'wav' => 'audio/wav',
    'mp4' => 'video/mp4',
    'webm' => 'video/webm',
];
$mime = $mimeByExt[$ext] ?? (mime_content_type($abs) ?: 'application/octet-stream');

$mtime = filemtime($abs);
header('Content-Type: ' . $mime);
header('Content-Length: ' . filesize($abs));
header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $mtime) . ' GMT');
header('Cache-Control: private, no-cache');
if (isset($_SERVER['HTTP_IF_MODIFIED_SINCE'])
    && strtotime($_SERVER['HTTP_IF_MODIFIED_SINCE']) >= $mtime) {
    http_response_code(304);
    exit;
}
readfile($abs);
