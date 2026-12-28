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

console.log('All mobile layout tests passed!');
