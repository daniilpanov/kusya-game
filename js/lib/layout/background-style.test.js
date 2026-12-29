import { strict as assert } from 'assert';
import { backgroundStyle, pickBackgroundImage } from '#/lib/layout/background-style.js';

// Defaults: cover, centered.
assert.deepEqual(backgroundStyle(null), { objectFit: 'cover', objectPosition: '50% 50%' });
assert.deepEqual(backgroundStyle({}), { objectFit: 'cover', objectPosition: '50% 50%' });
assert.deepEqual(backgroundStyle({ fit: 'cover' }), { objectFit: 'cover', objectPosition: '50% 50%' });

// Explicit fit and focus (descriptor values are strings).
assert.deepEqual(backgroundStyle({ fit: 'contain', focus_x: '0.25', focus_y: '0.75' }),
    { objectFit: 'contain', objectPosition: '25% 75%' });
assert.deepEqual(backgroundStyle({ focus_x: 0, focus_y: 1 }),
    { objectFit: 'cover', objectPosition: '0% 100%' });

// Out-of-range and garbage clamp/fall back instead of breaking layout.
assert.deepEqual(backgroundStyle({ fit: 'stretch', focus_x: '2', focus_y: '-1' }),
    { objectFit: 'cover', objectPosition: '100% 0%' });
assert.deepEqual(backgroundStyle({ focus_x: 'left', focus_y: '' }),
    { objectFit: 'cover', objectPosition: '50% 50%' });

// Portrait variant selection (sketch).
const landscapeImg = { tag: 'landscape' };
const portraitImg = { tag: 'portrait' };
assert.equal(pickBackgroundImage({ img: landscapeImg, portraitImg }, true), portraitImg);
assert.equal(pickBackgroundImage({ img: landscapeImg, portraitImg }, false), landscapeImg);
assert.equal(pickBackgroundImage({ img: landscapeImg, portraitImg: null }, true), landscapeImg);
assert.equal(pickBackgroundImage(null, true), undefined);

console.log('All background-style tests passed!');
