// Integration test for assistant/mcp-server.mjs: spawns the MCP server over
// stdio against a fixture game in a temp dir and drives it with raw JSON-RPC.
// Covers the isolation boundary: ../ escapes, absolute paths and symlinks
// out of the game must be rejected, invalid .act content must not be written,
// and the server must refuse to start rooted outside the games root.

import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const serverPath = path.join(path.dirname(new URL(import.meta.url).pathname), 'mcp-server.mjs');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kusya-mcp-test-'));
const gamesRoot = path.join(base, 'games');
const gameDir = path.join(gamesRoot, 'testgame');
const outsideDir = path.join(base, 'outside');

const DESCRIPTOR = `[templates]
dialog = "dialog_template.html"
choices = "choices_template.html"
sceneTitle = "scene_title_template.html"

[scenes]
[scenes.1]
RU = "scenes/1.ru.act"

[backgrounds]
[backgrounds.hall]
src = "bg/hall.png"
position = "static"

[stats]
[stats.alive]
name = "Живость"

[persons]
[persons.vi]
name = "Vi"
[persons.vi.sprites]
default = "sprites/vi/default.png"
`;

const SCENE_1 = `[0]
setBackground(hall)
showTitle("Первая")

[1]
showPersonSprite(vi.default, false, 0.5, 0.5)
showPhrasePerson(vi.default, "Vi", "Привет!")
addStats(alive, 1)

[2]
showChoice(ans1, "Вопрос?", "да", "нет")

[3]
if(ans1 == "да"): 4
if(ans1 != "да"): 5

[4]
end()

[5]
end()
`;

function writeFixture(rel, content) {
    const abs = path.join(gameDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
}

writeFixture('config/descriptor.toml', DESCRIPTOR);
writeFixture('config/info.json', JSON.stringify({ langs: ['RU'], RU: { name: 'Тестовая игра', description: 'fixture' } }));
writeFixture('scenes/1.ru.act', SCENE_1);
writeFixture('dialog_template.html', '<template data-template="dialog"><div><span data-slot="author"></span><span data-slot="text"></span></div></template>\n');
writeFixture('choices_template.html', '<template data-template="choices"><div><span data-slot="items"><button data-item-template><span data-slot="value"></span></button></span></div></template>\n');
writeFixture('scene_title_template.html', '<template data-template="sceneTitle"><span data-slot="title"></span></template>\n');
writeFixture('bg/hall.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
writeFixture('sprites/vi/default.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.mkdirSync(path.join(gameDir, 'misc'), { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'SECRET');

class RpcClient {
    constructor(child) {
        this.child = child;
        this.pending = new Map();
        this.seq = 0;
        this.buffer = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            this.buffer += chunk;
            let idx;
            while ((idx = this.buffer.indexOf('\n')) >= 0) {
                const line = this.buffer.slice(0, idx);
                this.buffer = this.buffer.slice(idx + 1);
                if (!line.trim()) continue;
                const msg = JSON.parse(line);
                const waiter = this.pending.get(msg.id);
                if (waiter) {
                    this.pending.delete(msg.id);
                    waiter(msg);
                }
            }
        });
        child.stderr.on('data', () => {});
    }

    call(method, params) {
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 10000);
            this.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
            this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
    }

    notify(method, params) {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    }

    async tool(name, args = {}) {
        const resp = await this.call('tools/call', { name, arguments: args });
        assert.ok(resp.result, `tools/call ${name} returned no result: ${JSON.stringify(resp)}`);
        const text = resp.result.content[0].text;
        return { isError: !!resp.result.isError, body: resp.result.isError ? text : JSON.parse(text), raw: text };
    }
}

let exactly = 0;
function check(name, fn) {
    try {
        fn();
        exactly++;
        console.log(`ok ${exactly} - ${name}`);
    } catch (error) {
        console.error(`not ok - ${name}`);
        throw error;
    }
}

const child = spawn('node', [serverPath], {
    cwd: gameDir,
    env: { ...process.env, KUSYA_GAMES_ROOT: gamesRoot },
    stdio: ['pipe', 'pipe', 'pipe'],
});
const rpc = new RpcClient(child);

try {
    const init = await rpc.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    check('initialize identifies the kusya server', () => {
        assert.equal(init.result.serverInfo.name, 'kusya');
    });
    rpc.notify('notifications/initialized', {});

    const toolsList = await rpc.call('tools/list', {});
    check('tools/list exposes the scoped toolset', () => {
        const names = toolsList.result.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
            'copy_file', 'delete_file', 'get_game_context', 'list_files', 'move_file',
            'read_file', 'replace_text', 'search_text', 'validate_game', 'write_file',
        ]);
    });

    const ctx = await rpc.tool('get_game_context');
    check('get_game_context summarizes the fixture game', () => {
        assert.equal(ctx.isError, false);
        assert.equal(ctx.body.game, 'testgame');
        assert.equal(ctx.body.descriptor.scenes['1'].RU, 'scenes/1.ru.act');
        assert.deepEqual(ctx.body.descriptor.persons.vi.sprites, ['default']);
        assert.ok(ctx.body.files.some((f) => f.path === 'scenes/1.ru.act'));
    });

    const read1 = await rpc.tool('read_file', { path: 'scenes/1.ru.act' });
    check('read_file returns content and a matching sha256 hash', () => {
        assert.equal(read1.isError, false);
        const expected = crypto.createHash('sha256').update(fs.readFileSync(path.join(gameDir, 'scenes/1.ru.act'))).digest('hex');
        assert.equal(read1.body.hash, expected);
        assert.ok(read1.body.content.includes('showTitle'));
    });

    const write2 = await rpc.tool('write_file', {
        path: 'scenes/2.ru.act',
        content: '[0]\nsetVar(x, 1)\nsetVar(x, 1)\n\n[1]\nsetVar(y, 2)\n',
    });
    check('write_file creates a valid new scene', () => {
        assert.equal(write2.isError, false, write2.raw);
        assert.equal(write2.body.created, true);
        assert.ok(fs.existsSync(path.join(gameDir, 'scenes/2.ru.act')));
    });

    const dupLabel = await rpc.tool('write_file', {
        path: 'scenes/bad.act',
        content: '[0]\nshowTitle("x")\n\n[0]\nshowTitle("y")\n',
    });
    check('write_file rejects a duplicate group label with a line reference', () => {
        assert.equal(dupLabel.isError, true);
        assert.match(dupLabel.raw, /line \d+/i);
        assert.ok(!fs.existsSync(path.join(gameDir, 'scenes/bad.act')));
    });

    const outsideGroup = await rpc.tool('write_file', { path: 'scenes/bad2.act', content: 'showTitle(1)\n' });
    check('write_file rejects an action outside any group', () => {
        assert.equal(outsideGroup.isError, true);
        assert.ok(!fs.existsSync(path.join(gameDir, 'scenes/bad2.act')));
    });

    for (const evil of ['../evil.act', 'scenes/../../evil.act', '/tmp/evil.act']) {
        const res = await rpc.tool('write_file', { path: evil, content: '[0]\nend()\n' });
        check(`write_file rejects escape path ${evil}`, () => {
            assert.equal(res.isError, true, res.raw);
        });
    }
    const readEscape = await rpc.tool('read_file', { path: '../testgame/scenes/1.ru.act' });
    check('read_file rejects parent-directory escapes', () => {
        assert.equal(readEscape.isError, true);
    });

    fs.symlinkSync(outsideDir, path.join(gameDir, 'linkdir'));
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(gameDir, 'misc/secretlink.txt'));
    const linkRead = await rpc.tool('read_file', { path: 'linkdir/secret.txt' });
    check('read_file rejects reading through a symlinked directory', () => {
        assert.equal(linkRead.isError, true);
        assert.ok(!linkRead.raw.includes('SECRET'));
    });
    const linkFileRead = await rpc.tool('read_file', { path: 'misc/secretlink.txt' });
    check('read_file rejects a symlinked file pointing outside', () => {
        assert.equal(linkFileRead.isError, true);
        assert.ok(!linkFileRead.raw.includes('SECRET'));
    });
    const linkWrite = await rpc.tool('write_file', { path: 'linkdir/evil.act', content: '[0]\nend()\n' });
    check('write_file rejects writing through a symlinked directory', () => {
        assert.equal(linkWrite.isError, true);
        assert.ok(!fs.existsSync(path.join(outsideDir, 'evil.act')));
    });

    const wrongHash = await rpc.tool('write_file', {
        path: 'scenes/1.ru.act', content: SCENE_1, expectedHash: 'deadbeef',
    });
    check('write_file with a stale expectedHash is rejected and leaves the file untouched', () => {
        assert.equal(wrongHash.isError, true);
        assert.equal(fs.readFileSync(path.join(gameDir, 'scenes/1.ru.act'), 'utf8'), SCENE_1);
    });
    const rightHash = await rpc.tool('write_file', {
        path: 'scenes/1.ru.act',
        content: `${SCENE_1}\n// trailing comment\n`,
        expectedHash: read1.body.hash,
    });
    check('write_file with the current expectedHash succeeds', () => {
        assert.equal(rightHash.isError, false, rightHash.raw);
        assert.notEqual(rightHash.body.hash, read1.body.hash);
    });

    const binaryWrite = await rpc.tool('write_file', { path: 'misc/blob.bin', content: 'x' });
    check('write_file refuses binary extensions', () => {
        assert.equal(binaryWrite.isError, true);
        assert.match(binaryWrite.raw, /text files/i);
    });

    const replaceAmbiguous = await rpc.tool('replace_text', { path: 'scenes/2.ru.act', find: 'setVar(x, 1)', replace: 'setVar(x, 9)' });
    check('replace_text rejects non-unique fragments', () => {
        assert.equal(replaceAmbiguous.isError, true);
        assert.match(replaceAmbiguous.raw, /2 occurrences/);
    });
    const replaceOk = await rpc.tool('replace_text', { path: 'scenes/2.ru.act', find: 'setVar(y, 2)', replace: 'setVar(y, 3)' });
    check('replace_text edits a unique fragment', () => {
        assert.equal(replaceOk.isError, false, replaceOk.raw);
        assert.ok(fs.readFileSync(path.join(gameDir, 'scenes/2.ru.act'), 'utf8').includes('setVar(y, 3)'));
    });

    fs.writeFileSync(path.join(gameDir, 'misc/blob.bin'), Buffer.from([0, 1, 2, 255]));
    const copied = await rpc.tool('copy_file', { from: 'misc/blob.bin', to: 'misc/blob2.bin' });
    check('copy_file copies binary assets byte-for-byte', () => {
        assert.equal(copied.isError, false, copied.raw);
        assert.deepEqual([...fs.readFileSync(path.join(gameDir, 'misc/blob2.bin'))], [0, 1, 2, 255]);
    });
    const copyClobber = await rpc.tool('copy_file', { from: 'misc/blob.bin', to: 'misc/blob2.bin' });
    check('copy_file refuses to overwrite without overwrite=true', () => {
        assert.equal(copyClobber.isError, true);
    });
    const moved = await rpc.tool('move_file', { from: 'misc/blob2.bin', to: 'misc/blob3.bin' });
    check('move_file renames binary assets', () => {
        assert.equal(moved.isError, false, moved.raw);
        assert.ok(!fs.existsSync(path.join(gameDir, 'misc/blob2.bin')));
        assert.ok(fs.existsSync(path.join(gameDir, 'misc/blob3.bin')));
    });
    const deleted = await rpc.tool('delete_file', { path: 'misc/blob3.bin' });
    check('delete_file removes binary assets', () => {
        assert.equal(deleted.isError, false, deleted.raw);
        assert.ok(!fs.existsSync(path.join(gameDir, 'misc/blob3.bin')));
    });
    const deleteDir = await rpc.tool('delete_file', { path: 'scenes' });
    check('delete_file refuses directories', () => {
        assert.equal(deleteDir.isError, true);
    });

    const search = await rpc.tool('search_text', { query: 'showTitle', path: 'scenes/1.ru.act' });
    check('search_text finds literal matches with line numbers', () => {
        assert.equal(search.isError, false, search.raw);
        assert.equal(search.body.matches.length, 1);
        assert.equal(search.body.matches[0].line, 3);
    });

    const valid = await rpc.tool('validate_game');
    check('validate_game passes on the fixture game', () => {
        assert.equal(valid.isError, false, valid.raw);
        assert.equal(valid.body.valid, true, JSON.stringify(valid.body.errors));
        assert.equal(valid.body.checked.scenes, 1);
    });

    fs.appendFileSync(path.join(gameDir, 'config/descriptor.toml'), '\n[backgrounds.missing]\nsrc = "bg/missing.png"\nposition = "static"\n');
    const invalid = await rpc.tool('validate_game');
    check('validate_game reports descriptor references to missing files', () => {
        assert.equal(invalid.body.valid, false);
        assert.ok(invalid.body.errors.some((e) => e.file === 'bg/missing.png' && /does not exist/.test(e.message)));
    });
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), DESCRIPTOR);

    // Descriptor schema: backgrounds written with `path` instead of `src`
    // (and an invalid position) must be reported, not silently skipped.
    const brokenDescriptor = DESCRIPTOR
        .replace('src = "bg/hall.png"', 'path = "bg/hall.png"')
        .replace('position = "static"', 'position = "fixed"');
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), brokenDescriptor);
    const schemaInvalid = await rpc.tool('validate_game');
    check('validate_game rejects backgrounds written with path instead of src', () => {
        assert.equal(schemaInvalid.body.valid, false);
        assert.ok(schemaInvalid.body.errors.some((e) => /"path"/.test(e.message) && /"src"/.test(e.message)), JSON.stringify(schemaInvalid.body.errors));
        assert.ok(schemaInvalid.body.errors.some((e) => /position/.test(e.message)), JSON.stringify(schemaInvalid.body.errors));
    });
    const badWrite = await rpc.tool('write_file', { path: 'config/descriptor.toml', content: brokenDescriptor });
    check('write_file rejects a schema-invalid descriptor', () => {
        assert.equal(badWrite.isError, true);
        assert.match(badWrite.raw, /src/);
        assert.equal(fs.readFileSync(path.join(gameDir, 'config/descriptor.toml'), 'utf8'), brokenDescriptor);
    });
    const goodWrite = await rpc.tool('write_file', { path: 'config/descriptor.toml', content: DESCRIPTOR });
    check('write_file accepts a schema-valid descriptor', () => {
        assert.equal(goodWrite.isError, false, goodWrite.raw);
    });

    const cli = await execFileAsync('node', [serverPath, '--validate', gameDir], {
        env: { ...process.env, KUSYA_GAMES_ROOT: gamesRoot },
    });
    check('--validate mode exits 0 with a valid report', () => {
        assert.equal(JSON.parse(cli.stdout).valid, true);
    });
} finally {
    child.kill('SIGKILL');
}

// Refusal to start outside the games root (fresh process, model-free check).
{
    const rogue = spawn('node', [serverPath], {
        cwd: os.tmpdir(),
        env: { ...process.env, KUSYA_GAMES_ROOT: gamesRoot, KUSYA_GAME_DIR: '' },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    rogue.stderr.on('data', () => {});
    const exitCode = await Promise.race([
        new Promise((resolve) => rogue.on('exit', resolve)),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 4000)),
    ]);
    if (exitCode === 'timeout')
        rogue.kill('SIGKILL');
    check('server refuses to start rooted outside the games root', () => {
        assert.notEqual(exitCode, 'timeout');
        assert.notEqual(exitCode, 0);
    });
}

fs.rmSync(base, { recursive: true, force: true });
console.log('All MCP server tests passed!');
