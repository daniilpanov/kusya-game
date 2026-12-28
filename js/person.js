import { computeAnchorStyles } from '#/lib/layout/anchor.js';

export class PersonController {
    x = 0.5;  // 0 - left, 1 - right
    y = 0.5;  // 0 - bottom, 1 - top
    currentSprite = undefined;

    constructor(name, spritesMap) {
        this.name = name;
        this.spritesMap = spritesMap;
    }

    setAnchorPosition(x, y) {
        this.x = x;
        this.y = y;
        this.updatePosition();
    }

    show(spriteName = "default") {
        if (this.currentSprite)
            this.hide();

        const sprite = this.spritesMap[spriteName];

        if (!sprite)
            throw new Error(`Sprite "${spriteName}" not found for person "${this.name}"`);

        this.currentSprite = spriteName;

        // Place the sprite before unhiding it: offsets of a sprite that
        // was never positioned are unset, and `transition: all` would
        // animate them from the top-left corner. Suppress the transition
        // for the placement (invisible anyway), force a reflow, then let
        // the opacity transition fade the sprite in.
        sprite.classList.add("no-transition");
        this.updatePosition();
        void sprite.offsetWidth;
        sprite.classList.remove("no-transition");
        sprite.classList.remove("hidden");
    }

    hide() {
        if (this.currentSprite)
            this.spritesMap[this.currentSprite].classList.add("hidden");
    }

    updatePosition(viewport = undefined) {
        if (this.currentSprite === undefined)
            return;

        const vp = viewport ?? {
            width: window.innerWidth,
            height: window.innerHeight,
        };
        const styles = computeAnchorStyles(this.x, this.y, vp);

        if (!styles)
            return;

        const sprite = this.spritesMap[this.currentSprite];
        for (const side of ["left", "right", "top", "bottom"])
            sprite.style[side] = styles[side];
        sprite.style.transform = styles.transform ?? '';
    }
}
