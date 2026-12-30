<?php
// AI game assistant endpoints. The browser only ever talks to this file;
// OpenCode itself is spawned per run (ephemeral CLI) by run-launcher.sh
// with a generated config that pins the agent to the selected game.
//
//   GET  /api/games/{id}/assistant/session
//   GET|POST /api/games/{id}/assistant/sessions        list/create chat sessions
//   POST /api/games/{id}/assistant/sessions/{sid}/activate
//   POST /api/games/{id}/assistant/sessions/{sid}/rename
//   DELETE /api/games/{id}/assistant/sessions/{sid}
//   GET  /api/games/{id}/assistant/sessions/{sid}/history
//   POST /api/games/{id}/assistant/runs                {text, sessionId?, web?}
//   GET  /api/games/{id}/assistant/runs/{runId}        status
//   GET  /api/games/{id}/assistant/runs/{runId}/events?after=<offset>
//   POST /api/games/{id}/assistant/runs/{runId}/stop
//   POST /api/games/{id}/assistant/runs/{runId}/rollback
//
// All state (session mapping, run dirs, snapshots, event logs) lives under
// KUSYA_ASSISTANT_STATE (default: sys temp dir) — deliberately outside the
// web-served repo tree. Like the rest of the write API this is dev-only
// with no auth; the assistant inherits that trust model, limited to the
// selected game's files plus a pre-run snapshot for rollback.

require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/game-state.php';
require_once __DIR__ . '/game-versions.php';

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

try {
    $uriParts = explode('/', trim((string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/'));
    if (count($uriParts) < 5 || $uriParts[0] !== 'api' || $uriParts[1] !== 'games' || $uriParts[3] !== 'assistant')
        throw new Exception('Not found', 404);

    $gameId = $uriParts[2];
    $rest = array_slice($uriParts, 4);

    // The assistant edits the selected game: same gate as the editor —
    // signed-in game owner or admin only (server-side registry).
    if (authCurrentUser() === null)
        throw new Exception('Нужно войти', 401);
    gameStateRequireManager($gameId);

    if ($rest === ['session']) {
        requireMethod('GET');
        getAssistantSession($gameId);
    } elseif ($rest === ['sessions']) {
        if ($_SERVER['REQUEST_METHOD'] === 'GET')
            getAssistantSessions($gameId);
        elseif ($_SERVER['REQUEST_METHOD'] === 'POST')
            createAssistantSession($gameId);
        else
            throw new Exception('Method not allowed', 405);
    } elseif (count($rest) >= 2 && $rest[0] === 'sessions') {
        $assistantSessionId = $rest[1];
        if (count($rest) === 2) {
            requireMethod('DELETE');
            deleteAssistantSession($gameId, $assistantSessionId);
        } elseif ($rest[2] === 'activate' && count($rest) === 3) {
            requireMethod('POST');
            activateAssistantSession($gameId, $assistantSessionId);
        } elseif ($rest[2] === 'rename' && count($rest) === 3) {
            requireMethod('POST');
            renameAssistantSession($gameId, $assistantSessionId);
        } elseif ($rest[2] === 'history' && count($rest) === 3) {
            requireMethod('GET');
            getAssistantSessionHistory($gameId, $assistantSessionId);
        } else {
            throw new Exception('Not found', 404);
        }
    } elseif ($rest === ['import']) {
        requireMethod('POST');
        importAssistantSource($gameId);
    } elseif ($rest === ['runs']) {
        requireMethod('POST');
        createAssistantRun($gameId);
    } elseif (count($rest) >= 2 && $rest[0] === 'runs') {
        $runId = $rest[1];
        if (count($rest) === 2) {
            requireMethod('GET');
            getAssistantRun($gameId, $runId);
        } elseif ($rest[2] === 'events' && count($rest) === 3) {
            requireMethod('GET');
            getAssistantRunEvents($gameId, $runId);
        } elseif ($rest[2] === 'stop' && count($rest) === 3) {
            requireMethod('POST');
            stopAssistantRun($gameId, $runId);
        } elseif ($rest[2] === 'rollback' && count($rest) === 3) {
            requireMethod('POST');
            rollbackAssistantRun($gameId, $runId);
        } else {
            throw new Exception('Not found', 404);
        }
    } else {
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

// --- Helpers (mirroring api/game.php conventions) ---------------------------

function requireMethod(string $method): void
{
    if ($_SERVER['REQUEST_METHOD'] !== $method)
        throw new Exception('Method not allowed', 405);
}

function gamesRootPath(): string
{
    return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR;
}

function requireGameDir(string $gameId): string
{
    if (!preg_match('/^[A-Za-z0-9_-]+$/', $gameId))
        throw new Exception('Invalid game id', 400);

    $dir = realpath(gamesRootPath() . $gameId);
    $root = realpath(gamesRootPath());
    if (!$dir || !$root || strpos($dir, $root . DIRECTORY_SEPARATOR) !== 0
        || !file_exists($dir . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json'))
        throw new Exception("Game \"$gameId\" not found", 404);

    return $dir;
}

function readJsonBody(): array
{
    $payload = json_decode(file_get_contents('php://input'), true);
    if (!is_array($payload))
        throw new Exception('Body must be JSON', 400);
    return $payload;
}

function atomicWriteJson(string $path, $data): void
{
    $tmpPath = $path . '.tmp';
    $content = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (file_put_contents($tmpPath, $content) === false)
        throw new Exception('Failed to write temp file', 500);
    if (!rename($tmpPath, $path)) {
        @unlink($tmpPath);
        throw new Exception('Failed to replace file', 500);
    }
}

function copyTreeAll(string $src, string $dst): void
{
    if (!is_dir($dst) && !mkdir($dst, 0777, true) && !is_dir($dst))
        throw new Exception('Failed to create directory', 500);
    foreach (scandir($src) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $from = $src . DIRECTORY_SEPARATOR . $entry;
        $to = $dst . DIRECTORY_SEPARATOR . $entry;
        if (is_link($from))
            continue; // snapshots never follow symlinks out of the game
        if (is_dir($from))
            copyTreeAll($from, $to);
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
        if (is_link($path) || !is_dir($path))
            unlink($path);
        else
            removeTree($path);
    }
    rmdir($dir);
}

function treeSize(string $dir): int
{
    $size = 0;
    foreach (scandir($dir) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $path = $dir . DIRECTORY_SEPARATOR . $entry;
        if (is_link($path))
            continue;
        if (is_dir($path))
            $size += treeSize($path);
        else
            $size += filesize($path) ?: 0;
    }
    return $size;
}

function pidAlive(int $pid): bool
{
    if ($pid <= 0)
        return false;
    if (function_exists('posix_kill'))
        return @posix_kill($pid, 0);
    exec('kill -0 ' . (int) $pid . ' 2>/dev/null', $unused, $code);
    return $code === 0;
}

// --- Assistant state ---------------------------------------------------------
// Layout under the state dir:
//   games/<gameId>.json          {sessionId, updatedAt}
//   games/<gameId>.lock          flock file used by run-launcher.sh
//   runs/<runId>/meta.json       run lifecycle state
//   runs/<runId>/snapshot/       pre-run copy of the whole game (for rollback)
//   runs/<runId>/config/opencode/opencode.jsonc   generated per-run config
//   runs/<runId>/events.jsonl    raw opencode --format json output
//   runs/<runId>/stderr.log, launcher.log, prompt.txt
//   opencode-data/               stable XDG_DATA_HOME for session persistence
//   opencode-cache/              stable XDG_CACHE_HOME

function assistantStateDir(): string
{
    $dir = getenv('KUSYA_ASSISTANT_STATE') ?: (sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-assistant');
    return rtrim($dir, DIRECTORY_SEPARATOR);
}

function ensureStateDirs(): void
{
    $state = assistantStateDir();
    foreach ([$state, "$state/games", "$state/runs", "$state/opencode-data", "$state/opencode-cache"] as $dir) {
        if (!is_dir($dir) && !mkdir($dir, 0777, true) && !is_dir($dir))
            throw new Exception('Failed to create assistant state directory', 500);
    }
}

function assistantEnvInt(string $name, int $default): int
{
    $value = getenv($name);
    return ($value === false || $value === '') ? $default : (int) $value;
}

function opencodeBin(): string
{
    return getenv('KUSYA_OPENCODE_BIN') ?: 'opencode';
}

function nodeBin(): string
{
    return getenv('KUSYA_NODE_BIN') ?: 'node';
}

function assistantModel(): string
{
    return getenv('ASSISTANT_MODEL') ?: 'opencode/big-pickle';
}

function repoRoot(): string
{
    return dirname(__DIR__);
}

// --- Per-game chat sessions (panel tabs) -------------------------------------
// Store: games/<id>.sessions.json =
// { sessions: [{id, title, opencodeSessionId, createdAt, updatedAt}],
//   activeSessionId }
// A fresh store starts with a single default "main" session.

function sessionsStorePath(string $gameId): string
{
    return assistantStateDir() . DIRECTORY_SEPARATOR . 'games' . DIRECTORY_SEPARATOR . $gameId . '.sessions.json';
}

function saveSessionsStore(string $gameId, array $store): void
{
    atomicWriteJson(sessionsStorePath($gameId), $store);
}

function readSessionsStore(string $gameId): array
{
    ensureStateDirs();
    $path = sessionsStorePath($gameId);
    if (file_exists($path)) {
        $data = json_decode(file_get_contents($path), true);
        if (is_array($data) && isset($data['sessions']) && is_array($data['sessions']) && $data['sessions'] !== []) {
            $ids = array_column($data['sessions'], 'id');
            if (!in_array($data['activeSessionId'] ?? null, $ids, true))
                $data['activeSessionId'] = $data['sessions'][0]['id'];
            return $data;
        }
    }

    $now = gmdate('c');
    $store = [
        'sessions' => [[
            'id' => 'main',
            'title' => 'Основная',
            'opencodeSessionId' => null,
            'createdAt' => $now,
            'updatedAt' => $now,
        ]],
        'activeSessionId' => 'main',
    ];
    saveSessionsStore($gameId, $store);
    return $store;
}

function findSessionEntry(array $store, ?string $sessionId): ?array
{
    foreach ($store['sessions'] as $entry) {
        if (($entry['id'] ?? null) === $sessionId)
            return $entry;
    }
    return null;
}

function activeSessionEntry(array $store): array
{
    return findSessionEntry($store, $store['activeSessionId'] ?? null)
        ?? $store['sessions'][0];
}

function resolveAssistantSession(string $gameId, ?string $sessionId): array
{
    $store = readSessionsStore($gameId);
    $entry = ($sessionId !== null && $sessionId !== '')
        ? findSessionEntry($store, $sessionId)
        : null;
    $entry ??= activeSessionEntry($store);
    return [$store, $entry];
}

function touchSessionOpencodeId(string $gameId, ?string $assistantSessionId, string $opencodeSessionId): void
{
    if (!$assistantSessionId)
        return;
    $store = readSessionsStore($gameId);
    foreach ($store['sessions'] as &$entry) {
        if (($entry['id'] ?? null) === $assistantSessionId) {
            $entry['opencodeSessionId'] = $opencodeSessionId;
            $entry['updatedAt'] = gmdate('c');
            saveSessionsStore($gameId, $store);
            return;
        }
    }
    unset($entry);
}

function isValidAssistantSessionId(string $sessionId): bool
{
    return (bool) preg_match('/^(main|chat-[\w-]+)$/', $sessionId);
}

function sessionOut(array $entry, ?string $activeRunId = null): array
{
    return [
        'id' => $entry['id'],
        'title' => $entry['title'] ?? 'Чат',
        'updatedAt' => $entry['updatedAt'] ?? null,
        'hasSession' => !empty($entry['opencodeSessionId']),
        'activeRunId' => $activeRunId,
    ];
}

function runDir(string $runId): string
{
    return assistantStateDir() . DIRECTORY_SEPARATOR . 'runs' . DIRECTORY_SEPARATOR . $runId;
}

function readRunMeta(string $runDir): ?array
{
    $path = $runDir . DIRECTORY_SEPARATOR . 'meta.json';
    if (!file_exists($path))
        return null;
    $data = json_decode(file_get_contents($path), true);
    return is_array($data) ? $data : null;
}

function writeRunMeta(string $runDir, array $meta): void
{
    atomicWriteJson($runDir . DIRECTORY_SEPARATOR . 'meta.json', $meta);
}

function listGameRuns(string $gameId): array
{
    $runs = [];
    foreach (glob(runDir('*') . DIRECTORY_SEPARATOR . 'meta.json') ?: [] as $metaPath) {
        $meta = json_decode(file_get_contents($metaPath), true);
        if (is_array($meta) && ($meta['gameId'] ?? null) === $gameId)
            $runs[] = ['meta' => $meta, 'dir' => dirname($metaPath)];
    }
    usort($runs, fn($a, $b) => strcmp($b['meta']['startedAt'] ?? '', $a['meta']['startedAt'] ?? ''));
    return $runs;
}

function loadRun(string $gameId, string $runId): array
{
    if (!preg_match('/^\d{14}-[0-9a-f]{6}$/', $runId))
        throw new Exception('Run not found', 404);
    $dir = runDir($runId);
    $meta = readRunMeta($dir);
    if (!$meta || ($meta['gameId'] ?? null) !== $gameId)
        throw new Exception('Run not found', 404);
    return [$meta, $dir];
}

function capturedSessionId(string $dir): ?string
{
    $eventsFile = $dir . DIRECTORY_SEPARATOR . 'events.jsonl';
    if (!file_exists($eventsFile))
        return null;
    $head = file_get_contents($eventsFile, false, null, 0, 4 * 1024 * 1024);
    if ($head !== false && preg_match('/"sessionID"\s*:\s*"(ses_[A-Za-z0-9]+)"/', $head, $m))
        return $m[1];
    return null;
}

function runValidator(string $gameDirAbs): array
{
    $gamesRoot = realpath(gamesRootPath());
    $cmd = 'KUSYA_GAMES_ROOT=' . escapeshellarg($gamesRoot)
        . ' ' . escapeshellarg(nodeBin())
        . ' ' . escapeshellarg(repoRoot() . '/assistant/mcp-server.mjs')
        . ' --validate ' . escapeshellarg($gameDirAbs) . ' 2>/dev/null';
    $output = shell_exec($cmd);
    $data = $output !== null ? json_decode(trim($output), true) : null;
    if (!is_array($data) || !array_key_exists('valid', $data))
        return ['valid' => false, 'errors' => [['file' => '', 'message' => 'Game validator failed to run']], 'warnings' => []];
    return $data;
}

function refreshRunMeta(array $meta, string $dir): array
{
    if (($meta['status'] ?? '') !== 'running')
        return $meta;

    $changed = false;
    if (empty($meta['sessionId'])) {
        $sessionId = capturedSessionId($dir);
        if ($sessionId !== null) {
            $meta['sessionId'] = $sessionId;
            $changed = true;
            touchSessionOpencodeId($meta['gameId'], $meta['assistantSessionId'] ?? null, $sessionId);
        }
    }
    $pgid = (int) ($meta['pgid'] ?? 0);
    $alive = pidAlive($pgid);

    // Escalate a stop that did not take effect within the grace period.
    if ($alive && !empty($meta['stopRequestedAt']) && empty($meta['killEscalated'])) {
        if (time() - strtotime($meta['stopRequestedAt']) > 5) {
            exec('kill -KILL ' . escapeshellarg('-' . $pgid) . ' 2>/dev/null');
            $meta['killEscalated'] = true;
            $changed = true;
        }
    }

    if (!$alive) {
        $exitCode = null;
        $lastError = null;
        $eventsFile = $dir . DIRECTORY_SEPARATOR . 'events.jsonl';
        if (file_exists($eventsFile)) {
            $lines = file($eventsFile, FILE_IGNORE_NEW_LINES) ?: [];
            for ($i = count($lines) - 1; $i >= 0; $i--) {
                $event = json_decode($lines[$i], true);
                if (!is_array($event))
                    continue;
                if ($exitCode === null && ($event['type'] ?? '') === 'kusya.finished')
                    $exitCode = isset($event['exitCode']) ? (int) $event['exitCode'] : null;
                if ($lastError === null && ($event['type'] ?? '') === 'error' && isset($event['error']['message']))
                    $lastError = (string) $event['error']['message'];
                if ($exitCode !== null && $lastError !== null)
                    break;
            }
        }
        $meta['exitCode'] = $exitCode;
        $meta['endedAt'] = gmdate('c');
        $meta['status'] = !empty($meta['stopRequestedAt']) ? 'stopped' : ($exitCode === 0 ? 'done' : 'failed');
        if ($meta['status'] !== 'done') {
            $stderr = trim((string) (@file_get_contents($dir . DIRECTORY_SEPARATOR . 'stderr.log') ?: ''));
            $meta['errorNote'] = $lastError ?: (substr($stderr, -500) ?: null);
        }
        $changed = true;
    }

    if ($changed)
        writeRunMeta($dir, $meta);

    // Post-run validation once the run has finished successfully. Kept out
    // of the change-tracking above so it runs exactly once.
    if (($meta['status'] ?? '') === 'done' && !isset($meta['validation'])) {
        $meta['validation'] = runValidator($meta['gameDir']);
        writeRunMeta($dir, $meta);
    }

    // Validation *errors* (not warnings) auto-spawn a follow-up fix run
    // in the same chat session, capped by ASSISTANT_AUTO_FIX_ATTEMPTS.
    if (($meta['status'] ?? '') === 'done' && isset($meta['validation'])) {
        try {
            $followUpId = maybeSpawnAutoFix($meta, $dir);
            if ($followUpId !== null && empty($meta['followUpRunId'])) {
                $meta['followUpRunId'] = $followUpId;
                writeRunMeta($dir, $meta);
            }
        } catch (Exception $e) {
            error_log('[assistant] auto-fix spawn failed: ' . $e->getMessage());
        }
    }

    return $meta;
}

function activeRunForGame(string $gameId, ?string $assistantSessionId = null): ?array
{
    foreach (listGameRuns($gameId) as $run) {
        $meta = refreshRunMeta($run['meta'], $run['dir']);
        if (($meta['status'] ?? '') !== 'running')
            continue;
        if ($assistantSessionId !== null && ($meta['assistantSessionId'] ?? null) !== $assistantSessionId)
            continue;
        return $meta;
    }
    return null;
}

function pruneRuns(string $gameId): void
{
    // Keep the newest finished runs per chat session (history source).
    $keptBySession = [];
    foreach (listGameRuns($gameId) as $run) {
        $meta = refreshRunMeta($run['meta'], $run['dir']);
        if (($meta['status'] ?? '') === 'running')
            continue;
        $key = (string) ($meta['assistantSessionId'] ?? '');
        $keptBySession[$key] = ($keptBySession[$key] ?? 0) + 1;
        if ($keptBySession[$key] > 5)
            removeTree($run['dir']);
    }
}

// --- Generated OpenCode config + preflight -----------------------------------

function buildRunConfig(string $runDirPath, string $gameDirAbs, bool $webMode = false): string
{
    $GamesRoot = realpath(gamesRootPath());
    $prompt = @file_get_contents(repoRoot() . '/assistant/prompt.md');
    if ($prompt === false)
        throw new Exception('Assistant prompt file is missing', 500);

    // Explicit deny list instead of a catch-all {"action":"*"} deny:
    // empirically the catch-all makes OpenCode free-tier models fail
    // with provider.free-limit (verified live against
    // opencode/big-pickle), while explicit denies + a *_* guard work.
    // Shell stays denied in both modes; web mode only swaps the
    // websearch/webfetch denies for scoped allows (https fetches only).
    $permissions = [
        ['action' => 'shell', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'edit', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'read', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'glob', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'grep', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'subagent', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'skill', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'question', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'external_directory', 'resource' => '*', 'effect' => 'deny'],
        ['action' => 'generate_image', 'resource' => '*', 'effect' => 'deny'],
    ];
    if ($webMode) {
        $permissions[] = ['action' => 'websearch', 'resource' => '*', 'effect' => 'allow'];
        $permissions[] = ['action' => 'webfetch', 'resource' => '*', 'effect' => 'deny'];
        $permissions[] = ['action' => 'webfetch', 'resource' => 'https://*', 'effect' => 'allow'];
    } else {
        $permissions[] = ['action' => 'webfetch', 'resource' => '*', 'effect' => 'deny'];
        $permissions[] = ['action' => 'websearch', 'resource' => '*', 'effect' => 'deny'];
    }
    $permissions[] = ['action' => '*_*', 'resource' => '*', 'effect' => 'deny'];
    $permissions[] = ['action' => 'kusya_*', 'resource' => '*', 'effect' => 'allow'];

    $agent = [
        'mode' => 'primary',
        'description' => 'Kusya Novell game AI assistant. Works only on the selected game files via the kusya MCP tools.',
        'model' => assistantModel(),
        'prompt' => $prompt,
        'permissions' => $permissions,
    ];
    $config = [
        '$schema' => 'https://opencode.ai/config.json',
        'agents' => ['kusya-assistant' => $agent],
        'mcp' => ['servers' => ['kusya' => [
            'type' => 'local',
            'command' => [nodeBin(), '--experimental-vm-modules', repoRoot() . '/assistant/mcp-server.mjs'],
            'protocol' => 'legacy',
            'codemode' => false,
            'environment' => [
                'KUSYA_GAMES_ROOT' => $GamesRoot,
                'KUSYA_GAME_DIR' => $gameDirAbs,
                'KUSYA_ALLOW_DOWNLOADS' => $webMode ? '1' : '0',
            ],
        ]]],
    ];

    $configDir = $runDirPath . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'opencode';
    if (!is_dir($configDir) && !mkdir($configDir, 0777, true) && !is_dir($configDir))
        throw new Exception('Failed to create run config directory', 500);
    $path = $configDir . DIRECTORY_SEPARATOR . 'opencode.jsonc';
    $encoded = json_encode($config, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded === false || file_put_contents($path, $encoded . "\n") === false)
        throw new Exception('Failed to write run config', 500);
    return $runDirPath . DIRECTORY_SEPARATOR . 'config';
}

// Fail-closed guard: refuse to start unless this OpenCode actually sees the
// locked-down agent. Protects against environments where the CLI talks to a
// pre-existing background service with different config (which would
// otherwise run the prompt under the permissive default agent).
function assistantPreflight(string $configDir): void
{
    $bin = opencodeBin();
    $found = str_contains($bin, '/')
        ? (is_executable($bin) ? $bin : null)
        : trim((string) shell_exec('command -v ' . escapeshellarg($bin) . ' 2>/dev/null'));
    if (!$found)
        throw new Exception("OpenCode binary \"$bin\" not found in PATH (set KUSYA_OPENCODE_BIN)", 500);

    $dataDir = assistantStateDir() . DIRECTORY_SEPARATOR . 'opencode-data';
    $cacheDir = assistantStateDir() . DIRECTORY_SEPARATOR . 'opencode-cache';
    // stderr goes to a log file (not /dev/null): preflight failures must
    // be diagnosable from the panel message and the server log.
    $stderrPath = $configDir . DIRECTORY_SEPARATOR . 'preflight-stderr.log';
    $cmd = 'XDG_CONFIG_HOME=' . escapeshellarg($configDir)
        . ' XDG_DATA_HOME=' . escapeshellarg($dataDir)
        . ' XDG_CACHE_HOME=' . escapeshellarg($cacheDir)
        . ' timeout 30 ' . escapeshellarg($bin)
        . ' debug agents --standalone 2>' . escapeshellarg($stderrPath);
    $output = shell_exec($cmd);
    if ($output === null || !str_contains($output, '"kusya-assistant"')) {
        $stderrTail = '';
        if (is_file($stderrPath)) {
            $stderrTail = trim(substr((string) file_get_contents($stderrPath), -1500));
            if ($stderrTail !== '')
                error_log('assistant preflight stderr: ' . $stderrTail);
        }
        throw new Exception('OpenCode agent "kusya-assistant" is not available in this environment (check the opencode binary and its config directory)'
            . ($stderrTail !== '' ? ' stderr: ' . $stderrTail : ''), 500);
    }
}

// --- Endpoints ----------------------------------------------------------------

function sessionsListOut(string $gameId, array $store): array
{
    $active = activeRunForGame($gameId);
    return array_map(
        fn($entry) => sessionOut($entry, (($active['assistantSessionId'] ?? null) === ($entry['id'] ?? null)) ? ($active['runId'] ?? null) : null),
        $store['sessions'],
    );
}

function getAssistantSession(string $gameId): void
{
    requireGameDir($gameId);
    ensureStateDirs();

    $store = readSessionsStore($gameId);
    $entry = activeSessionEntry($store);
    $active = activeRunForGame($gameId);
    $runs = listGameRuns($gameId);
    echo json_encode([
        'success' => true,
        'gameId' => $gameId,
        'hasSession' => !empty($entry['opencodeSessionId'] ?? null),
        'activeRunId' => $active['runId'] ?? null,
        'lastRunId' => $runs[0]['meta']['runId'] ?? null,
        'activeSessionId' => $entry['id'],
        'sessions' => sessionsListOut($gameId, $store),
    ]);
}

function getAssistantSessions(string $gameId): void
{
    requireGameDir($gameId);
    $store = readSessionsStore($gameId);
    $active = activeRunForGame($gameId);
    echo json_encode([
        'success' => true,
        'gameId' => $gameId,
        'sessions' => sessionsListOut($gameId, $store),
        'activeSessionId' => $store['activeSessionId'],
        'activeRunId' => $active['runId'] ?? null,
    ]);
}

function createAssistantSession(string $gameId): void
{
    requireGameDir($gameId);
    $store = readSessionsStore($gameId);
    $payload = json_decode(file_get_contents('php://input'), true);
    $title = is_array($payload) ? trim((string) ($payload['title'] ?? '')) : '';
    if ($title === '')
        $title = 'Чат ' . (count($store['sessions']) + 1);
    $now = gmdate('c');
    $entry = [
        'id' => 'chat-' . gmdate('YmdHis') . '-' . bin2hex(random_bytes(3)),
        'title' => mb_substr($title, 0, 40),
        'opencodeSessionId' => null,
        'createdAt' => $now,
        'updatedAt' => $now,
    ];
    $store['sessions'][] = $entry;
    $store['activeSessionId'] = $entry['id'];
    saveSessionsStore($gameId, $store);
    echo json_encode([
        'success' => true,
        'session' => sessionOut($entry),
        'activeSessionId' => $entry['id'],
        'sessions' => sessionsListOut($gameId, $store),
    ]);
}

function requireAssistantSessionEntry(string $gameId, string $sessionId): array
{
    if (!isValidAssistantSessionId($sessionId))
        throw new Exception('Chat session not found', 404);
    $store = readSessionsStore($gameId);
    $entry = findSessionEntry($store, $sessionId);
    if (!$entry)
        throw new Exception('Chat session not found', 404);
    return [$store, $entry];
}

function activateAssistantSession(string $gameId, string $sessionId): void
{
    requireGameDir($gameId);
    [$store] = requireAssistantSessionEntry($gameId, $sessionId);
    $store['activeSessionId'] = $sessionId;
    saveSessionsStore($gameId, $store);
    echo json_encode(['success' => true, 'activeSessionId' => $sessionId]);
}

function renameAssistantSession(string $gameId, string $sessionId): void
{
    requireGameDir($gameId);
    $payload = readJsonBody();
    $title = trim((string) ($payload['title'] ?? ''));
    if ($title === '')
        throw new Exception('Title must not be empty', 400);
    [$store] = requireAssistantSessionEntry($gameId, $sessionId);
    foreach ($store['sessions'] as &$entry) {
        if ($entry['id'] === $sessionId) {
            $entry['title'] = mb_substr($title, 0, 60);
            $entry['updatedAt'] = gmdate('c');
        }
    }
    unset($entry);
    saveSessionsStore($gameId, $store);
    echo json_encode(['success' => true, 'sessions' => sessionsListOut($gameId, $store), 'activeSessionId' => $store['activeSessionId']]);
}

function deleteAssistantSession(string $gameId, string $sessionId): void
{
    requireGameDir($gameId);
    [$store] = requireAssistantSessionEntry($gameId, $sessionId);
    $store['sessions'] = array_values(array_filter(
        $store['sessions'],
        fn($entry) => ($entry['id'] ?? null) !== $sessionId,
    ));
    if ($store['sessions'] === []) {
        $now = gmdate('c');
        $store['sessions'] = [[
            'id' => 'main',
            'title' => 'Основная',
            'opencodeSessionId' => null,
            'createdAt' => $now,
            'updatedAt' => $now,
        ]];
    }
    if (!findSessionEntry($store, $store['activeSessionId'] ?? null))
        $store['activeSessionId'] = $store['sessions'][0]['id'];
    saveSessionsStore($gameId, $store);
    echo json_encode(['success' => true, 'sessions' => sessionsListOut($gameId, $store), 'activeSessionId' => $store['activeSessionId']]);
}

function getAssistantSessionHistory(string $gameId, string $sessionId): void
{
    requireGameDir($gameId);
    requireAssistantSessionEntry($gameId, $sessionId);

    $runs = array_values(array_filter(
        listGameRuns($gameId),
        fn($run) => ($run['meta']['assistantSessionId'] ?? null) === $sessionId,
    ));
    $runs = array_reverse($runs); // listGameRuns is newest-first

    $events = [];
    $activeRunId = null;
    $activeCursor = 0;
    foreach ($runs as $index => $run) {
        $meta = refreshRunMeta($run['meta'], $run['dir']);
        [$runEvents, $cursor] = readNormalizedEvents($run['dir'] . DIRECTORY_SEPARATOR . 'events.jsonl', 0, 4 * 262144);
        if ($index > 0)
            $events[] = ['kind' => 'system', 'text' => '— Запуск ' . ($meta['startedAt'] ?? '') . ' —'];
        $events = array_merge($events, $runEvents);
        if (($meta['status'] ?? '') === 'running') {
            $activeRunId = $meta['runId'];
            $activeCursor = $cursor;
        }
    }

    echo json_encode([
        'success' => true,
        'events' => $events,
        'activeRunId' => $activeRunId,
        'activeCursor' => $activeCursor,
    ]);
}

// Builds config, snapshots (unless skipped), writes prompt/meta and
// launches the ephemeral run. Shared by user runs and auto-fix
// follow-ups (which skip their own snapshot and roll back via origin).
function spawnAssistantRun(
    string $gameId,
    string $gameDirAbs,
    string $text,
    bool $webMode,
    string $assistantSessionId,
    string $sessionOpencodeId,
    array $extraMeta = [],
    bool $skipSnapshot = false,
): array {
    $runId = gmdate('YmdHis') . '-' . bin2hex(random_bytes(3));
    $dir = runDir($runId);
    if (!mkdir($dir, 0777, true) && !is_dir($dir))
        throw new Exception('Failed to create run directory', 500);

    try {
        $configDir = buildRunConfig($dir, $gameDirAbs, $webMode);
        assistantPreflight($configDir);

        // Pre-run snapshot of the whole game for rollback (size-capped).
        $snapshotMode = 'none';
        $capBytes = assistantEnvInt('ASSISTANT_SNAPSHOT_MAX_MB', 200) * 1024 * 1024;
        if (!$skipSnapshot && treeSize($gameDirAbs) <= $capBytes) {
            copyTreeAll($gameDirAbs, $dir . DIRECTORY_SEPARATOR . 'snapshot');
            $snapshotMode = 'full';
        }

        file_put_contents($dir . DIRECTORY_SEPARATOR . 'prompt.txt', $text);
        file_put_contents($dir . DIRECTORY_SEPARATOR . 'events.jsonl', '');
        file_put_contents($dir . DIRECTORY_SEPARATOR . 'stderr.log', '');

        $sessionId = $sessionOpencodeId;
        $meta = [
            'runId' => $runId,
            'gameId' => $gameId,
            'gameDir' => $gameDirAbs,
            'status' => 'running',
            'snapshot' => $snapshotMode,
            'webMode' => $webMode,
            'assistantSessionId' => $assistantSessionId,
            'sessionId' => $sessionId !== '' ? $sessionId : null,
            'startedAt' => gmdate('c'),
            'pid' => 0,
            'pgid' => 0,
            'autoFixAttempt' => (int) ($extraMeta['autoFixAttempt'] ?? 0),
            'mode' => $extraMeta['mode'] ?? 'general',
            'originRunId' => $extraMeta['originRunId'] ?? null,
            'rollbackRunId' => $extraMeta['rollbackRunId'] ?? null,
        ];
        writeRunMeta($dir, $meta);

        $launcherArgs = [
            repoRoot() . '/assistant/run-launcher.sh',
            assistantStateDir() . '/games/' . $gameId . '.lock',
            (string) assistantEnvInt('ASSISTANT_TIMEOUT', 900),
            $dir . '/prompt.txt',
            $configDir,
            $dir . '/events.jsonl',
            $dir . '/stderr.log',
            $sessionId,
            assistantModel(),
            $gameDirAbs,
        ];
        $stateDir = assistantStateDir();
        $xdgEnv = 'env XDG_DATA_HOME=' . escapeshellarg($stateDir . '/opencode-data')
            . ' XDG_CACHE_HOME=' . escapeshellarg($stateDir . '/opencode-cache');
        $cmd = 'setsid nohup ' . $xdgEnv . ' bash ' . implode(' ', array_map('escapeshellarg', $launcherArgs))
            . ' >' . escapeshellarg($dir . '/launcher.log') . ' 2>&1 & echo $!';
        $pid = (int) trim((string) shell_exec($cmd));
        if ($pid <= 0)
            throw new Exception('Failed to start the assistant process', 500);

        $meta['pid'] = $pid;
        $meta['pgid'] = $pid;
        writeRunMeta($dir, $meta);
        return $meta;
    } catch (Exception $e) {
        removeTree($dir);
        throw $e;
    }
}

function buildAutoFixPrompt(array $validation): string
{
    $lines = [
        'Автопроверка после твоего предыдущего запуска нашла ошибки. Исправь только перечисленное ниже, остальные файлы без необходимости не трогай. В конце вызови validate_game и добейся отсутствия ошибок.',
        '',
        'Ошибки:',
    ];
    $errors = is_array($validation['errors'] ?? null) ? $validation['errors'] : [];
    foreach (array_slice($errors, 0, 30) as $error) {
        $loc = ($error['file'] ?? '') . (isset($error['line']) && $error['line'] !== null ? ':' . $error['line'] : '');
        $lines[] = '- ' . ($loc !== '' ? $loc . ': ' : '') . ($error['message'] ?? 'error');
    }
    if (count($errors) > 30)
        $lines[] = '- …и ещё ' . (count($errors) - 30);
    $warnings = is_array($validation['warnings'] ?? null) ? $validation['warnings'] : [];
    if ($warnings !== []) {
        $lines[] = '';
        $lines[] = 'Предупреждения (не блокируют, исправь заодно, если легко):';
        foreach (array_slice($warnings, 0, 10) as $warning) {
            $loc = ($warning['file'] ?? '');
            $lines[] = '- ' . ($loc !== '' ? $loc . ': ' : '') . ($warning['message'] ?? 'warning');
        }
    }
    return implode("\n", $lines);
}

// After a finished run with validation *errors* (warnings alone do not
// trigger this), spawn a follow-up run in the same chat session asking
// the agent to fix them. Capped by ASSISTANT_AUTO_FIX_ATTEMPTS and the
// global concurrency cap; guarded by a per-run lock against double
// spawns from concurrent polls.
function maybeSpawnAutoFix(array $meta, string $dir): ?string
{
    if (($meta['status'] ?? '') !== 'done' || !isset($meta['validation']) || !is_array($meta['validation']))
        return null;
    $errors = $meta['validation']['errors'] ?? [];
    if (!is_array($errors) || $errors === [])
        return null;
    if (!empty($meta['stopRequestedAt']) || !empty($meta['followUpRunId']))
        return null;
    $attempt = (int) ($meta['autoFixAttempt'] ?? 0);
    if ($attempt >= max(0, assistantEnvInt('ASSISTANT_AUTO_FIX_ATTEMPTS', 2)))
        return null;

    $running = 0;
    foreach (glob(assistantStateDir() . '/runs/*/meta.json') ?: [] as $metaPath) {
        $other = json_decode(file_get_contents($metaPath), true);
        if (is_array($other) && (($other['status'] ?? '') === 'running') && pidAlive((int) ($other['pgid'] ?? 0)))
            $running++;
    }
    if ($running >= max(1, assistantEnvInt('ASSISTANT_MAX_CONCURRENT', 2)))
        return null;

    $lockFh = @fopen($dir . DIRECTORY_SEPARATOR . 'autofix.lock', 'c+');
    if (!$lockFh)
        return null;
    if (!flock($lockFh, LOCK_EX | LOCK_NB)) {
        fclose($lockFh);
        return null;
    }
    try {
        $current = readRunMeta($dir) ?? $meta;
        if (!empty($current['followUpRunId']))
            return $current['followUpRunId'];
        if (!empty($current['stopRequestedAt']))
            return null;

        $originRunId = $current['originRunId'] ?? $current['runId'];
        $sessionOpencodeId = (string) ($current['sessionId'] ?? '');
        if ($sessionOpencodeId === '' && !empty($current['assistantSessionId'])) {
            [, $entry] = resolveAssistantSession($current['gameId'], $current['assistantSessionId']);
            $sessionOpencodeId = (string) ($entry['opencodeSessionId'] ?? '');
        }

        $follow = spawnAssistantRun(
            $current['gameId'],
            $current['gameDir'],
            buildAutoFixPrompt($current['validation']),
            (bool) ($current['webMode'] ?? false),
            (string) ($current['assistantSessionId'] ?? ''),
            $sessionOpencodeId,
            [
                'originRunId' => $originRunId,
                'rollbackRunId' => $originRunId,
                'autoFixAttempt' => $attempt + 1,
                'mode' => $current['mode'] ?? 'general',
            ],
            true,
        );
        $current['followUpRunId'] = $follow['runId'];
        writeRunMeta($dir, $current);
        return $follow['runId'];
    } finally {
        flock($lockFh, LOCK_UN);
        fclose($lockFh);
    }
}

// Point-mode instructions (panel buttons) prepended to the user text
// per run. 'import' is set by the file-attach flow, not a button.
function assistantModeInstruction(string $mode): string
{
    return match ($mode) {
        'minigame' => '[Режим: мини-игра] Сделай упор на встроенной мини-игре: ES-модуль в scripts/<id>.js по контракту up/down/run (UI в ctx.root, интерактиву — класс script-interactive, завершение через yieldBack), регистрация в [scripts], вызов runScript(<id>) отдельной группой после реплики-подводки. Ghost перетаскивания — pointer-events:none, клиентские координаты переводи в координаты сцены через rect слоя. Остальной сюжет — только подводка к мини-игре.',
        'templates' => '[Режим: шаблоны] Сделай упор на шаблоны оформления: сначала прочитай существующие файлы шаблонов и styles.css игры и правь их. Соблюдай обязательные слоты, узкую ширину ~360px (overflow-wrap/hyphens, min-width:0 у текстовых flex/grid-детей, без nowrap на тексте и без голых фиксированных min-width, safe-area отступы у краёв экрана). Сцены не меняй без необходимости.',
        'story' => '[Режим: сюжет] Сделай упор на историю и структуру сцен: группы — один читаемый бит, переходы отдельными группами, ветвления через выборы и if(...): метка со слияниями goto, согласованность переменных/статов, финал с end() отдельной группой. Шаблоны и скрипты не трогай без необходимости.',
        'import' => '[Режим: реализация игры из импортированного текста] Работай с файлом источника (misc/source.txt или misc/source.md) и манифестом картинок (misc/import-manifest.json), если он есть: прочитай источник целиком, сравни импортированные картинки с уже существующими ассетами игры (имена и контекст в манифесте): где картинка та же — используй существующий файл, где новая — зарегистрируй импортированную в bg/ или sprites/<person>/<emotion>.png через descriptor. Построй сцены по структуре текста, сохранив его смысл и порядок картинок (плейсхолдеры [IMAGE n] в source.md — места вставки). В финале перечисли переиспользованные и новые картинки.',
        default => '',
    };
}

// Attach flow: upload a .txt source (stored as misc/source.txt) or a
// .docx (extracted to misc/source.md + misc/imported/ + manifest).
function importAssistantSource(string $gameId): void
{
    requireGameDir($gameId);
    $gameDirAbs = ensureSketchDir($gameId);
    if (empty($_FILES['file']) || !is_array($_FILES['file']) || ($_FILES['file']['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK)
        throw new Exception('File upload failed', 400);

    $maxBytes = assistantEnvInt('ASSISTANT_IMPORT_MAX_MB', 20) * 1024 * 1024;
    if ((int) ($_FILES['file']['size'] ?? 0) > $maxBytes)
        throw new Exception('Import file is too large', 413);

    $ext = strtolower(pathinfo((string) ($_FILES['file']['name'] ?? ''), PATHINFO_EXTENSION));
    $tmp = (string) ($_FILES['file']['tmp_name'] ?? '');
    $miscDir = $gameDirAbs . DIRECTORY_SEPARATOR . 'misc';
    if (!is_dir($miscDir) && !mkdir($miscDir, 0777, true) && !is_dir($miscDir))
        throw new Exception('Failed to create misc directory', 500);

    if ($ext === 'txt') {
        $content = file_get_contents($tmp);
        if ($content === false || !mb_check_encoding($content, 'UTF-8'))
            throw new Exception('Text file must be UTF-8', 400);
        $target = $miscDir . DIRECTORY_SEPARATOR . 'source.txt';
        $tmpTarget = $target . '.tmp';
        if (file_put_contents($tmpTarget, $content) === false || !rename($tmpTarget, $target)) {
            @unlink($tmpTarget);
            throw new Exception('Failed to save imported text', 500);
        }
        echo json_encode([
            'success' => true,
            'kind' => 'txt',
            'sourcePath' => 'misc/source.txt',
            'images' => [],
        ]);
        return;
    }

    if ($ext === 'docx') {
        importAssistantDocx($gameDirAbs, $miscDir, $tmp, $maxBytes);
        return;
    }

    throw new Exception('Only .txt and .docx files are supported', 400);
}

// DOCX import: unzip word/document.xml + rels, extract embedded media
// to misc/imported/, and build misc/source.md (paragraph text in order,
// [IMAGE n: path] placeholders after the paragraph embedding each image)
// plus misc/import-manifest.json mapping placeholders to files/context.
function importAssistantDocx(string $gameDirAbs, string $miscDir, string $tmp, int $maxBytes): void
{
    if (!class_exists('ZipArchive'))
        throw new Exception('ZipArchive is not available on the server', 500);

    $zip = new ZipArchive();
    if ($zip->open($tmp) !== true)
        throw new Exception('Invalid docx file (not a zip archive)', 400);
    $documentXml = $zip->getFromName('word/document.xml');
    $relsXml = $zip->getFromName('word/_rels/document.xml.rels');
    if ($documentXml === false || $relsXml === false) {
        $zip->close();
        throw new Exception('Invalid docx: missing document.xml or rels', 400);
    }

    $relMap = [];
    $relsDoc = new DOMDocument();
    if (@$relsDoc->loadXML($relsXml)) {
        foreach ($relsDoc->getElementsByTagNameNS('http://schemas.openxmlformats.org/package/2006/relationships', 'Relationship') as $rel) {
            $id = $rel->getAttribute('Id');
            $target = $rel->getAttribute('Target');
            if ($id !== '' && $target !== '')
                $relMap[$id] = $target;
        }
    }

    $doc = new DOMDocument();
    if (!@$doc->loadXML($documentXml)) {
        $zip->close();
        throw new Exception('Invalid docx: unparseable document.xml', 400);
    }

    $importedDir = $miscDir . DIRECTORY_SEPARATOR . 'imported';
    if (!is_dir($importedDir) && !mkdir($importedDir, 0777, true) && !is_dir($importedDir))
        throw new Exception('Failed to create import directory', 500);

    $wNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    $lines = [];
    $manifest = [];
    $images = [];
    $extracted = [];
    $totalSize = 0;
    $index = 0;
    foreach ($doc->getElementsByTagNameNS($wNs, 'p') as $paragraph) {
        $text = '';
        foreach ($paragraph->getElementsByTagNameNS($wNs, 't') as $t)
            $text .= $t->textContent;
        $text = trim($text);

        $embeds = [];
        foreach ($paragraph->getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip') as $blip) {
            $rid = $blip->getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed');
            if ($rid !== '')
                $embeds[] = $rid;
        }

        if ($text !== '')
            $lines[] = $text;

        foreach ($embeds as $rid) {
            $index++;
            $target = $relMap[$rid] ?? null;
            if ($target === null) {
                $lines[] = "[IMAGE $index: missing media for rel $rid]";
                continue;
            }
            $entry = str_starts_with($target, '/') ? ltrim($target, '/') : 'word/' . $target;
            if (!array_key_exists($entry, $extracted)) {
                $bytes = $zip->getFromName($entry);
                if ($bytes === false) {
                    $extracted[$entry] = null;
                } else {
                    $totalSize += strlen($bytes);
                    if ($totalSize > $maxBytes) {
                        $zip->close();
                        throw new Exception('Extracted docx images are too large', 413);
                    }
                    $safeName = preg_replace('/[^A-Za-z0-9._-]+/', '-', basename($entry)) ?: 'image';
                    $destRel = 'misc/imported/' . sprintf('img%03d-', $index) . $safeName;
                    if (file_put_contents($gameDirAbs . DIRECTORY_SEPARATOR . $destRel, $bytes) === false)
                        throw new Exception('Failed to save imported image', 500);
                    $extracted[$entry] = $destRel;
                    $images[] = $destRel;
                }
            }
            $destRel = $extracted[$entry];
            if ($destRel !== null) {
                $lines[] = "[IMAGE $index: $destRel]";
                $manifest[] = [
                    'index' => $index,
                    'path' => $destRel,
                    'sourceEntry' => $entry,
                    'paragraph' => mb_substr($text, 0, 120),
                ];
            } else {
                $lines[] = "[IMAGE $index: unreadable $entry]";
            }
        }
    }
    $zip->close();

    $sourceTarget = $miscDir . DIRECTORY_SEPARATOR . 'source.md';
    $tmpTarget = $sourceTarget . '.tmp';
    if (file_put_contents($tmpTarget, implode("\n\n", $lines) . "\n") === false || !rename($tmpTarget, $sourceTarget)) {
        @unlink($tmpTarget);
        throw new Exception('Failed to save imported text', 500);
    }
    atomicWriteJson($miscDir . DIRECTORY_SEPARATOR . 'import-manifest.json', $manifest);

    echo json_encode([
        'success' => true,
        'kind' => 'docx',
        'sourcePath' => 'misc/source.md',
        'manifestPath' => 'misc/import-manifest.json',
        'images' => $images,
    ]);
}

function createAssistantRun(string $gameId): void
{
    requireGameDir($gameId);
    // The assistant edits the sketch only: dev/prod stay untouched until
    // the author confirms (sketch -> dev) and publishes (dev -> prod).
    $gameDirAbs = ensureSketchDir($gameId);
    $payload = readJsonBody();
    $text = trim((string) ($payload['text'] ?? ''));
    $webMode = !empty($payload['web']);
    $mode = (string) ($payload['mode'] ?? 'general');
    if (!in_array($mode, ['general', 'minigame', 'templates', 'story', 'import'], true))
        $mode = 'general';
    $modeInstruction = assistantModeInstruction($mode);
    $runText = $modeInstruction !== '' ? $modeInstruction . "\n\n" . $text : $text;
    if ($text === '')
        throw new Exception('Prompt text must not be empty', 400);
    if (strlen($text) > 32768)
        throw new Exception('Prompt is too long (max 32768 bytes)', 400);

    ensureStateDirs();
    [, $assistantSessionEntry] = resolveAssistantSession(
        $gameId,
        isset($payload['sessionId']) ? (string) $payload['sessionId'] : null,
    );
    $assistantSessionId = $assistantSessionEntry['id'];
    $sessionOpencodeId = (string) ($assistantSessionEntry['opencodeSessionId'] ?? '');

    pruneRuns($gameId);

    if (activeRunForGame($gameId))
        throw new Exception('An assistant run is already in progress for this game', 409);

    $activeTotal = 0;
    foreach (glob(assistantStateDir() . '/runs/*/meta.json') ?: [] as $metaPath) {
        $meta = refreshRunMeta(json_decode(file_get_contents($metaPath), true) ?: [], dirname($metaPath));
        if (($meta['status'] ?? '') === 'running')
            $activeTotal++;
    }
    if ($activeTotal >= max(1, assistantEnvInt('ASSISTANT_MAX_CONCURRENT', 2)))
        throw new Exception('Assistant is busy (concurrent run limit reached)', 409);

    $meta = spawnAssistantRun($gameId, $gameDirAbs, $runText, $webMode, $assistantSessionId, $sessionOpencodeId, ['mode' => $mode]);
    $runId = $meta['runId'];

    echo json_encode([
        'success' => true,
        'run' => ['runId' => $runId, 'gameId' => $gameId, 'status' => 'running'],
    ]);
}

function publicRun(array $meta): array
{
    return [
        'runId' => $meta['runId'] ?? null,
        'gameId' => $meta['gameId'] ?? null,
        'status' => $meta['status'] ?? null,
        'snapshot' => $meta['snapshot'] ?? null,
        'webMode' => (bool) ($meta['webMode'] ?? false),
        'mode' => $meta['mode'] ?? 'general',
        'followUpRunId' => $meta['followUpRunId'] ?? null,
        'autoFixAttempt' => (int) ($meta['autoFixAttempt'] ?? 0),
        'originRunId' => $meta['originRunId'] ?? null,
        'startedAt' => $meta['startedAt'] ?? null,
        'endedAt' => $meta['endedAt'] ?? null,
        'exitCode' => $meta['exitCode'] ?? null,
        'errorNote' => $meta['errorNote'] ?? null,
        'validation' => $meta['validation'] ?? null,
        'sessionId' => $meta['sessionId'] ?? null,
    ];
}

function getAssistantRun(string $gameId, string $runId): void
{
    requireGameDir($gameId);
    [$meta, $dir] = loadRun($gameId, $runId);
    $meta = refreshRunMeta($meta, $dir);
    echo json_encode(['success' => true, 'run' => publicRun($meta)]);
}

function normalizeEvent(array $event): ?array
{
    if (($event['type'] ?? '') === 'kusya.finished')
        return null;

    if (isset($event['error']) && is_array($event['error'])) {
        $message = $event['error']['message'] ?? 'Assistant run failed';
        return ['kind' => 'error', 'text' => (string) $message];
    }

    $part = is_array($event['part'] ?? null) ? $event['part'] : [];
    $partType = $part['type'] ?? '';

    if ($partType === 'text' && isset($part['text'])) {
        return ['kind' => 'text', 'partId' => $part['id'] ?? null, 'text' => (string) $part['text']];
    }
    if ($partType === 'tool') {
        $state = is_array($part['state'] ?? null) ? $part['state'] : [];
        $input = is_array($state['input'] ?? null) ? $state['input'] : [];
        $detail = $input['path'] ?? $input['filePath'] ?? $input['from'] ?? '';
        return [
            'kind' => 'tool',
            'partId' => $part['id'] ?? null,
            'name' => (string) ($part['tool'] ?? 'tool'),
            'detail' => (string) $detail,
            'status' => (string) ($state['status'] ?? ''),
        ];
    }
    return null; // step/reasoning/other events are noise for the panel
}

// Reads up to $maxBytes of complete JSONL lines from $offset, normalized.
// Returns [events, nextCursor]; cursor stays at a line boundary.
function readNormalizedEvents(string $eventsFile, int $offset = 0, int $maxBytes = 262144): array
{
    $events = [];
    $nextCursor = $offset;
    if (!file_exists($eventsFile))
        return [$events, $nextCursor];
    $size = filesize($eventsFile) ?: 0;
    if ($offset > $size)
        $offset = 0;
    $fh = fopen($eventsFile, 'rb');
    if (!$fh)
        return [$events, $nextCursor];
    fseek($fh, $offset);
    $readBytes = 0;
    while (!feof($fh)) {
        $line = fgets($fh);
        if ($line === false)
            break;
        if ($readBytes > 0 && $readBytes + strlen($line) > $maxBytes)
            break; // deliver complete lines only; cursor stays at a line boundary
        $readBytes += strlen($line);
        $event = json_decode(trim($line), true);
        if (is_array($event)) {
            $normalized = normalizeEvent($event);
            if ($normalized !== null)
                $events[] = $normalized;
        }
    }
    fclose($fh);
    $nextCursor = $offset + $readBytes;
    return [$events, $nextCursor];
}

function getAssistantRunEvents(string $gameId, string $runId): void
{
    requireGameDir($gameId);
    [$meta, $dir] = loadRun($gameId, $runId);
    $meta = refreshRunMeta($meta, $dir);

    $offset = max(0, (int) ($_GET['after'] ?? 0));
    [$events, $nextCursor] = readNormalizedEvents($dir . DIRECTORY_SEPARATOR . 'events.jsonl', $offset);

    echo json_encode([
        'success' => true,
        'events' => $events,
        'nextCursor' => $nextCursor,
        'done' => ($meta['status'] ?? '') !== 'running',
        'status' => $meta['status'] ?? null,
        'validation' => $meta['validation'] ?? null,
        'errorNote' => $meta['errorNote'] ?? null,
        'nextRunId' => $meta['followUpRunId'] ?? null,
    ]);
}

function stopAssistantRun(string $gameId, string $runId): void
{
    requireGameDir($gameId);
    [$meta, $dir] = loadRun($gameId, $runId);
    $meta = refreshRunMeta($meta, $dir);
    if (($meta['status'] ?? '') === 'running') {
        $meta['stopRequestedAt'] = gmdate('c');
        writeRunMeta($dir, $meta);
        $pgid = (int) ($meta['pgid'] ?? 0);
        if ($pgid > 0)
            exec('kill -TERM ' . escapeshellarg('-' . $pgid) . ' 2>/dev/null');
        $meta = refreshRunMeta($meta, $dir);
    }
    echo json_encode(['success' => true, 'run' => publicRun($meta)]);
}

function rollbackAssistantRun(string $gameId, string $runId): void
{
    requireGameDir($gameId);
    // Snapshots were taken from the sketch; restore goes there too.
    $gameDirAbs = tierSketchDir($gameId);
    [$meta, $dir] = loadRun($gameId, $runId);
    $meta = refreshRunMeta($meta, $dir);
    if (($meta['status'] ?? '') === 'running')
        throw new Exception('Wait until the run finishes before rolling back', 409);
    // Auto-fix follow-ups share the chain origin's snapshot.
    $rollbackRunId = $meta['rollbackRunId'] ?? $meta['originRunId'] ?? $runId;
    if ($rollbackRunId !== $runId) {
        [$meta, $dir] = loadRun($gameId, $rollbackRunId);
        $meta = refreshRunMeta($meta, $dir);
    }
    $snapshotDir = $dir . DIRECTORY_SEPARATOR . 'snapshot';
    if (($meta['snapshot'] ?? '') !== 'full' || !is_dir($snapshotDir))
        throw new Exception('No snapshot available for this run', 400);

    foreach (scandir($gameDirAbs) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..')
            continue;
        $path = $gameDirAbs . DIRECTORY_SEPARATOR . $entry;
        if (is_link($path) || !is_dir($path))
            unlink($path);
        else
            removeTree($path);
    }
    copyTreeAll($snapshotDir, $gameDirAbs);

    echo json_encode(['success' => true, 'restoredFrom' => $runId]);
}
