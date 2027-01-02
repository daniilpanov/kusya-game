<?php
// Game versions: every game has up to three on-disk
// copies under resources/games/:
//   <id>        prod    — published, playable by everyone
//   <id>.dev    dev     — author's confirmed version (owner/admin only)
//   <id>.sketch sketch  — unconfirmed edits (owner/admin only)
// plus <id>.prev.zip — a zip of the previous prod, kept for a one-time
// rollback after publishing and never served over HTTP.
//
// Lifecycle: the editor and the assistant write ONLY to the working copy
// (sketch if present, else dev). The sketch is created lazily from dev on
// the first write; dev itself appears only via the explicit start-dev op
// (a copy of prod). confirm promotes sketch -> dev and deletes the sketch;
// publish (refused while a sketch exists) zips prod into prev.zip, copies
// dev -> prod and deletes dev — the next iteration starts from a fresh
// start-dev copy of the new prod; rollback copies the current prod into
// dev (when confirmed), restores prod from prev.zip and deletes the zip.
// Any replacement of dev deletes the sketch built on top of it.
//
// This file is both a helper library (required by games.php, game.php,
// scene.php and assistant.php) and the endpoint for
// POST /api/games/{id}/versions/{op}. The dispatch at the bottom only
// runs for versions URIs, so requiring the file elsewhere is inert.

require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/game-state.php';

// --- Paths -----------------------------------------------------------------

function tierGamesRoot(): string
{
    return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
}

function tierRequireBaseId(string $gameId): string
{
    // Base ids never contain a dot, so tier-suffixed ids (<id>.dev) are
    // rejected here and tiers can only be addressed through these ops.
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);
    return $gameId;
}

function isTierEntryName(string $entry): bool
{
    return (bool) preg_match('/\.(dev|sketch)$/', $entry)
        || str_starts_with($entry, '.tmp-')
        || str_starts_with($entry, '.deleted-');
}

function tierProdDir(string $gameId): string
{
    return tierGamesRoot() . $gameId;
}

function tierDevDir(string $gameId): string
{
    return tierGamesRoot() . $gameId . '.dev';
}

function tierSketchDir(string $gameId): string
{
    return tierGamesRoot() . $gameId . '.sketch';
}

function tierPrevZipPath(string $gameId): string
{
    return tierGamesRoot() . $gameId . '.prev.zip';
}

function tierRequireProdDir(string $gameId): string
{
    tierRequireBaseId($gameId);
    $root = realpath(tierGamesRoot());
    $dir = $root ? realpath(tierGamesRoot() . $gameId) : false;
    if (!$root || !$dir || strpos($dir, $root . DIRECTORY_SEPARATOR) !== 0
        || !file_exists($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        throw new Exception("Game \"$gameId\" not found", 404);
    return $dir;
}

// Existence comes from the filesystem (single source of truth); only
// timestamps live in the server-side registry.
function gameTiersOf(string $gameId): array
{
    $entry = gameStateEntry($gameId) ?? [];
    $publishedAt = $entry['publishedAt'] ?? null;
    $devAt = $entry['devAt'] ?? null;
    $dev = is_dir(tierDevDir($gameId));
    return [
        'dev' => $dev,
        'sketch' => is_dir(tierSketchDir($gameId)),
        'prev' => is_file(tierPrevZipPath($gameId)),
        'publishedAt' => $publishedAt,
        'devAt' => $devAt,
        'devUnpublished' => $dev && ($publishedAt === null || $devAt === null || $devAt > $publishedAt),
    ];
}

// Name/description from a tier's info.json, keyed by language.
function tierInfoFields(string $dir): array
{
    $path = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $info = is_file($path) ? json_decode((string) file_get_contents($path), true) : null;
    if (!is_array($info))
        return [];
    $result = [];
    foreach ((array) ($info['langs'] ?? []) as $lang) {
        if (!is_string($lang) || !is_array($info[$lang] ?? null))
            continue;
        $result[$lang] = [
            'name' => (string) ($info[$lang]['name'] ?? ''),
            'description' => (string) ($info[$lang]['description'] ?? ''),
        ];
    }
    return $result;
}

// Public list fields for viewers who may manage the game (owner/admin).
// Other viewers get nothing — tiers are not even hinted at.
function tierPublicFields(string $gameId): ?array
{
    if (!authCanManageGame(gameStateOwner($gameId)))
        return null;
    $tiers = gameTiersOf($gameId);
    // The editor's working copy: sketch over dev over prod.
    $workId = $gameId . ($tiers['sketch'] ? '.sketch' : ($tiers['dev'] ? '.dev' : ''));
    $workDir = $tiers['sketch'] ? tierSketchDir($gameId)
        : ($tiers['dev'] ? tierDevDir($gameId) : tierProdDir($gameId));
    return [
        'canManage' => true,
        'tiers' => $tiers,
        'workResource' => '/resources/games/' . $workId,
        'workDescriptor' => '/resources/games/' . $workId . '/config/descriptor.toml',
        'devInfo' => $tiers['dev'] ? tierInfoFields($workDir) : null,
    ];
}

// --- Copy / swap primitives -------------------------------------------------

function tierCopyTree(string $src, string $dst): void
{
    if (!mkdir($dst, 0777, true) && !is_dir($dst))
        throw new Exception('Failed to create directory', 500);
    foreach (scandir($src) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..' || str_ends_with($entry, '.bak'))
            continue;
        $from = $src . DIRECTORY_SEPARATOR . $entry;
        $to = $dst . DIRECTORY_SEPARATOR . $entry;
        if (is_link($from))
            continue; // never follow symlinks out of a game copy
        if (is_dir($from))
            tierCopyTree($from, $to);
        elseif (!copy($from, $to))
            throw new Exception('Failed to copy game files', 500);
    }
}

function tierRemoveTree(string $dir): void
{
    if (!is_dir($dir))
        return;
    foreach (scandir($dir) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $path = $dir . DIRECTORY_SEPARATOR . $entry;
        if (is_link($path) || !is_dir($path))
            unlink($path);
        else
            tierRemoveTree($path);
    }
    rmdir($dir);
}

// Replace $targetDir with the already-built $stagingDir via renames, so
// the target is never observed half-copied.
function tierSwapIn(string $stagingDir, string $targetDir): void
{
    if (is_dir($targetDir)) {
        $oldDir = tierGamesRoot() . '.tmp-old-' . bin2hex(random_bytes(4));
        if (!rename($targetDir, $oldDir))
            throw new Exception('Failed to replace game directory', 500);
        if (!rename($stagingDir, $targetDir)) {
            @rename($oldDir, $targetDir);
            throw new Exception('Failed to replace game directory', 500);
        }
        tierRemoveTree($oldDir);
    } elseif (!rename($stagingDir, $targetDir)) {
        tierRemoveTree($stagingDir);
        throw new Exception('Failed to replace game directory', 500);
    }
}

function promoteTierDir(string $srcDir, string $targetDir): void
{
    $stagingDir = tierGamesRoot() . '.tmp-promote-' . bin2hex(random_bytes(4));
    tierCopyTree($srcDir, $stagingDir);
    tierSwapIn($stagingDir, $targetDir);
}

function tierZipDir(string $srcDir, string $zipPath): void
{
    if (!class_exists('ZipArchive'))
        throw new Exception('Сервер не умеет создавать zip — публикация отменена', 500);
    $tmpZip = tierGamesRoot() . '.tmp-prev-' . bin2hex(random_bytes(4)) . '.zip';
    $zip = new ZipArchive();
    if ($zip->open($tmpZip, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true)
        throw new Exception('Failed to create backup archive', 500);
    $srcRoot = realpath($srcDir);
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($srcDir, FilesystemIterator::SKIP_DOTS)
    );
    foreach ($iterator as $file) {
        if (!$file->isFile() || $file->isLink())
            continue;
        $path = $file->getPathname();
        if (str_ends_with($path, '.bak'))
            continue;
        $rel = str_replace(DIRECTORY_SEPARATOR, '/', substr($path, strlen($srcRoot) + 1));
        $zip->addFile($path, $rel);
    }
    $zip->close();
    if (!rename($tmpZip, $zipPath)) {
        @unlink($tmpZip);
        throw new Exception('Failed to store backup archive', 500);
    }
}

function tierUnzipTo(string $zipPath, string $dstDir): void
{
    if (!class_exists('ZipArchive'))
        throw new Exception('Сервер не умеет распаковывать zip', 500);
    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true)
        throw new Exception('Резервная копия повреждена', 500);
    if (!is_dir($dstDir) && !mkdir($dstDir, 0777, true) && !is_dir($dstDir))
        throw new Exception('Failed to create directory', 500);
    $ok = $zip->extractTo($dstDir);
    $zip->close();
    if (!$ok)
        throw new Exception('Не удалось распаковать резервную копию', 500);
}

// --- Working copy -----------------------------------------------------------

function gameWorkingDir(string $gameId): string
{
    if (is_dir(tierSketchDir($gameId)))
        return tierSketchDir($gameId);
    if (is_dir(tierDevDir($gameId)))
        return tierDevDir($gameId);
    return tierProdDir($gameId);
}

// The sketch is created from dev on the first write. Callers are expected
// to have checked manage rights already (every write endpoint does).
function ensureSketchDir(string $gameId): string
{
    tierRequireBaseId($gameId);
    $sketchDir = tierSketchDir($gameId);
    if (is_dir($sketchDir))
        return $sketchDir;
    $devDir = tierDevDir($gameId);
    if (!is_dir($devDir))
        throw new Exception('Сначала нажмите «Начать создавать новую версию» — без дев-версии правки запрещены', 409);
    $stagingDir = tierGamesRoot() . '.tmp-sketch-' . bin2hex(random_bytes(4));
    tierCopyTree($devDir, $stagingDir);
    if (!rename($stagingDir, $sketchDir)) {
        tierRemoveTree($stagingDir);
        throw new Exception('Не удалось создать скетч-версию', 500);
    }
    return $sketchDir;
}

// --- Promotion validation ---------------------------------------------------

// Blocking minimum first (info/descriptor/scenes), then the assistant's
// deep validator (node mcp-server --validate) when it can run: its errors
// block promotion, warnings are returned to the caller.
function tierValidateDir(string $dir): array
{
    $errors = [];
    $warnings = [];

    $infoPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    if (!is_file($infoPath))
        $errors[] = ['file' => 'config/info.json', 'message' => 'Файл отсутствует'];
    elseif (!is_array(json_decode((string) file_get_contents($infoPath), true)))
        $errors[] = ['file' => 'config/info.json', 'message' => 'Некорректный JSON'];

    $descriptorPath = $dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'descriptor.toml';
    if (!is_file($descriptorPath))
        $errors[] = ['file' => 'config/descriptor.toml', 'message' => 'Файл отсутствует'];

    $scenesDir = $dir . DIRECTORY_SEPARATOR . 'scenes';
    $sceneFiles = is_dir($scenesDir) ? glob($scenesDir . DIRECTORY_SEPARATOR . '*.act') ?: [] : [];
    if (!$sceneFiles)
        $errors[] = ['file' => 'scenes/', 'message' => 'В игре нет ни одной сцены (.act)'];

    $gamesRoot = realpath(tierGamesRoot());
    $nodeBin = getenv('KUSYA_NODE_BIN') ?: 'node';
    $cmd = 'KUSYA_GAMES_ROOT=' . escapeshellarg((string) $gamesRoot)
        . ' ' . escapeshellarg($nodeBin)
        . ' ' . escapeshellarg(dirname(__DIR__) . '/assistant/mcp-server.mjs')
        . ' --validate ' . escapeshellarg($dir) . ' 2>/dev/null';
    $output = shell_exec($cmd);
    $data = $output !== null ? json_decode(trim($output), true) : null;
    if (!is_array($data) || !array_key_exists('valid', $data)) {
        $warnings[] = ['file' => '', 'message' => 'Глубокая проверка недоступна — выполнена только базовая'];
    } else {
        if (($data['valid'] ?? false) !== true) {
            foreach (($data['errors'] ?? []) as $err) {
                $message = trim(((string) ($err['file'] ?? '')) . ': ' . ((string) ($err['message'] ?? '')));
                $errors[] = ['file' => (string) ($err['file'] ?? ''), 'message' => (string) ($err['message'] ?? '')];
            }
        }
        foreach (($data['warnings'] ?? []) as $warn)
            $warnings[] = ['file' => (string) ($warn['file'] ?? ''), 'message' => (string) ($warn['message'] ?? '')];
    }

    return ['errors' => $errors, 'warnings' => $warnings];
}

// --- Endpoint ---------------------------------------------------------------

function tierJsonBodyOptional(): array
{
    $raw = (string) file_get_contents('php://input');
    if (trim($raw) === '')
        return [];
    $payload = json_decode($raw, true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);
    return $payload;
}

function tierRespond(string $gameId, array $extra = []): void
{
    echo json_encode(['success' => true, 'gameId' => $gameId, 'tiers' => gameTiersOf($gameId)] + $extra);
}

function tierValidationFailed(array $validation): void
{
    http_response_code(422);
    $first = $validation['errors'][0];
    echo json_encode([
        'success' => false,
        'error' => 'Проверка не пройдена: ' . (($first['file'] ?? '') !== '' ? $first['file'] . ': ' : '') . ($first['message'] ?? ''),
        'errors' => $validation['errors'],
        'warnings' => $validation['warnings'],
    ]);
}

function tierVersionsDispatch(): void
{
    header('Content-Type: application/json');
    if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
        http_response_code(200);
        return;
    }
    try {
        if ($_SERVER['REQUEST_METHOD'] !== 'POST')
            throw new Exception('Method not allowed', 405);

        $parts = explode('/', trim((string) parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), '/'));
        if (count($parts) !== 5 || $parts[0] !== 'api' || $parts[1] !== 'games' || $parts[3] !== 'versions')
            throw new Exception('Not found', 404);

        $gameId = tierRequireBaseId((string) $parts[2]);
        $op = (string) $parts[4];
        tierRequireProdDir($gameId);
        gameStateRequireManager($gameId);

        $prodDir = tierProdDir($gameId);
        $devDir = tierDevDir($gameId);
        $sketchDir = tierSketchDir($gameId);
        $prevZip = tierPrevZipPath($gameId);
        $now = date('c');

        switch ($op) {
            case 'start-dev':
                if (is_dir($devDir))
                    throw new Exception('Дев-версия уже существует', 409);
                promoteTierDir($prodDir, $devDir);
                gameStateSetFields($gameId, ['devAt' => $now]);
                tierRespond($gameId, ['op' => $op]);
                return;

            case 'confirm':
                if (!is_dir($sketchDir))
                    throw new Exception('Нет скетча с изменениями для подтверждения', 409);
                $validation = tierValidateDir($sketchDir);
                if ($validation['errors']) {
                    tierValidationFailed($validation);
                    return;
                }
                promoteTierDir($sketchDir, $devDir);
                tierRemoveTree($sketchDir);
                gameStateSetFields($gameId, ['devAt' => $now]);
                tierRespond($gameId, ['op' => $op, 'warnings' => $validation['warnings']]);
                return;

            case 'discard':
                if (!is_dir($sketchDir))
                    throw new Exception('Нет скетча для отброса', 409);
                tierRemoveTree($sketchDir);
                tierRespond($gameId, ['op' => $op]);
                return;

            case 'publish':
                if (!is_dir($devDir))
                    throw new Exception('Нет дев-версии для публикации', 409);
                if (is_dir($sketchDir))
                    throw new Exception('Сначала подтвердите или отбросьте скетч — публикация при живом скетче запрещена', 409);
                $validation = tierValidateDir($devDir);
                if ($validation['errors']) {
                    tierValidationFailed($validation);
                    return;
                }
                // Zip the current prod first: if the backup fails, the
                // publish is aborted with prod untouched.
                tierZipDir($prodDir, $prevZip);
                promoteTierDir($devDir, $prodDir);
                // Publishing consumes the dev version: the next iteration
                // starts again from an explicit start-dev copy of prod.
                tierRemoveTree($devDir);
                gameStateSetFields($gameId, ['publishedAt' => $now, 'devAt' => null]);
                tierRespond($gameId, ['op' => $op, 'warnings' => $validation['warnings']]);
                return;

            case 'rollback': {
                if (!is_file($prevZip))
                    throw new Exception('Нет резервной копии предыдущей версии для отката', 409);
                $payload = tierJsonBodyOptional();
                $replaceDev = $payload['replaceDev'] ?? false;
                if (!is_bool($replaceDev))
                    throw new Exception('replaceDev must be true or false', 400);

                // The version being rolled back is preserved as dev (the
                // author can fix and republish it). Replacing dev also
                // discards the sketch built on the old dev.
                if ($replaceDev) {
                    promoteTierDir($prodDir, $devDir);
                    if (is_dir($sketchDir))
                        tierRemoveTree($sketchDir);
                    gameStateSetFields($gameId, ['devAt' => $now]);
                }

                $stagingDir = tierGamesRoot() . '.tmp-rollback-' . bin2hex(random_bytes(4));
                try {
                    tierUnzipTo($prevZip, $stagingDir);
                } catch (Exception $e) {
                    tierRemoveTree($stagingDir);
                    throw $e;
                }
                tierSwapIn($stagingDir, $prodDir);
                // One-time rollback: the backup is consumed.
                unlink($prevZip);
                tierRespond($gameId, ['op' => $op]);
                return;
            }

            case 'reset-dev':
                promoteTierDir($prodDir, $devDir);
                if (is_dir($sketchDir))
                    tierRemoveTree($sketchDir);
                gameStateSetFields($gameId, ['devAt' => $now]);
                tierRespond($gameId, ['op' => $op]);
                return;

            default:
                throw new Exception('Not found', 404);
        }
    } catch (Exception $e) {
        $code = $e->getCode() ?: 400;
        http_response_code((int) $code);
        echo json_encode(['success' => false, 'error' => $e->getMessage()]);
    }
}

$__tierUriPath = trim((string) parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH), '/');
if (preg_match('#^api/games/[^/]+/versions(/|$)#', $__tierUriPath))
    tierVersionsDispatch();
