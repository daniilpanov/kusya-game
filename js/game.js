import { ExpressionsParser } from '#/lib/expressions/expressions.js';
import { TemplateRenderer } from '#/lib/templater/template-renderer.js';
import { Utils } from '#/utils.js';
import { PersonController } from '#/person.js';
import { SceneController } from '#/scene.js';
import { createHandlersMap } from '#/actions.js';
import { TyperExtension } from '#/typer-extension.js';
import { saveProgress, loadProgress, clearProgress } from '#/lib/save/progress-save.js';
import { ResourceManager } from '#/resource-manager.js';
import { ScriptModuleLoader } from '#/scripts/script-module.js';
import { ScriptRunner } from '#/scripts/script-runner.js';
import { backgroundStyle, isPortraitViewport, pickBackgroundImage } from '#/lib/layout/background-style.js';
import { orderedSceneKeys } from '#/lib/scene/scene-order.js';

export class Game {
    lang = "RU";

    orderedSceneKeys = undefined;
    sceneDescriptors = undefined;
    sceneController = undefined;

    currentSceneKeyIndex = undefined;
    activePersons = [];
    needClickButton = false;

    stats = undefined;
    persons = undefined;
    templates = undefined;
    backgrounds = undefined;
    resources = undefined;
    scriptRunner = undefined;

    constructor(gameResource, descriptorUri, bgWrapper, templateWrappers) {
        this.bgWrapper = bgWrapper;
        this.templateWrappers = templateWrappers || {};

        this.gameResource = gameResource;
        this.descriptorUri = descriptorUri;
        this.variables = {};
        this._lastCheckpoint = null;
        this._pendingProgressVisuals = null;
        this._scriptLoader = new ScriptModuleLoader();
        this._scriptModules = new Map();
        this._scriptCheckpointStates = {};
        this._actionContext = null;
        this._generatedRunSeq = 0;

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

        // Resource manager over the descriptor, shared with embedded
        // scripts as ctx.resources. All registered scripts are loaded
        // and validated up front: a broken module is a fatal load error,
        // not a surprise in the middle of a playthrough.
        this.resources = new ResourceManager({
            gameResource: this.gameResource,
            descriptor,
            lang: this.lang,
            scriptLoader: this._scriptLoader,
        });
        for (const scriptId of Object.keys(descriptor.scripts ?? {})) {
            try {
                this._scriptModules.set(scriptId, await this.resources.loadScriptModuleById(scriptId));
            } catch (error) {
                throw new Error(`Script "${scriptId}" is invalid: ${error.message}`);
            }
        }
        this.scriptRunner = new ScriptRunner({
            game: this,
            resources: this.resources,
            layerElement: this.templateWrappers.scriptLayer
                ?? (typeof document !== 'undefined' ? document.getElementById('scriptLayer') : null),
            resolveModule: scriptId => {
                const mod = this._scriptModules.get(scriptId);
                if (!mod)
                    throw new Error(`Script "${scriptId}" not found`);
                return mod;
            },
            getRestoredState: runId => {
                const slot = this._scriptCheckpointStates?.[runId];
                return slot ? JSON.parse(JSON.stringify(slot.state)) : null;
            },
            persistState: (runId, scriptId, state) => this._persistScriptState(runId, scriptId, state),
            clearState: runId => this._clearScriptState(runId),
        });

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
                if (!TemplateRenderer.isValid(res))
                    throw new Error(`Template "${templateName}" must be a <template data-template> with data-slot slots`);

                const requiredSlots = { dialog: ['text'], choices: ['items'], sceneTitle: ['title'] }[templateName] ?? [];
                templates[templateName] = new TemplateRenderer(res, {
                    requiredSlots,
                    typeText: (t, el) => TyperExtension.type(t, el),
                });
            }
        }

        this.templates = templates;

        // Load backgrounds (regular + optional portrait variant; both are
        // preloaded in this sketch — lazy loading is a follow-up).
        await Utils.preloadImages(Object.values(descriptor.backgrounds)
            .flatMap(bg => [bg.src, bg.portrait_src].filter(Boolean)
                .map(path => `${this.gameResource}/${path}`)));
        const backgrounds = {};

        for (const backgroundKey in descriptor.backgrounds) {
            const bg = descriptor.backgrounds[backgroundKey];
            const img = Utils.imageCache[`${this.gameResource}/${bg.src}`];
            if (!img) continue;

            bg.portraitImg = bg.portrait_src
                ? Utils.imageCache[`${this.gameResource}/${bg.portrait_src}`] ?? null
                : null;
            delete bg.src;
            delete bg.portrait_src;
            bg.img = img;
            backgrounds[backgroundKey] = bg;
        }

        this.backgrounds = backgrounds;
        this._backgroundMedia = window.matchMedia?.('(max-aspect-ratio: 1/1)');
        this._backgroundMedia?.addEventListener?.('change', () => this._applyCurrentBackground());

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
        this.orderedSceneKeys = orderedSceneKeys(scenes);

        // Resume from a localStorage checkpoint when one exists: load the
        // saved scene, restore variables/stats, and park the cursor just
        // before the saved group so the usual doNextActionsGroup()
        // re-executes exactly that group. The saved visuals are applied
        // later (applyRestoredVisuals): sprite elements join the DOM and
        // get the hidden class only after init() returns, so applying
        // them here would be overwritten and restored persons vanish.
        let restored = false;
        const saved = loadProgress(this.gameResource);
        if (saved && this.orderedSceneKeys.includes(String(saved.sceneKey))) {
            await this.loadSceneByKey(String(saved.sceneKey));
            if (saved.groupIndex < this.sceneController.groups.length) {
                this.variables = { ...saved.variables };
                for (const [statsKey, value] of Object.entries(saved.stats))
                    if (this.stats?.[statsKey])
                        this.stats[statsKey].value = value;
                this._pendingProgressVisuals = saved;
                this._scriptCheckpointStates = JSON.parse(JSON.stringify(saved.scripts ?? {}));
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
        return this._loadScene(this.orderedSceneKeys[keyIndex]);
    }

    loadSceneByKey(key) {
        this.currentSceneKeyIndex = this.orderedSceneKeys.indexOf(key);
        return this._loadScene(key);
    }

    // A new scene starts from a clean stage (mirrors the editor's
    // per-scene stage-state): hide everyone and forget sprite/anchor,
    // so characters from the previous scene cannot leak into it.
    _resetStagePersons() {
        for (const person of Object.values(this.persons ?? {})) {
            person.hide();
            person.currentSprite = undefined;
            person.x = 0.5;
            person.y = 0.5;
        }
    }

    async _loadScene(key) {
        // Replacing the scene ends any running embedded script.
        this.scriptRunner?.teardown();
        this._resetStagePersons();

        const scenePath = this.sceneDescriptors[key];

        if (!scenePath)
            throw new Error(`Scene "${key}" not found in game descriptor`);

        const content = await Utils.fetch(`${this.gameResource}/${scenePath}`).then(res => res.text());

        this.sceneController = new SceneController(
            key,
            content,
            this.handleAction.bind(this),
            undefined,
            (sceneKey, groupIndex) => this._onGroupStart(sceneKey, groupIndex),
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
                scripts: JSON.parse(JSON.stringify(this._scriptCheckpointStates ?? {})),
            };
            saveProgress(this.gameResource, this._lastCheckpoint);
        } catch {
            /* progress saving is best-effort and must never break the game */
        }
    }

    // Group boundary: checkpoint the state produced by previous groups,
    // then clear overlays. An overlay lives only within the group that
    // rendered it, so the next group — visual, state-only or a long
    // blocking action such as runScript — never inherits the previous
    // beat. A visual rendered by the new group re-activates its
    // container in the same tick, so consecutive phrases type into the
    // same box without a jump. Checkpoint restore already starts with
    // empty overlays, which keeps live and restored states identical.
    _onGroupStart(sceneKey, groupIndex) {
        this._captureCheckpoint(sceneKey, groupIndex);
        this._clearOverlays();
    }

    _clearOverlays() {
        const { dialog, choices, sceneTitle } = this.templateWrappers ?? {};
        dialog?.classList.remove("active");
        choices?.classList.remove("active");
        sceneTitle?.classList.add("inactive");
        if (dialog)
            dialog.innerHTML = "";
        if (choices)
            choices.innerHTML = "";
        if (sceneTitle)
            sceneTitle.innerHTML = "";
    }

    // Re-applies the current background, picking the portrait variant on
    // portrait viewports (sketch: also called on aspect-ratio changes).
    _applyCurrentBackground() {
        const background = this.backgrounds?.[this._currentBackgroundKey];
        if (!background)
            return;
        const img = pickBackgroundImage(background, isPortraitViewport());
        if (!img)
            return;
        Object.assign(img.style ??= {}, backgroundStyle(background));
        this.bgWrapper.innerHTML = "";
        this.bgWrapper.appendChild(img);
    }

    // Apply the deferred checkpoint visuals once the sprites are in the
    // DOM. Idempotent: the pending copy is cleared on first application.
    applyRestoredVisuals() {
        const saved = this._pendingProgressVisuals;
        if (!saved)
            return;
        this._pendingProgressVisuals = null;

        if (saved.background && this.backgrounds?.[saved.background]) {
            this._currentBackgroundKey = saved.background;
            Game.prototype._applyCurrentBackground.call(this);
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

    // Live script-state slots: ctx.save() writes here and re-persists the
    // current checkpoint immediately, so a reload mid-script resumes the
    // script even though its group has not finished yet.
    _syncScriptStatesIntoCheckpoint() {
        if (this._lastCheckpoint)
            this._lastCheckpoint.scripts = JSON.parse(JSON.stringify(this._scriptCheckpointStates ?? {}));
    }

    _persistScriptState(runId, scriptId, state) {
        this._scriptCheckpointStates[runId] = { scriptId, state };
        this._syncScriptStatesIntoCheckpoint();
        if (this._lastCheckpoint)
            saveProgress(this.gameResource, this._lastCheckpoint);
    }

    _clearScriptState(runId) {
        if (!(runId in (this._scriptCheckpointStates ?? {})))
            return;
        delete this._scriptCheckpointStates[runId];
        this._syncScriptStatesIntoCheckpoint();
        if (this._lastCheckpoint)
            saveProgress(this.gameResource, this._lastCheckpoint);
    }

    async _runEmbeddedScript(scriptId, args = []) {
        if (!this.scriptRunner)
            throw new Error('Embedded script runner is not initialized');

        // Deterministic runId from the scene position, so a restored
        // checkpoint finds this exact slot when the group re-executes.
        // Programmatic calls (from another script) get a generated id.
        const context = this._actionContext;
        const runId = context?.sceneKey !== undefined
            ? `${context.sceneKey}:${context.groupKey}:${context.actionIndex}`
            : `generated:${scriptId}:${++this._generatedRunSeq}`;

        await this.scriptRunner.start({ scriptId, runId, args });

        // A finished script takes its checkpoint slot with it, and the
        // next checkpoint would normally land only at the next group —
        // until then a reload would replay the whole (script) group.
        // When the script was the group's last action and the scene did
        // not jump away meanwhile, capture that next boundary right now
        // with the already-current visuals/variables/stats.
        const sc = this.sceneController;
        if (context?.sceneKey !== undefined && sc && sc.sceneKey === context.sceneKey) {
            const groupIndex = sc.groupIndexMap?.[String(context.groupKey)];
            const group = groupIndex !== undefined ? sc.groups?.[groupIndex] : undefined;
            if (group
                && sc.currentActionsGroupIndex === groupIndex
                && context.actionIndex === group.actions.length - 1
                && groupIndex + 1 < sc.groups.length)
                this._captureCheckpoint(sc.sceneKey, groupIndex + 1);
        }
    }

    saveProgressNow() {
        if (!this._lastCheckpoint) {
            const groupIndex = this.sceneController?.currentActionsGroupIndex;
            this._captureCheckpoint(
                this.orderedSceneKeys?.[this.currentSceneKeyIndex],
                groupIndex !== undefined && groupIndex >= 0 ? groupIndex : 0,
            );
        } else {
            this._syncScriptStatesIntoCheckpoint();
        }
        return this._lastCheckpoint
            ? saveProgress(this.gameResource, this._lastCheckpoint)
            : false;
    }

    clearProgressSave() {
        this.scriptRunner?.teardown();
        this._scriptCheckpointStates = {};
        this._lastCheckpoint = null;
        clearProgress(this.gameResource);
    }

    async handleAction({ name, args }, context = undefined) {
        const handler = this.handlersMap[`action_${name}`];

        if (!handler)
            throw new Error(`Unknown action "${name}"`);

        const previousContext = this._actionContext;
        this._actionContext = context ?? null;
        try {
            return await handler(args);
        } finally {
            this._actionContext = previousContext;
        }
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
        // Advancing past the last group of the last scene finishes the
        // game like end(): games without an explicit final end() (older
        // scaffolds, imported games) must not dead-end on the final
        // click. The cursor checks keep scene entry (index -1, e.g. via
        // _switchToScene) and empty scenes unaffected.
        const groups = this.sceneController.groups;
        const atLastGroup = groups.length > 0
            && this.sceneController.currentActionsGroupIndex >= groups.length - 1;
        const atLastScene = this.currentSceneKeyIndex >= (this.orderedSceneKeys?.length ?? 1) - 1;
        if (atLastGroup && atLastScene) {
            this.clearProgressSave();
            window.location.href = `/?finished=${this.gameResource}`;
            return;
        }
        return this.sceneController.doNextActionsGroup();
    }

    tryDoNextActionsGroup(isButtonClicked, { eventChoiceId, eventChoiceVariant } = {}) {
        // While an embedded script runs it owns all clicks on the stage.
        if (this.scriptRunner?.isActive())
            return;

        if (this.needClickButton && !isButtonClicked)
            return;

        const hasChoice = !!(eventChoiceId && eventChoiceVariant);

        // A click while text is typing only finishes the typing — except a
        // choice-button click, which must not be swallowed: buttons are
        // already visible while the question types, so store the variant
        // and advance instead of silently dropping the selection.
        if (this._isActiveBackgroundProcesses()) {
            this._interruptActiveBackgroundProcesses();
            if (!hasChoice)
                return;
        }

        if (hasChoice)
            this.variables[eventChoiceId] = eventChoiceVariant;

        return this.doNextActionsGroup();
    }
}
