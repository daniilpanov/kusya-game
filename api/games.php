<?php
header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

try {
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        createGame();
        exit();
    }

    if ($_SERVER['REQUEST_METHOD'] === 'DELETE') {
        deleteGame();
        exit();
    }

    if ($_SERVER['REQUEST_METHOD'] !== 'GET')
        throw new Exception('Method not allowed', 405);

    $requestUri = $_SERVER['REQUEST_URI'];
    $uriParts = explode('/', $requestUri);
    $countUriParts = count($uriParts);
    if ($countUriParts && !$uriParts[0]) {
        array_shift($uriParts);
        --$countUriParts;
    }

    if ($countUriParts < 2 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games' || $countUriParts > 2 && $uriParts[2])
        throw new Exception('Not found', 404);

    getGamesList();

} catch (Exception $e) {
    $code = $e->getCode() ?: 400;
    http_response_code((int) $code);
    echo json_encode([
        'success' => false,
        'error' => $e->getMessage()
    ]);
}

function getGamesList() {
    $rootGamesUri = '/resources/games/';
    // Absolute path from __DIR__: must not depend on the process CWD
    // (php -S runs from the repo root, Apache may run from anywhere)
    $rootGamesPath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
    $gameIds = scandir($rootGamesPath);
    $games = [];
    foreach ($gameIds as $gameId) {
        if ($gameId === '.' || $gameId === '..')
            continue;

        $infoFilename = $rootGamesPath . $gameId . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';

        if (file_exists($infoFilename))
            $games[] = json_decode(file_get_contents($infoFilename), true)
                    + ['resource' => $rootGamesUri . $gameId, 'descriptor' => $rootGamesUri . $gameId . '/config/descriptor.toml'];
    }

    echo json_encode([
        'success' => true,
        'games' => $games,
    ]);
}

function createGame(): void
{
    // POST /api/games {"id","title","description"?,"language"?}
    // Dev-only endpoint (no auth), mirroring the scene-write trust model.
    $uriParts = explode('/', trim($_SERVER['REQUEST_URI'], '/'));
    if (count($uriParts) !== 2 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games')
        throw new Exception('Not found', 404);

    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);

    $id = trim((string) ($payload['id'] ?? ''));
    if (!preg_match('/^[a-z0-9][a-z0-9_-]*$/', $id))
        throw new Exception('Invalid game id (lowercase letters, digits, - and _; must start with a letter or digit)', 400);

    $title = trim(preg_replace('/\s+/', ' ', (string) ($payload['title'] ?? '')) ?? '');
    if ($title === '')
        throw new Exception('Title is required', 400);

    $description = trim((string) ($payload['description'] ?? ''));
    $lang = strtoupper(trim((string) ($payload['language'] ?? 'RU')));
    if (!preg_match('/^[A-Z]{2}$/', $lang))
        $lang = 'RU';

    $rootGamesPath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
    $targetDir = $rootGamesPath . $id;
    if (file_exists($targetDir))
        throw new Exception("Game \"$id\" already exists", 409);

    $stagingDir = $rootGamesPath . '.tmp-create-' . bin2hex(random_bytes(4));
    try {
        foreach (['config', 'scenes', 'bg', 'sprites', 'misc'] as $sub) {
            if (!mkdir($stagingDir . DIRECTORY_SEPARATOR . $sub, 0777, true) && !is_dir($stagingDir . DIRECTORY_SEPARATOR . $sub))
                throw new Exception('Failed to create game directories', 500);
        }

        $descriptor = <<<'TOML'
[templates]
styles = "styles.css"
choices = "choices_template.html"
dialog = "dialog_template.html"
sceneTitle = "scene_title_template.html"

[scenes]
[scenes.1]
RU = "scenes/1.ru.act"

[backgrounds]

[stats]
[stats.alive]
name = "Живость"
description = "Повышается, когда герой выживает"

[persons]
TOML;

        $info = [
            'langs' => [$lang],
            $lang => ['name' => $title, 'description' => $description],
        ];

        $actTitle = str_replace(['"', "\n", "\r"], '', $title);
        $scene = "[0]\nshowTitle(\"$actTitle\")\n\n[1]\nshowPhrase(\"Начало истории...\")\n";

        $files = [
            'config/descriptor.toml' => $descriptor . "\n",
            'config/info.json' => json_encode($info, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n",
            'scenes/1.ru.act' => $scene,
            'dialog_template.html' => "<template data-template=\"dialog\"><div class=\"ng--dialog-wrapper\"><div class=\"ng--author\"><span data-slot=\"author\"></span></div><div class=\"ng--text\"><span data-slot=\"text\"></span></div></div></template>\n",
            'choices_template.html' => "<template data-template=\"choices\"><div class=\"ng--choices-wrapper\"><div class=\"ng--choices-author\"><span data-slot=\"author\"></span></div><div class=\"ng--choices-text\"><span data-slot=\"text\"></span></div><div class=\"ng--choice-box\" data-slot=\"items\"><button class=\"ng--choice-btn\" data-item-template><span data-slot=\"value\"></span></button></div></div></template>\n",
            'scene_title_template.html' => "<template data-template=\"sceneTitle\"><div class=\"ng--title\"><span data-slot=\"title\"></span></div></template>\n",
            'styles.css' => defaultStylesCss(),
        ];
        foreach ($files as $rel => $content) {
            if (file_put_contents($stagingDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel), $content) === false)
                throw new Exception('Failed to write game files', 500);
        }

        if (!rename($stagingDir, $targetDir))
            throw new Exception('Failed to create game directory', 500);
    } catch (Exception $e) {
        removeTreeCreate($stagingDir);
        throw $e;
    }

    echo json_encode([
        'success' => true,
        'game' => $info + [
            'resource' => '/resources/games/' . $id,
            'descriptor' => '/resources/games/' . $id . '/config/descriptor.toml',
        ],
    ]);
}

function removeTreeCreate(string $dir): void
{
    if (!is_dir($dir))
        return;
    foreach (scandir($dir) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $path = $dir . DIRECTORY_SEPARATOR . $entry;
        is_dir($path) ? removeTreeCreate($path) : unlink($path);
    }
    rmdir($dir);
}

function defaultStylesCss(): string
{
    return <<<'CSS'
.ng--author {
    background-color: darkred;
    color: white;
}
.ng--title {
    width: 100%;
    height: 100%;
    display: grid;
    align-content: center;
    justify-content: center;
    justify-items: center;
    color: aqua;
    font-size: xxx-large;
    font-family: "Comic Sans MS", "Comic Sans", cursive;
    text-align: center;
}
.ng--text {
    background-color: white;
    color: black;
}
.ng--choices-author {
    font-size: 24px;
    color: white;
}
.ng--choices-text {
    font-size: 28px;
    color: white;
    margin-bottom: 16px;
}
.ng--choice-box {
    display: flex;
    flex-direction: column;
    gap: 12px;
    align-items: center;
}
.ng--choice-box button {
    background-color: darkred;
    color: white;
    border-radius: 999px;
    border: none;
    min-width: 320px;
    padding: 14px 28px;
    font-size: 22px;
    cursor: pointer;
}
CSS;
}

function deleteGame(): void
{
    // DELETE /api/games/<gameId>
    // Dev-only endpoint (no auth): the directory is first renamed to a
    // hidden staging name (so a failed recursive delete never leaves a
    // half-deleted game in the list), then removed recursively.
    $uriParts = explode('/', trim($_SERVER['REQUEST_URI'], '/'));
    if (count($uriParts) !== 3 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games')
        throw new Exception('Not found', 404);

    $gameId = basename($uriParts[2]);
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);

    $rootGamesPath = realpath(dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games');
    $dir = $rootGamesPath ? realpath($rootGamesPath . DIRECTORY_SEPARATOR . $gameId) : false;
    if (!$dir || !$rootGamesPath || strpos($dir, $rootGamesPath . DIRECTORY_SEPARATOR) !== 0
        || !file_exists($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        throw new Exception("Game \"$gameId\" not found", 404);

    $stagingDir = $rootGamesPath . DIRECTORY_SEPARATOR . '.deleted-' . bin2hex(random_bytes(4));
    if (!rename($dir, $stagingDir))
        throw new Exception('Failed to delete game', 500);
    removeTreeCreate($stagingDir);

    echo json_encode(['success' => true, 'deleted' => $gameId]);
}
