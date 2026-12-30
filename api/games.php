<?php
require_once __DIR__ . '/descriptor.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/game-state.php';
require_once __DIR__ . '/game-versions.php';

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

try {
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $postParts = explode('/', trim($_SERVER['REQUEST_URI'], '/'));
        if (count($postParts) === 3 && $postParts[2] === 'import') {
            importGame();
            exit();
        }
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
    $me = authCurrentUser();
    $isAdmin = $me !== null && authCurrentRole() === 'admin';
    foreach ($gameIds as $gameId) {
        if ($gameId === '.' || $gameId === '..' || isTierEntryName($gameId))
            continue;

        $infoFilename = $rootGamesPath . $gameId . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';

        if (file_exists($infoFilename)) {
            $info = json_decode(file_get_contents($infoFilename), true);
            if (!is_array($info))
                continue;
            // Activation/ownership come from the server-side registry
            // (db/), never from the editable info.json.
            $state = gameStateEntry($gameId);
            if (($state['active'] ?? true) === false
                && !$isAdmin && $me !== ($state['owner'] ?? null))
                continue;
            unset($info['owner'], $info['active'], $info['deactivatedBy'], $info['deactivatedByName'],
                $info['tiers'], $info['canManage'], $info['workResource'], $info['workDescriptor']);
            $listed = $info + gameStatePublicFields($gameId)
                + ['resource' => $rootGamesUri . $gameId, 'descriptor' => $rootGamesUri . $gameId . '/config/descriptor.toml'];
            $tierFields = tierPublicFields($gameId);
            if ($tierFields !== null)
                $listed += $tierFields;
            $games[] = $listed;
        }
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

    $currentUser = authRequireGameCreator();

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

[persons]
TOML;

        $info = [
            'langs' => [$lang],
            $lang => ['name' => $title, 'description' => $description],
        ];
        // Ownership lives in the server-side game registry (db/), not in
        // the game folder the user can freely edit or re-upload.

        $actTitle = str_replace(['"', "\n", "\r"], '', $title);
        $scene = "[0]\nshowTitle(\"$actTitle\")\n\n[1]\nshowPhrase(\"Начало истории...\")\n\n[2]\nend()\n";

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
        gameStateRegisterOwner($id, $currentUser);
    } catch (Exception $e) {
        removeTreeCreate($stagingDir);
        throw $e;
    }

    $created = $info + [
        'resource' => '/resources/games/' . $id,
        'descriptor' => '/resources/games/' . $id . '/config/descriptor.toml',
    ];
    $tierFields = tierPublicFields($id);
    if ($tierFields !== null)
        $created += $tierFields;
    echo json_encode([
        'success' => true,
        'game' => $created,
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
.ng--dialog-wrapper {
    box-sizing: border-box;
    width: 100%;
    max-width: 800px;
    margin: 0 auto;
    padding: 16px 20px calc(16px + env(safe-area-inset-bottom, 0px));
    padding-left: max(20px, env(safe-area-inset-left, 0px));
    padding-right: max(20px, env(safe-area-inset-right, 0px));
    border-radius: 16px;
}
.ng--author {
    background-color: darkred;
    color: white;
    overflow-wrap: anywhere;
}
.ng--title {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding: 24px;
    padding-left: max(24px, env(safe-area-inset-left, 0px));
    padding-right: max(24px, env(safe-area-inset-right, 0px));
    display: grid;
    align-content: center;
    justify-content: center;
    justify-items: center;
    color: aqua;
    font-size: xxx-large;
    font-family: "Comic Sans MS", "Comic Sans", cursive;
    text-align: center;
    overflow-wrap: anywhere;
    hyphens: auto;
}
.ng--text {
    background-color: white;
    color: black;
    overflow-wrap: anywhere;
    hyphens: auto;
}
.ng--choices-wrapper {
    box-sizing: border-box;
    width: 100%;
    max-width: 800px;
    margin: 0 auto;
    padding: 20px;
    padding-left: max(20px, env(safe-area-inset-left, 0px));
    padding-right: max(20px, env(safe-area-inset-right, 0px));
    padding-bottom: max(20px, env(safe-area-inset-bottom, 0px));
    border-radius: 16px;
}
.ng--choices-author {
    font-size: 24px;
    color: white;
    overflow-wrap: anywhere;
}
.ng--choices-text {
    font-size: 28px;
    color: white;
    margin-bottom: 16px;
    overflow-wrap: anywhere;
    hyphens: auto;
}
.ng--choice-box {
    display: flex;
    flex-direction: column;
    gap: 12px;
    align-items: center;
    box-sizing: border-box;
    width: 100%;
}
.ng--choice-box button {
    background-color: darkred;
    color: white;
    border-radius: 999px;
    border: none;
    box-sizing: border-box;
    width: 100%;
    max-width: 580px;
    min-width: min(320px, 100%);
    padding: 14px 28px;
    font-size: 22px;
    cursor: pointer;
    overflow-wrap: anywhere;
    hyphens: auto;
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

    gameStateRequireManager($gameId);

    $stagingDir = $rootGamesPath . DIRECTORY_SEPARATOR . '.deleted-' . bin2hex(random_bytes(4));
    if (!rename($dir, $stagingDir))
        throw new Exception('Failed to delete game', 500);
    removeTreeCreate($stagingDir);
    // Tier copies and the rollback backup go with the game.
    foreach (['.dev', '.sketch'] as $suffix) {
        $tierDir = $rootGamesPath . DIRECTORY_SEPARATOR . $gameId . $suffix;
        if (is_dir($tierDir))
            removeTreeCreate($tierDir);
    }
    $prevZip = $rootGamesPath . DIRECTORY_SEPARATOR . $gameId . '.prev.zip';
    if (is_file($prevZip))
        unlink($prevZip);
    gameStateRemove($gameId);

    echo json_encode(['success' => true, 'deleted' => $gameId]);
}

function importGame(): void
{
    $currentUser = authRequireGameCreator();
    // POST /api/games/import (multipart: file=@game.zip|.tar.gz, id?)
    // The archive is extracted to a staging directory and fully validated
    // there first; the game directory appears only when there are no errors.
    $file = $_FILES['file'] ?? null;
    $uploadError = is_array($file) ? ($file['error'] ?? UPLOAD_ERR_NO_FILE) : UPLOAD_ERR_NO_FILE;
    if ($uploadError !== UPLOAD_ERR_OK) {
        $messages = [
            UPLOAD_ERR_INI_SIZE => 'Файл превышает лимит сервера (upload_max_filesize=' . ini_get('upload_max_filesize') . ', post_max_size=' . ini_get('post_max_size') . ')',
            UPLOAD_ERR_FORM_SIZE => 'Файл превышает лимит формы',
            UPLOAD_ERR_PARTIAL => 'Файл загрузился частично',
            UPLOAD_ERR_NO_FILE => 'Файл архива не выбран',
        ];
        throw new Exception($messages[$uploadError] ?? 'Не удалось загрузить файл', 400);
    }

    $originalName = strtolower(basename((string) $file['name']));
    $isTar = str_ends_with($originalName, '.tar.gz') || str_ends_with($originalName, '.tgz');
    $isZip = str_ends_with($originalName, '.zip');
    if (!$isTar && !$isZip)
        throw new Exception('Нужен архив .zip или .tar.gz', 400);

    $rootGamesPath = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
    $stagingDir = $rootGamesPath . '.tmp-import-' . bin2hex(random_bytes(4));
    if (!mkdir($stagingDir, 0777, true))
        throw new Exception('Failed to create staging directory', 500);

    $errors = [];
    $entries = []; // [normalized rel path, size, kind('zip'|'tar'), ref]
    $totalSize = 0;
    $reportedCount = false;
    $reportedTotal = false;
    $allowedExts = ['toml', 'json', 'act', 'html', 'css', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'ogg', 'wav', 'txt', 'md'];

    $checkEntry = function (string $rawRel, int $size, bool $isLink, $ref) use (&$entries, &$errors, &$totalSize, &$reportedCount, &$reportedTotal, $allowedExts) {
        $rel = str_replace('\\', '/', $rawRel);
        $base = basename($rel);
        if ($base === '' || str_starts_with($base, '.'))
            return; // skip dotfiles silently (.DS_Store etc.)
        if (str_starts_with($rel, '/') || preg_match('/^[A-Za-z]:/', $rel)
            || in_array('..', explode('/', $rel), true)) {
            $errors[] = "Путь выходит за пределы игры: $rawRel";
            return;
        }
        if ($isLink) {
            $errors[] = "Ссылки в архиве запрещены: $rel";
            return;
        }
        if (count($entries) >= 500 && !$reportedCount) {
            $errors[] = 'Слишком много файлов в архиве (максимум 500)';
            $reportedCount = true;
        }
        $totalSize += $size;
        if ($totalSize > 100 * 1024 * 1024 && !$reportedTotal) {
            $errors[] = 'Суммарный размер файлов превышает 100 МБ';
            $reportedTotal = true;
        }
        if ($size > 32 * 1024 * 1024)
            $errors[] = "Файл слишком большой (максимум 32 МБ): $rel";
        $ext = strtolower(pathinfo($rel, PATHINFO_EXTENSION));
        if (!in_array($ext, $allowedExts, true)) {
            $errors[] = "Файл запрещённого типа: $rel";
            return;
        }
        $entries[] = [$rel, $ref];
    };

    try {
        if ($isZip) {
            if (!class_exists('ZipArchive'))
                throw new Exception('ZipArchive is not available on the server', 500);
            $zip = new ZipArchive();
            if ($zip->open($file['tmp_name']) !== true)
                throw new Exception('Не удалось открыть zip архив', 400);
            for ($i = 0; $i < $zip->numFiles; ++$i) {
                $stat = $zip->statIndex($i);
                if (!is_array($stat) || str_ends_with($stat['name'], '/'))
                    continue;
                $mode = (($stat['external_attributes'] ?? 0) >> 16) & 0170000;
                $checkEntry($stat['name'], (int) $stat['size'], $mode === 0120000, $i);
            }
            $zip->close();
        } else {
            if (!class_exists('PharData'))
                throw new Exception('PharData is not available on the server', 500);
            // PharData recognizes the format by filename extension, and
            // PHP uploads land in extension-less temp files — copy first.
            $tarCopy = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-import-' . bin2hex(random_bytes(4)) . '.tar.gz';
            if (!copy($file['tmp_name'], $tarCopy))
                throw new Exception('Не удалось прочитать загруженный архив', 400);
            try {
                $phar = new PharData($tarCopy);
            } catch (Exception $e) {
                @unlink($tarCopy);
                throw new Exception('Не удалось открыть tar.gz архив: ' . $e->getMessage(), 400);
            }
            $prefix = 'phar://' . realpath($tarCopy) . '/';
            // NOTE: no SKIP_DOTS here — on PharData it yields zero files.
            $iterator = new RecursiveIteratorIterator($phar);
            foreach ($iterator as $entry) {
                if (!$entry->isFile())
                    continue;
                $rel = substr($entry->getPathname(), strlen($prefix));
                $checkEntry($rel, (int) $entry->getSize(), $entry->isLink(), $entry->getPathname());
            }
            unset($phar, $entry);
            // $tarCopy is removed after extraction below (phar:// refs)
        }
    } catch (Exception $e) {
        removeTreeCreate($stagingDir);
        throw $e;
    }

    // Single top-level folder wraps the game in most exported archives.
    $tops = [];
    foreach ($entries as [$rel]) {
        $parts = explode('/', $rel, 2);
        $tops[$parts[0]] = isset($parts[1]);
    }
    $stripPrefix = '';
    if (count($tops) === 1) {
        $top = array_key_first($tops);
        if ($tops[$top])
            $stripPrefix = $top . '/';
    }

    $zipReader = null;
    if ($isZip) {
        $zipReader = new ZipArchive();
        $zipReader->open($file['tmp_name']);
    }
    foreach ($entries as [$rel, $ref]) {
        $destRel = $stripPrefix !== '' ? substr($rel, strlen($stripPrefix)) : $rel;
        if ($destRel === '')
            continue;
        $dest = $stagingDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $destRel);
        $destDir = dirname($dest);
        if (!is_dir($destDir))
            mkdir($destDir, 0777, true);
        $content = $isZip ? $zipReader->getFromIndex($ref) : file_get_contents($ref);
        if ($content === false) {
            $errors[] = "Не удалось прочитать файл из архива: $rel";
            continue;
        }
        file_put_contents($dest, $content);
    }
    if ($zipReader)
        $zipReader->close();
    if (isset($tarCopy) && $tarCopy)
        @unlink($tarCopy);

    $info = validateImportedGame($stagingDir, $errors);

    $postedId = sanitizeSegmentImport(strtolower(trim((string) ($_POST['id'] ?? ''))));
    $topName = $stripPrefix !== '' ? explode('/', $stripPrefix)[0] : '';
    $gameId = $postedId
        ?: sanitizeSegmentImport(strtolower($topName))
        ?: sanitizeSegmentImport(strtolower((string) ($info['name'] ?? '')));

    if ($gameId === '' || !preg_match('/^[a-z0-9][a-z0-9_-]*$/', $gameId))
        $errors[] = 'Не удалось определить ID игры — укажите его латинскими буквами, цифрами, дефисом или подчёркиванием';
    elseif (file_exists($rootGamesPath . $gameId))
        $errors[] = "Игра с ID \"$gameId\" уже существует";

    if ($errors) {
        removeTreeCreate($stagingDir);
        http_response_code(400);
        echo json_encode(['success' => false, 'errors' => $errors], JSON_UNESCAPED_UNICODE);
        return;
    }

    if (!rename($stagingDir, $rootGamesPath . $gameId)) {
        removeTreeCreate($stagingDir);
        throw new Exception('Failed to install imported game', 500);
    }

    // Authorization state is never taken from the archive: strip any
    // forged owner/active fields and register the importer as owner.
    $targetInfoPath = $rootGamesPath . $gameId . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $targetInfo = json_decode((string) file_get_contents($targetInfoPath), true);
    if (is_array($targetInfo)) {
        unset($targetInfo['owner'], $targetInfo['active'], $targetInfo['deactivatedBy'], $targetInfo['deactivatedByName']);
        file_put_contents($targetInfoPath, json_encode($targetInfo, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n");
    }
    unset($info['raw']['owner'], $info['raw']['active'], $info['raw']['deactivatedBy'], $info['raw']['deactivatedByName']);
    gameStateRegisterOwner($gameId, $currentUser);

    echo json_encode([
        'success' => true,
        'game' => $info['raw'] + gameStatePublicFields($gameId) + [
            'resource' => '/resources/games/' . $gameId,
            'descriptor' => '/resources/games/' . $gameId . '/config/descriptor.toml',
        ],
    ]);
}

function sanitizeSegmentImport(string $value): string
{
    $value = preg_replace('/[^a-z0-9_-]+/', '-', trim($value)) ?? '';
    return trim($value, '-');
}

function validateImportedGame(string $dir, array &$errors): array
{
    $result = ['name' => null, 'raw' => []];

    // info.json
    $infoPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $info = null;
    if (!is_file($infoPath)) {
        $errors[] = 'Нет файла config/info.json';
    } else {
        $info = json_decode(file_get_contents($infoPath), true);
        if (!is_array($info)) {
            $errors[] = 'Некорректный config/info.json';
            $info = null;
        }
    }
    if (is_array($info)) {
        $result['raw'] = $info;
        $lang = $info['langs'][0] ?? null;
        $name = $lang ? trim((string) ($info[$lang]['name'] ?? '')) : '';
        if ($name === '')
            $errors[] = 'В config/info.json не указано название игры';
        else
            $result['name'] = $name;
    }

    // descriptor.toml
    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';
    if (!is_file($descriptorPath)) {
        $errors[] = 'Нет файла config/descriptor.toml';
        return $result;
    }
    $sections = descriptorParse(file_get_contents($descriptorPath));
    $byPath = [];
    foreach ($sections as $section)
        $byPath[implode('.', $section['path'])] = $section['kv'];
    $gameFile = fn(string $rel) => $dir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel);

    // templates + required slots
    $slotChecks = [
        'dialog' => 'data-slot="text"',
        'choices' => 'data-slot="items"',
        'sceneTitle' => 'data-slot="title"',
    ];
    foreach ($slotChecks as $slot => $needle) {
        $file = $byPath['templates'][$slot] ?? null;
        if (!$file) {
            $errors[] = "В дескрипторе нет шаблона $slot";
            continue;
        }
        if (!is_file($gameFile($file))) {
            $errors[] = "Нет файла шаблона $slot: $file";
            continue;
        }
        if (!str_contains(file_get_contents($gameFile($file)), $needle))
            $errors[] = "Шаблон $slot не содержит обязательного слота: $needle";
    }
    if (isset($byPath['templates']['styles']) && !is_file($gameFile($byPath['templates']['styles'])))
        $errors[] = 'Нет файла стилей: ' . $byPath['templates']['styles'];

    // scenes + syntax
    $sceneKeys = [];
    foreach ($byPath as $path => $kv) {
        if (str_starts_with($path, 'scenes.')) {
            $key = substr($path, strlen('scenes.'));
            $sceneKeys[] = $key;
            $ru = $kv['RU'] ?? null;
            if (!$ru) {
                $errors[] = "У сцены $key не указан файл (RU)";
                continue;
            }
            if (!is_file($gameFile($ru))) {
                $errors[] = "Нет файла сцены $key: $ru";
                continue;
            }
            foreach (validateImportedAct(file_get_contents($gameFile($ru)), $ru, $sceneKeys) as $e)
                $errors[] = $e;
        }
    }
    if (!$sceneKeys)
        $errors[] = 'В дескрипторе нет ни одной сцены';

    // background/person sprite files
    foreach ($byPath as $path => $kv) {
        if (str_starts_with($path, 'backgrounds.') && isset($kv['src']) && !is_file($gameFile($kv['src'])))
            $errors[] = "Нет файла фона {$kv['src']}";
        if (str_ends_with($path, '.sprites')) {
            foreach ($kv as $emotion => $src) {
                if (!is_file($gameFile($src)))
                    $errors[] = "Нет файла спрайта $src";
            }
        }
    }

    return $result;
}

// Mirrors ActParser._stripComment: '//' starts a comment only outside
// quoted strings (there are no backslash escapes in the format).
function actStripComment(string $line): string
{
    $inString = false;
    $stringChar = null;
    $len = strlen($line);
    for ($i = 0; $i < $len - 1; $i++) {
        $ch = $line[$i];
        if ($inString) {
            if ($ch === $stringChar)
                $inString = false;
        } elseif ($ch === '"' || $ch === "'") {
            $inString = true;
            $stringChar = $ch;
        } elseif ($ch === '/' && $line[$i + 1] === '/') {
            return substr($line, 0, $i);
        }
    }
    return $line;
}

function validateImportedAct(string $text, string $rel, array $sceneKeys): array
{
    $known = ['setBackground', 'showTitle', 'showPhrase', 'showPhrasePerson', 'showChoice', 'showChoicePerson', 'if', 'goto', 'gotoNext', 'gotoScene', 'gotoNextScene', 'cloneVar', 'setVar', 'addVar', 'addStats', 'movePersonSprite', 'showPersonSprite', 'hidePerson', 'end'];
    $errors = [];
    $labels = [];
    $pendingTargets = [];
    $inGroup = false;
    $lines = preg_split('/\r\n|\r|\n/', $text);

    foreach ($lines as $idx => $rawLine) {
        $lineNo = $idx + 1;
        $line = trim(actStripComment($rawLine));
        if ($line === '')
            continue;

        if (str_starts_with($line, '[')) {
            if (!str_ends_with($line, ']')) {
                $errors[] = "$rel:$lineNo: строка не закрыта ]";
                continue;
            }
            $key = trim(substr($line, 1, -1));
            if ($key === '') {
                $errors[] = "$rel:$lineNo: пустая метка группы";
                continue;
            }
            if (isset($labels[$key]))
                $errors[] = "$rel:$lineNo: группа [$key] повторяется";
            $labels[$key] = true;
            $inGroup = true;
            continue;
        }

        if (!$inGroup) {
            $errors[] = "$rel:$lineNo: действие вне группы";
            continue;
        }

        $openPos = strpos($line, '(');
        if ($openPos === false) {
            $errors[] = "$rel:$lineNo: нет открывающей скобки (";
            continue;
        }
        $name = trim(substr($line, 0, $openPos));
        if (!preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $name)) {
            $errors[] = "$rel:$lineNo: некорректное имя действия";
            continue;
        }
        if (!in_array($name, $known, true))
            $errors[] = "$rel:$lineNo: неизвестное действие \"$name\"";

        $depth = 0;
        $closePos = null;
        for ($p = $openPos; $p < strlen($line); ++$p) {
            if ($line[$p] === '(')
                $depth++;
            elseif ($line[$p] === ')') {
                $depth--;
                if ($depth === 0) {
                    $closePos = $p;
                    break;
                }
            }
        }
        if ($closePos === null) {
            $errors[] = "$rel:$lineNo: незакрытая скобка (";
            continue;
        }

        $rest = trim(substr($line, $closePos + 1));
        $target = null;
        if ($rest !== '') {
            if (str_starts_with($rest, ':'))
                $target = trim(substr($rest, 1));
            else
                $errors[] = "$rel:$lineNo: мусор после закрывающей скобки";
        }

        $argsStr = substr($line, $openPos + 1, $closePos - $openPos - 1);
        $args = actSplitArgs($argsStr);

        if ($name === 'goto' && ($args[0] ?? '') !== '')
            $pendingTargets[] = [$lineNo, actUnquote($args[0])];
        if ($name === 'if') {
            if ($target === null || $target === '')
                $errors[] = "$rel:$lineNo: у if не указана целевая группа";
            else
                $pendingTargets[] = [$lineNo, $target];
        }
        if ($name === 'gotoScene' && ($args[0] ?? '') !== '' && !in_array(actUnquote($args[0]), $sceneKeys, true))
            $errors[] = "$rel:$lineNo: сцена \"" . actUnquote($args[0]) . '" не найдена в дескрипторе';
    }

    foreach ($pendingTargets as [$lineNo, $target]) {
        if (!isset($labels[$target]))
            $errors[] = "$rel:$lineNo: целевая группа [$target] не существует";
    }

    return $errors;
}

function actSplitArgs(string $argsStr): array
{
    $args = [];
    $current = '';
    $quote = null;
    $depth = 0;
    for ($i = 0; $i < strlen($argsStr); ++$i) {
        $ch = $argsStr[$i];
        if ($quote) {
            $current .= $ch;
            if ($ch === $quote)
                $quote = null;
            continue;
        }
        if ($ch === '"' || $ch === "'") {
            $quote = $ch;
            $current .= $ch;
            continue;
        }
        if ($ch === '(')
            $depth++;
        if ($ch === ')')
            $depth--;
        if ($ch === ',' && $depth === 0) {
            $args[] = trim($current);
            $current = '';
            continue;
        }
        $current .= $ch;
    }
    if (trim($current) !== '')
        $args[] = trim($current);
    return $args;
}

function actUnquote(string $value): string
{
    $value = trim($value);
    if (strlen($value) >= 2) {
        $first = $value[0];
        if (($first === '"' || $first === "'") && str_ends_with($value, $first))
            return substr($value, 1, -1);
    }
    return $value;
}
