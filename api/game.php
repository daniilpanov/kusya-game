<?php
require_once __DIR__ . '/descriptor.php';
require_once __DIR__ . '/act-scan.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/game-state.php';
require_once __DIR__ . '/game-versions.php';

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

try {
    // /api/games/<gameId>/<info|duplicate|archive|assets>
    $uriParts = explode('/', trim($_SERVER['REQUEST_URI'], '/'));
    if (count($uriParts) !== 4 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games')
        throw new Exception('Not found', 404);

    $gameId = $uriParts[2];
    $action = $uriParts[3];

    switch ($action) {
        case 'info':
            requireMethod('POST');
            updateGameInfo($gameId);
            break;
        case 'duplicate':
            requireMethod('POST');
            duplicateGame($gameId);
            break;
        case 'archive':
            requireMethod('GET');
            archiveGame($gameId);
            break;
        case 'download-templates':
            requireMethod('POST');
            downloadTemplates($gameId);
            break;
        case 'assets':
            requireMethod('POST');
            uploadAsset($gameId);
            break;
        case 'entities':
            requireMethod('POST');
            entityOp($gameId);
            break;
        case 'files':
            requireMethod('POST');
            filesOp($gameId);
            break;
        case 'deactivate':
            requireMethod('POST');
            setGameActive($gameId);
            break;
        default:
            throw new Exception('Not found', 404);
    }
} catch (Exception $e) {
    $code = $e->getCode() ?: 400;
    http_response_code((int) $code);
    echo json_encode([
        'success' => false,
        'error' => $e->getMessage()
    ]);
}

function requireMethod(string $method): void
{
    if ($_SERVER['REQUEST_METHOD'] !== $method)
        throw new Exception('Method not allowed', 405);
}

function gamesRoot(): string
{
    return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
}

function requireGameDir(string $gameId): string
{
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);

    $dir = realpath(gamesRoot() . $gameId);
    $root = realpath(gamesRoot());
    if (!$dir || !$root || strpos($dir, $root . DIRECTORY_SEPARATOR) !== 0
        || !file_exists($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        throw new Exception("Game \"$gameId\" not found", 404);

    return $dir;
}

function gameListItem(string $gameId): array
{
    $info = json_decode(file_get_contents(
        gamesRoot() . $gameId . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'
    ), true);
    if (!is_array($info))
        $info = [];
    unset($info['owner'], $info['active'], $info['deactivatedBy'], $info['deactivatedByName'],
        $info['tiers'], $info['canManage'], $info['workResource'], $info['workDescriptor']);
    $item = $info + gameStatePublicFields($gameId) + [
        'resource' => '/resources/games/' . $gameId,
        'descriptor' => '/resources/games/' . $gameId . '/config/descriptor.toml',
    ];
    $tierFields = tierPublicFields($gameId);
    if ($tierFields !== null)
        $item += $tierFields;
    return $item;
}

function readJsonBody(): array
{
    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);
    return $payload;
}

function atomicWrite(string $path, string $content): void
{
    $tmpPath = $path . '.tmp';
    if (file_put_contents($tmpPath, $content) === false)
        throw new Exception('Failed to write temp file', 500);
    if (!rename($tmpPath, $path)) {
        @unlink($tmpPath);
        throw new Exception('Failed to replace file', 500);
    }
}

function sanitizeSegment(string $value): string
{
    $value = preg_replace('/[^A-Za-z0-9_-]+/', '-', trim($value)) ?? '';
    return trim($value, '-');
}

function updateGameInfo(string $gameId): void
{
    requireGameDir($gameId);
    $payload = readJsonBody();
    gameStateRequireManager($gameId);

    // The title/description live in every tier copy. "dev" writes the
    // working copy (reaches the public list only on publish); "prod"
    // writes the published copy immediately (the UI warns about that).
    $target = (string) ($payload['target'] ?? 'prod');
    if (!in_array($target, ['prod', 'dev'], true))
        throw new Exception('target must be prod or dev', 400);
    $dir = $target === 'dev' ? ensureSketchDir($gameId) : tierProdDir($gameId);

    $infoPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $info = json_decode(file_get_contents($infoPath), true);
    if (!is_array($info))
        throw new Exception('Invalid info.json', 500);

    $lang = $info['langs'][0] ?? 'RU';
    if (!isset($info[$lang]) || !is_array($info[$lang]))
        $info[$lang] = [];

    if (isset($payload['title'])) {
        $title = trim((string) $payload['title']);
        if ($title === '')
            throw new Exception('Title must not be empty', 400);
        $info[$lang]['name'] = $title;
    }
    if (isset($payload['description']))
        $info[$lang]['description'] = trim((string) $payload['description']);

    atomicWrite($infoPath, json_encode($info, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n");

    echo json_encode(['success' => true, 'infoTarget' => $target, 'game' => gameListItem($gameId)]);
}

// Deactivate/reactivate a game (sketch): owner or admin only. The
// deactivatedBy marker distinguishes admin action from the owner's own
// for the notification shown to the owner in the games list.
function setGameActive(string $gameId): void
{
    requireGameDir($gameId);
    $payload = readJsonBody();
    if (!isset($payload['active']) || !is_bool($payload['active']))
        throw new Exception('active должно быть true или false', 400);

    // Activation state lives only in the server-side registry (db/);
    // anything written into the game folder is untrusted content.
    gameStateRequireManager($gameId);
    $me = authCurrentUser();
    $isAdmin = authCurrentRole() === 'admin';
    $entry = gameStateEntry($gameId);
    $currentlyActive = ($entry['active'] ?? true) !== false;

    if ($payload['active']) {
        if (!$currentlyActive && ($entry['deactivatedBy'] ?? null) === 'admin' && !$isAdmin)
            throw new Exception('Игру, деактивированную администратором, может активировать только администратор', 403);
        gameStateSetActive($gameId, true, null, null);
    } else {
        if (!$currentlyActive && ($entry['deactivatedBy'] ?? null) === 'admin' && !$isAdmin)
            throw new Exception('Игра уже деактивирована администратором', 403);
        // An admin (re-)deactivation always stamps the admin as actor.
        $actorKind = $isAdmin ? 'admin' : 'owner';
        gameStateSetActive($gameId, false, $actorKind, $me);
    }

    echo json_encode(['success' => true, 'game' => gameListItem($gameId)]);
}

function duplicateGame(string $gameId): void
{
    $dir = requireGameDir($gameId);
    $currentUser = authRequireGameCreator();
    $payload = readJsonBody();

    $newId = trim((string) ($payload['newId'] ?? ''));
    if (!preg_match('/^[a-z0-9][a-z0-9_-]*$/', $newId))
        throw new Exception('Invalid new game id (lowercase letters, digits, - and _)', 400);

    $targetDir = gamesRoot() . $newId;
    if (file_exists($targetDir))
        throw new Exception("Game \"$newId\" already exists", 409);

    $stagingDir = gamesRoot() . '.tmp-duplicate-' . bin2hex(random_bytes(4));
    copyTree($dir, $stagingDir);

    $infoPath = $stagingDir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $info = json_decode(file_get_contents($infoPath), true);
    if (is_array($info)) {
        $lang = $info['langs'][0] ?? 'RU';
        $title = trim((string) ($payload['title'] ?? ''));
        if ($title !== '')
            $info[$lang]['name'] = $title;
        elseif (isset($info[$lang]['name']))
            $info[$lang]['name'] .= ' (копия)';
        unset($info['owner'], $info['active'], $info['deactivatedBy'], $info['deactivatedByName']);
        atomicWrite($infoPath, json_encode($info, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n");
    }

    if (!rename($stagingDir, $targetDir)) {
        removeTree($stagingDir);
        throw new Exception('Failed to create duplicate game', 500);
    }
    gameStateRegisterOwner($newId, $currentUser);

    echo json_encode(['success' => true, 'game' => gameListItem($newId)]);
}

function copyTree(string $src, string $dst): void
{
    if (!mkdir($dst, 0777, true) && !is_dir($dst))
        throw new Exception('Failed to create directory', 500);

    $entries = scandir($src);
    if ($entries === false)
        throw new Exception('Failed to read game directory', 500);

    foreach ($entries as $entry) {
        if ($entry === '.' || $entry === '..' || str_ends_with($entry, '.bak'))
            continue;
        $from = $src . DIRECTORY_SEPARATOR . $entry;
        $to = $dst . DIRECTORY_SEPARATOR . $entry;
        if (is_dir($from))
            copyTree($from, $to);
        elseif (!copy($from, $to))
            throw new Exception('Failed to copy game files', 500);
    }
}

function removeTree(string $dir): void
{
    if (!is_dir($dir))
        return;
    foreach (scandir($dir) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $path = $dir . DIRECTORY_SEPARATOR . $entry;
        is_dir($path) ? removeTree($path) : unlink($path);
    }
    rmdir($dir);
}

function archiveGame(string $gameId): void
{
    $dir = requireGameDir($gameId);

    $format = strtolower((string) ($_GET['format'] ?? 'zip'));
    if (!in_array($format, ['zip', 'tar.gz'], true))
        throw new Exception('Invalid archive format (zip or tar.gz)', 400);
    $scope = strtolower((string) ($_GET['scope'] ?? 'all'));
    if (!in_array($scope, ['all', 'assets'], true))
        throw new Exception('Invalid archive scope (all or assets)', 400);

    $files = []; // [absolute path, relative path]
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS)
    );
    foreach ($iterator as $file) {
        if (!$file->isFile())
            continue;
        $path = $file->getPathname();
        if (str_ends_with($path, '.bak'))
            continue;
        $rel = str_replace(DIRECTORY_SEPARATOR, '/', substr($path, strlen($dir) + 1));
        if ($scope === 'assets'
            && !str_starts_with($rel, 'bg/')
            && !str_starts_with($rel, 'sprites/')
            && !str_starts_with($rel, 'misc/')
            && !str_starts_with($rel, 'scripts/'))
            continue;
        $files[] = [$path, $rel];
    }

    $suffix = $scope === 'assets' ? '-assets' : '';
    $tmpBase = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-' . $gameId . '-' . bin2hex(random_bytes(4));

    if ($format === 'zip') {
        if (!class_exists('ZipArchive'))
            throw new Exception('ZipArchive is not available on the server', 500);
        $archivePath = $tmpBase . '.zip';
        $zip = new ZipArchive();
        if ($zip->open($archivePath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true)
            throw new Exception('Failed to create archive', 500);
        foreach ($files as [$path, $rel])
            $zip->addFile($path, $rel);
        $zip->close();
        $mime = 'application/zip';
        $filename = $gameId . $suffix . '.zip';
    } else {
        if (!class_exists('PharData'))
            throw new Exception('PharData is not available on the server', 500);
        $tarPath = $tmpBase . '.tar';
        $phar = new PharData($tarPath);
        foreach ($files as [$path, $rel])
            $phar->addFile($path, $rel);
        $gz = $phar->compress(Phar::GZ);
        unset($phar, $gz);
        $archivePath = $tarPath . '.gz';
        $mime = 'application/gzip';
        $filename = $gameId . $suffix . '.tar.gz';
    }

    header('Content-Type: ' . $mime);
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    header('Content-Length: ' . filesize($archivePath));
    readfile($archivePath);
    unlink($archivePath);
    if ($format === 'tar.gz')
        unlink(substr($archivePath, 0, -3)); // the intermediate .tar
}

function downloadTemplates(string $gameId): void
{
    $dir = requireGameDir($gameId);
    $payload = readJsonBody();

    $requested = $payload['files'] ?? null;
    if (!is_array($requested) || !$requested)
        throw new Exception('Body must be JSON: {"files": ["<template file>", ...]}', 400);

    $sections = descriptorLoad($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml');
    $allowed = [];
    $templatesIndex = descriptorSectionIndex($sections, ['templates']);
    if ($templatesIndex !== null)
        $allowed = array_values($sections[$templatesIndex]['kv']);

    $selected = [];
    foreach ($requested as $file) {
        $file = (string) $file;
        if (!in_array($file, $allowed, true))
            throw new Exception("Template \"$file\" is not registered in the game descriptor", 400);
        $path = $dir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $file);
        if (!is_file($path))
            throw new Exception("Template file \"$file\" not found", 404);
        $selected[] = [$path, $file];
    }

    if (!class_exists('ZipArchive'))
        throw new Exception('ZipArchive is not available on the server', 500);

    $zipPath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-' . $gameId . '-templates-' . bin2hex(random_bytes(4)) . '.zip';
    $zip = new ZipArchive();
    if ($zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true)
        throw new Exception('Failed to create archive', 500);
    foreach ($selected as [$path, $rel])
        $zip->addFile($path, $rel);
    $zip->close();

    header('Content-Type: application/zip');
    header('Content-Disposition: attachment; filename="' . $gameId . '-templates.zip"');
    header('Content-Length: ' . filesize($zipPath));
    readfile($zipPath);
    unlink($zipPath);
}

function uploadAsset(string $gameId): void
{
    requireGameDir($gameId);
    gameStateRequireManager($gameId);
    $dir = ensureSketchDir($gameId);

    $kind = preg_replace('/[^a-z]/', '', strtolower((string) ($_POST['kind'] ?? '')));
    if (!in_array($kind, ['background', 'sprite', 'template', 'script', 'misc'], true))
        throw new Exception('Invalid asset kind', 400);

    $file = $_FILES['file'] ?? null;
    $uploadError = is_array($file) ? ($file['error'] ?? UPLOAD_ERR_NO_FILE) : UPLOAD_ERR_NO_FILE;
    if ($uploadError !== UPLOAD_ERR_OK) {
        $messages = [
            UPLOAD_ERR_INI_SIZE => 'File exceeds the server upload limit (upload_max_filesize=' . ini_get('upload_max_filesize') . ', post_max_size=' . ini_get('post_max_size') . ')',
            UPLOAD_ERR_FORM_SIZE => 'File exceeds the form size limit',
            UPLOAD_ERR_PARTIAL => 'File was only partially uploaded',
            UPLOAD_ERR_NO_FILE => 'No file was uploaded',
        ];
        throw new Exception($messages[$uploadError] ?? 'File upload failed', 400);
    }
    if (($file['size'] ?? 0) > 20 * 1024 * 1024)
        throw new Exception('File is larger than 20 MB', 400);

    $originalName = basename((string) $file['name']);
    $ext = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
    $stem = sanitizeSegment(pathinfo($originalName, PATHINFO_FILENAME));
    $safeFilename = preg_replace('/[^A-Za-z0-9._-]/', '_', $originalName) ?? '';
    $replace = !empty($_POST['replace']);

    $imageExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'];
    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';
    $registered = null;

    switch ($kind) {
        case 'background':
            if (!in_array($ext, $imageExts, true))
                throw new Exception('Background must be an image (png/jpg/webp/gif/svg)', 400);
            $bgId = sanitizeSegment((string) ($_POST['name'] ?? '')) ?: $stem;
            if ($bgId === '')
                throw new Exception('Background id is required', 400);
            $isPortrait = (string) ($_POST['variant'] ?? '') === 'portrait';
            if ($isPortrait) {
                $existing = descriptorLoad($descriptorPath);
                $idx = descriptorSectionIndex($existing, ['backgrounds', $bgId]);
                if ($idx === null || empty($existing[$idx]['kv']['src']))
                    throw new Exception("Портретная версия требует существующий фон \"$bgId\" (сначала загрузите обычный)", 400);
            }
            $relPath = 'bg/' . $safeFilename;
            $registered = ['background' => $bgId, 'portrait' => $isPortrait];
            break;

        case 'sprite':
            if (!in_array($ext, $imageExts, true))
                throw new Exception('Sprite must be an image (png/jpg/webp/gif/svg)', 400);
            $personId = sanitizeSegment((string) ($_POST['person'] ?? ''));
            $emotion = sanitizeSegment((string) ($_POST['name'] ?? '')) ?: $stem;
            if ($personId === '' || $emotion === '')
                throw new Exception('Person and emotion are required for a sprite', 400);
            $relPath = 'sprites/' . $personId . '/' . $emotion . '.' . $ext;
            $registered = ['person' => $personId, 'emotion' => $emotion];
            break;

        case 'template':
            $slots = [
                'dialog' => ['dialog_template.html', 'html'],
                'choices' => ['choices_template.html', 'html'],
                'sceneTitle' => ['scene_title_template.html', 'html'],
                'styles' => ['styles.css', 'css'],
            ];
            $slot = (string) ($_POST['slot'] ?? '');
            if (!isset($slots[$slot]))
                throw new Exception('Invalid template slot', 400);
            [$canonical, $expectedExt] = $slots[$slot];
            if ($ext !== $expectedExt)
                throw new Exception("Template \"$slot\" must be a .$expectedExt file", 400);
            $relPath = $canonical;
            $replace = true; // uploading a template is an explicit overwrite
            $registered = ['template' => $slot];
            break;

        case 'script':
            if ($ext !== 'js')
                throw new Exception('Script must be a .js file', 400);
            $scriptId = sanitizeSegment((string) ($_POST['name'] ?? '')) ?: $stem;
            if ($scriptId === '')
                throw new Exception('Script id is required', 400);
            $relPath = 'scripts/' . $scriptId . '.js';
            $registered = ['script' => $scriptId];
            break;

        default: // misc
            $allowed = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'ogg', 'wav', 'mp4', 'webm', 'txt', 'json', 'html', 'css'];
            if (!in_array($ext, $allowed, true))
                throw new Exception('Unsupported file type for misc assets', 400);
            $relPath = 'misc/' . $safeFilename;
            break;
    }

    $targetPath = $dir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relPath);
    if (file_exists($targetPath) && !$replace)
        throw new Exception("File \"$relPath\" already exists (set replace to overwrite)", 409);

    $targetDir = dirname($targetPath);
    if (!is_dir($targetDir) && !mkdir($targetDir, 0777, true))
        throw new Exception('Failed to create asset directory', 500);
    $gameRoot = realpath($dir);
    $realTargetDir = realpath($targetDir);
    if (!$gameRoot || !$realTargetDir || strpos($realTargetDir, $gameRoot) !== 0)
        throw new Exception('Invalid asset path', 400);

    $tmpPath = $targetPath . '.tmp';
    if (!move_uploaded_file($file['tmp_name'], $tmpPath) || !rename($tmpPath, $targetPath)) {
        @unlink($tmpPath);
        throw new Exception('Failed to store uploaded file', 500);
    }

    if ($kind === 'background') {
        $sections = descriptorLoad($descriptorPath);
        if (!empty($registered['portrait'])) {
            descriptorSetValue($sections, ['backgrounds', $registered['background']], 'portrait_src', $relPath);
        } else {
            descriptorSetValue($sections, ['backgrounds', $registered['background']], 'src', $relPath);
            if (descriptorSectionIndex($sections, ['backgrounds', $registered['background']]) !== null
                && !isset($sections[descriptorSectionIndex($sections, ['backgrounds', $registered['background']])]['kv']['position']))
                descriptorSetValue($sections, ['backgrounds', $registered['background']], 'position', 'static');
        }
        descriptorSave($descriptorPath, $sections);
    } elseif ($kind === 'sprite') {
        $sections = descriptorLoad($descriptorPath);
        $personIndex = descriptorSectionIndex($sections, ['persons', $registered['person']]);
        if ($personIndex === null) {
            descriptorSetValue($sections, ['persons', $registered['person']], 'name', $registered['person']);
            $personIndex = descriptorSectionIndex($sections, ['persons', $registered['person']]);
        }
        if (!isset($sections[$personIndex]['kv']['name']))
            descriptorSetValue($sections, ['persons', $registered['person']], 'name', $registered['person']);
        descriptorSetValue($sections, ['persons', $registered['person'], 'sprites'], $registered['emotion'], $relPath);
        descriptorSave($descriptorPath, $sections);
    } elseif ($kind === 'template') {
        $sections = descriptorLoad($descriptorPath);
        descriptorSetValue($sections, ['templates'], $registered['template'], $relPath);
        descriptorSave($descriptorPath, $sections);
    } elseif ($kind === 'script') {
        $sections = descriptorLoad($descriptorPath);
        descriptorSetValue($sections, ['scripts'], $registered['script'], $relPath);
        descriptorSave($descriptorPath, $sections);
    }

    echo json_encode([
        'success' => true,
        'asset' => [
            'kind' => $kind,
            'path' => $relPath,
            'registered' => $registered !== null,
        ],
    ]);
}

// --- Entity operations (create/rename/delete with usage checks) ---
// Every delete/rename first scans scene and script usages; a referenced
// entity cannot be deleted (409 with the referencing places), and a
// rename rewrites the references in .act scenes and in the bounded set
// of script patterns (see act-scan.php) automatically.

function entityNewId($value): string
{
    $id = trim((string) $value);
    if (!preg_match('/^[a-z0-9_-]+$/', $id))
        throw new Exception('Идентификатор — только строчные буквы, цифры, _ и -', 400);
    return $id;
}

function entityOldId($value): string
{
    $id = trim((string) $value);
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $id))
        throw new Exception('Invalid identifier', 400);
    return $id;
}

function entitySectionKv(array $sections, array $path): ?array
{
    $index = descriptorSectionIndex($sections, $path);
    return $index === null ? null : $sections[$index]['kv'];
}

function entityReplaceScripts(string $dir, array $rules): void
{
    kusyaReplaceInScripts($dir, static function (string $text) use ($rules) {
        foreach ($rules as [$regex, $replacer])
            $text = preg_replace_callback($regex, $replacer, $text);
        return $text;
    });
}

function entityOp(string $gameId): void
{
    requireGameDir($gameId);
    gameStateRequireManager($gameId);
    $dir = ensureSketchDir($gameId);
    $payload = readJsonBody();
    $entity = (string) ($payload['entity'] ?? '');
    $op = (string) ($payload['op'] ?? '');
    if (!in_array($entity, ['background', 'person', 'emotion', 'script', 'stat'], true)
        || !in_array($op, ['create', 'update', 'rename', 'delete'], true))
        throw new Exception('Unknown entity/op', 400);

    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';
    $sections = descriptorLoad($descriptorPath);
    $save = static function () use (&$sections, $descriptorPath) {
        descriptorBackup($descriptorPath);
        descriptorSave($descriptorPath, $sections);
    };
    $usages = static fn() => kusyaScanUsages($dir, $sections);
    $personActions = ['showPhrasePerson', 'showChoicePerson', 'showPersonSprite', 'movePersonSprite', 'hidePerson'];

    if ($entity === 'background') {
        if ($op === 'delete') {
            $id = entityOldId($payload['id'] ?? '');
            $kv = entitySectionKv($sections, ['backgrounds', $id]);
            if ($kv === null)
                throw new Exception("Фон \"$id\" не найден", 404);
            kusyaAssertUnused($usages(), ['background:' . $id], "Фон \"$id\"");
            $src = $kv['src'] ?? null;
            descriptorRemoveSection($sections, ['backgrounds', $id]);
            $save();
            if ($src && is_file(kusyaGamePath($dir, $src)))
                unlink(kusyaGamePath($dir, $src));
        } elseif ($op === 'rename') {
            $from = entityOldId($payload['from'] ?? '');
            $to = entityNewId($payload['to'] ?? '');
            if (entitySectionKv($sections, ['backgrounds', $from]) === null)
                throw new Exception("Фон \"$from\" не найден", 404);
            if ($to === $from || entitySectionKv($sections, ['backgrounds', $to]) !== null)
                throw new Exception("Фон \"$to\" уже существует", 409);
            kusyaRewriteSceneActions($dir, $sections, static fn($name, $arg) =>
                ($name === 'setBackground' && $arg === $from) ? $to : null);
            $q = preg_quote($from, '/');
            entityReplaceScripts($dir, [
                ['/((?:loadImageById|backgroundUrlById)\s*\(\s*)([\'"])' . $q . '\2/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2]],
                ['/(urlById\s*\(\s*[\'"]background[\'"]\s*,\s*)([\'"])' . $q . '\2/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2]],
                ['/(action_setBackground\s*\(\s*\[\s*)([\'"])' . $q . '\2/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2]],
            ]);
            descriptorRenameSectionPrefix($sections, ['backgrounds', $from], ['backgrounds', $to]);
            $save();
        } else {
            throw new Exception('Фон поддерживает только rename/delete (создание — загрузкой)', 400);
        }
    } elseif ($entity === 'person') {
        if ($op === 'create') {
            $id = entityNewId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['persons', $id]) !== null)
                throw new Exception("Персонаж \"$id\" уже существует", 409);
            $name = trim((string) ($payload['name'] ?? '')) ?: $id;
            descriptorSetValue($sections, ['persons', $id], 'name', $name);
            $save();
        } elseif ($op === 'update') {
            $id = entityOldId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['persons', $id]) === null)
                throw new Exception("Персонаж \"$id\" не найден", 404);
            $name = trim((string) ($payload['name'] ?? ''));
            if ($name === '')
                throw new Exception('Имя персонажа не может быть пустым', 400);
            descriptorSetValue($sections, ['persons', $id], 'name', $name);
            $save();
        } elseif ($op === 'delete') {
            $id = entityOldId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['persons', $id]) === null)
                throw new Exception("Персонаж \"$id\" не найден", 404);
            kusyaAssertUnused($usages(), ['person:' . $id], "Персонаж \"$id\"");
            descriptorRemoveSectionPrefix($sections, ['persons', $id]);
            $save();
            $folder = kusyaGamePath($dir, 'sprites/' . $id);
            if (is_dir($folder))
                removeTree($folder);
        } elseif ($op === 'rename') {
            $from = entityOldId($payload['from'] ?? '');
            $to = entityNewId($payload['to'] ?? '');
            if (entitySectionKv($sections, ['persons', $from]) === null)
                throw new Exception("Персонаж \"$from\" не найден", 404);
            if ($to === $from || entitySectionKv($sections, ['persons', $to]) !== null)
                throw new Exception("Персонаж \"$to\" уже существует", 409);
            $oldFolder = kusyaGamePath($dir, 'sprites/' . $from);
            $newFolder = kusyaGamePath($dir, 'sprites/' . $to);
            if (is_dir($oldFolder) && file_exists($newFolder))
                throw new Exception("Папка «sprites/$to» уже существует", 409);
            kusyaRewriteSceneActions($dir, $sections, static function ($name, $arg) use ($from, $to, $personActions) {
                if (!in_array($name, $personActions, true))
                    return null;
                if ($arg === $from)
                    return $to;
                if (str_starts_with($arg, $from . '.'))
                    return $to . substr($arg, strlen($from));
                return null;
            });
            $q = preg_quote($from, '/');
            $personRef = static function ($m) use ($to) {
                return $m['pre'] . $m['q'] . $to . ($m['suf'] ?? '') . $m['q'];
            };
            entityReplaceScripts($dir, [
                ['/(?P<pre>(?:spriteUrlById|loadImageById)\s*\(\s*)(?P<q>[\'"])' . $q . '(?P<suf>\.[^\'"]*)?(?P=q)/', $personRef],
                ['/(?P<pre>urlById\s*\(\s*[\'"]sprite[\'"]\s*,\s*)(?P<q>[\'"])' . $q . '(?P<suf>\.[^\'"]*)?(?P=q)/', $personRef],
                ['/(?P<pre>action_(?:showPersonSprite|showPhrasePerson|showChoicePerson|movePersonSprite|hidePerson)\s*\(\s*\[\s*)(?P<q>[\'"])' . $q . '(?P<suf>\.[^\'"]*)?(?P=q)/', $personRef],
            ]);
            $folderRenamed = false;
            try {
                if (is_dir($oldFolder)) {
                    if (!rename($oldFolder, $newFolder))
                        throw new Exception('Failed to rename sprite folder', 500);
                    $folderRenamed = true;
                }
                descriptorRenameSectionPrefix($sections, ['persons', $from], ['persons', $to]);
                $spritesKv = entitySectionKv($sections, ['persons', $to, 'sprites']) ?? [];
                foreach ($spritesKv as $emotion => $spritePath)
                    descriptorSetValue($sections, ['persons', $to, 'sprites'], $emotion,
                        str_replace('sprites/' . $from . '/', 'sprites/' . $to . '/', (string) $spritePath));
                $save();
            } catch (Exception $e) {
                if ($folderRenamed)
                    @rename($newFolder, $oldFolder);
                throw $e;
            }
        }
    } elseif ($entity === 'emotion') {
        $person = entityOldId($payload['person'] ?? '');
        if ($op === 'rename') {
            $from = entityOldId($payload['from'] ?? '');
            $to = entityNewId($payload['to'] ?? '');
            if ($from === 'default')
                throw new Exception('Эмоцию default переименовать нельзя: голые ссылки на персонажа означают именно её', 400);
            $kv = entitySectionKv($sections, ['persons', $person, 'sprites']);
            if ($kv === null || !isset($kv[$from]))
                throw new Exception("Эмоция \"$from\" персонажа \"$person\" не найдена", 404);
            if (isset($kv[$to]))
                throw new Exception("Эмоция \"$to\" уже существует", 409);
            $oldRel = (string) $kv[$from];
            $ext = strtolower(pathinfo($oldRel, PATHINFO_EXTENSION));
            $newRel = 'sprites/' . $person . '/' . $to . ($ext ? '.' . $ext : '');
            $oldRef = $person . '.' . $from;
            $newRef = $person . '.' . $to;
            kusyaRewriteSceneActions($dir, $sections, static function ($name, $arg) use ($personActions, $oldRef, $newRef) {
                return (in_array($name, $personActions, true) && $arg === $oldRef) ? $newRef : null;
            });
            $q = preg_quote($oldRef, '/');
            $emotionRef = static fn($m) => $m['pre'] . $m['q'] . $newRef . $m['q'];
            entityReplaceScripts($dir, [
                ['/(?P<pre>(?:spriteUrlById|loadImageById)\s*\(\s*)(?P<q>[\'"])' . $q . '(?P=q)/', $emotionRef],
                ['/(?P<pre>urlById\s*\(\s*[\'"]sprite[\'"]\s*,\s*)(?P<q>[\'"])' . $q . '(?P=q)/', $emotionRef],
                ['/(?P<pre>action_(?:showPersonSprite|showPhrasePerson|showChoicePerson|movePersonSprite|hidePerson)\s*\(\s*\[\s*)(?P<q>[\'"])' . $q . '(?P=q)/', $emotionRef],
            ]);
            $fileRenamed = false;
            try {
                if (is_file(kusyaGamePath($dir, $oldRel))) {
                    if (!rename(kusyaGamePath($dir, $oldRel), kusyaGamePath($dir, $newRel)))
                        throw new Exception('Failed to rename sprite file', 500);
                    $fileRenamed = true;
                }
                descriptorRemoveKey($sections, ['persons', $person, 'sprites'], $from);
                descriptorSetValue($sections, ['persons', $person, 'sprites'], $to, $newRel);
                $save();
            } catch (Exception $e) {
                if ($fileRenamed)
                    @rename(kusyaGamePath($dir, $newRel), kusyaGamePath($dir, $oldRel));
                throw $e;
            }
        } elseif ($op === 'delete') {
            $emotion = entityOldId($payload['emotion'] ?? $payload['from'] ?? '');
            $kv = entitySectionKv($sections, ['persons', $person, 'sprites']);
            if ($kv === null || !isset($kv[$emotion]))
                throw new Exception("Эмоция \"$emotion\" персонажа \"$person\" не найдена", 404);
            kusyaAssertUnused($usages(), ['sprite:' . $person . '.' . $emotion], "Эмоция \"$person.$emotion\"");
            $rel = (string) $kv[$emotion];
            descriptorRemoveKey($sections, ['persons', $person, 'sprites'], $emotion);
            $save();
            if (is_file(kusyaGamePath($dir, $rel)))
                unlink(kusyaGamePath($dir, $rel));
        } else {
            throw new Exception('Эмоция поддерживает только rename/delete (создание — загрузкой спрайта)', 400);
        }
    } elseif ($entity === 'script') {
        $scriptsKv = entitySectionKv($sections, ['scripts']) ?? [];
        if ($op === 'delete') {
            $id = entityOldId($payload['id'] ?? '');
            if (!array_key_exists($id, $scriptsKv))
                throw new Exception("Скрипт \"$id\" не найден", 404);
            kusyaAssertUnused($usages(), ['script:' . $id], "Скрипт \"$id\"");
            $rel = (string) $scriptsKv[$id];
            descriptorRemoveKey($sections, ['scripts'], $id);
            $save();
            if (is_file(kusyaGamePath($dir, $rel)))
                unlink(kusyaGamePath($dir, $rel));
        } elseif ($op === 'rename') {
            $from = entityOldId($payload['from'] ?? '');
            $to = entityNewId($payload['to'] ?? '');
            if (!array_key_exists($from, $scriptsKv))
                throw new Exception("Скрипт \"$from\" не найден", 404);
            if ($to === $from || array_key_exists($to, $scriptsKv))
                throw new Exception("Скрипт \"$to\" уже существует", 409);
            $oldRel = (string) $scriptsKv[$from];
            $renameFile = $oldRel === 'scripts/' . $from . '.js';
            $newRel = 'scripts/' . $to . '.js';
            kusyaRewriteSceneActions($dir, $sections, static fn($name, $arg) =>
                ($name === 'runScript' && $arg === $from) ? $to : null);
            $q = preg_quote($from, '/');
            entityReplaceScripts($dir, [
                ['/((?:loadScriptModuleById)\s*\(\s*)([\'"])' . $q . '\2/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2]],
                ['/(urlById\s*\(\s*[\'"]script[\'"]\s*,\s*)([\'"])' . $q . '\2/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2]],
            ]);
            $fileRenamed = false;
            try {
                if ($renameFile && is_file(kusyaGamePath($dir, $oldRel))) {
                    if (!rename(kusyaGamePath($dir, $oldRel), kusyaGamePath($dir, $newRel)))
                        throw new Exception('Failed to rename script file', 500);
                    $fileRenamed = true;
                }
                descriptorRemoveKey($sections, ['scripts'], $from);
                descriptorSetValue($sections, ['scripts'], $to, $renameFile ? $newRel : $oldRel);
                $save();
            } catch (Exception $e) {
                if ($fileRenamed)
                    @rename(kusyaGamePath($dir, $newRel), kusyaGamePath($dir, $oldRel));
                throw $e;
            }
        } else {
            throw new Exception('Скрипт поддерживает только rename/delete (создание — загрузкой)', 400);
        }
    } elseif ($entity === 'stat') {
        if ($op === 'create') {
            $id = entityNewId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['stats', $id]) !== null)
                throw new Exception("Стат \"$id\" уже существует", 409);
            descriptorSetValue($sections, ['stats', $id], 'name', trim((string) ($payload['name'] ?? '')) ?: $id);
            descriptorSetValue($sections, ['stats', $id], 'description', (string) ($payload['description'] ?? ''));
            $save();
        } elseif ($op === 'update') {
            $id = entityOldId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['stats', $id]) === null)
                throw new Exception("Стат \"$id\" не найден", 404);
            if (array_key_exists('name', $payload))
                descriptorSetValue($sections, ['stats', $id], 'name', (string) $payload['name']);
            if (array_key_exists('description', $payload))
                descriptorSetValue($sections, ['stats', $id], 'description', (string) $payload['description']);
            $save();
        } elseif ($op === 'delete') {
            $id = entityOldId($payload['id'] ?? '');
            if (entitySectionKv($sections, ['stats', $id]) === null)
                throw new Exception("Стат \"$id\" не найден", 404);
            kusyaAssertUnused($usages(), ['stat:' . $id], "Стат \"$id\"");
            descriptorRemoveSection($sections, ['stats', $id]);
            $save();
        } elseif ($op === 'rename') {
            $from = entityOldId($payload['from'] ?? '');
            $to = entityNewId($payload['to'] ?? '');
            if (entitySectionKv($sections, ['stats', $from]) === null)
                throw new Exception("Стат \"$from\" не найден", 404);
            if ($to === $from || entitySectionKv($sections, ['stats', $to]) !== null)
                throw new Exception("Стат \"$to\" уже существует", 409);
            kusyaRewriteSceneActions($dir, $sections, static fn($name, $arg) =>
                ($name === 'addStats' && $arg === $from) ? $to : null);
            $q = preg_quote($from, '/');
            kusyaMapSceneLines($dir, $sections, static function (string $line) use ($q, $to) {
                $line = preg_replace('/\bstats\.' . $q . '\b/', 'stats.' . $to, $line);
                return preg_replace_callback('/(\bstats\s*\[\s*)([\'"])' . $q . '\2(\s*\])/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2] . $m[3], $line);
            });
            entityReplaceScripts($dir, [
                ['/\bstats\.' . $q . '\b/', static fn() => 'stats.' . $to],
                ['/(\bstats\s*\[\s*)([\'"])' . $q . '\2(\s*\])/',
                    static fn($m) => $m[1] . $m[2] . $to . $m[2] . $m[3]],
            ]);
            descriptorRenameSectionPrefix($sections, ['stats', $from], ['stats', $to]);
            $save();
        }
    }

    echo json_encode(['success' => true, 'entity' => $entity, 'op' => $op]);
}

function descriptorRemoveSectionPrefix(array &$sections, array $prefix): void
{
    $sections = array_values(array_filter($sections, static function ($section) use ($prefix) {
        $path = $section['path'];
        return !(count($path) >= count($prefix) && array_slice($path, 0, count($prefix)) === $prefix);
    }));
}

// --- File manager operations ---
// Paths are game-relative; symlinks are never listed or touched, and
// realpath containment is enforced via act-scan.php helpers.

function filesRegisteredMap(array $sections): array
{
    $map = []; // relpath => ['label' => string, 'usageKeys' => [...], 'excludeRel' => ?string]
    $protected = [];
    foreach ($sections as $section) {
        $path = $section['path'];
        $kv = $section['kv'];
        if ($path === ['templates']) {
            foreach ($kv as $slot => $rel) {
                $protected[(string) $rel] = true;
                $map[(string) $rel] = ['label' => 'template:' . $slot, 'usageKeys' => []];
            }
        } elseif (count($path) === 2 && $path[0] === 'backgrounds' && isset($kv['src'])) {
            $map[(string) $kv['src']] = ['label' => 'background:' . $path[1], 'usageKeys' => ['background:' . $path[1]]];
            if (!empty($kv['portrait_src']))
                $map[(string) $kv['portrait_src']] = ['label' => 'background-portrait:' . $path[1], 'usageKeys' => []];
        } elseif (count($path) === 3 && $path[0] === 'persons' && $path[2] === 'sprites') {
            foreach ($kv as $emotion => $rel)
                $map[(string) $rel] = ['label' => 'sprite:' . $path[1] . '.' . $emotion,
                                        'usageKeys' => ['sprite:' . $path[1] . '.' . $emotion]];
        } elseif (count($path) === 2 && $path[0] === 'scenes' && isset($kv['RU'])) {
            $map[(string) $kv['RU']] = ['label' => 'scene:' . $path[1],
                                        'usageKeys' => ['scene:' . $path[1]], 'excludeRel' => (string) $kv['RU']];
        } elseif ($path === ['scripts']) {
            foreach ($kv as $id => $rel)
                $map[(string) $rel] = ['label' => 'script:' . $id, 'usageKeys' => ['script:' . $id]];
        }
    }
    return [$map, $protected];
}

function filesClassify(string $rel): string
{
    $ext = strtolower(pathinfo($rel, PATHINFO_EXTENSION));
    if (in_array($ext, ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'], true))
        return 'image';
    if (in_array($ext, ['act', 'toml', 'css', 'html', 'js', 'json', 'txt', 'md'], true))
        return 'text';
    return 'other';
}

function filesListTarget(string $abs): array
{
    // Every regular file below $abs (never following symlinks).
    $files = [];
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($abs, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::SELF_FIRST
    );
    foreach ($iterator as $info) {
        if ($info->isLink())
            throw new Exception('Внутри папки есть символические ссылки — операция заблокирована', 409);
        if ($info->isFile()) {
            if (str_ends_with($info->getFilename(), '.bak') || str_ends_with($info->getFilename(), '.tmp'))
                continue;
            $files[] = $info->getPathname();
        }
    }
    return $files;
}

function filesOp(string $gameId): void
{
    requireGameDir($gameId);
    gameStateRequireManager($gameId);
    $payload = isset($_POST['op']) ? $_POST : readJsonBody();
    $op = (string) ($payload['op'] ?? '');
    // Reads see the working copy; writes go to the sketch (created lazily).
    $isWrite = in_array($op, ['save', 'replace', 'delete', 'rename'], true);
    $dir = $isWrite ? ensureSketchDir($gameId) : gameWorkingDir($gameId);
    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';

    if ($op === 'list') {
        requireMethod('POST');
        $sections = descriptorLoad($descriptorPath);
        [$registered, $protected] = filesRegisteredMap($sections);
        $files = [];
        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::SELF_FIRST
        );
        $root = realpath($dir);
        foreach ($iterator as $info) {
            if ($info->isLink())
                continue;
            if (!$info->isFile())
                continue;
            $name = $info->getFilename();
            if (str_ends_with($name, '.bak') || str_ends_with($name, '.tmp'))
                continue;
            $abs = realpath($info->getPathname());
            if (!$abs || strpos($abs, $root . DIRECTORY_SEPARATOR) !== 0)
                continue;
            $rel = str_replace(DIRECTORY_SEPARATOR, '/', substr($abs, strlen($root) + 1));
            if (str_starts_with($rel, '.git/') || $rel === '.git')
                continue;
            $kind = filesClassify($rel);
            $files[] = [
                'path' => $rel,
                'size' => (int) $info->getSize(),
                'kind' => $kind,
                'protected' => isset($protected[$rel]),
                'registered' => $registered[$rel]['label'] ?? null,
                'editable' => $kind === 'text' && $rel !== 'config/descriptor.toml',
            ];
        }
        usort($files, static fn($a, $b) => strcmp($a['path'], $b['path']));
        echo json_encode(['success' => true, 'files' => $files]);
        return;
    }

    if ($op === 'read') {
        $rel = kusyaRelPath((string) ($payload['path'] ?? ''));
        if (filesClassify($rel) !== 'text')
            throw new Exception('Файл не является текстовым', 400);
        $rawPath = kusyaGamePath($dir, $rel);
        if (is_link($rawPath))
            throw new Exception('Символические ссылки недоступны', 400);
        $abs = kusyaResolveExisting($dir, $rel);
        if (!is_file($abs))
            throw new Exception('Not a file', 400);
        if (filesize($abs) > 262144)
            throw new Exception('Файл слишком большой для текстового просмотра (лимит 256 КБ)', 413);
        $content = (string) file_get_contents($abs);
        if (str_contains($content, "\0"))
            throw new Exception('Файл не является текстом', 400);
        echo json_encode(['success' => true, 'path' => $rel, 'content' => $content]);
        return;
    }

    if ($op === 'save') {
        $rel = kusyaRelPath((string) ($payload['path'] ?? ''));
        if ($rel === 'config/descriptor.toml')
            throw new Exception('descriptor.toml правится только операциями редактора', 403);
        if (filesClassify($rel) !== 'text')
            throw new Exception('Файл не является текстовым', 400);
        $rawPath = kusyaGamePath($dir, $rel);
        if (is_link($rawPath))
            throw new Exception('Символические ссылки недоступны', 400);
        $abs = kusyaResolveExisting($dir, $rel);
        if (!is_file($abs))
            throw new Exception('Not a file', 400);
        $content = (string) ($payload['content'] ?? '');
        if (strlen($content) > 1048576)
            throw new Exception('Текст слишком большой', 413);
        if (str_contains($content, "\0"))
            throw new Exception('Файл не является текстом', 400);
        kusyaBackupFile($abs);
        kusyaAtomicWrite($abs, $content);
        echo json_encode(['success' => true, 'path' => $rel]);
        return;
    }

    if ($op === 'replace') {
        $rel = kusyaRelPath((string) ($_POST['path'] ?? ''));
        $rawPath = kusyaGamePath($dir, $rel);
        if (is_link($rawPath))
            throw new Exception('Символические ссылки недоступны', 400);
        $abs = kusyaResolveExisting($dir, $rel);
        if (!is_file($abs))
            throw new Exception('Not a file', 400);
        $file = $_FILES['file'] ?? null;
        if (!is_array($file) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK)
            throw new Exception('Файл не загружен', 400);
        if (($file['size'] ?? 0) > 20 * 1024 * 1024)
            throw new Exception('Файл больше 20 МБ', 400);
        $newExt = strtolower(pathinfo((string) ($file['name'] ?? ''), PATHINFO_EXTENSION));
        $oldExt = strtolower(pathinfo($rel, PATHINFO_EXTENSION));
        if ($newExt !== $oldExt)
            throw new Exception('Замена должна иметь то же расширение', 400);
        kusyaBackupFile($abs);
        $tmpPath = $abs . '.tmp';
        if (!move_uploaded_file($file['tmp_name'], $tmpPath) || !rename($tmpPath, $abs)) {
            @unlink($tmpPath);
            throw new Exception('Failed to store uploaded file', 500);
        }
        echo json_encode(['success' => true, 'path' => $rel]);
        return;
    }

    if ($op === 'delete') {
        $rel = kusyaRelPath((string) ($payload['path'] ?? ''));
        $rawPath = kusyaGamePath($dir, $rel);
        if (is_link($rawPath))
            throw new Exception('Символические ссылки недоступны', 400);
        $abs = kusyaResolveExisting($dir, $rel);
        $isDir = is_dir($abs);
        $targetFiles = $isDir ? filesListTarget($abs) : [$abs];
        $root = realpath($dir);
        $targetRels = array_map(static fn($p) => str_replace(DIRECTORY_SEPARATOR, '/', substr($p, strlen($root) + 1)), $targetFiles);

        $sections = descriptorLoad($descriptorPath);
        [$registered, $protected] = filesRegisteredMap($sections);
        $scenesCount = count(kusyaSceneFiles($sections));
        $usages = null;
        $blockers = [];
        foreach ($targetRels as $targetRel) {
            if (isset($protected[$targetRel])) {
                $blockers[] = "$targetRel: защищённый файл шаблона или основного стиля";
                continue;
            }
            $info = $registered[$targetRel] ?? null;
            if ($info !== null) {
                if (str_starts_with($info['label'], 'scene:') && $scenesCount <= 1) {
                    $blockers[] = "$targetRel: нельзя удалить последнюю сцену игры";
                    continue;
                }
                $usages ??= kusyaScanUsages($dir, $sections);
                $found = kusyaUsagesFor($usages, $info['usageKeys'], $info['excludeRel'] ?? null);
                if ($found)
                    $blockers[] = "$targetRel: используется в " . implode(', ', $found);
            } else {
                $found = kusyaPathUsages($dir, $targetRel);
                if ($found)
                    $blockers[] = "$targetRel: используется в " . implode(', ', $found);
            }
        }
        if ($blockers)
            throw new Exception('Удаление заблокировано: ' . implode('; ', $blockers), 409);

        $unregister = false;
        foreach ($targetRels as $targetRel) {
            $info = $registered[$targetRel] ?? null;
            if ($info === null)
                continue;
            $parts = explode(':', $info['label'], 2);
            if ($parts[0] === 'background')
                $unregister = descriptorRemoveSection($sections, ['backgrounds', $parts[1]]) || $unregister;
            elseif ($parts[0] === 'background-portrait')
                $unregister = descriptorRemoveKey($sections, ['backgrounds', $parts[1]], 'portrait_src') || $unregister;
            elseif ($parts[0] === 'scene')
                $unregister = descriptorRemoveSection($sections, ['scenes', $parts[1]]) || $unregister;
            elseif ($parts[0] === 'script')
                $unregister = descriptorRemoveKey($sections, ['scripts'], $parts[1]) || $unregister;
            elseif ($parts[0] === 'sprite') {
                [$person, $emotion] = explode('.', $parts[1], 2);
                $unregister = descriptorRemoveKey($sections, ['persons', $person, 'sprites'], $emotion) || $unregister;
            }
        }
        if ($unregister) {
            descriptorBackup($descriptorPath);
            descriptorSave($descriptorPath, $sections);
        }
        if ($isDir) {
            removeTree($abs);
        } else {
            unlink($abs);
            $parent = dirname($abs);
            while ($parent !== $root && is_dir($parent) && count(scandir($parent) ?: []) === 2) {
                rmdir($parent);
                $parent = dirname($parent);
            }
        }
        echo json_encode(['success' => true, 'path' => $rel]);
        return;
    }

    if ($op === 'rename') {
        $from = kusyaRelPath((string) ($payload['from'] ?? ''));
        $to = kusyaRelPath((string) ($payload['to'] ?? ''));
        $fromDir = substr($from, 0, strrpos($from, '/') ?: 0);
        $toDir = substr($to, 0, strrpos($to, '/') ?: 0);
        if ($fromDir !== $toDir)
            throw new Exception('Переименование — только внутри той же папки', 400);
        $base = basename($to);
        if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]*$/', $base))
            throw new Exception('Недопустимое имя файла', 400);
        $fromExt = strtolower(pathinfo($from, PATHINFO_EXTENSION));
        $toExt = strtolower(pathinfo($to, PATHINFO_EXTENSION));
        if (strpos(basename($from), '.') !== false && $fromExt !== $toExt)
            throw new Exception('Расширение при переименовании не меняется', 400);
        $rawFrom = kusyaGamePath($dir, $from);
        if (is_link($rawFrom))
            throw new Exception('Символические ссылки недоступны', 400);
        $absFrom = kusyaResolveExisting($dir, $from);
        $parentAbs = kusyaResolveParent($dir, $to);
        $root = realpath($dir);
        $absTo = $parentAbs . DIRECTORY_SEPARATOR . $base;
        if (strpos($absTo, $root . DIRECTORY_SEPARATOR) !== 0)
            throw new Exception('Invalid path', 400);
        if (file_exists($absTo) || is_link($absTo))
            throw new Exception("Цель \"$to\" уже существует", 409);

        $sections = descriptorLoad($descriptorPath);
        $descriptorChanged = false;
        foreach ($sections as &$section) {
            foreach ($section['kv'] as $key => $value) {
                $value = (string) $value;
                if ($value === $from) {
                    $section['kv'][$key] = $to;
                    $descriptorChanged = true;
                } elseif (str_starts_with($value, $from . '/')) {
                    $section['kv'][$key] = $to . substr($value, strlen($from));
                    $descriptorChanged = true;
                }
            }
        }
        unset($section);

        try {
            if (!rename($absFrom, $absTo))
                throw new Exception('Failed to rename', 500);
            if ($descriptorChanged) {
                descriptorBackup($descriptorPath);
                descriptorSave($descriptorPath, $sections);
            }
            $texts = kusyaReplacePathInTexts($dir, $from, $to);
        } catch (Exception $e) {
            @rename($absTo, $absFrom);
            throw $e;
        }
        echo json_encode(['success' => true, 'from' => $from, 'path' => $to, 'textsUpdated' => $texts]);
        return;
    }

    throw new Exception('Unknown files op', 400);
}
