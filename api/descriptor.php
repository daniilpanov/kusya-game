<?php
// Minimal descriptor.toml support for the canonical schema this platform
// generates and edits: sections [templates], [scenes.<id>],
// [backgrounds.<id>], [stats.<id>], [persons.<id>], [persons.<id>.sprites]
// with string values. Parsed into an ordered section list so unknown
// sections/keys survive a load->save round-trip.

function descriptorParse(string $text): array
{
    $sections = [];
    $current = null;

    foreach (preg_split('/\r\n|\r|\n/', $text) as $line) {
        $line = trim($line);
        if ($line === '' || str_starts_with($line, '#'))
            continue;

        if (preg_match('/^\[([^\]]+)\]$/', $line, $m)) {
            if ($current !== null)
                $sections[] = $current;
            $current = ['path' => explode('.', $m[1]), 'kv' => []];
            continue;
        }

        if ($current !== null && preg_match('/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/', $line, $m)) {
            $raw = trim($m[2]);
            if (preg_match('/^"(.*)"$/s', $raw, $vm))
                $raw = str_replace(['\\"', '\\\\'], ['"', '\\'], $vm[1]);
            $current['kv'][$m[1]] = $raw;
        }
    }

    if ($current !== null)
        $sections[] = $current;
    return $sections;
}

function descriptorSerialize(array $sections): string
{
    $out = '';
    $prevPath = null;

    foreach ($sections as $section) {
        $path = $section['path'];
        $isChildOfPrev = $prevPath !== null
            && count($path) > count($prevPath)
            && array_slice($path, 0, count($prevPath)) === $prevPath;
        if ($out !== '' && !$isChildOfPrev)
            $out .= "\n";
        $out .= '[' . implode('.', $path) . "]\n";
        foreach ($section['kv'] as $key => $value) {
            $escaped = str_replace(['\\', '"'], ['\\\\', '\\"'], (string) $value);
            $out .= $key . ' = "' . $escaped . "\"\n";
        }
        $prevPath = $path;
    }

    return $out;
}

function descriptorSectionIndex(array $sections, array $path): ?int
{
    foreach ($sections as $i => $section) {
        if ($section['path'] === $path)
            return $i;
    }
    return null;
}

function descriptorSetValue(array &$sections, array $path, string $key, string $value): void
{
    $index = descriptorSectionIndex($sections, $path);
    if ($index === null) {
        $sections[] = ['path' => $path, 'kv' => []];
        $index = count($sections) - 1;
    }
    $sections[$index]['kv'][$key] = $value;
}

function descriptorLoad(string $path): array
{
    $text = @file_get_contents($path);
    if ($text === false)
        throw new Exception('descriptor.toml not found', 404);
    return descriptorParse($text);
}

function descriptorRemoveSection(array &$sections, array $path): bool
{
    foreach ($sections as $i => $section) {
        if ($section['path'] === $path) {
            array_splice($sections, $i, 1);
            return true;
        }
    }
    return false;
}

function descriptorRemoveKey(array &$sections, array $path, string $key): bool
{
    $index = descriptorSectionIndex($sections, $path);
    if ($index === null || !array_key_exists($key, $sections[$index]['kv']))
        return false;
    unset($sections[$index]['kv'][$key]);
    return true;
}

// Renames every section whose path starts with $oldPrefix (the section
// itself plus children such as [persons.<id>.sprites]).
function descriptorRenameSectionPrefix(array &$sections, array $oldPrefix, array $newPrefix): bool
{
    $changed = false;
    foreach ($sections as &$section) {
        $path = $section['path'];
        if (count($path) >= count($oldPrefix)
            && array_slice($path, 0, count($oldPrefix)) === $oldPrefix) {
            $section['path'] = array_merge($newPrefix, array_slice($path, count($oldPrefix)));
            $changed = true;
        }
    }
    unset($section);
    return $changed;
}

function descriptorBackup(string $path): void
{
    if (is_file($path))
        @copy($path, $path . '.bak');
}

function descriptorSave(string $path, array $sections): void
{
    $tmpPath = $path . '.tmp';
    if (file_put_contents($tmpPath, descriptorSerialize($sections)) === false)
        throw new Exception('Failed to write descriptor temp file', 500);
    if (!rename($tmpPath, $path)) {
        @unlink($tmpPath);
        throw new Exception('Failed to replace descriptor.toml', 500);
    }
}
