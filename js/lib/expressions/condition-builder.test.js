import { strict as assert } from 'assert';
import {
    parseConstructorCondition,
    buildCondition,
    isConstructorCondition,
} from '#/lib/expressions/condition-builder.js';

const roundtrip = expr => {
    const parsed = parseConstructorCondition(expr);
    assert.equal(parsed.ok, true, `expected constructor-fit: ${expr}`);
    return buildCondition(parsed);
};

// single clause, literals on the right
assert.equal(roundtrip('ans1 == "4"'), 'ans1 == "4"');
assert.equal(roundtrip("ans1 != '4'"), 'ans1 != "4"');
assert.equal(roundtrip('score > 5'), 'score > 5');
assert.equal(roundtrip('score >= -2.5'), 'score >= -2.5');
assert.equal(roundtrip('flag == true'), 'flag == true');

// same join operator everywhere
assert.equal(roundtrip('score > 5 && score < 10'), 'score > 5 && score < 10');
assert.equal(roundtrip('a == 1 || b == 2 || c == 3'), 'a == 1 || b == 2 || c == 3');

// literal on the left is constructor-fit too
assert.equal(roundtrip('5 < score'), '5 < score');
assert.equal(roundtrip('"да" == ans1'), '"да" == ans1');

// stats on either side
assert.deepEqual(parseConstructorCondition('stats.alive > bonus'), {
    ok: true,
    operator: null,
    clauses: [{
        left: { type: 'source', source: 'stats', name: 'alive' },
        op: '>',
        right: { type: 'source', source: 'var', name: 'bonus' },
    }],
});
assert.equal(roundtrip('score > stats.alive'), 'score > stats.alive');

// operator inside a string literal stays a literal
assert.equal(roundtrip('text == "a && b"'), 'text == "a && b"');

// model -> expression
assert.equal(buildCondition({
    operator: '||',
    clauses: [
        { left: { source: 'var', name: 'score' }, op: '>', right: { type: 'literal', value: '5' } },
        { left: { source: 'stats', name: 'alive' }, op: '<', right: { type: 'source', source: 'var', name: 'bonus' } },
    ],
}), 'score > 5 || stats.alive < bonus');
assert.equal(buildCondition({
    operator: '&&',
    clauses: [{ left: { source: 'var', name: 'ans' }, op: '==', right: { type: 'literal', value: 'да' } }],
}), 'ans == "да"');
assert.throws(() => buildCondition({
    operator: '&&',
    clauses: [{ left: { source: 'var', name: 'x' }, op: '==', right: { type: 'literal', value: `a"b'c` } }],
}));

// complex conditions are NOT constructor-fit
for (const expr of [
    'a > 1 && b < 2 || c > 3',      // mixed && / ||
    '!(score > 2)',                // NOT / parens
    '(score > 2)',                 // parens
    'score + 1 > 5',               // arithmetic operand
    'score ** 2 > 5',              // exponent operand
    'alive',                       // bare variable-clause
    'score > 5 && alive',          // bare clause after join
    'f(score) > 5',                // call-like
    'a & b',                       // bitwise (unsupported everywhere)
    '',
    '   ',
]) {
    assert.equal(isConstructorCondition(expr), false, `expected complex: ${expr}`);
    assert.equal(parseConstructorCondition(expr).ok, false);
}

console.log('All condition-builder tests passed!');
