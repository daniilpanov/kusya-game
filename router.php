<?php
// Router for the PHP built-in dev server (mirrors the .htaccess rewrite rules):
//   php -S localhost:8080 router.php
$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

// Runtime state under db/ (users, game registry, sessions) must never
// be served as static files.
if (preg_match('#^/db(/|$)#', $uri)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Forbidden';
    exit;
}

// Clean page URLs (no .html suffix); the .html files keep working too.
$cleanRoutes = [
    '/auth' => 'auth.html',
    '/admin' => 'admin.html',
    '/editor' => 'editor.html',
    '/viewport' => 'viewport.html',
    '/404' => '404.html',
];
$cleanPath = rtrim($uri, '/') ?: '/';
if (isset($cleanRoutes[$cleanPath])) {
    if ($cleanPath === '/404')
        http_response_code(404);
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . $cleanRoutes[$cleanPath]);
    exit;
}
$serve404 = static function (): void {
    http_response_code(404);
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . '404.html');
    exit;
};

require_once __DIR__ . '/api/auth.php';
require_once __DIR__ . '/api/game-state.php';

// Tier play URL: /game/<id>/dev|sketch — signed-in game owner or admin
// only; everyone else (and a missing tier) gets a real 404.
if (preg_match('#^/game/([^/]+)/(dev|sketch)$#', $cleanPath, $tierMatch)) {
    $tierBaseId = $tierMatch[1];
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $tierBaseId)
        || !authCanManageGame(gameStateOwner($tierBaseId)))
        $serve404();
    $tierDir = __DIR__ . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR
        . $tierBaseId . ($tierMatch[2] === 'dev' ? '.dev' : '.sketch');
    if (!is_dir($tierDir) || !is_file($tierDir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        $serve404();
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . 'game.html');
    exit;
}

// Per-game play URL: /game/<id> serves the player page; game.html
// derives the resource paths from the pathname. Unknown ids are 404.
if (preg_match('#^/game/([^/]+)$#', $cleanPath, $gameMatch)) {
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $gameMatch[1]))
        $serve404();
    $gameDir = __DIR__ . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR . $gameMatch[1];
    if (!is_dir($gameDir) || !is_file($gameDir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        $serve404();
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . 'game.html');
    exit;
}

if (preg_match('#^/api/games/?$#', $uri) || preg_match('#^/api/games/[^/]+/?$#', $uri))
    require __DIR__ . '/api/games.php';
elseif (preg_match('#^/api/games/([^/]+)/scenes/?$#', $uri)
    || preg_match('#^/api/games/([^/]+)/scenes/([^/]+)/?$#', $uri))
    require __DIR__ . '/api/scene.php';
elseif (preg_match('#^/api/games/([^/]+)/versions/([^/]+)/?$#', $uri))
    require __DIR__ . '/api/game-versions.php';
elseif (preg_match('#^/api/games/([^/]+)/(info|duplicate|archive|assets|download-templates|entities|files|deactivate)/?$#', $uri))
    require __DIR__ . '/api/game.php';
elseif (preg_match('#^/api/games/([^/]+)/assistant(/.*)?$#', $uri))
    require __DIR__ . '/api/assistant.php';
elseif (preg_match('#^/api/auth(?:/[^/]+(?:/[^/]+)?)?/?$#', $uri))
    require_once __DIR__ . '/api/auth.php';
else {
    // Tier copies are owner/admin-only; the prev backup and staging
    // directories are never served at all.
    if (preg_match('#^/resources/games/([^/]+)\.(dev|sketch)(/.*)?$#', $uri, $tierAsset)) {
        if (!preg_match('/^[A-Za-z0-9_-]+$/', $tierAsset[1])
            || !authCanManageGame(gameStateOwner($tierAsset[1])))
            $serve404();
    } elseif (preg_match('#^/resources/games/[^/]+\.prev\.zip$#', $uri)
        || preg_match('#^/resources/games/\.(tmp-|deleted-)[^/]+(/.*)?$#', $uri)) {
        $serve404();
    }
    // Genuinely unknown paths get the 404 page (existing files and
    // directories fall through to the built-in server as before).
    $candidate = __DIR__ . $uri;
    if (!is_file($candidate) && !is_dir($candidate))
        $serve404();
    return false; // serve the requested static file as-is
}
