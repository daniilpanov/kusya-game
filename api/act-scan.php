<?php
// Shared usage scanning / rewriting for editor entity and file operations.
//
// Scenes are scanned line by line: entity references live in the FIRST
// argument of the relevant actions (setBackground, gotoScene, runScript,
// addStats, the person actions). This mirrors the line scanner in
// games.php (validateImportedAct) but covers every current action,
// including runScript. Keep the action lists in sync with
// js/action-specs.js (ACTION_SPECS keys).
//
// Scripts are scanned with a bounded set of patterns: ResourceManager
// by-id calls, action_setBackground([...]) and stats.<id> accesses.
// Arbitrary string literals in scripts are intentionally not chased.

function kusyaAtomicWrite(string $path, string $content): void
{
    $tmpPath = $path . '.tmp';
    if (file_put_contents($tmpPath, $content) === false)
        throw new Exception('Failed to write temp file', 500);
    if (!rename($tmpPath, $path)) {
        @unlink($tmpPath);
        throw new Exception('Failed to replace file', 500);
    }
}

function kusyaBackupFile(string $path): void
{
    if (is_file($path))
        @copy($path, $path . '.bak');
}

function kusyaSceneFiles(array $sections): array
{
    $scenes = [];
    foreach ($sections as $section) {
        $path = $section['path'];
        if (count($path) === 2 && $path[0] === 'scenes' && isset($section['kv']['RU']))
            $scenes[$path[1]] = $section['kv']['RU'];
    }
    return $scenes;
}

function kusyaGamePath(string $gameDir, string $rel): string
{
    return $gameDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $rel);
}

// Validates a game-relative path taken from a request. Returns it
// normalized (forward slashes); throws on absolute/traversal shapes.
function kusyaRelPath(string $rel): string
{
    $rel = str_replace('\\', '/', trim($rel));
    if ($rel === '' || $rel[0] === '/' || preg_match('/^[A-Za-z]:/', $rel))
        throw new Exception('Invalid path', 400);
    foreach (explode('/', $rel) as $segment) {
        if ($segment === '' || $segment === '.' || $segment === '..')
            throw new Exception('Invalid path', 400);
    }
    return $rel;
}

// Resolves an EXISTING game-relative path and proves it stays inside the
// game dir (symlinks pointing outside are rejected).
function kusyaResolveExisting(string $gameDir, string $rel): string
{
    $root = realpath($gameDir);
    $abs = realpath(kusyaGamePath($gameDir, $rel));
    if (!$root || !$abs || strpos($abs, $root . DIRECTORY_SEPARATOR) !== 0)
        throw new Exception('Path not found in game', 404);
    return $abs;
}

// Resolves the parent directory of a (possibly not yet existing) target.
function kusyaResolveParent(string $gameDir, string $rel): string
{
    $root = realpath($gameDir);
    $parent = realpath(dirname(kusyaGamePath($gameDir, $rel)));
    if (!$root || !$parent || ($parent !== $root && strpos($parent, $root . DIRECTORY_SEPARATOR) !== 0))
        throw new Exception('Invalid path', 400);
    return $parent;
}

function kusyaSceneLines(string $absPath): array
{
    $text = str_replace(["\r\n", "\r"], "\n", (string) file_get_contents($absPath));
    return explode("\n", $text);
}

// [actionName, firstArg] for a .act line, or null. Quoted, bare and
// parenthesized first arguments are unwrapped.
function kusyaLineAction(string $line): ?array
{
    if (!preg_match('/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(?:"([^"]*)"|\'([^\']*)\'|([^,\)\s]+))/', $line, $m))
        return null;
    $arg = ($m[2] ?? '') !== '' ? $m[2] : (($m[3] ?? '') !== '' ? $m[3] : ($m[4] ?? ''));
    if (($m[2] ?? '') === '' && ($m[3] ?? '') === '' && ($m[4] ?? '') === '')
        return null;
    return [$m[1], $arg];
}

function kusyaSpriteKeys(string $ref): array
{
    $dot = strpos($ref, '.');
    if ($dot === false)
        return ['person:' . $ref, 'sprite:' . $ref . '.default'];
    return ['person:' . substr($ref, 0, $dot), 'sprite:' . $ref];
}

function kusyaAddUsage(array &$usages, string $key, string $where): void
{
    $usages[$key][] = $where;
}

// Full usage map for a game: "background:<id>", "person:<id>",
// "sprite:<person>.<emotion>", "scene:<key>", "script:<id>",
// "stat:<id>" -> list of "<relpath>:<line>".
function kusyaScanUsages(string $gameDir, array $sections): array
{
    $usages = [];
    $personActions = ['showPhrasePerson' => 1, 'showChoicePerson' => 1, 'showPersonSprite' => 1,
                      'movePersonSprite' => 1, 'hidePerson' => 1];

    foreach (kusyaSceneFiles($sections) as $sceneKey => $rel) {
        $abs = realpath(kusyaGamePath($gameDir, $rel));
        if (!$abs || !is_file($abs))
            continue;
        foreach (kusyaSceneLines($abs) as $i => $line) {
            $where = $rel . ':' . ($i + 1);
            $parsed = kusyaLineAction($line);
            if ($parsed) {
                [$name, $arg] = $parsed;
                if ($name === 'setBackground')
                    kusyaAddUsage($usages, 'background:' . $arg, $where);
                elseif ($name === 'gotoScene')
                    kusyaAddUsage($usages, 'scene:' . $arg, $where);
                elseif ($name === 'runScript')
                    kusyaAddUsage($usages, 'script:' . $arg, $where);
                elseif ($name === 'addStats')
                    kusyaAddUsage($usages, 'stat:' . $arg, $where);
                elseif (isset($personActions[$name]))
                    foreach (kusyaSpriteKeys($arg) as $key)
                        kusyaAddUsage($usages, $key, $where);
            }
            if (preg_match_all('/\bstats\.([A-Za-z0-9_-]+)/', $line, $mm))
                foreach ($mm[1] as $stat)
                    kusyaAddUsage($usages, 'stat:' . $stat, $where);
        }
    }

    foreach (kusyaScriptFiles($gameDir) as $rel) {
        kusyaScanScriptText((string) file_get_contents(kusyaGamePath($gameDir, $rel)), $rel, $usages);
    }

    return $usages;
}

function kusyaScanScriptText(string $text, string $rel, array &$usages): void
{
    $lines = explode("\n", str_replace(["\r\n", "\r"], "\n", $text));
    $patterns = [
        // [regex, mapper(match) -> usage keys]
        ['/(?:loadImageById|backgroundUrlById)\s*\(\s*([\'"])([^\'"]+)\1/',
            fn($m) => strpos($m[2], '.') === false ? ['background:' . $m[2]] : kusyaSpriteKeys($m[2])],
        ['/spriteUrlById\s*\(\s*([\'"])([^\'"]+)\1/',
            fn($m) => kusyaSpriteKeys($m[2])],
        ['/loadScriptModuleById\s*\(\s*([\'"])([^\'"]+)\1/',
            fn($m) => ['script:' . $m[2]]],
        ['/urlById\s*\(\s*([\'"])(background|sprite|script)\1\s*,\s*([\'"])([^\'"]+)\3/',
            fn($m) => $m[2] === 'sprite' ? kusyaSpriteKeys($m[4]) : [$m[2] . ':' . $m[4]]],
        ['/action_setBackground\s*\(\s*\[\s*([\'"])([^\'"]+)\1/',
            fn($m) => ['background:' . $m[2]]],
        ['/\bstats\.([A-Za-z0-9_-]+)/',
            fn($m) => ['stat:' . $m[1]]],
        ['/\bstats\s*\[\s*([\'"])([^\'"]+)\1\s*\]/',
            fn($m) => ['stat:' . $m[2]]],
    ];
    foreach ($lines as $i => $line) {
        $where = $rel . ':' . ($i + 1);
        foreach ($patterns as [$regex, $mapper]) {
            if (preg_match_all($regex, $line, $mm, PREG_SET_ORDER))
                foreach ($mm as $match)
                    foreach ($mapper($match) as $key)
                        kusyaAddUsage($usages, $key, $where);
        }
    }
}

// Usage "where" strings for any of $keys, optionally excluding one relpath
// (a scene's own gotoScene self-references do not block removing it).
function kusyaUsagesFor(array $usages, array $keys, ?string $excludeRel = null): array
{
    $found = [];
    foreach ($keys as $key) {
        foreach ($usages[$key] ?? [] as $where) {
            if ($excludeRel !== null && str_starts_with($where, $excludeRel . ':'))
                continue;
            $found[] = $where;
        }
    }
    return array_values(array_unique($found));
}

function kusyaAssertUnused(array $usages, array $keys, string $label, ?string $excludeRel = null): void
{
    $found = kusyaUsagesFor($usages, $keys, $excludeRel);
    if ($found)
        throw new Exception("$label ещё используется: " . implode(', ', $found), 409);
}

// Maps every line of every registered scene through $mapper(line, rel);
// changed files are backed up (.bak) and rewritten atomically. Returns
// the list of changed relpaths. $mapper returns the new line.
function kusyaMapSceneLines(string $gameDir, array $sections, callable $mapper): array
{
    $changed = [];
    foreach (kusyaSceneFiles($sections) as $rel) {
        $abs = kusyaGamePath($gameDir, $rel);
        if (!is_file($abs))
            continue;
        $lines = kusyaSceneLines($abs);
        $newLines = [];
        $dirty = false;
        foreach ($lines as $line) {
            $new = $mapper($line, $rel);
            $dirty = $dirty || $new !== $line;
            $newLines[] = $new;
        }
        if ($dirty) {
            kusyaBackupFile($abs);
            kusyaAtomicWrite($abs, implode("\n", $newLines));
            $changed[] = $rel;
        }
    }
    return $changed;
}

// Rewrites the first argument of matching actions in all scenes.
// $mapper(actionName, arg) -> new arg or null to keep the line untouched.
// Quote style and the rest of the line are preserved verbatim.
function kusyaRewriteSceneActions(string $gameDir, array $sections, callable $mapper): array
{
    return kusyaMapSceneLines($gameDir, $sections, function (string $line) use ($mapper) {
        return preg_replace_callback(
            '/^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*\(\s*)("([^"]*)"|\'([^\']*)\'|([^,\)\s]+))(.*)$/',
            function ($m) use ($mapper) {
                $arg = ($m[5] ?? '') !== '' ? $m[5] : (($m[6] ?? '') !== '' ? $m[6] : ($m[7] ?? ''));
                $quote = str_starts_with($m[4], '"') ? '"' : (str_starts_with($m[4], "'") ? "'" : '');
                $new = $mapper($m[2], $arg);
                if ($new === null || $new === $arg)
                    return $m[0];
                return $m[1] . $m[2] . $m[3] . $quote . $new . $quote . $m[8];
            },
            $line
        );
    });
}

function kusyaScriptFiles(string $gameDir): array
{
    $rels = [];
    $dir = kusyaGamePath($gameDir, 'scripts');
    if (!is_dir($dir))
        return $rels;
    foreach (scandir($dir) ?: [] as $name) {
        if (str_ends_with($name, '.js') && is_file($dir . DIRECTORY_SEPARATOR . $name))
            $rels[] = 'scripts/' . $name;
    }
    sort($rels);
    return $rels;
}

// Text files scanned for literal resource paths (scripts ByPath) and
// rewritten on file/folder renames.
function kusyaPathTextFiles(string $gameDir): array
{
    $rels = kusyaScriptFiles($gameDir);
    $misc = kusyaGamePath($gameDir, 'misc');
    if (is_dir($misc)) {
        foreach (scandir($misc) ?: [] as $name) {
            if (preg_match('/\.(json|txt|md)$/', $name) && is_file($misc . DIRECTORY_SEPARATOR . $name))
                $rels[] = 'misc/' . $name;
        }
    }
    sort($rels);
    return $rels;
}

function kusyaPathUsages(string $gameDir, string $rel): array
{
    $found = [];
    foreach (kusyaPathTextFiles($gameDir) as $candidate) {
        $text = (string) file_get_contents(kusyaGamePath($gameDir, $candidate));
        foreach (explode("\n", str_replace(["\r\n", "\r"], "\n", $text)) as $i => $line) {
            if (str_contains($line, $rel) || str_contains($line, './' . $rel))
                $found[] = $candidate . ':' . ($i + 1);
        }
    }
    return $found;
}

function kusyaReplacePathInTexts(string $gameDir, string $old, string $new): array
{
    $changed = [];
    foreach (kusyaPathTextFiles($gameDir) as $candidate) {
        $abs = kusyaGamePath($gameDir, $candidate);
        $text = (string) file_get_contents($abs);
        $updated = str_replace(['./' . $old, $old], ['./' . $new, $new], $text);
        if ($updated !== $text) {
            kusyaBackupFile($abs);
            kusyaAtomicWrite($abs, $updated);
            $changed[] = $candidate;
        }
    }
    return $changed;
}

// Applies $replacer(content) -> content to every scripts/*.js file.
function kusyaReplaceInScripts(string $gameDir, callable $replacer): array
{
    $changed = [];
    foreach (kusyaScriptFiles($gameDir) as $rel) {
        $abs = kusyaGamePath($gameDir, $rel);
        $text = (string) file_get_contents($abs);
        $updated = $replacer($text, $rel);
        if ($updated !== $text) {
            kusyaBackupFile($abs);
            kusyaAtomicWrite($abs, $updated);
            $changed[] = $rel;
        }
    }
    return $changed;
}
