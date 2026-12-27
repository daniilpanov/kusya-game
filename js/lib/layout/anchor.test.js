import { strict as assert } from 'assert';
import { computeAnchorStyles } from '#/lib/layout/anchor.js';

// Resolution matrix: every supported test resolution must produce
// consistent anchor geometry across the interesting positions.
const RESOLUTIONS = [
    { name: '1920x1080', width: 1920, height: 1080 },
    { name: '1366x768', width: 1366, height: 768 },
    { name: '1024x768', width: 1024, height: 768 },
    { name: '390x844 (portrait)', width: 390, height: 844 },
];

for (const viewport of RESOLUTIONS) {
    // center: anchor point in the middle, box shifted back by half its size
    assert.deepEqual(
        computeAnchorStyles(0.5, 0.5, viewport),
        {
            left: `${viewport.width * 0.5}px`,
            right: '',
            top: `${viewport.height * 0.5}px`,
            bottom: '',
            transform: 'translate(-50%, -50%)',
        },
        `${viewport.name}: center`,
    );

    // left-bottom quarter: the box keeps 25% of itself left of the anchor
    // point horizontally and 75% above it vertically (y is inverted)
    const quarter = computeAnchorStyles(0.25, 0.25, viewport);
    assert.equal(quarter.left, `${viewport.width * 0.25}px`, `${viewport.name}: left`);
    assert.equal(quarter.right, '', `${viewport.name}: left clears right`);
    assert.equal(quarter.top, `${viewport.height * 0.75}px`, `${viewport.name}: top`);
    assert.equal(quarter.bottom, '', `${viewport.name}: bottom clears bottom`);
    assert.equal(quarter.transform, 'translate(-25%, -75%)', `${viewport.name}: quarter shift`);

    // right-top quarter mirrors
    const mirrored = computeAnchorStyles(0.75, 0.75, viewport);
    assert.equal(mirrored.left, `${viewport.width * 0.75}px`, `${viewport.name}: mirrored left`);
    assert.equal(mirrored.top, `${viewport.height * 0.25}px`, `${viewport.name}: mirrored top`);
    assert.equal(mirrored.transform, 'translate(-75%, -25%)', `${viewport.name}: mirrored shift`);

    // extremes are flush with the container edges
    const extremes = computeAnchorStyles(1, 0, viewport);
    assert.equal(extremes.left, `${viewport.width}px`, `${viewport.name}: right edge anchor`);
    assert.equal(extremes.transform, 'translate(-100%, -100%)', `${viewport.name}: flush right-bottom`);
    const opposite = computeAnchorStyles(0, 1, viewport);
    assert.equal(opposite.left, '0px', `${viewport.name}: left edge anchor`);
    assert.equal(opposite.transform, 'translate(0%, 0%)', `${viewport.name}: flush left-top`);
}

{
    // invalid input is reported, not silently coerced to an edge
    assert.equal(computeAnchorStyles('oops', 0.5, RESOLUTIONS[0]), null);
    assert.equal(computeAnchorStyles(0.5, NaN, RESOLUTIONS[0]), null);

    // numeric strings from .act args are accepted
    const fromString = computeAnchorStyles('0.25', '0.75', RESOLUTIONS[2]);
    assert.equal(fromString.left, `${1024 * 0.25}px`);
    assert.equal(fromString.top, `${768 * 0.25}px`);

    // crossing the center is continuous: no snap plateau and no jump —
    // successive left offsets and shifts change by single small steps
    const viewport = RESOLUTIONS[0];
    const parse = styles => ({
        left: Number.parseFloat(styles.left),
        shiftX: Number.parseFloat(styles.transform.match(/translate\((-?[\d.]+)%/)[1]),
    });
    let previous = null;
    for (let i = 40; i <= 60; ++i) {
        const current = parse(computeAnchorStyles(i / 100, 0.5, viewport));
        if (previous) {
            const dLeft = current.left - previous.left;
            const dShift = current.shiftX - previous.shiftX;
            assert.ok(dLeft > 0 && dLeft <= viewport.width * 0.011, `x step ${i}: left moves smoothly (${dLeft})`);
            assert.ok(dShift < 0 && dShift >= -1.01, `x step ${i}: shift moves smoothly (${dShift})`);
        }
        previous = current;
    }
}

console.log('All anchor tests passed!');
