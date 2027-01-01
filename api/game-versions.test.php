<?php
// Tier info extraction for the games list.

require_once __DIR__ . '/game-versions.php';

function assertTierInfo(bool $ok, string $message): void
{
    if (!$ok) {
        fwrite(STDERR, "FAIL: $message\n");
        exit(1);
    }
}

$tmp = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'kusya-tier-info-' . getmypid();
if (!mkdir($tmp . DIRECTORY_SEPARATOR . 'config', 0700, true))
    throw new RuntimeException('Cannot create test directory');

try {
    $infoPath = $tmp . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json';
    $source = [
        'langs' => ['RU', 'EN'],
        'RU' => ['name' => 'Прод', 'description' => 'Описание прода', 'extra' => 'ignored'],
        'EN' => ['name' => 'Prod', 'description' => 'Published'],
    ];
    file_put_contents($infoPath, json_encode($source, JSON_UNESCAPED_UNICODE));

    $info = tierInfoFields($tmp);
    assertTierInfo(isset($info['RU']['name'], $info['RU']['description']), 'RU name and description read');
    assertTierInfo($info['RU']['name'] === 'Прод', 'RU name matches');
    assertTierInfo($info['RU']['description'] === 'Описание прода', 'RU description matches');
    assertTierInfo(!array_key_exists('extra', $info['RU']), 'only name and description returned');
    assertTierInfo($info['EN']['name'] === 'Prod' && $info['EN']['description'] === 'Published', 'EN read');

    unlink($infoPath);
    assertTierInfo(tierInfoFields($tmp) === [], 'missing info.json yields empty fields');

    file_put_contents($infoPath, '{not json');
    assertTierInfo(tierInfoFields($tmp) === [], 'invalid info.json yields empty fields');
} finally {
    @unlink($tmp . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'info.json');
    @rmdir($tmp . DIRECTORY_SEPARATOR . 'config');
    @rmdir($tmp);
}

echo "OK: tierInfoFields languages and fallbacks\n";
