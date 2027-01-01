import { strict as assert } from 'node:assert';
import { gameDisplayInfo } from '#/game-versions.js';

const game = {
    RU: { name: 'Прод', description: 'Описание прода' },
    devInfo: { RU: { name: 'Дев', description: 'Описание дева' } },
};

assert.deepEqual(gameDisplayInfo(game, 'prod', 'RU'), game.RU);
assert.deepEqual(gameDisplayInfo(game, 'dev', 'RU'), game.devInfo.RU);
assert.deepEqual(gameDisplayInfo(game, 'sketch', 'RU'), game.devInfo.RU);
assert.deepEqual(gameDisplayInfo({ RU: game.RU, devInfo: null }, 'dev', 'RU'), game.RU);
assert.deepEqual(gameDisplayInfo(game, 'dev', 'EN'), {});

const emptyDev = { ...game, devInfo: { RU: { name: 'Дев', description: '' } } };
assert.equal(gameDisplayInfo(emptyDev, 'dev', 'RU').description, '');

console.log('OK: gameDisplayInfo tier mapping');
