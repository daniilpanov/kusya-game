<?php
// Locked atomic writes for JSON state stores in db/ and shared game content
// in resources/games/. The .lock file is never renamed; payloads use a unique
// .tmp.* sibling.

function storeModesForPath(string $path): array
{
    // Shared bind-mount between the host and www-data: 0777 dirs, 0666 files.
    if (preg_match('#(^|[/\\\\])resources[/\\\\]games([/\\\\]|$)#', $path))
        return ['file' => 0666, 'dir' => 0777];
    // Private runtime state (db/) and anything else: fail closed.
    return ['file' => 0600, 'dir' => 0700];
}

function storeEnsureDir(string $dir, int $mode): void
{
    // Create missing ancestors with the policy mode.
    $missing = [];
    $cur = $dir;
    while (!is_dir($cur)) {
        $missing[] = $cur;
        $parent = dirname($cur);
        if ($parent === $cur)
            break;
        $cur = $parent;
    }
    foreach (array_reverse($missing) as $path) {
        if (!@mkdir($path, $mode) && !is_dir($path))
            throw new Exception('Failed to create store directory', 500);
        if (!@chmod($path, $mode))
            throw new Exception('Failed to set store directory mode', 500);
    }
}

function storeOpenLock(string $path, int $operation = LOCK_EX, ?int $mode = null)
{
    $lockPath = $path . '.lock';
    $created = !is_file($lockPath);
    // Shared locks only need read access on an existing .lock file;
    // exclusive locks (and first creation) need 'c' (read+write+create).
    $openMode = ($operation === LOCK_SH && !$created) ? 'r' : 'c';
    $fh = @fopen($lockPath, $openMode);
    if ($fh === false) {
        $reason = error_get_last()['message'] ?? 'unknown error';
        throw new Exception("Failed to lock store \"$lockPath\": $reason", 500);
    }
    if ($mode !== null && $created)
        @chmod($lockPath, $mode);
    if (!flock($fh, $operation)) {
        fclose($fh);
        $reason = error_get_last()['message'] ?? 'unknown error';
        throw new Exception("Failed to lock store \"$lockPath\": $reason", 500);
    }
    return $fh;
}

function storeReadUnlocked(string $path): array
{
    if (!is_file($path))
        return [];
    $data = json_decode((string) file_get_contents($path), true);
    return is_array($data) ? $data : [];
}

function storeWriteLocked(string $path, string $content, ?int $mode = null): void
{
    $tmp = $path . '.tmp.' . bin2hex(random_bytes(6));
    $fh = @fopen($tmp, 'xb');
    if ($fh === false)
        throw new Exception('Failed to create temp store file', 500);
    fclose($fh);
    // Set the final mode before writing the payload.
    if ($mode !== null && !@chmod($tmp, $mode)) {
        @unlink($tmp);
        throw new Exception('Failed to set store mode', 500);
    }
    if (file_put_contents($tmp, $content) === false) {
        @unlink($tmp);
        throw new Exception('Failed to write store', 500);
    }
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        throw new Exception('Failed to replace store', 500);
    }
}

function storeWriteAtomic(string $path, string $content, ?int $fileMode = null, ?int $dirMode = null): void
{
    $modes = storeModesForPath($path);
    $fileMode ??= $modes['file'];
    $dirMode ??= $modes['dir'];
    storeEnsureDir(dirname($path), $dirMode);
    $lock = storeOpenLock($path, LOCK_EX, $fileMode);
    try {
        storeWriteLocked($path, $content, $fileMode);
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

// Runs $mutate(array &$data) under an exclusive lock.
function storeModify(string $path, callable $mutate, ?int $fileMode = null, ?int $dirMode = null): mixed
{
    $modes = storeModesForPath($path);
    $fileMode ??= $modes['file'];
    $dirMode ??= $modes['dir'];
    storeEnsureDir(dirname($path), $dirMode);
    $lock = storeOpenLock($path, LOCK_EX, $fileMode);
    try {
        $data = storeReadUnlocked($path);
        $result = $mutate($data);
        $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
        if ($json === false)
            throw new Exception('Failed to encode store', 500);
        storeWriteLocked($path, $json . "\n", $fileMode);
        return $result;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}
