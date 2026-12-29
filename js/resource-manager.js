// Game asset access for embedded scripts (and the engine itself).
//
// Assets are addressed two ways, both returning the same cached objects:
//   by path — relative to the game root: 'bg/bg1.png', 'misc/coin.png'
//   by id   — through the descriptor: backgrounds by id, sprites as
//             'vi.smile' (person.emotion, the .act syntax), scripts and
//             scenes by id, templates by slot
// Loads are cached per resolved URL (images share the Utils.imageCache
// used by the engine preload); audio/video/JSON/text have no descriptor
// registry (misc/ uploads are not registered), so they are ByPath-only.

import { Utils } from '#/utils.js';
import { ScriptModuleLoader } from '#/scripts/script-module.js';

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'];
const AUDIO_EXTS = ['mp3', 'ogg', 'wav', 'm4a'];
const VIDEO_EXTS = ['mp4', 'webm'];

export function normalizeAssetPath(path) {
    const fail = () => { throw new Error(`Invalid asset path "${path}"`); };

    if (typeof path !== 'string' || path.trim() === '')
        fail();
    if (path.startsWith('/') || path.startsWith('//') || path.includes('\\')
        || /^[a-z][a-z0-9+.-]*:/i.test(path))
        fail();

    const segments = path.split('/').filter(segment => segment !== '' && segment !== '.');
    if (segments.length === 0 || segments.some(segment => segment === '..'))
        fail();

    return segments.join('/');
}

export class ResourceManager {
    constructor({
        gameResource = '',
        descriptor = {},
        lang = 'RU',
        scriptLoader = null,
        loadImageFn = null,
        createAudio = null,
        createVideo = null,
        fetchTextFn = null,
    } = {}) {
        this.gameResource = String(gameResource).replace(/\/+$/, '');
        this.lang = lang;
        this._scriptLoader = scriptLoader ?? new ScriptModuleLoader();
        this._loadImage = loadImageFn ?? (url => Utils.loadImage(url));
        this._createAudio = createAudio;
        this._createVideo = createVideo;
        this._fetchText = fetchTextFn ?? (async url => (await Utils.fetch(url)).text());

        this._backgrounds = new Map();
        this._backgroundPortraits = new Map();
        for (const [id, bg] of Object.entries(descriptor.backgrounds ?? {})) {
            if (typeof bg?.src === 'string')
                this._backgrounds.set(id, bg.src);
            if (typeof bg?.portrait_src === 'string')
                this._backgroundPortraits.set(id, bg.portrait_src);
        }

        this._persons = new Map();
        for (const [id, person] of Object.entries(descriptor.persons ?? {})) {
            const sprites = new Map();
            for (const [emotion, src] of Object.entries(person?.sprites ?? {}))
                if (typeof src === 'string')
                    sprites.set(emotion, src);
            this._persons.set(id, { name: person?.name ?? id, sprites });
        }

        this._scripts = new Map();
        for (const [id, path] of Object.entries(descriptor.scripts ?? {}))
            if (typeof path === 'string')
                this._scripts.set(id, path);

        this._scenes = new Map();
        for (const [id, scene] of Object.entries(descriptor.scenes ?? {}))
            if (typeof scene?.[lang] === 'string')
                this._scenes.set(id, scene[lang]);

        this._templates = new Map();
        for (const [slot, path] of Object.entries(descriptor.templates ?? {}))
            if (typeof path === 'string')
                this._templates.set(slot, path);

        this._cache = new Map();
    }

    _cached(type, url, factory) {
        const key = `${type}:${url}`;
        const existing = this._cache.get(key);
        if (existing)
            return existing;

        const promise = Promise.resolve().then(factory);
        promise.catch(() => {
            if (this._cache.get(key) === promise)
                this._cache.delete(key);
        });
        this._cache.set(key, promise);
        return promise;
    }

    // --- ByPath ---

    url(path) {
        return `${this.gameResource}/${normalizeAssetPath(path)}`;
    }

    urlByPath(path) {
        return this.url(path);
    }

    loadImageByPath(path, { clone = false } = {}) {
        const url = this.url(path);
        const loaded = this._cached('image', url, () => this._loadImage(url));
        return clone ? loaded.then(img => img.cloneNode(true)) : loaded;
    }

    loadAudioByPath(path, { clone = false } = {}) {
        const url = this.url(path);
        const loaded = this._cached('audio', url, () => {
            if (this._createAudio)
                return this._createAudio(url);
            const audio = new Audio(url);
            audio.preload = 'auto';
            return audio;
        });
        return clone ? loaded.then(el => el.cloneNode(true)) : loaded;
    }

    loadVideoByPath(path, { clone = false } = {}) {
        const url = this.url(path);
        const loaded = this._cached('video', url, () => {
            if (this._createVideo)
                return this._createVideo(url);
            const video = document.createElement('video');
            video.src = url;
            video.preload = 'auto';
            return video;
        });
        return clone ? loaded.then(el => el.cloneNode(true)) : loaded;
    }

    loadTextByPath(path) {
        const url = this.url(path);
        return this._cached('text', url, () => this._fetchText(url));
    }

    async loadJSONByPath(path) {
        const text = await this.loadTextByPath(path);
        try {
            return JSON.parse(text);
        } catch (error) {
            throw new Error(`Invalid JSON in "${path}": ${error.message}`);
        }
    }

    loadScriptModuleByPath(path) {
        return this._scriptLoader.load(this.url(path), path);
    }

    // Load many assets; the loader is inferred from the file extension.
    // Resolves with Promise.allSettled results (never rejects as a whole).
    preloadByPath(paths) {
        return Promise.allSettled((paths ?? []).map(path => Promise.resolve().then(() => {
            const ext = String(path).toLowerCase().split('.').pop();
            if (IMAGE_EXTS.includes(ext))
                return this.loadImageByPath(path);
            if (AUDIO_EXTS.includes(ext))
                return this.loadAudioByPath(path);
            if (VIDEO_EXTS.includes(ext))
                return this.loadVideoByPath(path);
            if (ext === 'json')
                return this.loadJSONByPath(path);
            return this.loadTextByPath(path);
        })));
    }

    // --- ById (descriptor resolution, then the ByPath loaders) ---

    backgroundPathById(id, portrait = false) {
        const path = this._backgrounds.get(String(id));
        if (!path)
            throw new Error(`Background "${id}" not found`);
        return portrait ? this._backgroundPortraits.get(String(id)) ?? path : path;
    }

    spritePathById(personSprite) {
        const text = String(personSprite);
        const dot = text.indexOf('.');
        if (dot <= 0 || dot === text.length - 1)
            throw new Error(`Sprite "${text}" must be "person.emotion"`);
        const personId = text.slice(0, dot);
        const emotion = text.slice(dot + 1);
        const path = this._persons.get(personId)?.sprites.get(emotion);
        if (!path)
            throw new Error(`Sprite "${emotion}" not found for person "${personId}"`);
        return path;
    }

    scriptPathById(id) {
        const path = this._scripts.get(String(id));
        if (!path)
            throw new Error(`Script "${id}" not found`);
        return path;
    }

    scenePathById(key) {
        const path = this._scenes.get(String(key));
        if (!path)
            throw new Error(`Scene "${key}" not found`);
        return path;
    }

    templatePathById(slot) {
        const path = this._templates.get(String(slot));
        if (!path)
            throw new Error(`Template "${slot}" not found`);
        return path;
    }

    backgroundUrlById(id, portrait = false) {
        return this.url(this.backgroundPathById(id, portrait));
    }

    spriteUrlById(personSprite) {
        return this.url(this.spritePathById(personSprite));
    }

    scriptUrlById(id) {
        return this.url(this.scriptPathById(id));
    }

    sceneUrlById(key) {
        return this.url(this.scenePathById(key));
    }

    templateUrlById(slot) {
        return this.url(this.templatePathById(slot));
    }

    urlById(kind, id, portrait = false) {
        switch (kind) {
            case 'background': return this.backgroundUrlById(id, portrait);
            case 'sprite': return this.spriteUrlById(id);
            case 'script': return this.scriptUrlById(id);
            case 'scene': return this.sceneUrlById(id);
            case 'template': return this.templateUrlById(id);
            default: throw new Error(`Unknown asset kind "${kind}"`);
        }
    }

    loadImageById(ref, options = {}) {
        const { portrait = false, ...rest } = options;
        const text = String(ref);
        const path = text.includes('.') ? this.spritePathById(text) : this.backgroundPathById(text, portrait);
        return this.loadImageByPath(path, rest);
    }

    loadScriptModuleById(id) {
        return this.loadScriptModuleByPath(this.scriptPathById(id));
    }

    // --- Catalogs (descriptor entries as {id, path}) ---

    backgrounds() {
        return [...this._backgrounds.entries()].map(([id, path]) => ({ id, path }));
    }

    persons() {
        return [...this._persons.entries()].map(([id, person]) => ({
            id,
            name: person.name,
            sprites: [...person.sprites.entries()].map(([spriteId, path]) => ({ id: spriteId, path })),
        }));
    }

    scripts() {
        return [...this._scripts.entries()].map(([id, path]) => ({ id, path }));
    }

    scenes() {
        return [...this._scenes.entries()].map(([id, path]) => ({ id, path }));
    }

    templates() {
        return [...this._templates.entries()].map(([id, path]) => ({ id, path }));
    }
}
