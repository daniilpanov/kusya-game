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
];
$cleanPath = rtrim($uri, '/') ?: '/';
if (isset($cleanRoutes[$cleanPath])) {
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . $cleanRoutes[$cleanPath]);
    exit;
}

// Per-game play URL: /game/<id> serves the player page; game.html
// derives the resource paths from the pathname.
if (preg_match('#^/game/[^/]+$#', $cleanPath)) {
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . DIRECTORY_SEPARATOR . 'game.html');
    exit;
}

if (preg_match('#^/api/games/?$#', $uri) || preg_match('#^/api/games/[^/]+/?$#', $uri))
    require __DIR__ . '/api/games.php';
elseif (preg_match('#^/api/games/([^/]+)/scenes/?$#', $uri)
    || preg_match('#^/api/games/([^/]+)/scenes/([^/]+)/?$#', $uri))
    require __DIR__ . '/api/scene.php';
elseif (preg_match('#^/api/games/([^/]+)/(info|duplicate|archive|assets|download-templates|entities|files|deactivate)/?$#', $uri))
    require __DIR__ . '/api/game.php';
elseif (preg_match('#^/api/games/([^/]+)/assistant(/.*)?$#', $uri))
    require __DIR__ . '/api/assistant.php';
elseif (preg_match('#^/api/auth(?:/[^/]+(?:/[^/]+)?)?/?$#', $uri))
    require __DIR__ . '/api/auth.php';
else
    return false; // serve the requested static file as-is
