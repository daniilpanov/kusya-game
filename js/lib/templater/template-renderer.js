import { Templater } from './templater.js';

export class TemplateRenderer {
    static detect(root) {
        if (!root || typeof root.querySelector !== 'function')
            return null;

        if (root.querySelector('template[data-template]'))
            return 'v2';

        if (root.querySelector('[data-bs-injection-key]'))
            return 'legacy';

        return null;
    }

    constructor(root, { requiredSlots = [], typeText = null } = {}) {
        this.typeText = typeText;
        this.kind = TemplateRenderer.detect(root);
        this.isV2 = this.kind === 'v2';

        const templateElement = root?.querySelector?.('template[data-template]') ?? null;

        if (templateElement) {
            this.kind = 'v2';
            this.isV2 = true;
            this.templateElement = templateElement;
            this.templateContent = templateElement.content;

            for (const name of requiredSlots) {
                if (!this.templateContent?.querySelector(`[data-slot="${name}"]`))
                    throw new Error(`Template is missing required data-slot "${name}"`);
            }

            return;
        }

        this.templateElement = null;
        this.templateContent = null;
        // root may be a Document (legacy root lives under <body>) or an Element
        const legacyBase = root?.querySelector?.('body') ?? root;
        this.legacyRoot = legacyBase?.firstElementChild?.cloneNode(true) ?? null;
    }

    render(data = {}) {
        if (this.kind === 'v2')
            return this.#renderV2(data);

        if (this.kind === 'legacy')
            return this.#renderLegacy(data);

        throw new Error('Template has no <template data-template> or legacy injection keys');
    }

    #renderV2(data) {
        const wrapper = document.createElement('div');
        wrapper.appendChild(this.templateContent.cloneNode(true));

        for (const el of wrapper.querySelectorAll('[data-slot]')) {
            const slot = el.getAttribute('data-slot');

            if (slot === 'items')
                continue;

            const value = data[slot] ?? '';

            if (el.hasAttribute('data-html')) {
                el.innerHTML = String(value);
            } else if (slot === 'text' && this.typeText) {
                this.typeText(String(value), el);
            } else {
                el.textContent = String(value);
            }
        }

        if (Array.isArray(data.choices)) {
            const container = wrapper.querySelector('[data-slot="items"]');
            const prototype = container?.querySelector('[data-item-template]') ?? container?.firstElementChild ?? null;

            if (container && prototype) {
                for (const child of [...container.children])
                    child.remove();

                for (const choice of data.choices) {
                    const clone = prototype.cloneNode(true);
                    clone.removeAttribute('data-item-template');

                    const valueSlot = clone.querySelector?.('[data-slot="value"]') ?? null;
                    if (valueSlot) {
                        valueSlot.textContent = String(choice);
                    } else if (!clone.querySelector?.('*')) {
                        clone.textContent = String(choice);
                    }

                    clone.dataset.choiceVariant = String(choice);
                    clone.dataset.choiceId = String(data.choiceKey ?? '');
                    container.appendChild(clone);
                }
            }
        }

        return wrapper.children.length === 1 ? wrapper.firstElementChild : wrapper;
    }

    #renderLegacy(data) {
        if (!this.legacyRoot)
            throw new Error('Template has no <template data-template> or legacy injection keys');

        const wrapper = document.createElement('div');
        wrapper.appendChild(this.legacyRoot.cloneNode(true));

        new Templater(wrapper).render(data);

        return wrapper.firstElementChild;
    }
}
