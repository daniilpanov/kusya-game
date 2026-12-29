// Integration test for assistant/mcp-server.mjs: spawns the MCP server over
// stdio against a fixture game in a temp dir and drives it with raw JSON-RPC.
// Covers the isolation boundary: ../ escapes, absolute paths and symlinks
// out of the game must be rejected, invalid .act content must not be written,
// and the server must refuse to start rooted outside the games root.

import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import https from 'node:https';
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

// Local HTTPS fixture for download_file: self-signed loopback cert
// (throwaway test fixture, EC P-256, SAN IP 127.0.0.1); the MCP child
// trusts it via NODE_EXTRA_CA_CERTS.
const TLS_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgf3R9LeF1tkifebxV
DiEp/dvImBsK0xs2Be1vDNASFLqhRANCAASniEqKlL3ZwhfGd7nY24gjplosX/1N
jFXj1KdmH3Cv8NgHhUv0WRxQo3ocqIa4d0Xz95Ov370ZV0PNCoW/DZyr
-----END PRIVATE KEY-----
`;
const TLS_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBPDCB46ADAgECAhRlGG6Wxu8atRKO/vSSe9dqh55vqzAKBggqhkjOPQQDAjAU
MRIwEAYDVQQDDAkxMjcuMC4wLjEwHhcNMjYxMjI3MTI1MzA2WhcNMzYxMjI1MTI1
MzA2WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwWTATBgcqhkjOPQIBBggqhkjOPQMB
BwNCAASniEqKlL3ZwhfGd7nY24gjplosX/1NjFXj1KdmH3Cv8NgHhUv0WRxQo3oc
qIa4d0Xz95Ov370ZV0PNCoW/DZyroxMwETAPBgNVHREECDAGhwR/AAABMAoGCCqG
SM49BAMCA0gAMEUCIQC+WjDS1XkyYVpG6SDo5i4xnkoWhNQUmxCo7rF5UqL15gIg
UlGb3Zk6jwAJ9b9DZkNkL/LPPQA46Kc/KwFjVhNb0oM=
-----END CERTIFICATE-----
`;
const tlsKeyPath = path.join(base, 'test-key.pem');
const tlsCertPath = path.join(base, 'test-cert.pem');
fs.writeFileSync(tlsKeyPath, TLS_KEY_PEM);
fs.writeFileSync(tlsCertPath, TLS_CERT_PEM);
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const tlsServer = https.createServer(
    { key: fs.readFileSync(tlsKeyPath), cert: fs.readFileSync(tlsCertPath) },
    (req, res) => {
        if (req.url === '/img.png') {
            res.writeHead(200, { 'content-type': 'image/png', 'content-length': pngBytes.length });
            res.end(pngBytes);
        } else if (req.url === '/redir') {
            res.writeHead(302, { location: '/img.png' });
            res.end();
        } else if (req.url === '/big.png') {
            const big = Buffer.alloc(2048, 7);
            res.writeHead(200, { 'content-type': 'image/png', 'content-length': big.length });
            res.end(big);
        } else if (req.url === '/text') {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('hello');
        } else {
            res.writeHead(404);
            res.end();
        }
    },
);
await new Promise((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
const tlsBase = `https://127.0.0.1:${tlsServer.address().port}`;

const child = spawn('node', [serverPath], {
    cwd: gameDir,
    env: {
        ...process.env,
        KUSYA_GAMES_ROOT: gamesRoot,
        KUSYA_ALLOW_DOWNLOADS: '1',
        KUSYA_DOWNLOAD_ALLOW_LOOPBACK: '1',
        KUSYA_DOWNLOAD_MAX_BYTES: '1024',
        NODE_EXTRA_CA_CERTS: tlsCertPath,
    },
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
            'copy_file', 'delete_file', 'download_file', 'get_game_context', 'list_files', 'move_file',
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

    const downloaded = await rpc.tool('download_file', { url: `${tlsBase}/img.png`, path: 'misc/dl.png' });
    check('download_file fetches media into the game', () => {
        assert.equal(downloaded.isError, false, downloaded.raw);
        assert.deepEqual([...fs.readFileSync(path.join(gameDir, 'misc/dl.png'))], [...pngBytes]);
        assert.equal(downloaded.body.contentType, 'image/png');
        assert.equal(downloaded.body.size, pngBytes.length);
    });
    const redirected = await rpc.tool('download_file', { url: `${tlsBase}/redir`, path: 'misc/dl2.png' });
    check('download_file follows redirects', () => {
        assert.equal(redirected.isError, false, redirected.raw);
        assert.ok(redirected.body.finalUrl.endsWith('/img.png'));
    });
    const httpRejected = await rpc.tool('download_file', { url: `http://127.0.0.1:${tlsServer.address().port}/img.png`, path: 'misc/dl3.png' });
    check('download_file rejects plain http', () => {
        assert.equal(httpRejected.isError, true);
        assert.match(httpRejected.raw, /https/i);
    });
    const privateRejected = await rpc.tool('download_file', { url: 'https://10.0.0.1/img.png', path: 'misc/dl4.png' });
    check('download_file blocks private addresses', () => {
        assert.equal(privateRejected.isError, true);
        assert.match(privateRejected.raw, /non-public/i);
    });
    const codeDest = await rpc.tool('download_file', { url: `${tlsBase}/img.png`, path: 'scripts/evil.js' });
    check('download_file refuses code destinations', () => {
        assert.equal(codeDest.isError, true);
        assert.match(codeDest.raw, /media/i);
    });
    const typeMismatch = await rpc.tool('download_file', { url: `${tlsBase}/text`, path: 'misc/dl5.png' });
    check('download_file refuses non-media content types', () => {
        assert.equal(typeMismatch.isError, true);
        assert.match(typeMismatch.raw, /content type/i);
    });
    const oversize = await rpc.tool('download_file', { url: `${tlsBase}/big.png`, path: 'misc/big.png' });
    check('download_file enforces the size cap', () => {
        assert.equal(oversize.isError, true);
        assert.match(oversize.raw, /too large/i);
        assert.ok(!fs.existsSync(path.join(gameDir, 'misc/big.png')));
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
    // Background display fields: invalid fit/focus must be reported.
    const badFitDescriptor = DESCRIPTOR.replace('position = "static"',
        'position = "static"\nfit = "stretch"\nfocus_x = "1.5"');
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), badFitDescriptor);
    const fitInvalid = await rpc.tool('validate_game');
    check('validate_game rejects invalid background fit/focus_x', () => {
        assert.equal(fitInvalid.body.valid, false);
        assert.ok(fitInvalid.body.errors.some((e) => /fit/.test(e.message)), JSON.stringify(fitInvalid.body.errors));
        assert.ok(fitInvalid.body.errors.some((e) => /focus_x/.test(e.message)), JSON.stringify(fitInvalid.body.errors));
    });
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), brokenDescriptor);

    // Portrait variant referencing a missing file must be reported.
    const missingPortrait = DESCRIPTOR.replace('position = "static"',
        'position = "static"\nportrait_src = "bg/missing-portrait.png"');
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), missingPortrait);
    const portraitInvalid = await rpc.tool('validate_game');
    check('validate_game reports a missing portrait_src file', () => {
        assert.equal(portraitInvalid.body.valid, false);
        assert.ok(portraitInvalid.body.errors.some((e) => /missing-portrait/.test(e.file || e.message)), JSON.stringify(portraitInvalid.body.errors));
    });
    fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), brokenDescriptor);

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

    // Deep cross-references: ids used in scenes must exist in the descriptor.
    fs.writeFileSync(path.join(gameDir, 'scenes/1.ru.act'), [
        '[0]',
        'setBackground(nope_bg)',
        'showPersonSprite(vi.nope, false, 0.2, 1)',
        'showPhrase("health &gt; 0")',
        'addStats(nope_stat, 1)',
        'runScript(nope_script)',
        '',
        '[1]',
        'end()',
        '',
    ].join('\n'));
    const deepInvalid = await rpc.tool('validate_game');
    check('validate_game catches cross-reference and entity errors', () => {
        assert.equal(deepInvalid.body.valid, false);
        const messages = deepInvalid.body.errors.map((e) => e.message).join('\n');
        assert.match(messages, /setBackground target "nope_bg"/);
        assert.match(messages, /sprite "vi\.nope" not found/);
        assert.match(messages, /addStats target "nope_stat"/);
        assert.match(messages, /runScript target "nope_script"/);
        assert.match(messages, /HTML entity "&gt;"/);
    });
    fs.writeFileSync(path.join(gameDir, 'scenes/1.ru.act'), SCENE_1);

    const cli = await execFileAsync('node', [serverPath, '--validate', gameDir], {
        env: { ...process.env, KUSYA_GAMES_ROOT: gamesRoot },
    });
    check('--validate mode exits 0 with a valid report', () => {
        assert.equal(JSON.parse(cli.stdout).valid, true);
    });

    // Deep warnings: overlapping visible persons + unconnected files.
    {
        const pngHeader = (w, h) => {
            const dim = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n, 0); return b; };
            return Buffer.concat([
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                Buffer.from([0, 0, 0, 13]),
                Buffer.from('IHDR'),
                dim(w),
                dim(h),
                Buffer.alloc(9),
            ]);
        };
        fs.writeFileSync(path.join(gameDir, 'sprites/vi/default.png'), pngHeader(400, 400));
        fs.mkdirSync(path.join(gameDir, 'sprites/bob'), { recursive: true });
        fs.writeFileSync(path.join(gameDir, 'sprites/bob/default.png'), pngHeader(400, 400));
        fs.writeFileSync(
            path.join(gameDir, 'config/descriptor.toml'),
            `${DESCRIPTOR}\n[persons.bob]\nname = "Bob"\n[persons.bob.sprites]\ndefault = "sprites/bob/default.png"\n`,
        );
        fs.writeFileSync(
            path.join(gameDir, 'scenes/1.ru.act'),
            '[0]\nshowPersonSprite(vi.default, false, 0.2, 1)\nshowPersonSprite(bob.default, false, 0.2, 1)\n\n[1]\nend()\n',
        );
        fs.writeFileSync(path.join(gameDir, 'misc/orphan.png'), pngHeader(10, 10));

        const deepWarnings = await rpc.tool('validate_game');
        check('validate_game warns about overlapping persons and unconnected files', () => {
            assert.ok(deepWarnings.body.warnings.some((w) => /overlap/.test(w.message)), JSON.stringify(deepWarnings.body.warnings));
            assert.ok(deepWarnings.body.warnings.some((w) => w.file === 'misc/orphan.png'), JSON.stringify(deepWarnings.body.warnings));
        });

        fs.writeFileSync(path.join(gameDir, 'scenes/1.ru.act'), SCENE_1);
        fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), DESCRIPTOR);
        fs.writeFileSync(path.join(gameDir, 'sprites/vi/default.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        fs.rmSync(path.join(gameDir, 'sprites/bob'), { recursive: true, force: true });
        fs.unlinkSync(path.join(gameDir, 'misc/orphan.png'));
    }

    // Script lints: elementFromPoint without ghost pointer-events, and
    // CSS classes the script uses but the game styles do not define.
    {
        fs.mkdirSync(path.join(gameDir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(gameDir, 'scripts/probe.js'), [
            'export function up(ctx) {}',
            'export function run(ctx, yieldBack) {}',
            'export function down(ctx) {}',
            "const hit = document.elementFromPoint(0, 0);",
            "const node = document.createElement('div');",
            "node.className = 'probe-ghost probe-missing';",
            "node.classList.add('probe-on');",
            '',
        ].join('\n'));
        fs.writeFileSync(
            path.join(gameDir, 'config/descriptor.toml'),
            `${DESCRIPTOR}\n[scripts]\nprobe = "scripts/probe.js"\n`,
        );
        const linted = await rpc.tool('validate_game');
        check('validate_game lints script ghosts and undefined classes', () => {
            assert.ok(linted.body.warnings.some((w) => /elementFromPoint/.test(w.message)), JSON.stringify(linted.body.warnings));
            assert.ok(linted.body.warnings.some((w) => /"probe-missing"/.test(w.message)), JSON.stringify(linted.body.warnings));
            assert.ok(linted.body.warnings.some((w) => /"probe-on"/.test(w.message)), JSON.stringify(linted.body.warnings));
        });
        fs.rmSync(path.join(gameDir, 'scripts'), { recursive: true, force: true });
        fs.writeFileSync(path.join(gameDir, 'config/descriptor.toml'), DESCRIPTOR);
    }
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

// Downloads stay off without KUSYA_ALLOW_DOWNLOADS (separate spawn, stock env).
{
    const offlineChild = spawn('node', [serverPath], {
        cwd: gameDir,
        env: { ...process.env, KUSYA_GAMES_ROOT: gamesRoot },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const offlineRpc = new RpcClient(offlineChild);
    try {
        await offlineRpc.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        offlineRpc.notify('notifications/initialized', {});
        const res = await offlineRpc.tool('download_file', { url: `${tlsBase}/img.png`, path: 'misc/offline.png' });
        check('download_file is disabled without the env flag', () => {
            assert.equal(res.isError, true);
            assert.match(res.raw, /disabled/i);
            assert.ok(!fs.existsSync(path.join(gameDir, 'misc/offline.png')));
        });
    } finally {
        offlineChild.kill('SIGKILL');
    }
}

tlsServer.close();
fs.rmSync(base, { recursive: true, force: true });
console.log('All MCP server tests passed!');
