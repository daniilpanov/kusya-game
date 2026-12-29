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

// Sketch (dev branch): portrait viewports prefer the dedicated
// portrait variant when the game provides one; otherwise the regular
// (cover-cropped) image is used. Selection is by aspect ratio, never
// by device/UA sniffing.
export function isPortraitViewport() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(max-aspect-ratio: 1/1)').matches;
}

export function pickBackgroundImage(bg, portrait) {
    return portrait && bg?.portraitImg ? bg.portraitImg : bg?.img;
}
