// Spec-driven action form for the stage inspector: renders typed fields
// for one action (from ACTION_SPECS) and reports converted args on change.
// Extracted from the removed cards-mode editor; unlike cards it feeds the
// pure editor-fields converters PLAIN {key: string} values (the cards code
// passed DOM elements, which String()-ified to "[object HTMLInputElement]").

import { describeAction } from '#/action-specs.js';
import { argsToFormValues, formValuesToArgs, defaultFormValues, FieldError } from '#/editor-fields.js';

function descriptorSelectOptions(kind, descriptor, ast) {
    const desc = descriptor ?? {};

    switch (kind) {
        case 'person': {
            const options = [];
            for (const [personKey, person] of Object.entries(desc.persons ?? {})) {
                const spriteKeys = ['default',
                    ...Object.keys(person.sprites ?? {}).filter(key => key !== 'default')];
                for (const spriteKey of spriteKeys)
                    options.push({ value: `${personKey}.${spriteKey}`, label: `${person.name || personKey} · ${spriteKey}` });
            }
            return options.length ? options : null;
        }
        case 'background':
            return Object.keys(desc.backgrounds ?? {}).map(key => ({ value: key, label: key }));
        case 'stat':
            return Object.entries(desc.stats ?? {})
                .map(([key, stat]) => ({ value: key, label: stat.name || key }));
        case 'script':
            return Object.keys(desc.scripts ?? {}).map(key => ({ value: key, label: key }));
        case 'sceneTarget':
            return Object.keys(desc.scenes ?? {}).sort()
                .map(key => ({ value: key, label: `Сцена "${key}"` }));
        case 'groupTarget':
            return (ast?.groups ?? []).map(group => ({ value: group.key, label: `[${group.key}]` }));
        default:
            return null;
    }
}

function makeTypedField(fieldSpec, value, onChange, descriptor, ast) {
    const wrap = document.createElement('div');
    wrap.className = 'field-row';

    const label = document.createElement('label');
    label.className = 'field-label';
    label.textContent = fieldSpec.label;
    wrap.appendChild(label);

    let input;
    const options = descriptorSelectOptions(fieldSpec.kind, descriptor, ast);

    if (Array.isArray(options)) {
        input = document.createElement('select');
        input.appendChild(new Option(fieldSpec.optional ? '—' : 'выберите…', ''));
        for (const option of options)
            input.appendChild(new Option(option.label, option.value));
        if (value && !options.some(option => option.value === value))
            input.appendChild(new Option(value, value));
        input.value = value ?? '';
    } else if (fieldSpec.kind === 'textarea') {
        input = document.createElement('textarea');
        input.rows = 2;
        input.value = value ?? '';
    } else if (fieldSpec.kind === 'expression') {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'выражение, напр. score + 1';
        input.title = 'Вычисляется ExpressionsParser: числа, строки, переменные, операторы';
        input.value = value ?? '';
    } else if (fieldSpec.kind === 'bool') {
        input = document.createElement('select');
        input.appendChild(new Option('—', ''));
        input.appendChild(new Option('да', 'true'));
        input.appendChild(new Option('нет', 'false'));
        input.value = value ?? '';
    } else {
        input = document.createElement('input');
        input.type = 'text';
        if (fieldSpec.kind === 'varName')
            input.setAttribute('list', 'varsList');
        input.value = value ?? '';
    }

    input.addEventListener('change', onChange);
    wrap.appendChild(input);
    return { wrap, input };
}

const makeIconBtn = (label, onClick) => {
    const btn = document.createElement('button');
    btn.className = 'icon-btn';
    btn.type = 'button';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
};

// Render the form for `action` into `container`. onChange(newArgs) fires
// with converted args on every valid field change (editor owns the AST
// write + history push). Validation errors show inline in the form.
export function renderActionForm(container, { action, descriptor, ast, onChange }) {
    container.innerHTML = '';

    const spec = describeAction(action.name);
    if (!spec) {
        const hint = document.createElement('div');
        hint.className = 'empty-hint';
        hint.textContent = `Неизвестный экшн "${action.name}" — правка недоступна`;
        container.appendChild(hint);
        return;
    }

    const conversion = argsToFormValues(spec, action.args);
    const values = conversion.ok ? conversion.values : defaultFormValues(spec);

    const errorEl = document.createElement('div');
    errorEl.className = 'action-error';
    if (!conversion.ok)
        errorEl.textContent = 'Не удалось разобрать текущие аргументы — проверьте поля ниже';

    const inputs = {};
    const restContainer = spec.rest ? document.createElement('div') : null;

    const collect = () => {
        try {
            const plainValues = {};
            for (const [key, input] of Object.entries(inputs))
                plainValues[key] = input.value;
            const restValues = restContainer
                ? [...restContainer.querySelectorAll('input')].map(input => input.value)
                : [];
            const args = formValuesToArgs(spec, plainValues, restValues);
            errorEl.textContent = '';
            onChange(args);
        } catch (error) {
            errorEl.textContent = error instanceof FieldError ? error.message : error.message;
        }
    };

    const fieldsBox = document.createElement('div');
    fieldsBox.className = 'action-fields';

    for (const fieldSpec of spec.args ?? []) {
        const fieldRow = makeTypedField(fieldSpec, values[fieldSpec.key], collect, descriptor, ast);
        inputs[fieldSpec.key] = fieldRow.input;
        fieldsBox.appendChild(fieldRow.wrap);
    }

    if (spec.trailingBool) {
        const fieldRow = makeTypedField(
            { ...spec.trailingBool, kind: 'bool' },
            values[spec.trailingBool.key],
            collect,
            descriptor,
            ast,
        );
        inputs[spec.trailingBool.key] = fieldRow.input;
        fieldsBox.appendChild(fieldRow.wrap);
    }

    if (restContainer) {
        const restLabel = document.createElement('div');
        restLabel.className = 'field-label';
        restLabel.textContent = `${spec.rest.label}:`;
        restContainer.className = 'rest-fields';

        const addVariant = value => {
            const wrap = document.createElement('div');
            wrap.className = 'field-row compact';
            const input = document.createElement('input');
            input.type = 'text';
            input.placeholder = 'вариант ответа';
            input.value = value ?? '';
            input.addEventListener('change', collect);
            const del = makeIconBtn('✕', () => { wrap.remove(); collect(); });
            wrap.append(input, del);
            restContainer.appendChild(wrap);
        };

        for (const variant of values[spec.rest.key] ?? [''])
            addVariant(variant);

        const addBtn = document.createElement('button');
        addBtn.className = 'mini-btn';
        addBtn.type = 'button';
        addBtn.textContent = '+ вариант';
        addBtn.addEventListener('click', () => { addVariant(''); collect(); });

        const restBox = document.createElement('div');
        restBox.append(restLabel, restContainer, addBtn);
        fieldsBox.appendChild(restBox);
    }

    container.append(fieldsBox, errorEl);
}
