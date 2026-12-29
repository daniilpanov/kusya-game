// EditorContext: descriptor-derived game resources for editor previews
// (persons/sprites/backgrounds/scenes/templates with URLs). Pure mapping
// from the parsed descriptor — everything an editor view may know about
// the game.

const listEntries = table => Object.entries(table ?? {});

export function buildEditorContext(descriptor, gameResource) {
    if (!descriptor)
        return null;

    return {
        gameResource,
        templates: listEntries(descriptor.templates).reduce((acc, [id, path]) => {
            if (path)
                acc[id] = assetURL(gameResource, path);
            return acc;
        }, {}),
        persons: listEntries(descriptor.persons).map(([id, person]) => ({
            id,
            name: person.name ?? id,
            sprites: listEntries(person.sprites).map(([spriteId, src]) => ({
                id: spriteId,
                url: assetURL(gameResource, src),
            })),
        })),
        backgrounds: listEntries(descriptor.backgrounds).map(([id, bg]) => ({
            id,
            url: assetURL(gameResource, bg.src),
            portraitUrl: assetURL(gameResource, bg.portrait_src),
            fit: bg.fit ?? null,
            focusX: bg.focus_x ?? null,
            focusY: bg.focus_y ?? null,
        })),
        scenes: listEntries(descriptor.scenes).map(([id]) => id),
        scripts: listEntries(descriptor.scripts).map(([id, path]) => ({
            id,
            path: path ?? null,
            url: assetURL(gameResource, path),
        })),
    };
}

export function assetURL(gameResource, relativePath) {
    if (!relativePath)
        return null;
    return `${gameResource}/${relativePath}`;
}
