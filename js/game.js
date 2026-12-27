import { ExpressionsParser } from '#/lib/expressions/expressions.js';
import { TemplateRenderer } from '#/lib/templater/template-renderer.js';
import { Utils } from '#/utils.js';
import { PersonController } from '#/person.js';
import { SceneController } from '#/scene.js';
import { createHandlersMap } from '#/actions.js';
import { TyperExtension } from '#/typer-extension.js';
import { saveProgress, loadProgress, clearProgress } from '#/lib/save/progress-save.js';

export class Game {
    lang = "RU";

    sortedSceneKeys = undefined;
    sceneDescriptors = undefined;
    sceneController = undefined;

    currentSceneKeyIndex = undefined;
    activePersons = [];
    needClickButton = false;

    stats = undefined;
    persons = undefined;
    templates = undefined;
    backgrounds = undefined;

    constructor(gameResource, descriptorUri, bgWrapper, templateWrappers) {
        this.bgWrapper = bgWrapper;
        this.templateWrappers = templateWrappers || {};

        this.gameResource = gameResource;
        this.descriptorUri = descriptorUri;
        this.variables = {};
        this._lastCheckpoint = null;
        this._pendingProgressVisuals = null;

        this.handlersMap = Object.fromEntries(
            Object.entries(createHandlersMap()).map(([key, func]) => ([key, func.bind(this)])),
        );

        const getFromContextCallback = varName => varName.startsWith("stats.") ? this.stats[varName.slice(6)].value : this.variables[varName];
        this.expressionsParser = new ExpressionsParser({ getFromContextCallback });
    }

    async init() {
        // Load descriptor
        const descriptor = await Utils.fetchTOML(this.descriptorUri);

        // Load stats
        const stats = descriptor.stats;
        for (const statsKey in stats) {
            if (typeof stats[statsKey].value === "undefined")
                stats[statsKey].value = 0;
        }
        this.stats = stats;

        // Load templates and its styles
        const templates = {};
        let headInjections = [];
        const parser = new DOMParser();

        for (const templateName in descriptor.templates) {
            const templatePath = descriptor.templates[templateName];
            const res = parser.parseFromString(
                await Utils.fetch(this.gameResource + "/" + templatePath).then(r => r.text()),
                "text/html",
            );

            if (templatePath.endsWith(".css")) {
                const styleEl = document.createElement("style");
                styleEl.innerHTML = res.body.innerHTML;
                headInjections.push(styleEl);
            } else {
                // NOTE: pass the whole Document, not res.body — DOMParser puts
                // <template> elements into <head>, so body-only search misses templates.
                if (!TemplateRenderer.isV2(res))
                    throw new Error(`Template "${templateName}" must be a <template data-template> with data-slot slots`);

                const requiredSlots = { dialog: ['text'], choices: ['items'], sceneTitle: ['title'] }[templateName] ?? [];
                templates[templateName] = new TemplateRenderer(res, {
                    requiredSlots,
                    typeText: (t, el) => TyperExtension.type(t, el),
                });
            }
        }

        this.templates = templates;

        // Load backgrounds
        await Utils.preloadImages(Object.values(descriptor.backgrounds).map(bg => `${this.gameResource}/${bg.src}`));
        const backgrounds = {};

        for (const backgroundKey in descriptor.backgrounds) {
            const bg = descriptor.backgrounds[backgroundKey];
            const img = Utils.imageCache[`${this.gameResource}/${bg.src}`];
            if (!img) continue;

            delete bg.src;
            bg.img = img;
            backgrounds[backgroundKey] = bg;
        }

        this.backgrounds = backgrounds;

        // Load persons
        await Promise.allSettled(
            Object.values(descriptor.persons).map(person => Utils.preloadImages(
                Object.values(person.sprites).map(src => `${this.gameResource}/${src}`)),
            ),
        );
        const persons = {};
        const spriteImages = [];

        for (const personKey in descriptor.persons) {
            const person = descriptor.persons[personKey];
            const sprites = {};

            for (const spriteKey in person.sprites) {
                const img = Utils.imageCache[`${this.gameResource}/${person.sprites[spriteKey]}`]
                if (!img) continue;

                spriteImages.push(img);
                sprites[spriteKey] = img;
            }

            persons[personKey] = new PersonController(person.name, sprites);
        }

        this.persons = persons;

        // Load scenes
        const scenes = {};
        for (const scenesKey in descriptor.scenes)
            scenes[scenesKey] = descriptor.scenes[scenesKey][this.lang];

        this.sceneDescriptors = scenes;
        this.sortedSceneKeys = Object.keys(scenes).sort();

        // Resume from a localStorage checkpoint when one exists: load the
        // saved scene, restore variables/stats, and park the cursor just
        // before the saved group so the usual doNextActionsGroup()
        // re-executes exactly that group. The saved visuals are applied
        // later (applyRestoredVisuals): sprite elements join the DOM and
        // get the hidden class only after init() returns, so applying
        // them here would be overwritten and restored persons vanish.
        let restored = false;
        const saved = loadProgress(this.gameResource);
        if (saved && this.sortedSceneKeys.includes(String(saved.sceneKey))) {
            await this.loadSceneByKey(String(saved.sceneKey));
            if (saved.groupIndex < this.sceneController.groups.length) {
                this.variables = { ...saved.variables };
                for (const [statsKey, value] of Object.entries(saved.stats))
                    if (this.stats?.[statsKey])
                        this.stats[statsKey].value = value;
                this._pendingProgressVisuals = saved;
                this.sceneController.currentActionsGroupIndex = saved.groupIndex - 1;
                this._lastCheckpoint = saved;
                restored = true;
            } else {
                clearProgress(this.gameResource);
            }
        }

        if (!restored)
            await this.loadSceneByKeyIndex(0);

        return { headInjections, spriteImages };
    }

    loadSceneByKeyIndex(keyIndex) {
        this.currentSceneKeyIndex = keyIndex;
        return this._loadScene(this.sortedSceneKeys[keyIndex]);
    }

    loadSceneByKey(key) {
        this.currentSceneKeyIndex = this.sortedSceneKeys.indexOf(key);
        return this._loadScene(key);
    }

    async _loadScene(key) {
        const scenePath = this.sceneDescriptors[key];

        if (!scenePath)
            throw new Error(`Scene "${key}" not found in game descriptor`);

        const content = await Utils.fetch(`${this.gameResource}/${scenePath}`).then(res => res.text());

        this.sceneController = new SceneController(
            key,
            content,
            this.handleAction.bind(this),
            undefined,
            (sceneKey, groupIndex) => this._captureCheckpoint(sceneKey, groupIndex),
        );
    }

    // Checkpoint at a group boundary: variables/stats plus the visuals
    // produced by all previous groups. Restoring re-runs this group from
    // exactly this state, so effects are never applied twice.
    _captureCheckpoint(sceneKey, groupIndex) {
        try {
            const backgroundEntry = Object.entries(this.backgrounds ?? {})
                .find(([, bg]) => bg.img === this.bgWrapper?.firstElementChild);

            const persons = {};
            for (const [personId, person] of Object.entries(this.persons ?? {})) {
                const spriteEl = person.currentSprite !== undefined
                    ? person.spritesMap?.[person.currentSprite]
                    : null;
                persons[personId] = {
                    spriteId: person.currentSprite ?? null,
                    x: Number(person.x ?? 0.5),
                    y: Number(person.y ?? 0.5),
                    visible: !!spriteEl && !spriteEl.classList?.contains?.('hidden'),
                };
            }

            this._lastCheckpoint = {
                sceneKey: String(sceneKey),
                groupIndex,
                variables: JSON.parse(JSON.stringify(this.variables ?? {})),
                stats: Object.fromEntries(
                    Object.entries(this.stats ?? {})
                        .map(([key, stat]) => [key, Number(stat?.value)])
                        .filter(([, value]) => Number.isFinite(value))),
                background: backgroundEntry?.[0] ?? null,
                persons,
            };
            saveProgress(this.gameResource, this._lastCheckpoint);
        } catch {
            /* progress saving is best-effort and must never break the game */
        }
    }

    // Apply the deferred checkpoint visuals once the sprites are in the
    // DOM. Idempotent: the pending copy is cleared on first application.
    applyRestoredVisuals() {
        const saved = this._pendingProgressVisuals;
        if (!saved)
            return;
        this._pendingProgressVisuals = null;

        if (saved.background && this.backgrounds?.[saved.background]) {
            this.bgWrapper.innerHTML = "";
            this.bgWrapper.appendChild(this.backgrounds[saved.background].img);
        }

        this.activePersons = [];
        for (const [personId, entry] of Object.entries(saved.persons ?? {})) {
            const person = this.persons?.[personId];
            if (!person)
                continue;

            person.setAnchorPosition(entry.x, entry.y);
            if (entry.spriteId && person.spritesMap?.[entry.spriteId]) {
                person.show(entry.spriteId);
                if (entry.visible)
                    this.activePersons.push(person);
                else
                    person.hide();
            } else {
                person.hide();
            }
        }
    }

    saveProgressNow() {
        if (!this._lastCheckpoint) {
            const groupIndex = this.sceneController?.currentActionsGroupIndex;
            this._captureCheckpoint(
                this.sortedSceneKeys?.[this.currentSceneKeyIndex],
                groupIndex !== undefined && groupIndex >= 0 ? groupIndex : 0,
            );
        }
        return this._lastCheckpoint
            ? saveProgress(this.gameResource, this._lastCheckpoint)
            : false;
    }

    clearProgressSave() {
        this._lastCheckpoint = null;
        clearProgress(this.gameResource);
    }

    handleAction({ name, args }) {
        const handler = this.handlersMap[`action_${name}`];

        if (!handler)
            throw new Error(`Unknown action "${name}"`);

        return handler(args);
    }

    showFatalError(message) {
        console.error('Fatal error:', message);

        let overlay = document.getElementById('fatalErrorOverlay');

        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'fatalErrorOverlay';
            overlay.className = 'error-overlay';
            overlay.innerHTML = `
                <div class="error-overlay-content">
                    <h2>Произошла ошибка</h2>
                    <p class="error-overlay-message"></p>
                    <a class="btn btn-primary" href="index.html">В меню</a>
                </div>
            `;
            document.body.appendChild(overlay);
        }

        overlay.querySelector('.error-overlay-message').textContent = message;
        overlay.style.display = 'flex';
    }

    _isActiveBackgroundProcesses() {
        return TyperExtension.isActiveTypers();
    }

    _interruptActiveBackgroundProcesses() {
        TyperExtension.endTyping();
    }

    _interruptBackgroundProcesses() {
        this._interruptActiveBackgroundProcesses();
        this.needClickButton = false;

        this.templateWrappers.sceneTitle?.classList.add("inactive");
    }

    doActionsGroupByKey(key) {
        this.applyRestoredVisuals();
        this._interruptBackgroundProcesses();
        return this.sceneController.doActionsGroupByKey(key);
    }

    doNextActionsGroup() {
        this.applyRestoredVisuals();
        this._interruptBackgroundProcesses();
        return this.sceneController.doNextActionsGroup();
    }

    tryDoNextActionsGroup(isButtonClicked, { eventChoiceId, eventChoiceVariant } = {}) {
        if (this.needClickButton && !isButtonClicked)
            return;

        if (this._isActiveBackgroundProcesses())
            return this._interruptActiveBackgroundProcesses();

        if (eventChoiceId && eventChoiceVariant)
            this.variables[eventChoiceId] = eventChoiceVariant;

        return this.doNextActionsGroup();
    }
}
