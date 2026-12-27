// Pure sprite anchor math shared by the game runtime and editor previews.
// Coordinates are normalized anchors: x 0=left edge, 1=right edge, 0.5=center;
// y 0=bottom edge, 1=top edge, 0.5=middle. The sprite box is placed by
// normalized position: anchor 0 puts the sprite flush with that edge
// (left/bottom), anchor 1 flush with the opposite edge, 0.5 centers it.
// The position is linear in the anchor, so crossing the center moves the
// sprite smoothly instead of flipping which edge is pinned (the old
// left/right pinning jumped by the full sprite size at x=0.5).

const clamp01 = value => {
    const n = Number(value);
    if (Number.isNaN(n))
        return null; // let callers report invalid input instead of silently moving
    return Math.min(1, Math.max(0, n));
};

export function computeAnchorStyles(x, y, viewport) {
    const vx = clamp01(x);
    const vy = clamp01(y);
    if (vx === null || vy === null)
        return null;

    return {
        // left/top give the anchor point; the translate (percentages of the
        // sprite's own size) shifts the box so the anchor interpolates
        // between flush-left (x=0) and flush-right (x=1) placement.
        left: `${viewport.width * vx}px`,
        right: '',
        top: `${viewport.height * (1 - vy)}px`,
        bottom: '',
        transform: `translate(${-vx * 100}%, ${-(1 - vy) * 100}%)`,
    };
}
