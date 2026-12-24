// Live stage preview for editor adapters: a scaled 16:9 box that reuses the
// real game DOM structure, templates and css so previews match the actual game.
// Geometry comes from js/lib/layout/anchor.js — the same math the runtime uses.

import { computeAnchorStyles } from '#/lib/layout/anchor.js';
import { parsePersonSprite } from '#/lib/scene/drag-binding.js';
import { TemplateRenderer } from '#/lib/templater/template-renderer.js';
import { Utils } from '#/utils.js';

const templateCache = new Map(); // url -> parsed template body element

async function fetchTemplateBody(url) {
    if (!templateCache.has(url)) {
        const text = await (await Utils.fetch(url)).text();
        const parsed = new DOMParser().parseFromString(text, 'text/html');
        // v2 template files wrap their markup in <template>, which the HTML
        // parser places in <head> with contents in .content — unwrap it so
        // clones are real, queryable elements.
        let firstChild = parsed.body.children[0]
            ?? parsed.head.querySelector('template')
            ?? parsed.head.children[0]
            ?? null;
        if (firstChild?.tagName === 'TEMPLATE')
            firstChild = firstChild.content.firstElementChild ?? firstChild;
        templateCache.set(url, firstChild);
    }
    return templateCache.get(url);
}

const templateDocCache = new Map(); // url -> parsed Document
const v2RendererCache = new Map(); // url -> TemplateRenderer|null (null = legacy template)

async function fetchTemplateDocument(url) {
    if (!templateDocCache.has(url)) {
        const text = await (await Utils.fetch(url)).text();
        templateDocCache.set(url, new DOMParser().parseFromString(text, 'text/html'));
    }
    return templateDocCache.get(url);
}

// v2 templates render through the same TemplateRenderer the game uses
// (one slot-filling implementation); legacy templates keep the manual
// [data-bs-injection-key] fill below (typer must stay off in previews).
async function getV2Renderer(url) {
    if (!v2RendererCache.has(url)) {
        const doc = await fetchTemplateDocument(url);
        v2RendererCache.set(url, TemplateRenderer.detect(doc) === 'v2' ? new TemplateRenderer(doc) : null);
    }
    return v2RendererCache.get(url);
}

const styleCache = new Map(); // url -> css text

async function fetchStyleText(url) {
    if (!styleCache.has(url)) {
        const text = await (await Utils.fetch(url)).text();
        // scope per-game selectors under the preview root
        styleCache.set(url, text.replaceAll(/(^|\n)([^\n@{}]+)\{/g,
            (match, prefix, selector) => `${prefix}.stage-preview ${selector.trim()}{`));
    }
    return styleCache.get(url);
}

// v2 template slots: fill [data-slot="..."] elements from the same data map
// as the legacy [data-bs-injection-key] fill (slots absent from the map are
// left untouched, e.g. choice variant values filled per clone).
const fillSlotValues = (container, values) => {
    if (!container || !values)
        return;
    for (const el of container.querySelectorAll('[data-slot]')) {
        const slot = el.getAttribute('data-slot');
        if (!Object.hasOwn(values, slot))
            continue;
        if (slot === 'text')
            el.removeAttribute('data-bs-injection-type');
        el.textContent = values[slot] ?? '';
    }
};

export async function createStagePreview(context, { width = 560 } = {}) {
    const height = Math.round(width * 9 / 16);

    const root = document.createElement('div');
    root.className = 'stage-preview';
    root.style.width = `${width}px`;
    root.style.height = `${height}px`;

    const background = document.createElement('div');
    background.className = 'scene-background';

    const characters = document.createElement('div');
    characters.className = 'characters-container';

    const dialogue = document.createElement('div');
    dialogue.className = 'dialogue-container';

    const choicesBox = document.createElement('div');
    choicesBox.className = 'choices-container';

    const sceneTitle = document.createElement('div');
    sceneTitle.className = 'scene-title inactive';

    root.append(background, characters, dialogue, choicesBox, sceneTitle);

    // Per-game stylesheet (descriptor.templates.styles), scoped to this preview
    const stylesURL = context?.templates?.styles;
    if (stylesURL) {
        const styleEl = document.createElement('style');
        styleEl.textContent = await fetchStyleText(stylesURL);
        root.prepend(styleEl);
    }

    const dialogTemplateURL = context?.templates?.dialog ?? null;
    const choicesTemplateURL = context?.templates?.choices ?? null;
    const titleTemplateURL = context?.templates?.sceneTitle ?? null;

    const activateDialog = isActive => {
        dialogue.classList.toggle('active', isActive);
        choicesBox.classList.toggle('active', !isActive);
    };

    // live-snapshot overlay tagging: data-live-overlay on the stage root
    // (root.dataset.liveOverlay) plus 'live-overlay-active' on the container
    const overlayContainers = { dialog: dialogue, choice: choicesBox, title: sceneTitle };
    const setLiveOverlay = kind => {
        if (kind)
            root.dataset.liveOverlay = kind;
        else
            delete root.dataset.liveOverlay;
        for (const [name, el] of Object.entries(overlayContainers))
            el.classList.toggle('live-overlay-active', name === kind);
    };

    const stage = {
        root,

        setBackground(url) {
            background.innerHTML = '';
            if (!url)
                return;
            const img = document.createElement('img');
            img.src = url;
            background.appendChild(img);
        },

        clearSprites() {
            characters.innerHTML = '';
        },

        showSprite({ url, x = 0.5, y = 0.5 }) {
            this.clearSprites();
            if (!url)
                return;

            const img = document.createElement('img');
            img.className = 'character';
            img.src = url;

            const styles = computeAnchorStyles(x, y, { width, height });
            if (styles)
                Object.assign(img.style, styles);

            characters.appendChild(img);
        },

        // Multi-person rendering for live snapshots: replaces the sprite
        // layer only (background/dialog untouched), one img per visible
        // person in array order. Legacy showSprite keeps clearing-all.
        showPersons(persons) {
            characters.innerHTML = '';
            for (const person of persons ?? []) {
                if (!person || person.visible === false)
                    continue;

                const img = document.createElement('img');
                img.className = 'character live-sprite';
                if (person.personId != null)
                    img.dataset.personId = person.personId;
                if (person.spriteId != null)
                    img.dataset.spriteId = person.spriteId;
                if (person.url)
                    img.src = person.url;

                const styles = computeAnchorStyles(person.x ?? 0.5, person.y ?? 0.5, { width, height });
                if (styles)
                    Object.assign(img.style, styles);
                img.style.touchAction = 'none';
                img.draggable = false;

                characters.appendChild(img);
            }
        },

        async showDialog({ author, text }) {
            if (!dialogTemplateURL)
                return;

            const renderer = await getV2Renderer(dialogTemplateURL);
            if (renderer) {
                dialogue.innerHTML = '';
                dialogue.appendChild(renderer.render({ author: author ?? '', text: text ?? '' }));
                activateDialog(true);
                return;
            }

            const template = await fetchTemplateBody(dialogTemplateURL);
            if (!template)
                return;

            dialogue.innerHTML = '';
            dialogue.appendChild(template.cloneNode(true));
            activateDialog(true);

            for (const el of dialogue.querySelectorAll('[data-bs-injection-key]')) {
                const key = el.getAttribute('data-bs-injection-key');
                if (key === 'author')
                    el.textContent = author ?? '';
                if (key === 'text') {
                    // plain insertion: skip typer animation in previews
                    el.removeAttribute('data-bs-injection-type');
                    el.textContent = text ?? '';
                }
            }

            fillSlotValues(dialogue, { author: author ?? '', text: text ?? '' });
        },

        async showChoices({ author, text, choices, choiceKey = '' }) {
            if (!choicesTemplateURL)
                return;

            const renderer = await getV2Renderer(choicesTemplateURL);
            if (renderer) {
                choicesBox.innerHTML = '';
                choicesBox.appendChild(renderer.render({
                    author: author ?? '',
                    text: text ?? '',
                    question: text ?? '',
                    choiceKey,
                    choices: choices ?? [],
                }));
                activateDialog(false);

                // preview-only affordance: clicking a variant marks it picked
                for (const btn of choicesBox.querySelectorAll('[data-choice-variant]'))
                    btn.addEventListener('click', () =>
                        [...btn.parentElement?.children ?? []].forEach(child =>
                            child.classList.toggle('picked', child === btn)));
                return;
            }

            const template = await fetchTemplateBody(choicesTemplateURL);
            if (!template)
                return;

            choicesBox.innerHTML = '';
            choicesBox.appendChild(template.cloneNode(true));
            activateDialog(false);

            const variantTemplate = choicesBox.querySelector('[data-bs-injection-callback-id]');
            const box = choicesBox.querySelector('[data-bs-injection-key="choicesList"]');

            for (const el of choicesBox.querySelectorAll('[data-bs-injection-key]')) {
                const key = el.getAttribute('data-bs-injection-key');
                if (key === 'author')
                    el.textContent = author ?? '';
                if (key === 'text')
                    el.textContent = text ?? '';
            }

            fillSlotValues(choicesBox, {
                author: author ?? '',
                text: text ?? '',
                question: text ?? '',
            });

            // v2 choices: [data-slot="items"] holds a per-variant prototype
            // ([data-item-template] or its first element child), cloned per
            // variant. Without it the legacy path below runs unchanged.
            const items = choicesBox.querySelector('[data-slot="items"]');
            if (items) {
                const prototype = items.querySelector('[data-item-template]') ?? items.firstElementChild;
                if (!prototype)
                    return;

                items.innerHTML = '';
                for (const variant of choices ?? []) {
                    const clone = prototype.cloneNode(true);
                    for (const el of [clone, ...clone.querySelectorAll('[data-item-template], [data-bs-injection-callback-id]')]) {
                        el.removeAttribute('data-item-template');
                        el.removeAttribute('data-bs-injection-callback-id');
                    }

                    if (clone.getAttribute('data-slot') === 'value') {
                        clone.textContent = variant;
                    } else {
                        const valueEls = clone.querySelectorAll('[data-slot="value"]');
                        if (valueEls.length)
                            valueEls.forEach(el => { el.textContent = variant; });
                        else if (clone.children.length === 0)
                            clone.textContent = variant;
                    }

                    clone.dataset.choiceVariant = variant;
                    clone.addEventListener('click', () =>
                        [...items.children].forEach(child =>
                            child.classList.toggle('picked', child === clone)));
                    items.appendChild(clone);
                }
                return;
            }

            if (!box || !variantTemplate)
                return;

            box.innerHTML = '';
            for (const variant of choices ?? []) {
                const btn = variantTemplate.cloneNode(true);
                btn.removeAttribute('data-bs-injection-callback-id');
                btn.textContent = variant;
                btn.addEventListener('click', () =>
                    [...box.children].forEach(child =>
                        child.classList.toggle('picked', child === btn)));
                box.appendChild(btn);
            }
        },

        hideDialog() {
            dialogue.innerHTML = '';
        },

        async showTitle(title) {
            if (!titleTemplateURL)
                return;

            const renderer = await getV2Renderer(titleTemplateURL);
            if (renderer) {
                sceneTitle.innerHTML = '';
                sceneTitle.appendChild(renderer.render({ title: title ?? '' }));
                sceneTitle.classList.remove('inactive');
                return;
            }

            const template = await fetchTemplateBody(titleTemplateURL);
            if (!template)
                return;

            sceneTitle.innerHTML = '';
            sceneTitle.appendChild(template.cloneNode(true));
            sceneTitle.classList.remove('inactive');

            for (const el of sceneTitle.querySelectorAll('[data-bs-injection-key]'))
                if (el.getAttribute('data-bs-injection-key') === 'title')
                    el.textContent = title ?? '';

            fillSlotValues(sceneTitle, { title: title ?? '' });
        },

        hideTitle() {
            sceneTitle.classList.add('inactive');
        },

        hideChoices() {
            choicesBox.innerHTML = '';
            activateDialog(true);
        },

        // Render a live stage snapshot produced by the stage-state reducer:
        // state = { background, persons: {id: {spriteId,x,y,visible}}, overlay }
        // resolve = { backgroundUrl(key), spriteUrl(personId,spriteId), personName(personId) }
        // Resolves when the (async template) overlay has been rendered.
        async renderSnapshot(state, resolve) {
            const snapshot = state ?? {};
            const resolvers = resolve ?? {};

            this.setBackground(resolvers.backgroundUrl?.(snapshot.background) ?? null);

            this.showPersons(Object.entries(snapshot.persons ?? {}).map(([personId, person]) => {
                const spriteId = person?.spriteId ?? 'default';
                return {
                    personId,
                    spriteId,
                    url: resolvers.spriteUrl?.(personId, spriteId) ?? null,
                    x: person?.x ?? 0.5,
                    y: person?.y ?? 0.5,
                    visible: person?.visible,
                };
            }));

            const overlay = snapshot.overlay ?? null;
            const personNameOf = personSprite => {
                const parsed = parsePersonSprite(personSprite);
                return parsed ? resolvers.personName?.(parsed.personId) : undefined;
            };

            if (overlay?.kind === 'dialog') {
                setLiveOverlay('dialog');
                this.hideChoices();
                this.hideTitle();
                const author = overlay.author ?? personNameOf(overlay.personSprite) ?? '';
                await this.showDialog({ author, text: overlay.text ?? '' });
            } else if (overlay?.kind === 'choice') {
                setLiveOverlay('choice');
                this.hideDialog();
                this.hideTitle();
                const author = overlay.author || personNameOf(overlay.personSprite) || '...';
                await this.showChoices({ author, text: overlay.text ?? '', choices: overlay.choices ?? [], choiceKey: overlay.choiceKey ?? '' });
            } else if (overlay?.kind === 'title') {
                setLiveOverlay('title');
                this.hideDialog();
                this.hideChoices();
                await this.showTitle(overlay.title ?? overlay.text ?? '');
            } else {
                setLiveOverlay(null);
                this.hideDialog();
                this.hideChoices();
                this.hideTitle();
            }
        },
    };

    return stage;
}
