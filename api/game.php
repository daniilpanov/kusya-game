<?php
require_once __DIR__ . '/descriptor.php';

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
    return $info + [
        'resource' => '/resources/games/' . $gameId,
        'descriptor' => '/resources/games/' . $gameId . '/config/descriptor.toml',
    ];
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
    $dir = requireGameDir($gameId);
    $payload = readJsonBody();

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

    echo json_encode(['success' => true, 'game' => gameListItem($gameId)]);
}

function duplicateGame(string $gameId): void
{
    $dir = requireGameDir($gameId);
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
        atomicWrite($infoPath, json_encode($info, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n");
    }

    if (!rename($stagingDir, $targetDir)) {
        removeTree($stagingDir);
        throw new Exception('Failed to create duplicate game', 500);
    }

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
    $dir = requireGameDir($gameId);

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
            $relPath = 'bg/' . $safeFilename;
            $registered = ['background' => $bgId];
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
        descriptorSetValue($sections, ['backgrounds', $registered['background']], 'src', $relPath);
        if (descriptorSectionIndex($sections, ['backgrounds', $registered['background']]) !== null
            && !isset($sections[descriptorSectionIndex($sections, ['backgrounds', $registered['background']])]['kv']['position']))
            descriptorSetValue($sections, ['backgrounds', $registered['background']], 'position', 'static');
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
