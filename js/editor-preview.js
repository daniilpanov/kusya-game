// Live stage preview for editor adapters: a scaled 16:9 box that reuses the
// real game DOM structure, templates and css so previews match the actual game.
// Geometry comes from js/lib/layout/anchor.js — the same math the runtime uses.

import { computeAnchorStyles } from '#/lib/layout/anchor.js';
import { parsePersonSprite } from '#/lib/scene/drag-binding.js';
import { TemplateRenderer } from '#/lib/templater/template-renderer.js';
import { Utils } from '#/utils.js';

const templateDocCache = new Map(); // url -> parsed Document
const rendererCache = new Map(); // url -> TemplateRenderer|null (null when the file has no template element)

async function fetchTemplateDocument(url) {
    if (!templateDocCache.has(url)) {
        const text = await (await Utils.fetch(url)).text();
        templateDocCache.set(url, new DOMParser().parseFromString(text, 'text/html'));
    }
    return templateDocCache.get(url);
}

// Templates render through the same TemplateRenderer the game uses
// (one slot-filling implementation, typer stays off in previews).
async function getRenderer(url) {
    if (!rendererCache.has(url)) {
        const doc = await fetchTemplateDocument(url);
        rendererCache.set(url, TemplateRenderer.isValid(doc) ? new TemplateRenderer(doc) : null);
    }
    return rendererCache.get(url);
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

        setBackground(url, style) {
            background.innerHTML = '';
            if (!url)
                return;
            const img = document.createElement('img');
            img.src = url;
            if (style)
                Object.assign(img.style, style);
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
        // person in array order. showSprite keeps clearing-all.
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

            const renderer = await getRenderer(dialogTemplateURL);
            if (!renderer)
                return;

            dialogue.innerHTML = '';
            dialogue.appendChild(renderer.render({ author: author ?? '', text: text ?? '' }));
            activateDialog(true);
        },

        async showChoices({ author, text, choices, choiceKey = '' }) {
            if (!choicesTemplateURL)
                return;

            const renderer = await getRenderer(choicesTemplateURL);
            if (!renderer)
                return;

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
        },

        async showTitle(title) {
            if (!titleTemplateURL)
                return;

            const renderer = await getRenderer(titleTemplateURL);
            if (!renderer)
                return;

            sceneTitle.innerHTML = '';
            sceneTitle.appendChild(renderer.render({ title: title ?? '' }));
            sceneTitle.classList.remove('inactive');
        },

        hideDialog() {
            dialogue.innerHTML = '';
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

            this.setBackground(resolvers.backgroundUrl?.(snapshot.background) ?? null,
                resolvers.backgroundStyle?.(snapshot.background));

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
