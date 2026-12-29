// Scoped file tools for the Kusya game AI assistant (MCP server, stdio).
//
// Security model: the server's game root is fixed at startup (env
// KUSYA_GAME_DIR, falling back to cwd) and must sit strictly inside
// KUSYA_GAMES_ROOT. Every tool call re-checks that its target stays inside
// the root (including through symlinks) before touching the filesystem.
// The assistant agent is forbidden from using any other file tools, so
// these handlers are the only way the model can reach game files at all.
//
// Also usable standalone: `node mcp-server.mjs --validate <gameDir>`
// prints the validate_game result as JSON (exit 0 = valid, 2 = invalid).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import readline from 'node:readline';
import vm from 'node:vm';
import { ActParser } from '../js/lib/act/act-parser.js';
import { ActSerializer } from '../js/lib/act/act-serializer.js';
import { getKnownActionNames } from '../js/actions.js';
import { createStageState, applyActionToStage, parsePersonSprite } from '../js/lib/scene/stage-state.js';

const TEXT_EXTS = new Set(['.act', '.toml', '.json', '.html', '.htm', '.css', '.js', '.mjs', '.md', '.txt']);
const READ_CAP = 256 * 1024;
const WRITE_CAP = 1024 * 1024;
const LIST_CAP = 1000;
const SEARCH_FILE_CAP = 500;
const SEARCH_MATCH_CAP = 100;

function fail(message) {
    throw new Error(message);
}

// --- Root resolution -------------------------------------------------------

function resolveRoot(overrideDir) {
    const gamesRootRaw = process.env.KUSYA_GAMES_ROOT;
    if (!gamesRootRaw)
        throw new Error('KUSYA_GAMES_ROOT is not set; refusing to start');
    let gamesRoot;
    try {
        gamesRoot = fs.realpathSync(gamesRootRaw);
    } catch {
        throw new Error(`KUSYA_GAMES_ROOT does not exist: ${gamesRootRaw}`);
    }
    const candidate = overrideDir || process.env.KUSYA_GAME_DIR || process.cwd();
    let root;
    try {
        root = fs.realpathSync(candidate);
    } catch {
        throw new Error(`Game directory does not exist: ${candidate}`);
    }
    if (root === gamesRoot || !root.startsWith(gamesRoot + path.sep))
        throw new Error(`Game directory ${root} is not inside the games root ${gamesRoot}`);
    if (!fs.existsSync(path.join(root, 'config', 'descriptor.toml')))
        throw new Error(`${root} does not look like a Kusya game (config/descriptor.toml missing)`);
    return { root, gamesRoot };
}

// --- Path guard ------------------------------------------------------------

function resolveInside(root, rel) {
    if (typeof rel !== 'string' || !rel.trim())
        fail('Path must be a non-empty relative string');
    if (rel.includes('\0'))
        fail(`Invalid path: ${rel}`);
    const normalized = rel.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized))
        fail(`Absolute paths are not allowed: ${rel}`);
    const segments = normalized.split('/').filter((s) => s !== '' && s !== '.');
    if (segments.includes('..'))
        fail(`Parent-directory segments are not allowed: ${rel}`);
    const abs = segments.length ? path.resolve(root, ...segments) : root;
    if (abs !== root && !abs.startsWith(root + path.sep))
        fail(`Path escapes the game directory: ${rel}`);
    // Symlink check: the deepest existing ancestor must resolve inside the root.
    let ancestor = abs;
    while (!fs.existsSync(ancestor)) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor)
            break;
        ancestor = parent;
    }
    const realAncestor = fs.realpathSync(ancestor);
    if (realAncestor !== root && !realAncestor.startsWith(root + path.sep))
        fail(`Path escapes the game directory through a symlink: ${rel}`);
    return { abs, relPath: segments.join('/') || '.', segments };
}

function toRelPosix(root, abs) {
    return path.relative(root, abs).split(path.sep).join('/');
}

function walkEntries(root, baseAbs) {
    const out = [];
    const stack = [baseAbs];
    while (stack.length && out.length <= LIST_CAP) {
        const dir = stack.pop();
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const abs = path.join(dir, entry.name);
            let stat;
            try {
                stat = fs.statSync(abs);
            } catch {
                continue;
            }
            const real = fs.realpathSync(abs);
            if (real !== root && !real.startsWith(root + path.sep))
                continue; // symlink pointing outside the game: invisible to tools
            const isDir = stat.isDirectory();
            out.push({ abs, rel: toRelPosix(root, abs), isDir, size: isDir ? null : stat.size });
            if (isDir)
                stack.push(abs);
        }
    }
    return out;
}

// --- Content validation ----------------------------------------------------

let vendoredToml = null;
function parseToml(content) {
    if (!vendoredToml) {
        const code = fs.readFileSync(new URL('../js/lib/toml/toml.js', import.meta.url), 'utf8');
        const sandbox = {};
        vm.createContext(sandbox);
        vm.runInContext(code, sandbox);
        if (!sandbox.toml?.parse)
            throw new Error('vendored TOML parser unavailable');
        vendoredToml = sandbox.toml;
    }
    return vendoredToml.parse(content);
}

function parseAct(content) {
    return new ActParser({ content }).parse();
}

function checkJsSyntax(content, relPath) {
    if (!vm.SourceTextModule)
        return; // needs --experimental-vm-modules; syntax is checked at game start otherwise
    try {
        new vm.SourceTextModule(content, { identifier: relPath });
    } catch (error) {
        fail(`JavaScript syntax error in ${relPath}: ${error.message}`);
    }
}

// Static descriptor schema: shapes the engine actually reads. The
// classic agent mistake is backgrounds written with `path` (the
// ResourceManager catalog shape) instead of `src` — the scene then
// renders over the empty body gradient and nothing reports it.
function descriptorSchemaErrors(descriptor) {
    const errors = [];
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

    for (const [name, file] of Object.entries(descriptor.templates ?? {}))
        if (typeof file !== 'string')
            errors.push(`templates.${name} must be a file path string`);
    for (const [id, file] of Object.entries(descriptor.scripts ?? {}))
        if (typeof file !== 'string')
            errors.push(`scripts.${id} must be a file path string`);
    for (const [key, scene] of Object.entries(descriptor.scenes ?? {})) {
        if (!isObject(scene)) {
            errors.push(`scenes.${key} must be an object like { RU = "scenes/${key}.ru.act" }`);
            continue;
        }
        for (const [lang, file] of Object.entries(scene))
            if (typeof file !== 'string')
                errors.push(`scenes.${key}.${lang} must be a file path string`);
    }
    for (const [id, bg] of Object.entries(descriptor.backgrounds ?? {})) {
        if (!isObject(bg)) {
            errors.push(`backgrounds.${id} must be an object with src`);
            continue;
        }
        if (typeof bg.src !== 'string' || !bg.src)
            errors.push('path' in bg
                ? `backgrounds.${id} uses "path" but the engine reads "src" (rename path to src)`
                : `backgrounds.${id} requires "src" (bg file path)`);
        if (bg.position !== undefined && bg.position !== 'static' && bg.position !== 'scroll-x')
            errors.push(`backgrounds.${id}.position must be "static" or "scroll-x"`);
        if (bg.fit !== undefined && bg.fit !== 'cover' && bg.fit !== 'contain')
            errors.push(`backgrounds.${id}.fit must be "cover" or "contain"`);
        for (const key of ['focus_x', 'focus_y']) {
            if (bg[key] === undefined)
                continue;
            const n = Number(bg[key]);
            if (!Number.isFinite(n) || n < 0 || n > 1)
                errors.push(`backgrounds.${id}.${key} must be a number from 0 to 1`);
        }
        if (bg.portrait_src !== undefined && (typeof bg.portrait_src !== 'string' || !bg.portrait_src))
            errors.push(`backgrounds.${id}.portrait_src must be a file path string`);
    }
    for (const [id, stat] of Object.entries(descriptor.stats ?? {})) {
        if (!isObject(stat))
            errors.push(`stats.${id} must be an object`);
        else if (stat.default !== undefined && !(typeof stat.default === 'number' && Number.isFinite(stat.default)))
            errors.push(`stats.${id}.default must be a number`);
    }
    for (const [id, person] of Object.entries(descriptor.persons ?? {})) {
        if (!isObject(person)) {
            errors.push(`persons.${id} must be an object`);
            continue;
        }
        if (person.sprites !== undefined) {
            if (!isObject(person.sprites)) {
                errors.push(`persons.${id}.sprites must be an object of emotion -> file path`);
            } else {
                for (const [emotion, file] of Object.entries(person.sprites))
                    if (typeof file !== 'string')
                        errors.push(`persons.${id}.sprites.${emotion} must be a file path string`);
            }
        }
    }
    return errors;
}

function validateContent(relPath, content) {
    const ext = path.extname(relPath).toLowerCase();
    if (ext === '.act') {
        let ast;
        try {
            ast = parseAct(content);
        } catch (error) {
            fail(`Invalid .act file: ${error.message}`);
        }
        let roundTrip;
        try {
            const text = new ActSerializer(ast).serialize();
            roundTrip = parseAct(text);
        } catch (error) {
            fail(`Invalid .act file (round-trip): ${error.message}`);
        }
        if (JSON.stringify(ast) !== JSON.stringify(roundTrip))
            fail('Invalid .act file: serialization round-trip mismatch');
    } else if (ext === '.toml') {
        let parsed;
        try {
            parsed = parseToml(content);
        } catch (error) {
            fail(`Invalid TOML: ${error.message}`);
        }
        if (relPath === 'config/descriptor.toml') {
            const schemaErrors = descriptorSchemaErrors(parsed);
            if (schemaErrors.length)
                fail(`Invalid descriptor.toml: ${schemaErrors[0]}${schemaErrors.length > 1 ? ` (+${schemaErrors.length - 1} more)` : ''}`);
        }
    } else if (ext === '.json') {
        try {
            JSON.parse(content);
        } catch (error) {
            fail(`Invalid JSON: ${error.message}`);
        }
    } else if (ext === '.html' || ext === '.htm') {
        if (!/<template[\s>]/i.test(content))
            fail('Template HTML must contain a <template> element');
    } else if (ext === '.js' || ext === '.mjs') {
        checkJsSyntax(content, relPath);
    }
}

function hashContent(content) {
    return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function hashFile(abs) {
    return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function atomicWrite(abs, content) {
    const tmp = `${abs}.kusya-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
        fs.writeFileSync(tmp, content, 'utf8');
        fs.renameSync(tmp, abs);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch { /* best effort */ }
        throw error;
    }
}

function readTextFile(root, rel, { cap = READ_CAP } = {}) {
    const { abs, relPath } = resolveInside(root, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
        fail(`File not found: ${relPath}`);
    const ext = path.extname(relPath).toLowerCase();
    if (!TEXT_EXTS.has(ext))
        fail(`Binary files cannot be read as text: ${relPath}`);
    const stat = fs.statSync(abs);
    if (stat.size > cap)
        fail(`File is too large to read (${stat.size} bytes, limit ${cap}): ${relPath}. Use search_text or replace_text instead.`);
    return { abs, relPath, content: fs.readFileSync(abs, 'utf8'), size: stat.size };
}

function assertExpectedHash(abs, relPath, expectedHash) {
    if (expectedHash === undefined)
        return;
    if (typeof expectedHash !== 'string' || hashFile(abs) !== expectedHash)
        fail(`File ${relPath} changed since it was read (expectedHash mismatch); re-read it before writing`);
}

// --- Whole-game validation (tool + --validate mode) -------------------------

// Image dimensions for overlap detection (headers only, no decoding).
function sniffImageSize(buffer) {
    try {
        if (buffer.length >= 24
            && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47)
            return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
        if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'GIF')
            return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
        if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
            let off = 2;
            while (off + 9 < buffer.length) {
                if (buffer[off] !== 0xff) { off++; continue; }
                const marker = buffer[off + 1];
                if (marker === 0xd9 || marker === 0xda)
                    break;
                if (marker === 0xc0 || marker === 0xc2)
                    return { height: buffer.readUInt16BE(off + 5), width: buffer.readUInt16BE(off + 7) };
                const len = buffer.readUInt16BE(off + 2);
                if (len < 2)
                    break;
                off += 2 + len;
            }
        }
    } catch {
        return null;
    }
    return null;
}

// Sprite box on the 1280x720 design stage, mirroring .character CSS
// (max 80% of the stage, never upscaled) and computeAnchorStyles.
function spriteBox(dims, x, y) {
    const scale = Math.min(1, (1280 * 0.8) / dims.width, (720 * 0.8) / dims.height);
    const bw = dims.width * scale;
    const bh = dims.height * scale;
    const left = x * (1280 - bw);
    const top = (1 - y) * (720 - bh);
    return { left, top, right: left + bw, bottom: top + bh };
}

function validateGame(root) {
    const errors = [];
    const warnings = [];
    let checked = { scenes: 0, references: 0 };

    let descriptor;
    try {
        const content = fs.readFileSync(path.join(root, 'config', 'descriptor.toml'), 'utf8');
        descriptor = parseToml(content);
    } catch (error) {
        errors.push({ file: 'config/descriptor.toml', message: error.message });
        return { valid: false, errors, warnings, checked };
    }

    for (const message of descriptorSchemaErrors(descriptor))
        errors.push({ file: 'config/descriptor.toml', message });

    const refs = []; // { file, from }
    const addRef = (file, from) => {
        if (typeof file === 'string' && file)
            refs.push({ file, from });
    };
    for (const [name, file] of Object.entries(descriptor.templates ?? {}))
        addRef(file, `templates.${name}`);
    for (const [id, file] of Object.entries(descriptor.scripts ?? {}))
        addRef(file, `scripts.${id}`);
    for (const [sceneKey, scene] of Object.entries(descriptor.scenes ?? {})) {
        if (scene && typeof scene === 'object')
            for (const file of Object.values(scene))
                addRef(file, `scenes.${sceneKey}`);
    }
    for (const [id, bg] of Object.entries(descriptor.backgrounds ?? {})) {
        addRef(bg?.src, `backgrounds.${id}`);
        addRef(bg?.portrait_src, `backgrounds.${id}.portrait_src`);
    }
    for (const [personId, person] of Object.entries(descriptor.persons ?? {}))
        for (const file of Object.values(person?.sprites ?? {}))
            addRef(file, `persons.${personId}.sprites`);

    checked.references = refs.length;
    const referenced = new Set();
    const existsInside = (file) => {
        try {
            const { abs } = resolveInside(root, file);
            return fs.existsSync(abs) && fs.statSync(abs).isFile();
        } catch {
            return false;
        }
    };
    for (const { file, from } of refs) {
        referenced.add(file.replace(/\\/g, '/'));
        if (!existsInside(file))
            errors.push({ file, message: `Referenced file does not exist (from ${from})` });
    }

    // Template slots.
    const slotChecks = {
        dialog: ['text'],
        choices: ['items', 'item-template'],
        sceneTitle: ['title'],
    };
    for (const [name, file] of Object.entries(descriptor.templates ?? {})) {
        const required = slotChecks[name];
        if (!required || typeof file !== 'string' || !existsInside(file))
            continue;
        const content = fs.readFileSync(path.join(root, file), 'utf8');
        for (const slot of required) {
            const pattern = slot === 'item-template'
                ? /data-item-template/
                : new RegExp(`data-slot\\s*=\\s*["']${slot}["']`);
            if (!pattern.test(content))
                errors.push({ file, message: `Template "${name}" is missing the required ${slot === 'item-template' ? '[data-item-template]' : `data-slot="${slot}"`} marker` });
        }
    }

    // Scenes: parse + known actions + jump targets + deep cross-references.
    const knownActions = new Set(getKnownActionNames());
    const sceneKeys = new Set(Object.keys(descriptor.scenes ?? {}));
    const backgroundIds = new Set(Object.keys(descriptor.backgrounds ?? {}));
    const statIds = new Set(Object.keys(descriptor.stats ?? {}));
    const scriptIds = new Set(Object.keys(descriptor.scripts ?? {}));
    const personSprites = new Map(Object.entries(descriptor.persons ?? {})
        .map(([id, person]) => [id, new Set(Object.keys(person?.sprites ?? {}))]));
    const spriteDimsCache = new Map();
    const overlapWarned = new Set();
    const personBox = (personId, entry) => {
        const rel = descriptor.persons?.[personId]?.sprites?.[entry.spriteId];
        if (typeof rel !== 'string')
            return null;
        if (!spriteDimsCache.has(rel)) {
            let dims = null;
            try { dims = sniffImageSize(fs.readFileSync(path.join(root, rel))); } catch { /* unknown size: skip pair */ }
            spriteDimsCache.set(rel, dims);
        }
        const dims = spriteDimsCache.get(rel);
        return dims ? spriteBox(dims, Number(entry.x ?? 0.5), Number(entry.y ?? 0.5)) : null;
    };
    const sceneFiles = [...new Set(refs
        .filter((r) => r.from.startsWith('scenes.'))
        .map((r) => r.file))];
    checked.scenes = sceneFiles.length;
    for (const file of sceneFiles) {
        if (!existsInside(file))
            continue;
        const content = fs.readFileSync(path.join(root, file), 'utf8');
        let ast;
        try {
            ast = parseAct(content);
        } catch (error) {
            errors.push({ file, line: error.lineNumber ?? null, message: error.message });
            continue;
        }
        const labels = new Set(ast.groups.map((g) => String(g.key)));
        const stageState = createStageState();
        const checkSpriteRef = (value, actionName, where) => {
            if (value === null || value === undefined)
                return;
            const parsed = parsePersonSprite(value);
            if (!parsed) {
                errors.push({ file, message: `${actionName}: invalid sprite reference "${value}" in ${where}` });
                return;
            }
            if (!personSprites.has(parsed.personId))
                errors.push({ file, message: `${actionName}: person "${parsed.personId}" is not in descriptor [persons] in ${where}` });
            else if (!personSprites.get(parsed.personId).has(parsed.spriteId))
                errors.push({ file, message: `${actionName}: sprite "${value}" not found for person "${parsed.personId}" in ${where}` });
        };
        const checkDisplayText = (value, actionName, where) => {
            if (typeof value !== 'string')
                return;
            for (const match of value.matchAll(/&(?:gt|lt|amp|quot|apos|nbsp);/g))
                errors.push({ file, message: `HTML entity "${match[0]}" in ${actionName} text will render literally in ${where} (texts are inserted as plain text; write the character itself)` });
        };
        for (const group of ast.groups) {
            for (const action of group.actions) {
                const where = `group [${group.key}]`;
                if (!knownActions.has(action.name))
                    errors.push({ file, message: `Unknown action "${action.name}" in ${where}` });
                else if (action.name === 'goto' && action.args.length >= 1) {
                    if (!labels.has(String(action.args[0])))
                        errors.push({ file, message: `goto target "${action.args[0]}" does not exist in ${where}` });
                } else if (action.name === 'if') {
                    const target = action.args[action.args.length - 1];
                    if (action.args.length < 2 || !labels.has(String(target)))
                        errors.push({ file, message: `if target "${target}" does not exist in ${where}` });
                } else if (action.name === 'gotoScene' && action.args.length >= 1) {
                    if (!sceneKeys.has(String(action.args[0])))
                        errors.push({ file, message: `gotoScene target "${action.args[0]}" is not a scene in ${where}` });
                }

                // Deep cross-references: ids used by actions must exist
                // in the descriptor (bad ids fail silently at runtime:
                // action errors are isolated and the stage just stays
                // empty, e.g. the purple-screen background bug).
                if (action.name === 'setBackground' && action.args.length >= 1
                    && !backgroundIds.has(String(action.args[0])))
                    errors.push({ file, message: `setBackground target "${action.args[0]}" is not a background in descriptor in ${where}` });
                else if (action.name === 'showPersonSprite' || action.name === 'movePersonSprite')
                    checkSpriteRef(action.args[0], action.name, where);
                else if (action.name === 'showPhrasePerson')
                    checkSpriteRef(action.args[0], action.name, where);
                else if (action.name === 'showChoicePerson')
                    checkSpriteRef(action.args[1], action.name, where);
                else if (action.name === 'hidePerson' && action.args.length >= 1) {
                    const personId = String(action.args[0]).split('.')[0];
                    if (!personSprites.has(personId))
                        errors.push({ file, message: `hidePerson target "${action.args[0]}" is not a person in descriptor in ${where}` });
                }
                else if (action.name === 'addStats' && action.args.length >= 1
                    && !statIds.has(String(action.args[0])))
                    errors.push({ file, message: `addStats target "${action.args[0]}" is not a stat in descriptor in ${where}` });
                else if (action.name === 'runScript' && action.args.length >= 1
                    && !scriptIds.has(String(action.args[0])))
                    errors.push({ file, message: `runScript target "${action.args[0]}" is not registered in descriptor [scripts] in ${where}` });

                const displayTexts = {
                    showTitle: [action.args[0]],
                    showPhrase: [action.args[0]],
                    showPhrasePerson: [action.args[2]],
                    showChoice: [action.args[1], ...action.args.slice(2).filter((v) => typeof v === 'string')],
                    showChoicePerson: [action.args[2], ...action.args.slice(3).filter((v) => typeof v === 'string')],
                }[action.name] ?? [];
                for (const text of displayTexts)
                    checkDisplayText(text, action.name, where);

                try {
                    applyActionToStage(stageState, action);
                } catch { /* reducer is best-effort for validation */ }
            }

            // Visible-person overlaps at this group boundary (deep check).
            const visiblePersons = Object.entries(stageState.persons ?? {})
                .filter(([, entry]) => entry.visible);
            for (let i = 0; i < visiblePersons.length; i++) {
                for (let j = i + 1; j < visiblePersons.length; j++) {
                    const [idA, entryA] = visiblePersons[i];
                    const [idB, entryB] = visiblePersons[j];
                    const boxA = personBox(idA, entryA);
                    const boxB = personBox(idB, entryB);
                    if (!boxA || !boxB)
                        continue;
                    const overlapX = Math.min(boxA.right, boxB.right) - Math.max(boxA.left, boxB.left);
                    const overlapY = Math.min(boxA.bottom, boxB.bottom) - Math.max(boxA.top, boxB.top);
                    if (overlapX > 2 && overlapY > 2) {
                        const dedupeKey = `${file}|${idA}|${idB}`;
                        if (!overlapWarned.has(dedupeKey)) {
                            overlapWarned.add(dedupeKey);
                            warnings.push({ file, message: `Persons "${idA}" and "${idB}" overlap in group [${group.key}] (anchors (${entryA.x}, ${entryA.y}) / (${entryB.x}, ${entryB.y}))` });
                        }
                    }
                }
            }
        }
    }

    // Orphan .act files.
    const scenesDir = path.join(root, 'scenes');
    if (fs.existsSync(scenesDir)) {
        for (const entry of walkEntries(root, scenesDir)) {
            if (!entry.isDir && entry.rel.endsWith('.act') && !referenced.has(entry.rel))
                warnings.push({ file: entry.rel, message: 'Scene file is not registered in descriptor.toml [scenes]' });
        }
    }

    // Files nothing references (asset/script the agent forgot to
    // connect): descriptor refs are known; code/template files are
    // searched by relative path or basename as a heuristic.
    {
        const corpusParts = [];
        const corpusFiles = new Set();
        const addCorpus = (rel) => {
            if (!rel || corpusFiles.has(rel))
                return;
            corpusFiles.add(rel);
            try {
                corpusParts.push(fs.readFileSync(path.join(root, rel), 'utf8'));
            } catch { /* missing/binary corpus entries are skipped */ }
        };
        addCorpus('config/descriptor.toml');
        for (const f of sceneFiles)
            addCorpus(f);
        for (const { file } of refs) {
            if (/\.(js|html|css|txt|md|json)$/i.test(file))
                addCorpus(file);
        }
        const corpus = corpusParts.join('\n');
        const unconnectedExempt = new Set([
            'misc/source.txt', 'misc/source.md', 'misc/import-manifest.json', 'misc/CREDITS.txt',
        ]);
        for (const dir of ['bg', 'sprites', 'scripts', 'misc']) {
            const absDir = path.join(root, dir);
            if (!fs.existsSync(absDir))
                continue;
            for (const entry of walkEntries(root, absDir)) {
                if (entry.isDir || entry.rel.endsWith('.bak') || unconnectedExempt.has(entry.rel))
                    continue;
                if (referenced.has(entry.rel))
                    continue;
                if (corpus.includes(entry.rel) || corpus.includes(path.basename(entry.rel)))
                    continue;
                warnings.push({ file: entry.rel, message: 'File is not referenced anywhere (descriptor, scenes or scripts) — connect it or delete it' });
            }
        }
    }

    // Embedded scripts: syntax only (never executed here).
    if (vm.SourceTextModule) {
        for (const { file, from } of refs.filter((r) => r.from.startsWith('scripts.'))) {
            if (!existsInside(file))
                continue;
            try {
                new vm.SourceTextModule(fs.readFileSync(path.join(root, file), 'utf8'), { identifier: file });
            } catch (error) {
                errors.push({ file, message: `JavaScript syntax error: ${error.message}` });
            }
        }
    }

    // Script lints (warnings): drag ghosts intercepting elementFromPoint,
    // and CSS classes used by scripts but missing from game styles.
    {
        const stylesCorpusParts = [];
        const stylesRel = descriptor.templates?.styles;
        if (typeof stylesRel === 'string' && existsInside(stylesRel)) {
            try { stylesCorpusParts.push(fs.readFileSync(path.join(root, stylesRel), 'utf8')); } catch { /* missing styles: classes below all warn */ }
        }
        for (const [name, file] of Object.entries(descriptor.templates ?? {})) {
            if (name !== 'styles' && typeof file === 'string' && existsInside(file)) {
                try { stylesCorpusParts.push(fs.readFileSync(path.join(root, file), 'utf8')); } catch { /* ignore */ }
            }
        }
        const stylesCorpus = stylesCorpusParts.join('\n').replace(/\s+/g, '');
        const engineClasses = new Set(['script-interactive', 'script-layer-root']);
        for (const { file } of refs.filter((r) => r.from.startsWith('scripts.'))) {
            if (!existsInside(file))
                continue;
            let scriptText = '';
            try {
                scriptText = fs.readFileSync(path.join(root, file), 'utf8');
            } catch {
                continue;
            }
            const normalizedScript = scriptText.replace(/\s+/g, '');
            if (scriptText.includes('elementFromPoint')
                && !normalizedScript.includes('pointer-events:none')
                && !stylesCorpus.includes('pointer-events:none'))
                warnings.push({ file, message: 'Script uses elementFromPoint without pointer-events:none for the drag ghost — the ghost itself becomes the hit target and dropping on a slot never registers; set pointer-events:none on the ghost element' });

            const usedClasses = new Set();
            const collectClasses = (text) => {
                for (const token of text.split(/\s+/)) {
                    if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(token) && token.length >= 2)
                        usedClasses.add(token);
                }
            };
            for (const pattern of [
                /\.className\s*=\s*['"`]([^'"`]+)['"`]/g,
                /\bel\([^,]+,\s*['"`]([^'"`]+)['"`]/g,
                /classList\.(?:add|toggle)\(\s*['"`]([^'"`]+)['"`]/g,
            ]) {
                for (const match of scriptText.matchAll(pattern))
                    collectClasses(match[1]);
            }
            for (const token of usedClasses) {
                if (!engineClasses.has(token) && !stylesCorpus.includes(`.${token}`))
                    warnings.push({ file, message: `CSS class "${token}" used in script is not defined in the game's styles` });
            }
        }
    }

    return { valid: errors.length === 0, errors, warnings, checked };
}

// --- Tools ------------------------------------------------------------------

// --- Downloads (web mode only) ---------------------------------------------
// Enabled per run by PHP via KUSYA_ALLOW_DOWNLOADS=1 (panel internet
// toggle). https only, no credentials, default ports only; every hop's
// host must resolve exclusively to public addresses (SSRF guard), and
// only media content types/extensions are accepted — downloaded files
// are game assets (rendered/played), never executed.

const DOWNLOAD_MAX_BYTES = Number.parseInt(process.env.KUSYA_DOWNLOAD_MAX_BYTES ?? '', 10) || 16 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30000;
const MEDIA_EXTENSIONS_FOR_DOWNLOAD = new Map(Object.entries({
    '.png': ['image/png'],
    '.jpg': ['image/jpeg'],
    '.jpeg': ['image/jpeg'],
    '.gif': ['image/gif'],
    '.webp': ['image/webp'],
    '.avif': ['image/avif'],
    '.mp3': ['audio/mpeg', 'audio/mp3'],
    '.ogg': ['audio/ogg', 'application/ogg', 'video/ogg'],
    '.wav': ['audio/wav', 'audio/x-wav'],
    '.mp4': ['video/mp4'],
    '.webm': ['video/webm'],
    '.mov': ['video/quicktime'],
}));

function isPublicIp(ip) {
    if (ip.includes(':')) {
        const lower = ip.toLowerCase();
        if (lower === '::1' || lower === '::')
            return false;
        if (/^fe[89ab]/.test(lower))
            return false; // fe80::/10 link-local
        if (lower.startsWith('fc') || lower.startsWith('fd'))
            return false; // fc00::/7 unique-local
        const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        if (mapped)
            return isPublicIp(mapped[1]);
        return true;
    }
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
        return false;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0)
        return false;
    if (a === 172 && b >= 16 && b <= 31)
        return false;
    if (a === 192 && b === 168)
        return false;
    if (a === 169 && b === 254)
        return false;
    if (a === 100 && b >= 64 && b <= 127)
        return false;
    if (a === 192 && b === 0)
        return false;
    if (a === 198 && (b === 18 || b === 19))
        return false;
    if (a >= 224)
        return false;
    return true;
}

async function assertPublicHost(hostname) {
    let addresses;
    try {
        addresses = await dns.lookup(hostname, { all: true });
    } catch {
        fail(`Cannot resolve download host: ${hostname}`);
    }
    const allowLoopback = process.env.KUSYA_DOWNLOAD_ALLOW_LOOPBACK === '1';
    for (const { address } of addresses) {
        if (allowLoopback && (address === '127.0.0.1' || address === '::1'))
            continue;
        if (!isPublicIp(address))
            fail(`Download URL host resolves to a non-public address: ${hostname}`);
    }
}

function makeTools(root) {
    const treeList = (relPath) => walkEntries(root, root)
        .filter((e) => e.rel === relPath || e.rel.startsWith(`${relPath}/`));

    return [
        {
            name: 'get_game_context',
            description: 'Summary of the selected game: descriptor (scenes, persons, backgrounds, stats, scripts, templates), info.json, and the full file list. Call this first.',
            inputSchema: { type: 'object', properties: {} },
            handler: () => {
                let descriptor = null;
                let descriptorError = null;
                try {
                    descriptor = parseToml(fs.readFileSync(path.join(root, 'config', 'descriptor.toml'), 'utf8'));
                } catch (error) {
                    descriptorError = error.message;
                }
                let info = null;
                try {
                    info = JSON.parse(fs.readFileSync(path.join(root, 'config', 'info.json'), 'utf8'));
                } catch { /* optional */ }
                const summary = descriptor ? {
                    templates: descriptor.templates ?? {},
                    scripts: descriptor.scripts ?? {},
                    scenes: descriptor.scenes ?? {},
                    backgrounds: descriptor.backgrounds ?? {},
                    stats: descriptor.stats ?? {},
                    persons: Object.fromEntries(Object.entries(descriptor.persons ?? {})
                        .map(([id, p]) => [id, { name: p?.name ?? null, sprites: Object.keys(p?.sprites ?? {}) }])),
                } : null;
                const files = walkEntries(root, root)
                    .map((e) => ({ path: e.rel, type: e.isDir ? 'dir' : 'file', size: e.size }));
                return { game: path.basename(root), info, descriptor: summary, descriptorError, files };
            },
        },
        {
            name: 'list_files',
            description: 'List files and directories under a game-relative path. recursive=true walks the whole subtree.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: 'Relative directory path, default "." (game root)' },
                    recursive: { type: 'boolean', description: 'Walk subdirectories (default false)' },
                },
            },
            handler: ({ path: rel = '.', recursive = false } = {}) => {
                const { abs, relPath } = resolveInside(root, rel);
                if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory())
                    fail(`Directory not found: ${relPath}`);
                const entries = (recursive ? walkEntries(root, abs) : fs.readdirSync(abs, { withFileTypes: true })
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .flatMap((entry) => {
                        const entryAbs = path.join(abs, entry.name);
                        let stat;
                        try { stat = fs.statSync(entryAbs); } catch { return []; }
                        const real = fs.realpathSync(entryAbs);
                        if (real !== root && !real.startsWith(root + path.sep))
                            return [];
                        const isDir = stat.isDirectory();
                        return [{ path: toRelPosix(root, entryAbs), type: isDir ? 'dir' : 'file', size: isDir ? null : stat.size }];
                    }));
                return { path: relPath, entries, truncated: entries.length > LIST_CAP };
            },
        },
        {
            name: 'read_file',
            description: 'Read a text file (scenes/.act, descriptor.toml, templates, scripts...). Returns its sha256 hash — pass it as expectedHash when writing back.',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
            handler: ({ path: rel } = {}) => {
                const { relPath, content, size } = readTextFile(root, rel);
                return { path: relPath, size, hash: hashContent(content), content };
            },
        },
        {
            name: 'write_file',
            description: 'Create or overwrite a TEXT file. Parent directories are created. .act/.toml/.json/.js content is validated before writing; invalid content is rejected. Pass expectedHash (from read_file) to guard against concurrent editor edits.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string' },
                    content: { type: 'string' },
                    expectedHash: { type: 'string', description: 'Optional sha256 of the current file content' },
                },
                required: ['path', 'content'],
            },
            handler: ({ path: rel, content, expectedHash } = {}) => {
                if (typeof content !== 'string')
                    fail('content must be a string');
                if (Buffer.byteLength(content, 'utf8') > WRITE_CAP)
                    fail(`Content too large (limit ${WRITE_CAP} bytes): ${rel}`);
                const { abs, relPath } = resolveInside(root, rel);
                const ext = path.extname(relPath).toLowerCase();
                if (!TEXT_EXTS.has(ext))
                    fail(`Only text files can be written (got ${ext || 'no extension'}): ${relPath}. Use copy_file/move_file for binary assets.`);
                const exists = fs.existsSync(abs);
                if (exists) {
                    if (!fs.statSync(abs).isFile())
                        fail(`Not a file: ${relPath}`);
                    assertExpectedHash(abs, relPath, expectedHash);
                } else if (expectedHash !== undefined) {
                    fail(`File does not exist yet, so expectedHash cannot match: ${relPath}`);
                }
                validateContent(relPath, content);
                fs.mkdirSync(path.dirname(abs), { recursive: true });
                atomicWrite(abs, content);
                return { path: relPath, hash: hashContent(content), size: Buffer.byteLength(content, 'utf8'), created: !exists };
            },
        },
        {
            name: 'replace_text',
            description: 'Replace exactly one occurrence of a literal text fragment in a text file. Errors if the fragment is absent or occurs more than once.',
            inputSchema: {
                type: 'object',
                properties: {
                    path: { type: 'string' },
                    find: { type: 'string' },
                    replace: { type: 'string' },
                    expectedHash: { type: 'string' },
                },
                required: ['path', 'find', 'replace'],
            },
            handler: ({ path: rel, find, replace, expectedHash } = {}) => {
                if (typeof find !== 'string' || !find)
                    fail('find must be a non-empty string');
                if (typeof replace !== 'string')
                    fail('replace must be a string');
                const { abs, relPath, content } = readTextFile(root, rel, { cap: WRITE_CAP });
                assertExpectedHash(abs, relPath, expectedHash);
                const occurrences = content.split(find).length - 1;
                if (occurrences !== 1)
                    fail(`replace_text found ${occurrences} occurrences of the text in ${relPath} (expected exactly 1); use a longer unique fragment`);
                const next = content.replace(find, replace);
                validateContent(relPath, next);
                atomicWrite(abs, next);
                return { path: relPath, hash: hashContent(next), size: Buffer.byteLength(next, 'utf8') };
            },
        },
        {
            name: 'search_text',
            description: 'Literal substring search over text files (under path, default whole game). Returns matching lines with numbers.',
            inputSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string' },
                    path: { type: 'string', description: 'Relative file or directory, default "."' },
                },
                required: ['query'],
            },
            handler: ({ query, path: rel = '.' } = {}) => {
                if (typeof query !== 'string' || !query)
                    fail('query must be a non-empty string');
                const { abs } = resolveInside(root, rel);
                if (!fs.existsSync(abs))
                    fail(`Path not found: ${rel}`);
                const candidates = [];
                if (fs.statSync(abs).isFile()) {
                    candidates.push(abs);
                } else {
                    for (const entry of walkEntries(root, abs)) {
                        if (!entry.isDir && TEXT_EXTS.has(path.extname(entry.rel).toLowerCase()) && (entry.size ?? 0) <= WRITE_CAP)
                            candidates.push(entry.abs);
                    }
                }
                const matches = [];
                let scanned = 0;
                let truncated = false;
                for (const fileAbs of candidates) {
                    if (scanned >= SEARCH_FILE_CAP) { truncated = true; break; }
                    scanned++;
                    const lines = fs.readFileSync(fileAbs, 'utf8').split('\n');
                    for (let i = 0; i < lines.length; i++) {
                        if (lines[i].includes(query)) {
                            matches.push({ path: toRelPosix(root, fileAbs), line: i + 1, text: lines[i].trim().slice(0, 200) });
                            if (matches.length >= SEARCH_MATCH_CAP) { truncated = true; break; }
                        }
                    }
                    if (truncated)
                        break;
                }
                return { query, matches, truncated, scannedFiles: scanned };
            },
        },
        {
            name: 'copy_file',
            description: 'Copy a file (any type, including binary) inside the game. Fails if the destination exists unless overwrite=true.',
            inputSchema: {
                type: 'object',
                properties: {
                    from: { type: 'string' },
                    to: { type: 'string' },
                    overwrite: { type: 'boolean' },
                },
                required: ['from', 'to'],
            },
            handler: ({ from, to, overwrite = false } = {}) => {
                const src = resolveInside(root, from);
                const dst = resolveInside(root, to);
                if (!fs.existsSync(src.abs) || !fs.statSync(src.abs).isFile())
                    fail(`Source file not found: ${src.relPath}`);
                if (src.abs === dst.abs)
                    fail('Source and destination are the same file');
                if (fs.existsSync(dst.abs) && !overwrite)
                    fail(`Destination already exists: ${dst.relPath} (pass overwrite=true to replace)`);
                fs.mkdirSync(path.dirname(dst.abs), { recursive: true });
                fs.copyFileSync(src.abs, dst.abs);
                return { copied: [src.relPath, dst.relPath], size: fs.statSync(dst.abs).size };
            },
        },
        {
            name: 'move_file',
            description: 'Move/rename a file (any type, including binary) inside the game. Fails if the destination exists unless overwrite=true.',
            inputSchema: {
                type: 'object',
                properties: {
                    from: { type: 'string' },
                    to: { type: 'string' },
                    overwrite: { type: 'boolean' },
                },
                required: ['from', 'to'],
            },
            handler: ({ from, to, overwrite = false } = {}) => {
                const src = resolveInside(root, from);
                const dst = resolveInside(root, to);
                if (!fs.existsSync(src.abs) || !fs.statSync(src.abs).isFile())
                    fail(`Source file not found: ${src.relPath}`);
                if (src.abs === dst.abs)
                    fail('Source and destination are the same file');
                if (fs.existsSync(dst.abs) && !overwrite)
                    fail(`Destination already exists: ${dst.relPath} (pass overwrite=true to replace)`);
                fs.mkdirSync(path.dirname(dst.abs), { recursive: true });
                fs.renameSync(src.abs, dst.abs);
                return { moved: [src.relPath, dst.relPath] };
            },
        },
        {
            name: 'delete_file',
            description: 'Delete a file (any type) inside the game. Directories cannot be deleted.',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
            handler: ({ path: rel } = {}) => {
                const { abs, relPath } = resolveInside(root, rel);
                if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
                    fail(`File not found: ${relPath}`);
                fs.unlinkSync(abs);
                return { deleted: relPath };
            },
        },
        {
            name: 'download_file',
            description: 'Download a media file (image/audio/video) from an https URL into the game. Web mode only (panel internet toggle): SSRF-guarded, size-capped, media content types only — code and archives are rejected.',
            inputSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: 'https URL of the media file' },
                    path: { type: 'string', description: 'Destination path inside the game, e.g. bg/sea.jpg or misc/theme.mp3' },
                },
                required: ['url', 'path'],
            },
            handler: async ({ url, path: rel } = {}) => {
                if (process.env.KUSYA_ALLOW_DOWNLOADS !== '1')
                    fail('Downloads are disabled in this run (enable the internet toggle in the assistant panel)');
                if (typeof url !== 'string' || !url)
                    fail('url must be a non-empty string');
                const { abs, relPath } = resolveInside(root, rel);
                const ext = path.extname(relPath).toLowerCase();
                const allowedTypes = MEDIA_EXTENSIONS_FOR_DOWNLOAD.get(ext);
                if (!allowedTypes)
                    fail(`download_file accepts media destinations only (png/jpg/gif/webp/avif/mp3/ogg/wav/mp4/webm/mov), got: ${relPath}`);

                let current;
                try {
                    current = new URL(url);
                } catch {
                    fail(`Invalid download URL: ${url}`);
                }

                const chunks = [];
                let total = 0;
                let finalUrl = '';
                let contentType = '';
                for (let hop = 0; hop <= 5; hop++) {
                    if (current.protocol !== 'https:')
                        fail(`Only https download URLs are allowed: ${current}`);
                    if (current.username || current.password)
                        fail('Download URLs with credentials are not allowed');
                    if (current.port && current.port !== '443'
                        && process.env.KUSYA_DOWNLOAD_ALLOW_LOOPBACK !== '1')
                        fail(`Non-default download ports are not allowed: ${current.port}`);
                    await assertPublicHost(current.hostname);

                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
                    let response;
                    try {
                        response = await fetch(current, {
                            redirect: 'manual',
                            signal: controller.signal,
                            headers: { 'user-agent': 'KusyaAssistant/1.0', accept: 'image/*,audio/*,video/*' },
                        });
                    } catch (error) {
                        clearTimeout(timer);
                        fail(`Download failed for ${current}: ${error.message}`);
                    }

                    if ([301, 302, 303, 307, 308].includes(response.status)) {
                        clearTimeout(timer);
                        const location = response.headers.get('location');
                        if (!location)
                            fail(`Download redirect without Location (HTTP ${response.status})`);
                        if (hop === 5)
                            fail('Too many download redirects');
                        current = new URL(location, current);
                        continue;
                    }
                    if (!response.ok) {
                        clearTimeout(timer);
                        fail(`Download failed: HTTP ${response.status} for ${current}`);
                    }

                    contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
                    if (contentType && contentType !== 'application/octet-stream' && !allowedTypes.includes(contentType)) {
                        clearTimeout(timer);
                        fail(`Refusing non-media content type ${contentType} for ${relPath}`);
                    }
                    const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
                    if (Number.isFinite(declared) && declared > DOWNLOAD_MAX_BYTES) {
                        clearTimeout(timer);
                        fail(`Download too large (${declared} bytes, limit ${DOWNLOAD_MAX_BYTES})`);
                    }
                    if (!response.body) {
                        clearTimeout(timer);
                        fail('Download returned an empty body');
                    }
                    try {
                        const reader = response.body.getReader();
                        for (;;) {
                            const { done, value } = await reader.read();
                            if (done)
                                break;
                            total += value.byteLength;
                            if (total > DOWNLOAD_MAX_BYTES) {
                                await reader.cancel().catch(() => {});
                                fail(`Download too large (limit ${DOWNLOAD_MAX_BYTES} bytes)`);
                            }
                            chunks.push(Buffer.from(value));
                        }
                    } finally {
                        clearTimeout(timer);
                    }
                    finalUrl = current.href;
                    break;
                }
                if (!finalUrl)
                    fail('Download failed: no response');

                const buffer = Buffer.concat(chunks, total);
                if (buffer.length === 0)
                    fail('Download returned an empty file');
                fs.mkdirSync(path.dirname(abs), { recursive: true });
                const tmp = `${abs}.kusya-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
                try {
                    fs.writeFileSync(tmp, buffer);
                    fs.renameSync(tmp, abs);
                } catch (error) {
                    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
                    throw error;
                }
                return { path: relPath, size: buffer.length, contentType: contentType || 'application/octet-stream', finalUrl };
            },
        },
        {
            name: 'validate_game',
            description: 'Validate the whole game: descriptor references exist, all .act scenes parse with known actions and valid jump targets, template slots present. Call before finishing.',
            inputSchema: { type: 'object', properties: {} },
            handler: () => validateGame(root),
        },
    ];
}

// --- JSON-RPC (MCP over stdio, newline-delimited) ---------------------------

function send(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
}

function serve(root) {
    const tools = makeTools(root);
    const byName = new Map(tools.map((t) => [t.name, t]));

    async function handle(line) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            return;
        }
        const { id, method, params } = msg;
        if (id === undefined)
            return; // notification
        if (method === 'initialize') {
            send({
                jsonrpc: '2.0', id,
                result: {
                    protocolVersion: params?.protocolVersion ?? '2024-11-05',
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: { name: 'kusya', version: '1.0.0' },
                    instructions: 'Kusya Novell game files. All paths are relative to the selected game root; parent-directory escapes and symlinks out of the game are rejected. Start with get_game_context, keep .act scenes valid, finish with validate_game.',
                },
            });
        } else if (method === 'ping') {
            send({ jsonrpc: '2.0', id, result: {} });
        } else if (method === 'tools/list') {
            send({
                jsonrpc: '2.0', id,
                result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
            });
        } else if (method === 'tools/call') {
            const name = params?.name;
            const args = params?.arguments ?? {};
            const tool = byName.get(name);
            if (!tool) {
                send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true } });
                return;
            }
            try {
                const resultObj = await tool.handler(args);
                send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(resultObj, null, 2) }], isError: false } });
            } catch (error) {
                send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: error.message ?? String(error) }], isError: true } });
            }
        } else {
            send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
        }
    }

    const rl = readline.createInterface({ input: process.stdin });
    let queue = Promise.resolve();
    rl.on('line', (line) => {
        queue = queue.then(() => handle(line)).catch((error) => console.error('[kusya-mcp]', error));
    });
}

// --- Entry point ------------------------------------------------------------

const argv = process.argv.slice(2);
if (argv[0] === '--validate') {
    let root;
    try {
        root = resolveRoot(argv[1]).root;
    } catch (error) {
        console.log(JSON.stringify({ valid: false, errors: [{ file: '', message: error.message }], warnings: [], checked: { scenes: 0, references: 0 } }));
        process.exit(2);
    }
    const result = validateGame(root);
    console.log(JSON.stringify(result));
    process.exit(result.valid ? 0 : 2);
}

let root;
try {
    root = resolveRoot().root;
} catch (error) {
    console.error(`[kusya-mcp] refusing to start: ${error.message}`);
    process.exit(1);
}
serve(root);
