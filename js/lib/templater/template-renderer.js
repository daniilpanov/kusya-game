export class TemplateRenderer {
    static isValid(root) {
        return !!root?.querySelector?.('template[data-template]');
    }

    constructor(root, { requiredSlots = [], typeText = null } = {}) {
        if (!TemplateRenderer.isValid(root))
            throw new Error('Template must be a <template data-template> with data-slot slots');

        this.typeText = typeText;
        this.isValid = true;

        const templateElement = root.querySelector('template[data-template]');
        this.templateElement = templateElement;
        this.templateContent = templateElement.content;

        for (const name of requiredSlots) {
            if (!this.templateContent?.querySelector(`[data-slot="${name}"]`))
                throw new Error(`Template is missing required data-slot "${name}"`);
        }
    }

    render(data = {}) {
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
}
