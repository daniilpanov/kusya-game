<?php
require_once __DIR__ . '/descriptor.php';
require_once __DIR__ . '/act-scan.php';
require_once __DIR__ . '/game-state.php';

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

try {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST')
        throw new Exception('Method not allowed', 405);

    // /api/games/<gameId>/scenes            — create/rename/delete (JSON op)
    // /api/games/<gameId>/scenes/<sceneFile> — overwrite existing scene file
    $uriParts = explode('/', trim($_SERVER['REQUEST_URI'], '/'));
    if (count($uriParts) < 4 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games' || $uriParts[3] !== 'scenes')
        throw new Exception('Not found', 404);

    if (count($uriParts) === 4)
        sceneOp($uriParts[2]);
    else
        saveScene($uriParts[2], $uriParts[4]);

} catch (Exception $e) {
    $code = $e->getCode() ?: 400;
    http_response_code((int) $code);
    echo json_encode([
        'success' => false,
        'error' => $e->getMessage()
    ]);
}

function sceneJsonBody(): array
{
    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);
    return $payload;
}

function sceneGameDir(string $gameId): string
{
    $gameId = basename($gameId);
    if (!$gameId || !preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);
    $root = realpath(__DIR__ . DIRECTORY_SEPARATOR . '..' . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games');
    $dir = realpath($root . DIRECTORY_SEPARATOR . $gameId);
    if (!$root || !$dir || strpos($dir, $root . DIRECTORY_SEPARATOR) !== 0
        || !file_exists($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        throw new Exception("Game \"$gameId\" not found", 404);
    return $dir;
}

function sceneOp(string $gameId): void
{
    // Dev-only endpoint: no auth. Create/rename/delete scenes at the
    // descriptor level; deletion is refused while other scenes jump to
    // the scene, renaming rewrites gotoScene references everywhere.
    $dir = sceneGameDir($gameId);
    gameStateRequireManager($gameId);
    $payload = sceneJsonBody();
    $op = (string) ($payload['op'] ?? '');
    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';
    $sections = descriptorLoad($descriptorPath);
    $scenes = kusyaSceneFiles($sections);

    $newKey = static function ($value): string {
        $key = trim((string) $value);
        if (!preg_match('/^[a-z0-9_-]+$/', $key))
            throw new Exception('Ключ сцены — только строчные буквы, цифры, _ и -', 400);
        return $key;
    };
    $oldKey = static function ($value): string {
        $key = trim((string) $value);
        if (!preg_match('/^[A-Za-z0-9_-]+$/', $key))
            throw new Exception('Invalid scene key', 400);
        return $key;
    };

    if ($op === 'create') {
        $key = $newKey($payload['key'] ?? '');
        if (isset($scenes[$key]))
            throw new Exception("Сцена \"$key\" уже существует", 409);
        $rel = 'scenes/' . $key . '.ru.act';
        $scenesDir = $dir . DIRECTORY_SEPARATOR . 'scenes';
        if (!is_dir($scenesDir))
            throw new Exception('Scenes directory not found', 500);
        $target = $scenesDir . DIRECTORY_SEPARATOR . $key . '.ru.act';
        if (file_exists($target))
            throw new Exception("Файл \"$rel\" уже существует", 409);
        if (file_put_contents($target, "[0]\n") === false)
            throw new Exception('Failed to create scene file', 500);
        descriptorBackup($descriptorPath);
        descriptorSetValue($sections, ['scenes', $key], 'RU', $rel);
        descriptorSave($descriptorPath, $sections);
        echo json_encode(['success' => true, 'op' => 'create', 'key' => $key, 'file' => $rel]);
        return;
    }

    if ($op === 'delete') {
        $key = $oldKey($payload['key'] ?? '');
        if (!isset($scenes[$key]))
            throw new Exception("Сцена \"$key\" не найдена", 404);
        if (count($scenes) <= 1)
            throw new Exception('Нельзя удалить последнюю сцену игры', 400);
        kusyaAssertUnused(kusyaScanUsages($dir, $sections), ['scene:' . $key],
            "Сцена \"$key\"", $scenes[$key]);
        descriptorBackup($descriptorPath);
        descriptorRemoveSection($sections, ['scenes', $key]);
        descriptorSave($descriptorPath, $sections);
        $abs = kusyaGamePath($dir, $scenes[$key]);
        if (is_file($abs))
            unlink($abs);
        if (is_file($abs . '.bak'))
            unlink($abs . '.bak');
        echo json_encode(['success' => true, 'op' => 'delete', 'key' => $key]);
        return;
    }

    if ($op === 'rename') {
        $from = $oldKey($payload['from'] ?? '');
        $to = $newKey($payload['to'] ?? '');
        if (!isset($scenes[$from]))
            throw new Exception("Сцена \"$from\" не найдена", 404);
        if ($to === $from)
            throw new Exception('Новое имя совпадает со старым', 400);
        if (isset($scenes[$to]))
            throw new Exception("Сцена \"$to\" уже существует", 409);

        $rel = $scenes[$from];
        $renameFile = basename(str_replace('\\', '/', $rel)) === $from . '.ru.act';
        $newRel = 'scenes/' . $to . '.ru.act';
        $abs = kusyaGamePath($dir, $rel);
        $newAbs = kusyaGamePath($dir, $newRel);
        if ($renameFile && file_exists($newAbs))
            throw new Exception("Файл \"$newRel\" уже существует", 409);

        kusyaRewriteSceneActions($dir, $sections, static fn($name, $arg) =>
            ($name === 'gotoScene' && $arg === $from) ? $to : null);

        $fileRenamed = false;
        try {
            if ($renameFile) {
                if (!rename($abs, $newAbs))
                    throw new Exception('Failed to rename scene file', 500);
                $fileRenamed = true;
            }
            descriptorBackup($descriptorPath);
            descriptorRenameSectionPrefix($sections, ['scenes', $from], ['scenes', $to]);
            if ($renameFile)
                descriptorSetValue($sections, ['scenes', $to], 'RU', $newRel);
            descriptorSave($descriptorPath, $sections);
        } catch (Exception $e) {
            if ($fileRenamed)
                @rename($newAbs, $abs);
            throw $e;
        }
        echo json_encode(['success' => true, 'op' => 'rename', 'from' => $from, 'key' => $to,
                           'file' => $renameFile ? $newRel : $rel]);
        return;
    }

    throw new Exception('Unknown op (expected create|rename|delete)', 400);
}

function saveScene($gameId, $sceneFile) {
    // Dev-only endpoint: no auth, overwrite of existing scene files only.
    $gameId = basename($gameId);
    $sceneFile = basename($sceneFile);

    if (!$gameId || !$sceneFile || !preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);

    if (!preg_match('/^[A-Za-z0-9._-]+\.act$/', $sceneFile))
        throw new Exception('Invalid scene file name', 400);

    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload) || !isset($payload['content']) || !is_string($payload['content']))
        throw new Exception('Body must be JSON: {"content": "<act text>"}', 400);

    $scenesDir = realpath(__DIR__ . DIRECTORY_SEPARATOR . '..' . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR . $gameId . DIRECTORY_SEPARATOR . 'scenes');
    $targetPath = $scenesDir ? realpath($scenesDir . DIRECTORY_SEPARATOR . $sceneFile) : false;

    // Only existing scene files may be overwritten; realpath keeps the path inside the game scenes dir
    if (!$scenesDir || !$targetPath || strpos($targetPath, $scenesDir . DIRECTORY_SEPARATOR) !== 0)
        throw new Exception("Scene file not found in game \"$gameId\"", 404);

    gameStateRequireManager($gameId);

    // Atomic write: tmp file in the same dir + rename; keep a one-shot backup
    $tmpPath = $targetPath . '.tmp';
    if (file_put_contents($tmpPath, $payload['content']) === false)
        throw new Exception('Failed to write temp file', 500);

    copy($targetPath, $targetPath . '.bak');
    if (!rename($tmpPath, $targetPath)) {
        unlink($tmpPath);
        throw new Exception('Failed to replace scene file', 500);
    }

    http_response_code(200);
    echo json_encode([
        'success' => true,
        'saved' => [
            'game' => $gameId,
            'file' => $sceneFile,
            'bytes' => strlen($payload['content']),
            'backup' => $sceneFile . '.bak',
        ],
    ]);
}
