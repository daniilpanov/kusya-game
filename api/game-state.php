<?php
require_once __DIR__ . '/auth.php';

// Server-side game registry: ownership and activation live OUTSIDE the
// game folders (db/games-state.json in the project root), because game
// files are fully user/agent-editable content — anything authorization
// relevant inside them (info.json owner/active fields) can be forged.
// The store is the single source of truth for guards and list filters.
//
// No migrations: games without an entry have no owner (only the admin
// manages them) and are active — except the shipped demo, which is
// synthesized as admin-owned and hidden until the admin activates it.

function gameStateStorePath(): string
{
    return dirname(__DIR__) . DIRECTORY_SEPARATOR . 'db' . DIRECTORY_SEPARATOR . 'games-state.json';
}

function gameStateAdminName(): string
{
    $name = strtolower(trim((string) (getenv('KUSYA_ADMIN_USER') ?: 'admin')));
    return preg_match('/^[a-z0-9_-]{3,32}$/', $name) ? $name : 'admin';
}

function gameStateLoad(): array
{
    $path = gameStateStorePath();
    $data = ['games' => []];
    if (is_file($path)) {
        $decoded = json_decode((string) file_get_contents($path), true);
        if (is_array($decoded) && isset($decoded['games']) && is_array($decoded['games']))
            $data = $decoded;
    }
    if (!isset($data['games']['game_1_demo'])) {
        // The shipped demo belongs to the admin and is active (visible
        // in the play list to everyone; editable only by the admin).
        $data['games']['game_1_demo'] = [
            'owner' => gameStateAdminName(),
        ];
    }
    return $data;
}

function gameStateSave(array $data): void
{
    $path = gameStateStorePath();
    $dir = dirname($path);
    if (!is_dir($dir) && !mkdir($dir, 0700, true))
        throw new Exception('Failed to create game state store', 500);
    if (file_put_contents($path, json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE) . "\n", LOCK_EX) === false)
        throw new Exception('Failed to write game state store', 500);
}

function gameStateEntry(string $gameId): ?array
{
    $entry = gameStateLoad()['games'][$gameId] ?? null;
    return is_array($entry) ? $entry : null;
}

function gameStateOwner(string $gameId): ?string
{
    $owner = gameStateEntry($gameId)['owner'] ?? null;
    return is_string($owner) && $owner !== '' ? $owner : null;
}

function gameStateIsActive(string $gameId): bool
{
    return (gameStateEntry($gameId)['active'] ?? true) !== false;
}

// Public fields merged into game list/API responses for the UI.
function gameStatePublicFields(string $gameId): array
{
    $entry = gameStateEntry($gameId);
    if ($entry === null)
        return [];
    $fields = [];
    if (($entry['owner'] ?? null) !== null)
        $fields['owner'] = $entry['owner'];
    if (($entry['active'] ?? true) === false) {
        $fields['active'] = false;
        $fields['deactivatedBy'] = $entry['deactivatedBy'] ?? null;
        $fields['deactivatedByName'] = $entry['deactivatedByName'] ?? null;
    }
    return $fields;
}

function gameStateRegisterOwner(string $gameId, string $owner): void
{
    $data = gameStateLoad();
    $entry = $data['games'][$gameId] ?? ['active' => true];
    $entry['owner'] = $owner;
    $data['games'][$gameId] = $entry;
    gameStateSave($data);
}

function gameStateSetActive(string $gameId, bool $active, ?string $actorKind, ?string $actorName): void
{
    $data = gameStateLoad();
    $entry = $data['games'][$gameId] ?? [];
    if ($active) {
        unset($entry['active'], $entry['deactivatedBy'], $entry['deactivatedByName']);
    } else {
        $entry['active'] = false;
        $entry['deactivatedBy'] = $actorKind;
        $entry['deactivatedByName'] = $actorName;
    }
    $data['games'][$gameId] = $entry;
    gameStateSave($data);
}

function gameStateRemove(string $gameId): void
{
    $data = gameStateLoad();
    unset($data['games'][$gameId]);
    gameStateSave($data);
}

function gameStateRequireManager(string $gameId): void
{
    authRequireGameManager(gameStateOwner($gameId));
}

function gameStateSetFields(string $gameId, array $fields): void
{
    $data = gameStateLoad();
    $entry = $data['games'][$gameId] ?? [];
    foreach ($fields as $key => $value) {
        if ($value === null)
            unset($entry[$key]);
        else
            $entry[$key] = $value;
    }
    $data['games'][$gameId] = $entry;
    gameStateSave($data);
}
