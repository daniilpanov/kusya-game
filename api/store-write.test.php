<?php
// Concurrency, atomicity and permission-policy test for api/store-write.php.

require_once __DIR__ . '/store-write.php';

function testAssert(bool $ok, string $message): void
{
    if (!$ok) {
        fwrite(STDERR, "FAIL: $message\n");
        exit(1);
    }
}

function testMode(string $path, int $expected, string $label): void
{
    clearstatcache(true, $path);
    $actual = fileperms($path) & 0777;
    testAssert($actual === $expected, "$label mode must be " . sprintf('%04o', $expected)
        . ', got ' . sprintf('%04o', $actual));
}

$tmpDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-store-test-' . getmypid();
if (!mkdir($tmpDir, 0700, true))
    throw new RuntimeException('Cannot create test directory');

$path = $tmpDir . DIRECTORY_SEPARATOR . 'state.json';
$storeHelper = __DIR__ . DIRECTORY_SEPARATOR . 'store-write.php';

try {
    storeWriteAtomic($path, json_encode(['count' => 0]) . "\n");

    $workers = 8;
    $iterations = 25;
    $childCode = 'require $argv[1];'
        . '$path = $argv[2]; $iters = (int) $argv[3];'
        . 'for ($i = 0; $i < $iters; $i++) {'
        . '    storeModify($path, function (array &$data) {'
        . '        $data["count"] = ($data["count"] ?? 0) + 1;'
        . '    });'
        . '}';

    $procs = [];
    for ($w = 0; $w < $workers; $w++) {
        $proc = proc_open(
            [PHP_BINARY, '-r', $childCode, $storeHelper, $path, (string) $iterations],
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes
        );
        testAssert(is_resource($proc), 'failed to spawn worker');
        fclose($pipes[0]);
        $procs[] = [$proc, $pipes];
    }

    foreach ($procs as [$proc, $pipes]) {
        $out = stream_get_contents($pipes[1]);
        $err = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $code = proc_close($proc);
        testAssert($code === 0 && $err === '', "worker failed ($code): $err$out");
    }

    $final = json_decode((string) file_get_contents($path), true);
    testAssert(is_array($final) && ($final['count'] ?? null) === $workers * $iterations,
        'lost updates: expected ' . ($workers * $iterations) . ', got ' . var_export($final, true));

    // Private runtime state: 0600 files (including .lock), 0700 dirs.
    testMode($path, 0600, 'private store');
    testMode($path . '.lock', 0600, 'private lock');
    testMode($tmpDir, 0700, 'private dir');

    // Shared game content: 0666 files (including .lock), 0777 dirs.
    $gamesPath = $tmpDir . DIRECTORY_SEPARATOR . 'resources' . DIRECTORY_SEPARATOR . 'games'
        . DIRECTORY_SEPARATOR . 'state.json';
    storeWriteAtomic($gamesPath, json_encode(['ok' => true]) . "\n");
    testMode($gamesPath, 0666, 'games store');
    testMode($gamesPath . '.lock', 0666, 'games lock');
    testMode(dirname($gamesPath), 0777, 'games dir (created)');
    storeModify($gamesPath, function (array &$data) {
        $data['ok'] = false;
    });
    testMode($gamesPath, 0666, 'games store after storeModify');

    // A read-only .lock must still allow shared reads (authLoadUsers/gameStateLoad).
    chmod($gamesPath . '.lock', 0444);
    $sh = storeOpenLock($gamesPath, LOCK_SH);
    testAssert(flock($sh, LOCK_UN) && fclose($sh), 'shared lock on read-only .lock');

    $leftovers = glob($path . '.tmp.*');
    testAssert($leftovers === false || $leftovers === [], 'leftover temp files');
    testAssert(is_file($path . '.lock'), 'lock file missing');

    $before = (string) file_get_contents($path);
    try {
        storeModify($path, function (array &$data) {
            $data['count'] = -1;
            throw new RuntimeException('rollback');
        });
        testAssert(false, 'exception inside storeModify was swallowed');
    } catch (RuntimeException $e) {
        testAssert($e->getMessage() === 'rollback', 'unexpected exception');
    }
    testAssert((string) file_get_contents($path) === $before, 'store changed on failed mutate');
    testAssert(glob($path . '.tmp.*') === [], 'temp file left after failed mutate');

    echo "OK: storeModify concurrency ({$workers}x{$iterations}), atomicity, rollback and modes\n";
} finally {
    $cleanup = function (string $dir) use (&$cleanup) {
        if (!is_dir($dir))
            return;
        foreach (scandir($dir) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..')
                continue;
            $full = $dir . DIRECTORY_SEPARATOR . $entry;
            if (is_dir($full) && !is_link($full))
                $cleanup($full);
            else
                @unlink($full);
        }
        @rmdir($dir);
    };
    $cleanup($tmpDir);
}
