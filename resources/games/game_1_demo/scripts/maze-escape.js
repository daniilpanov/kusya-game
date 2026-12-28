// Example embedded script: a maze mini-game on the script layer.
//
// Demonstrates the full injection surface:
// - canvas UI in ctx.root above the background, under the persons,
//   with keyboard, buttons and swipe input (all released via ctx.signal)
// - assets through ctx.resources: maze layout JSON, a coin image and a
//   coin sound by path from misc/, Vi's sprite URL by id for the HUD
// - the full game API through ctx.game: dialogs (showPhrase),
//   variables (addVar) and stats (addStats)
// - progress: every step is ctx.save()-ed; after a reload up() rebuilds
//   the exact position from ctx.restoredState and run() resumes
// - finishing: reaching the goal wins, reports through a dialog and
//   finally yields control back to the scene

let yieldBack = null;
let rafId = 0;

export async function up(ctx) {
    const data = await ctx.resources.loadJSONByPath('misc/maze.json');
    const [coinImg, coinSound] = await Promise.all([
        ctx.resources.loadImageByPath('misc/coin.png').catch(() => null),
        ctx.resources.loadAudioByPath('misc/coin.wav').catch(() => null),
    ]);

    const grid = data.grid;
    const rows = grid.length;
    const cols = grid[0].length;
    let start = [1, 1];
    let goal = [cols - 2, rows - 2];
    const coinCells = new Map();
    for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
            if (grid[y][x] === 'S') start = [x, y];
            if (grid[y][x] === 'G') goal = [x, y];
            if (grid[y][x] === 'o') coinCells.set(`${x},${y}`, [x, y]);
        }

    const restored = ctx.restoredState;
    const state = {
        x: start[0],
        y: start[1],
        moves: 0,
        collected: new Set(),
        won: false,
    };
    if (restored
        && Number.isInteger(restored.x) && Number.isInteger(restored.y)
        && grid[restored.y]?.[restored.x] !== '#') {
        state.x = restored.x;
        state.y = restored.y;
        state.moves = Number.isInteger(restored.moves) ? restored.moves : 0;
        for (const key of restored.collected ?? [])
            if (coinCells.has(key))
                state.collected.add(key);
    }
    if (state.x === goal[0] && state.y === goal[1])
        state.won = true;

    const title = typeof ctx.args[0] === 'string' && ctx.args[0] ? ctx.args[0] : data.title;

    const panel = document.createElement('div');
    panel.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-family:sans-serif;';

    const hud = document.createElement('div');
    hud.style.cssText = 'display:flex;align-items:center;gap:10px;color:#fff;text-shadow:0 1px 3px #000;';
    const portrait = document.createElement('img');
    portrait.src = ctx.resources.spriteUrlById('vi.smile');
    portrait.alt = '';
    portrait.style.cssText = 'height:44px;';
    const hudText = document.createElement('span');
    hudText.style.fontSize = '18px';
    hud.append(portrait, hudText);

    const canvas = document.createElement('canvas');
    canvas.className = 'script-interactive';
    canvas.style.touchAction = 'none';

    const controls = document.createElement('div');
    controls.style.cssText = 'display:grid;grid-template-columns:repeat(3,44px);gap:6px;justify-items:center;';
    const mkBtn = (label, action, row, col) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'script-interactive';
        btn.textContent = label;
        btn.style.cssText = 'width:44px;height:44px;font-size:18px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:rgba(20,24,40,.75);color:#fff;';
        btn.style.gridRow = String(row);
        btn.style.gridColumn = String(col);
        if (action)
            btn.addEventListener('click', action, { signal: ctx.signal });
        return btn;
    };
    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'script-interactive';
    restartBtn.textContent = 'Заново';
    restartBtn.style.cssText = 'margin-top:2px;padding:6px 14px;border-radius:10px;border:1px solid rgba(255,255,255,.4);background:rgba(20,24,40,.75);color:#fff;font-size:15px;';
    restartBtn.addEventListener('click', () => restart(), { signal: ctx.signal });

    panel.append(hud, canvas, controls, restartBtn);
    controls.append(
        mkBtn('↑', () => tryMove(0, -1), 1, 2),
        mkBtn('←', () => tryMove(-1, 0), 2, 1),
        mkBtn('↓', () => tryMove(0, 1), 2, 2),
        mkBtn('→', () => tryMove(1, 0), 2, 3),
    );
    ctx.root.appendChild(panel);

    const g = canvas.getContext('2d');

    function updateHud() {
        hudText.textContent = `${title} · Монет: ${state.collected.size}/${coinCells.size} · Ходов: ${state.moves}`;
    }

    function save() {
        ctx.save({
            x: state.x,
            y: state.y,
            moves: state.moves,
            collected: [...state.collected],
        });
    }

    function collectCoin() {
        const key = `${state.x},${state.y}`;
        if (!coinCells.has(key) || state.collected.has(key))
            return;
        state.collected.add(key);
        if (coinSound) {
            try {
                coinSound.currentTime = 0;
                coinSound.play?.().catch?.(() => {});
            } catch { /* autoplay policies etc. — sound is decoration */ }
        }
        ctx.game.handlersMap.action_addVar(['mazeCoins', 1]);
    }

    function win() {
        state.won = true;
        ctx.game.handlersMap.action_addStats(['alive', 1]);
        // Anonymous dialog on purpose: a person dialog would make its
        // speaker visible, and the scene hid Vi for the maze on purpose.
        ctx.game.handlersMap.action_showPhrase([
            `Выход найден! Монет: ${state.collected.size} из ${coinCells.size}, ходов: ${state.moves}`,
        ]);
        setTimeout(() => {
            if (!ctx.signal.aborted)
                yieldBack?.();
        }, 1500);
    }

    function tryMove(dx, dy) {
        if (state.won)
            return;
        const nx = state.x + dx;
        const ny = state.y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || grid[ny][nx] === '#')
            return;
        state.x = nx;
        state.y = ny;
        state.moves++;
        collectCoin();
        save();
        updateHud();
        if (nx === goal[0] && ny === goal[1])
            win();
    }

    function restart() {
        const collectedBefore = state.collected.size;
        state.x = start[0];
        state.y = start[1];
        state.moves = 0;
        state.collected.clear();
        state.won = false;
        if (collectedBefore > 0)
            ctx.game.handlersMap.action_addVar(['mazeCoins', -collectedBefore]);
        save();
        updateHud();
    }

    let cell = 32;
    function resize() {
        const rect = ctx.root.getBoundingClientRect();
        const availW = Math.max(200, rect.width * 0.94 - 16);
        const availH = Math.max(200, rect.height * 0.62);
        cell = Math.max(16, Math.floor(Math.min(availW / cols, availH / rows)));
        const dpr = window.devicePixelRatio || 1;
        canvas.width = cell * cols * dpr;
        canvas.height = cell * rows * dpr;
        canvas.style.width = `${cell * cols}px`;
        canvas.style.height = `${cell * rows}px`;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function draw(now = 0) {
        const w = cell * cols;
        const h = cell * rows;
        g.clearRect(0, 0, w, h);

        g.fillStyle = 'rgba(8, 12, 24, 0.72)';
        g.beginPath();
        g.roundRect(0, 0, w, h, 12);
        g.fill();

        for (let y = 0; y < rows; y++)
            for (let x = 0; x < cols; x++) {
                const ch = grid[y][x];
                const px = x * cell;
                const py = y * cell;
                if (ch === '#') {
                    g.fillStyle = '#31456b';
                    g.beginPath();
                    g.roundRect(px + 1, py + 1, cell - 2, cell - 2, 5);
                    g.fill();
                } else {
                    g.fillStyle = 'rgba(255,255,255,0.07)';
                    g.fillRect(px, py, cell, cell);
                }

                if (ch === 'G') {
                    const pulse = 1 + Math.sin(now / 300) * 0.08;
                    g.fillStyle = '#2fbf71';
                    g.beginPath();
                    g.roundRect(px + 2, py + 2, cell - 4, cell - 4, 6);
                    g.fill();
                    g.font = `${cell * 0.55 * pulse}px serif`;
                    g.textAlign = 'center';
                    g.textBaseline = 'middle';
                    g.fillText('🏁', px + cell / 2, py + cell / 2 + 1);
                }

                const key = `${x},${y}`;
                if (coinCells.has(key) && !state.collected.has(key)) {
                    const inset = cell * 0.16;
                    if (coinImg)
                        g.drawImage(coinImg, px + inset, py + inset, cell - inset * 2, cell - inset * 2);
                    else {
                        g.fillStyle = '#f5c542';
                        g.beginPath();
                        g.arc(px + cell / 2, py + cell / 2, cell * 0.28, 0, Math.PI * 2);
                        g.fill();
                    }
                }
            }

        // player token: gold-rimmed circle with Vi's initial
        const cx = state.x * cell + cell / 2;
        const cy = state.y * cell + cell / 2;
        const r = cell * 0.36 * (1 + Math.sin(now / 240) * 0.05);
        g.fillStyle = '#ffd166';
        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
        g.lineWidth = Math.max(2, cell * 0.07);
        g.strokeStyle = '#fff';
        g.stroke();
        g.fillStyle = '#20304d';
        g.font = `bold ${cell * 0.42}px sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('V', cx, cy + 1);

        if (state.won) {
            g.fillStyle = 'rgba(0,0,0,0.45)';
            g.fillRect(0, 0, w, h);
            g.fillStyle = '#fff';
            g.font = `bold ${cell * 0.8}px sans-serif`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText('Победа!', w / 2, h / 2);
        }
    }

    function loop(now) {
        if (ctx.signal.aborted)
            return;
        draw(now);
        rafId = requestAnimationFrame(loop);
    }

    const keys = {
        arrowup: [0, -1], w: [0, -1],
        arrowdown: [0, 1], s: [0, 1],
        arrowleft: [-1, 0], a: [-1, 0],
        arrowright: [1, 0], d: [1, 0],
    };
    window.addEventListener('keydown', event => {
        const move = keys[event.key.toLowerCase()];
        if (!move || event.ctrlKey || event.metaKey)
            return;
        event.preventDefault();
        tryMove(move[0], move[1]);
    }, { signal: ctx.signal });

    window.addEventListener('resize', resize, { signal: ctx.signal });

    let swipeStart = null;
    canvas.addEventListener('pointerdown', event => {
        swipeStart = [event.clientX, event.clientY];
    }, { signal: ctx.signal });
    canvas.addEventListener('pointerup', event => {
        if (!swipeStart)
            return;
        const dx = event.clientX - swipeStart[0];
        const dy = event.clientY - swipeStart[1];
        swipeStart = null;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 24)
            return;
        if (Math.abs(dx) > Math.abs(dy))
            tryMove(Math.sign(dx), 0);
        else
            tryMove(0, Math.sign(dy));
    }, { signal: ctx.signal });

    resize();
    updateHud();
    rafId = requestAnimationFrame(loop);

    ctx.game.handlersMap.action_showPhrase([
        state.won ? 'Ты уже нашёл выход — сцена продолжит игру.' : (data.hint ?? 'Найди выход из лабиринта!'),
    ]);
    if (state.won)
        setTimeout(() => { if (!ctx.signal.aborted) yieldBack?.(); }, 1200);
}

export function run(ctx, yieldBackFn) {
    yieldBack = yieldBackFn;
    // run() itself stays pending: input events drive the game, and the
    // win path (or a restored finished state) ends it via yieldBack.
    return new Promise(() => {});
}

export function down() {
    cancelAnimationFrame(rafId);
    yieldBack = null;
}
