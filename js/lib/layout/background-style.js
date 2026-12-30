// Per-background display style shared by the game runtime and the
// editor preview. Descriptor fields are strings (canonical TOML schema):
//   fit      = "cover" (default) | "contain"
//   focus_x  = 0..1, 0 = left edge, 1 = right edge (default 0.5)
//   focus_y  = 0..1, 0 = top edge, 1 = bottom edge (default 0.5)

const clamp01 = (value, fallback) => {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

export function backgroundStyle(bg) {
    return {
        objectFit: bg?.fit === 'contain' ? 'contain' : 'cover',
        objectPosition: `${clamp01(bg?.focus_x, 0.5) * 100}% ${clamp01(bg?.focus_y, 0.5) * 100}%`,
    };
}
