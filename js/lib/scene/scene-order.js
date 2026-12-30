// Scene order is the descriptor declaration order. Renaming a scene key
// rewrites the key in place in the descriptor, so the declaration order
// (and therefore gotoNextScene chains through it) survives renames —
// unlike a lexical key sort, which moves renamed scenes and orders
// "1", "10", "2" lexically. Note: integer-like keys ("1", "2", "10")
// are ordered ascending by JS object semantics regardless of how they
// were declared.
export function orderedSceneKeys(scenes) {
    return Object.keys(scenes ?? {});
}
