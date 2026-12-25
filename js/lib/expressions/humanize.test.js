import { strict as assert } from 'assert';
import { humanizeCondition } from '#/lib/expressions/humanize.js';

assert.equal(humanizeCondition('ans1 == "4"'), 'ans1 равно «4»');
assert.equal(humanizeCondition("ans1 != '4'"), 'ans1 не равно «4»');
assert.equal(humanizeCondition('score > 5 && score <= 10'), 'score больше 5 И score меньше или равно 10');
assert.equal(humanizeCondition('score >= 5 || score < 2'), 'score больше или равно 5 ИЛИ score меньше 2');
assert.equal(humanizeCondition('!(score > 2)'), 'НЕ (score больше 2)');
assert.equal(humanizeCondition('!alive'), 'НЕ alive');
assert.equal(humanizeCondition('stats.alive >= 1', { statNames: { alive: 'Живость' } }), 'Живость больше или равно 1');
assert.equal(humanizeCondition('stats.alive >= 1'), 'alive больше или равно 1');

// operators inside string literals are not rewritten
assert.equal(humanizeCondition('text == "a && b"'), 'text равно «a && b»');

// arithmetic and bitwise operators are left as-is
assert.equal(humanizeCondition('score ** 2 > 5'), 'score ** 2 больше 5');
assert.equal(humanizeCondition('a & b'), 'a & b');
assert.equal(humanizeCondition('score + 1 > 5'), 'score + 1 больше 5');

assert.equal(humanizeCondition(''), '');
assert.equal(humanizeCondition(null), '');
assert.equal(humanizeCondition(undefined), '');

console.log('All humanize tests passed!');
