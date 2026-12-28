import { strict as assert } from 'assert';
import { classifyFile, isEditableFile, resolveOpenMode, validateActText } from '#/editor-files.js';

// --- File classification by extension ---
assert.equal(classifyFile('bg/hall.png'), 'image');
assert.equal(classifyFile('sprites/vi.smile.JPG'), 'image');
assert.equal(classifyFile('scenes/1.ru.act'), 'text');
assert.equal(classifyFile('styles.css'), 'text');
assert.equal(classifyFile('scripts/maze.js'), 'text');
assert.equal(classifyFile('misc/coin.wav'), 'other');
assert.equal(classifyFile('noext'), 'other');

// --- Editable = text, server-editable flag, not descriptor, within cap ---
const actFile = { path: 'scenes/1.ru.act', kind: 'text', editable: true, size: 120 };
assert.equal(isEditableFile(actFile), true);
assert.equal(isEditableFile({ path: 'config/descriptor.toml', kind: 'text', editable: false, size: 10 }), false);
assert.equal(isEditableFile({ path: 'config/descriptor.toml', kind: 'text', editable: true, size: 10 }), false);
assert.equal(isEditableFile({ path: 'big.txt', kind: 'text', editable: true, size: 300000 }), false);
assert.equal(isEditableFile({ path: 'bg/a.png', kind: 'image', editable: true, size: 10 }), false);
assert.equal(isEditableFile(null), false);

// --- Open mode: double-click edits only when allowed and no agent run ---
assert.equal(resolveOpenMode(actFile, false), 'edit');
assert.equal(resolveOpenMode(actFile, true), 'view');
assert.equal(resolveOpenMode({ path: 'bg/a.png', kind: 'image', editable: true, size: 1 }, false), 'view');
assert.equal(resolveOpenMode({ path: 'config/descriptor.toml', kind: 'text', editable: false, size: 1 }, false), 'view');
assert.equal(resolveOpenMode(null, false), 'view');

// --- .act save gate ---
assert.equal(validateActText('[0]\nshowPhrase("Привет")\n').ok, true);
assert.equal(validateActText('[0]\nsetBackground(1)\n\n[1]\nif(x == 1): 0\n').ok, true);

const broken = validateActText('[0]\nshowPhrase(\n');
assert.equal(broken.ok, false);
assert.match(broken.error, /строка 2/);

const empty = validateActText('');
assert.equal(empty.ok, false);
assert.match(empty.error, /нет ни одной группы/);

const commentOnly = validateActText('// nothing here\n');
assert.equal(commentOnly.ok, false);

const unknown = validateActText('[0]\nflyAway(1)\n');
assert.equal(unknown.ok, false);
assert.match(unknown.error, /flyAway/);

const dupLabel = validateActText('[0]\nshowPhrase("a")\n\n[0]\nshowPhrase("b")\n');
assert.equal(dupLabel.ok, false);

console.log('All editor-files tests passed!');
