import { strict as assert } from 'assert';
import { readFileSync } from 'fs';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const gameCss = read('css/game.css');
const editorCss = read('css/editor.css');

// Collect declaration blocks for a selector across a stylesheet.
const blocksFor = (css, selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
        .map(match => match[1]);
};

// --- Game scene must fit the visible phone screen exactly ---
{
    const containerBlocks = blocksFor(gameCss, '.game-container');
    assert.ok(containerBlocks.length >= 1, 'game container rule exists');
    const container = containerBlocks.join('\n');
    // Fixed to the viewport with a dynamic height: a plain relative
    // 100vh box extends behind the mobile URL bar and scrolls.
    assert.match(container, /position:\s*fixed/, 'game container is fixed');
    assert.match(container, /inset:\s*0/, 'game container spans the viewport');
    assert.match(container, /height:\s*100dvh/, 'game container height tracks the dynamic viewport');
    assert.match(container, /overflow:\s*hidden/, 'game container clips the scene');
}

// --- Graph modal is fullscreen on phones, canvas stays visible ---
{
    const panelBlocks = blocksFor(editorCss, '.stage-graph-panel');
    const fullscreen = panelBlocks.find(block => block.includes('100dvh'));
    assert.ok(fullscreen, 'phone graph panel has a fullscreen rule');
    assert.match(fullscreen, /top:\s*0/, 'phone graph panel starts at the top');
    assert.match(fullscreen, /bottom:\s*0/, 'phone graph panel ends at the bottom');
    assert.match(fullscreen, /height:\s*100dvh/, 'phone graph panel fills the dynamic viewport');
    assert.ok(
        !panelBlocks.some(block => /height:\s*55vh/.test(block) && /bottom:\s*8px/.test(block)),
        'no bottom-sheet panel rule left',
    );

    // The inspector sections may scroll, but must not squeeze the canvas away.
    const infoBlocks = blocksFor(editorCss, '.flow-info');
    assert.ok(
        infoBlocks.some(block => /overflow-y:\s*auto/.test(block) && /max-height:/.test(block)),
        'phone graph inspector scrolls within a capped height',
    );
    const canvasBlocks = blocksFor(editorCss, '#panelFlowCanvas');
    assert.ok(
        canvasBlocks.some(block => /min-height:\s*0/.test(block)),
        'phone graph canvas can shrink below its desktop minimum',
    );
}

// --- Downloads menu must not overflow the left edge on phones ---
{
    const menuBlocks = blocksFor(editorCss, '.download-menu');
    assert.ok(menuBlocks.length >= 2, 'mobile download-menu override exists');
    const mobile = menuBlocks.filter(b => b.includes('left:') && b.includes('calc(100vw')).join('\n');
    assert.ok(mobile, 'mobile menu is left-aligned and viewport-capped');
}

// --- Form dialogs stay centered with usable inputs on phones ---
{
    const dialogBlocks = blocksFor(editorCss, '.editor-form-dialog');
    const dialog = dialogBlocks.join('\n');
    assert.match(dialog, /margin:\s*auto/, 'form dialog keeps native centering margins');
    assert.match(dialog, /inset:\s*0/, 'form dialog is inset-centered');
    // The mobile input rule is a multi-selector block; search the sheet.
    assert.ok(editorCss.includes(".field-row input[type='text']"), 'mobile input rule exists');
    assert.match(editorCss, /font-size:\s*16px/, 'mobile form inputs are 16px (no iOS zoom)');
    assert.match(editorCss, /min-height:\s*44px/, 'mobile form inputs are touch-sized');
}

// --- Backgrounds fill the scene on any aspect ratio ---
{
    const bgBlocks = blocksFor(gameCss, '.scene-background > img');
    assert.ok(bgBlocks.length >= 1, 'background img rule exists');
    const bg = bgBlocks.join('\n');
    assert.match(bg, /object-fit:\s*cover/, 'background defaults to cover');
    assert.match(bg, /width:\s*100%/, 'background spans the scene width');
    assert.match(bg, /height:\s*100%/, 'background spans the scene height');
    assert.ok(!/min-width|min-height/.test(bg), 'no intrinsic-size floors left (overflow on phones)');
}

console.log('All mobile layout tests passed!');
