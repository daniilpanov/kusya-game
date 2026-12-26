// Human-readable rendering of transition conditions for non-programmers:
// && -> И, || -> ИЛИ, ! -> НЕ, comparisons -> words, stats.x -> display name.
// Token-aware: operators inside string literals are left untouched, string
// literals are shown in «quotes». Complex/rare operators (bitwise &, |,
// arithmetic) are intentionally NOT rewritten. The result is display-only;
// the raw expression stays the source of truth for editing/evaluation.

const WORD_OPERATORS = [
    ['&&', 'И'],
    ['||', 'ИЛИ'],
    ['==', 'равно'],
    ['!=', 'не равно'],
    ['>=', 'больше или равно'],
    ['<=', 'меньше или равно'],
    ['>', 'больше'],
    ['<', 'меньше'],
];

const isIdentStart = ch => /[A-Za-z_А-Яа-яЁё]/.test(ch);
const isIdentChar = ch => /[A-Za-z0-9_.]/.test(ch);

export function humanizeCondition(expression, { statNames = {} } = {}) {
    if (expression === null || expression === undefined)
        return '';

    const src = String(expression);
    let out = '';
    let quote = null;

    const pushWord = word => {
        out = out.replace(/\s+$/, '');
        out += out ? ` ${word} ` : `${word} `;
    };

    let i = 0;
    while (i < src.length) {
        const ch = src[i];

        if (quote) {
            if (ch === quote) {
                out += '»';
                quote = null;
            } else {
                out += ch;
            }
            i++;
            continue;
        }

        if (ch === '"' || ch === "'") {
            quote = ch;
            out += '«';
            i++;
            continue;
        }

        const wordOp = WORD_OPERATORS.find(([symbol]) => src.startsWith(symbol, i));
        if (wordOp) {
            pushWord(wordOp[1]);
            i += wordOp[0].length;
            while (i < src.length && src[i] === ' ')
                i++;
            continue;
        }

        if (ch === '!') {
            pushWord('НЕ');
            i++;
            while (i < src.length && src[i] === ' ')
                i++;
            continue;
        }

        if (isIdentStart(ch)) {
            let j = i;
            while (j < src.length && isIdentChar(src[j]))
                j++;
            const ident = src.slice(i, j);
            if (ident.startsWith('stats.')) {
                const statName = ident.slice('stats.'.length);
                out += statNames[statName] ?? statName;
            } else {
                out += ident;
            }
            i = j;
            continue;
        }

        out += ch;
        i++;
    }

    return out.replace(/\s+/g, ' ').trim();
}
