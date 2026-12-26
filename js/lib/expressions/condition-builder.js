// Constructor model for transition conditions: the small, non-programmer
// subset of the expression language — clauses joined by ONE logical
// operator (AND/OR), each clause `operand <comparison> operand` where an
// operand is a variable/stat reference or a literal. Anything richer
// (NOT, parentheses, mixed &&/||, arithmetic in operands, literal on the
// left) is "complex" and stays raw-only. Pure and DOM-free; the graph
// edge inspector renders this model as selects/inputs.

export const COMPARISON_OPS = ['==', '!=', '>', '<', '>=', '<='];
export const JOIN_OPS = ['&&', '||'];

const NUMBER_RE = /^-?\d+(\.\d+)?$/;
const IDENT_RE = /^[A-Za-z_А-Яа-яЁё][A-Za-z0-9_.]*$/;

// Split into tokens outside string literals; returns null on lexical junk.
function tokenize(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (ch === ' ') { i++; continue; }

        if (ch === '"' || ch === "'") {
            const end = expr.indexOf(ch, i + 1);
            if (end === -1)
                return null;
            tokens.push({ type: 'string', value: expr.slice(i + 1, end) });
            i = end + 1;
            continue;
        }

        const two = expr.slice(i, i + 2);
        if (JOIN_OPS.includes(two) || COMPARISON_OPS.includes(two)) {
            tokens.push({ type: 'op', value: two });
            i += 2;
            continue;
        }
        if (ch === '>' || ch === '<') {
            tokens.push({ type: 'op', value: ch });
            i++;
            continue;
        }
        if (ch === '(' || ch === ')')
            return null; // grouping/NOT is complex territory

        if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(expr[i + 1] ?? ''))) {
            let j = i + (ch === '-' ? 1 : 0);
            while (j < expr.length && /[0-9.]/.test(expr[j]))
                j++;
            const raw = expr.slice(i, j);
            if (!NUMBER_RE.test(raw))
                return null;
            tokens.push({ type: 'number', value: raw });
            i = j;
            continue;
        }

        if (/[A-Za-z_А-Яа-яЁё]/.test(ch)) {
            let j = i;
            while (j < expr.length && /[A-Za-z0-9_.]/.test(expr[j]))
                j++;
            tokens.push({ type: 'ident', value: expr.slice(i, j) });
            i = j;
            continue;
        }

        return null; // !, &, |, +, *, /, %, etc. — complex
    }
    return tokens;
}

function parseSourceOperand(token) {
    if (token.type !== 'ident')
        return null;
    if (token.value.startsWith('stats.')) {
        const name = token.value.slice('stats.'.length);
        return name && IDENT_RE.test(name) ? { type: 'source', source: 'stats', name } : null;
    }
    if (token.value === 'true' || token.value === 'false' || token.value === 'null')
        return null;
    return IDENT_RE.test(token.value) ? { type: 'source', source: 'var', name: token.value } : null;
}

function parseAnyOperand(token) {
    const source = parseSourceOperand(token);
    if (source)
        return source;
    if (token.type === 'number')
        return { type: 'literal', kind: 'number', value: token.value };
    if (token.type === 'string')
        return { type: 'literal', kind: 'string', value: token.value };
    if (token.type === 'ident' && (token.value === 'true' || token.value === 'false'))
        return { type: 'literal', kind: 'bool', value: token.value };
    if (token.type === 'ident' && token.value === 'null')
        return { type: 'literal', kind: 'null', value: token.value };
    return null;
}

// -> {ok:true, operator:'&&'|'||'|null, clauses:[{left:{source,name}, op,
//    right:{type:'literal',value}|{type:'source',source,name}}]} | {ok:false}
export function parseConstructorCondition(expr) {
    if (typeof expr !== 'string' || !expr.trim())
        return { ok: false };
    const tokens = tokenize(expr);
    if (!tokens?.length)
        return { ok: false };

    const clauses = [];
    const joinOps = new Set();
    let i = 0;
    while (i < tokens.length) {
        // Either operand may be a literal or a var/stat reference (the
        // constructor UI offers Значение/Переменная/Стат for both sides).
        const left = parseAnyOperand(tokens[i] ?? { type: 'none' });
        const opTok = tokens[i + 1];
        const right = parseAnyOperand(tokens[i + 2] ?? { type: 'none' });
        if (!left || opTok?.type !== 'op' || !COMPARISON_OPS.includes(opTok.value) || !right)
            return { ok: false };
        clauses.push({ left, op: opTok.value, right });
        i += 3;
        if (i < tokens.length) {
            const join = tokens[i];
            if (join.type !== 'op' || !JOIN_OPS.includes(join.value))
                return { ok: false };
            joinOps.add(join.value);
            i++;
            if (i >= tokens.length)
                return { ok: false };
        }
    }
    if (joinOps.size > 1)
        return { ok: false };

    return { ok: true, operator: joinOps.size ? [...joinOps][0] : null, clauses };
}

const renderOperand = operand => operand.source
    ? (operand.source === 'stats' ? `stats.${operand.name}` : operand.name)
    : renderLiteral(operand);

function renderLiteral(operand) {
    const value = String(operand.value ?? '');
    const kind = operand.kind
        ?? (NUMBER_RE.test(value) || ['true', 'false', 'null'].includes(value) ? 'number' : 'string');
    if (kind !== 'string')
        return value;
    if (!value.includes('"'))
        return `"${value}"`;
    if (!value.includes("'"))
        return `'${value}'`;
    throw new Error('Значение содержит оба типа кавычек');
}

// model: {operator:'&&'|'||', clauses:[...]} -> expression string.
// Throws on an unrenderable literal (both quote kinds inside).
export function buildCondition(model) {
    const operator = model.operator === '||' ? '||' : '&&';
    return model.clauses.map(clause =>
        `${renderOperand(clause.left)} ${clause.op} ${renderOperand(clause.right)}`,
    ).join(` ${operator} `);
}

export function isConstructorCondition(expr) {
    return parseConstructorCondition(expr).ok;
}
