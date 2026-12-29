---
name: Kusya Game
description: Create and edit Kusya Novell visual-novel games — write .act scenes, upload and register assets, describe games, and package or import whole games. Use when asked to build, continue, or repair a game in this repo, from a text description, dialogue drafts, or image assets.
---

# Kusya Game

Build complete visual-novel games in this repo: from a written description,
dialogue drafts, or image assets you have, to a playable game.

## First rule: prefer the API

If the server is reachable, do **everything through the HTTP API** — create
the game, upload assets, save scenes. It validates paths, registers assets
in the descriptor, and writes files atomically. Only fall back to editing
files directly when no server answers.

Find the base URL: `$KUSYA_BASE_URL` if set, else try
`http://localhost:8080`, then `http://localhost:18080`, then
`http://127.0.0.1:8080`. Check with `curl -s $BASE/api/games`.

Multipart uploads need a large-file server: start it as
`php -d upload_max_filesize=32M -d post_max_size=32M -S localhost:8080 router.php`
(from the repo root) or use Docker.

## Reporting bugs and defects

When the user reports a bug or defect — in the platform or in a game —
file it as a GitHub issue right away, do not just discuss or fix it in
chat: one issue per defect, created directly with `gh issue create`
from the repo root (check `gh issue list --search` first to avoid
duplicates). The issue is written in Russian and task-only: short title
with the essence, body with what is broken, the expected behaviour and
reproduction steps when known — no code, no implementation plans, no
testing details. Name the issue number in your reply; when the fix
lands, reference it from the commit/PR (`Closes #N`). If `gh` is not
authenticated or unavailable, say so and hand the user a ready-made
title/body instead of silently skipping the report.

## API cheatsheet

All responses are JSON `{success, ...}` or `{success:false, error|errors:[...]}`.

| Goal | Request |
|---|---|
| Create empty game (templates included, no stats/persons) | `POST /api/games` JSON `{"id":"my_game","title":"...","description":"..."}` |
| Upload background | `POST /api/games/{id}/assets` multipart `kind=background`, `name=<id>`, `file=@hall.png` → lands in `bg/`, registered |
| Upload character sprite | multipart `kind=sprite`, `person=<id>`, `name=<emotion>`, `file=@smile.png` → `sprites/<person>/<emotion>.png`, registered (person created if new) |
| Upload HTML template / styles | multipart `kind=template`, `slot=dialog\|choices\|sceneTitle\|styles`, `file=@x.html` → game root |
| Upload embedded JS script | multipart `kind=script`, `name=<id>` (default: file stem), `file=@x.js` → `scripts/<id>.js`, registered in `[scripts]` |
| Anything else | multipart `kind=misc`, `file=@...` → `misc/` |
| Edit name/description | `POST /api/games/{id}/info` JSON `{"title": "...", "description": "..."}` |
| Save a scene | `POST /api/games/{id}/scenes/{file}` JSON `{"content": "<full .act text>"}` (existing files only) |
| AI assistant (human-facing) | Editor header button «🤖 Ассистент»: server-side OpenCode + scoped MCP tools, limited to the selected game's files, snapshot + rollback per run (`api/assistant.php`). The panel internet toggle (`web: true` per run) additionally enables websearch, https-only webfetch and the SSRF-guarded media-only `download_file` MCP tool; shell stays denied in both modes. Per-game chat sessions live in panel tabs (history rebuilt from run logs); after a run finishes, validation *errors* auto-spawn a fix follow-up in the same session (warnings are only reported). Point-mode buttons (mini-game/templates/story) prepend focused instructions per run, and the attach button imports .txt/.docx sources (docx images extracted to `misc/imported/` with a manifest and `[IMAGE n]` placeholders in `misc/source.md`). Agents building games through this API do not need it. |
| Duplicate game | `POST /api/games/{id}/duplicate` JSON `{"newId":"...","title":"..."}` |
| Download whole game | `GET /api/games/{id}/archive?format=zip\|tar.gz&scope=all\|assets` |
| Download chosen templates | `POST /api/games/{id}/download-templates` JSON `{"files":["dialog_template.html"]}` |
| Import a whole game | `POST /api/games/import` multipart `file=@game.zip`, optional `id=` — full validation, nothing is saved on errors; the error list is returned |
| Delete game | `DELETE /api/games/{id}` |

Overwrite of an existing asset needs `replace=1` in the form.

## Local fallback: file layout

If there is no server, write this structure directly under
`resources/games/<game_id>/` (the game appears on the index page as soon
as `config/info.json` exists):

```
config/descriptor.toml   config/info.json
scenes/*.ru.act          scripts/*.js   bg/            sprites/<person>/<emotion>.<ext>
misc/                    dialog_template.html
choices_template.html    scene_title_template.html   styles.css
```

`config/info.json`:

```json
{ "langs": ["RU"], "RU": { "name": "My Game", "description": "..." } }
```

`config/descriptor.toml` (canonical form; keep this shape when editing):

```toml
[templates]
styles = "styles.css"
choices = "choices_template.html"
dialog = "dialog_template.html"
sceneTitle = "scene_title_template.html"

[scripts]
maze_escape = "scripts/maze-escape.js"

[scenes]
[scenes.1]
RU = "scenes/1.ru.act"

[backgrounds]
[backgrounds.hall]
src = "bg/hall.png"
position = "static"
fit = "cover"
focus_x = "0.5"
focus_y = "0.5"

[stats]
[stats.alive]
name = "Живость"
description = "Повышается, когда герой выживает"

[persons]
[persons.vi]
name = "Vi"
[persons.vi.sprites]
default = "sprites/vi/default.png"
smile = "sprites/vi/smile.png"
```

Rules: every file this references must exist; background `position` is
`static` or `scroll-x`; a new game created via the API starts with empty
`[backgrounds]`/`[stats]`/`[persons]` sections — fill them via uploads or
by editing this file.

### Templates v2

Each template file is one `<template data-template="...">` with slots:
dialog needs `data-slot="text"` (author optional); choices needs
`data-slot="items"` holding one `[data-item-template]` button whose
`[data-slot="value"]` (or the button itself) receives the variant text;
title needs `data-slot="title"`. Text is inserted as text, not HTML
(`data-html` attribute opts into raw HTML). Size things relative to the
container (`%`, `cqh`), never `100dvw`/`100dvh` — the editor scales the
stage.

Games created via the API are scaffolded with working defaults for all
four files (`dialog_template.html`, `choices_template.html`,
`scene_title_template.html`, `styles.css` at the game root, registered
in `[templates]`). Read those files before restyling a template
instead of writing markup from scratch. Minimal shapes:

- dialog: `<template data-template="dialog"><div><span data-slot="author"></span><span data-slot="text"></span></div></template>`
- choices: `<template data-template="choices"><div><span data-slot="author"></span><span data-slot="text"></span><div data-slot="items"><button data-item-template><span data-slot="value"></span></button></div></div></template>`
- sceneTitle: `<template data-template="sceneTitle"><span data-slot="title"></span></template>`

Class names inside templates are free; appearance lives in the
registered `styles.css` (`[templates] styles`).
<**Narrow-screen safety:** most players open games on phones, so
templates must wrap at ~360px wide. Text blocks get
`overflow-wrap: anywhere; hyphens: auto`, flex/grid children that hold
text get `min-width: 0`, and buttons/blocks never use bare fixed
`min-width` values (use `min(320px, 100%)` style caps) or
`white-space: nowrap` on text. Keep edge padding at least the device
safe-area insets (`env(safe-area-inset-*)`) so text is not clipped by
rounded corners or notches, and sanity-check mentally with a long
unbroken word and a long choice variant — both must wrap inside the
box at 360px.

## .act syntax

Groups with labels; actions run top to bottom inside a group, groups in
order or by jump. One action per line: `name(arg, ...)`. Strings in
quotes; `true`/`false`/`null` and numbers are literals; anything else is
a raw expression string. `//` comments are allowed while writing files,
but the editor drops them when it saves — do not rely on comments
surviving an editor save.

```act
[0]
setBackground(hall)
showTitle("Первая сцена")

[1]
showPersonSprite(vi.default, false, 0.2, 0.5)
showPhrasePerson(vi.default, "Голос", "Где я???, {stats.alive}")

[2]
showChoice(ans1, "Сколько будет 2 + 2?", "3", "4", "5")

[3]
if(ans1 == "4"): 4
if(ans1 != "4"): 5
```

Actions (args positional):

- `setBackground(bgId)`
- `showTitle(text)` — overlay; the game continues on click, it does not advance by itself
- `showPhrase(text)` — narrator line, nobody is shown or hidden
- `showPhrasePerson(person.sprite, pseudoName|null, text, hideAllOther?)` — pseudo overrides the shown author name; default `hideAllOther=false`; the speaker becomes visible at their current position
- `showChoice(key, text, ...variants)` / `showChoicePerson(key, person.sprite, text, ...variants, hideAllOther?)` — the chosen variant is stored into variable `key`
- `showPersonSprite(person.sprite, hideAllOther?, x?, y?)` — coordinates are anchors 0..1 (x: 0 left–1 right, y: 0 bottom–1 top); a pair or neither
- `movePersonSprite(person.sprite, x, y)` — position only, sprite/emotion unchanged; a person who was never shown appears on stage, an explicitly hidden person stays hidden
- `hidePerson(person)` — explicit hide; there is no implicit hiding anywhere
- `goto(group)` / `gotoNext()` / `gotoScene(sceneKey)` / `gotoNextScene()`
- `if(expression): group` — conditional jump (colon form, target is the last argument)
- `setVar(name, expr)` / `addVar(name, expr)` — value is an expression
- `cloneVar(oldName, newName)`
- `addStats(statName, expr)`
- `runScript(scriptId, ...args)` — blocking embedded JS script (see below); the scene waits until the script yields back
- `end()` — back to the index page

Expressions: numbers, `"strings"`, `true/false/null`, variables by name,
stats as `stats.<name>`, unary `!`/`-`, `**`, `*` `/`, `+` `-` (string
concatenation if either side is a string), comparisons
`== != < > <= >=`, logic `&&` `||`. In line/choice/title texts,
`{expression}` is substituted at runtime (not inside choice variants —
the stored answer is verbatim).

Strictness that will bite: group labels are unique and jumps must target
existing labels; unknown action names are errors; an action before the
first `[label]` is an error; unbalanced parentheses are an error. The
parser is strict — keep one action per line.

**Group execution semantics (important):** actions in a group run
sequentially in the same tick; the engine pauses for a click only
*between* groups. Visual actions (`showPhrase*`, `showTitle`,
`showChoice*`) render immediately without waiting, so anything after
them in the same group — another phrase/title/choice, an
`if`/`goto`/`gotoNext`/`gotoScene`/`gotoNextScene` jump, or `end()` —
overwrites/hides them before the player can read or click them. State
actions (`setVar`, `addStats`, `setBackground`, `movePersonSprite`,
`hidePerson`) are not lost; they apply in order. Rule: **one readable
beat per group** — the phrase/title/choice must be the group's last
visual action, and transitions go in their own following group. Two
consecutive phrases need two groups. A choice followed by a jump in
the same group soft-locks (invisible choice).

### Embedded JS scripts

A script is an ES module at `scripts/<id>.js` (descriptor `[scripts]`),
exporting **exactly** `up(ctx)`, `down(ctx)`, `run(ctx, yieldBack)`
(all may be async). Lifecycle: `up` → `run` → (script calls
`yieldBack()` or its `run` promise settles) → `down` exactly once.
From a scene: `runScript(maze_escape)` — blocking; while it runs, clicks
go to the script, not the scene. Nested scripts are rejected.
Overlays (dialog/choices/title) are cleared at every group boundary, so a
script group starts with empty overlays — the previous group's lead-in
phrase does not linger over the mini-game; render any needed text yourself.

Skeleton:

```js
export function up(ctx) {
  // initial state; on reload ctx.restoredState is what save() stored
}
export function run(ctx, yieldBack) {
  // your mini-game in ctx.root; finish via yieldBack() or by returning
}
export function down(ctx) {
  // cleanup: timers, rAF loops, observers, listeners
}
```

Keep top-level code to pure definitions — the editor imports the
module to validate exports before upload, so top-level side effects
would run in the editor page.

`ctx = {game, resources, scriptId, runId, args, restoredState, root, signal, save}`:

- `game` — the full Game instance (variables/stats/persons/backgrounds,
  `handlersMap.action_*`, `expressionsParser`). Engine choices are not
  promise-based: inside a script, render your own buttons.
- `root` — a div on the script layer (above the background, under the
  persons; transparent, click-through — mark interactive elements with
  class `script-interactive`). Create canvases/buttons freely; the
  engine clears `root` after `down`.
- `signal` — AbortSignal for the run; listeners registered with
  `{signal}` are removed automatically at finish. Still cancel timers,
  rAF loops and observers in `down`.
- `save(state)` — JSON-serializable state into the progress checkpoint
  (written immediately). On reload mid-script the group re-executes and
  `up` receives the slot as `ctx.restoredState` (null when fresh) —
  rebuilding the exact step is the script's job; `down` does not run on
  page reload, so `up` must be idempotent. A finished script's slot is
  cleared by the engine.
- **Self-check after writing:** walk `up→run→down` in the code before
  finishing: every controller field is initialized before first use
  (take `root` from `ctx.root` — a cached `null` makes `up()` throw
  and the mini-game silently never appears), `run()` must return a
  promise that stays pending until `yieldBack()` (an async
  setup-only `run` ends the script instantly and `down()` wipes the
  UI), and drag ghosts need `pointer-events: none` (otherwise
  `elementFromPoint` hits the ghost itself, never the slot) with
  client coordinates converted via the layer's bounding rect/scale.

Validation: the editor imports the file and checks the three exports
**before** upload (top-level code executes in the editor page — keep it
pure definitions), and the game preloads/validates every `[scripts]`
entry at start (a broken module is a fatal load error). Scripts never
execute in the editor preview; in the stage snapshot they are no-ops.

Resources (`ctx.resources` = `game.resources`): ByPath from the game
root — `url`, `loadImageByPath`/`loadAudioByPath`/`loadVideoByPath`
(`{clone:true}` for a fresh element), `loadJSONByPath` (fresh object
per call), `loadTextByPath`, `loadScriptModuleByPath`,
`preloadByPath` (type by extension). ById through the descriptor —
`loadImageById('1')` background, `loadImageById('vi.smile')` sprite,
`loadScriptModuleById`, plus `backgroundUrlById` / `spriteUrlById` /
`scriptUrlById` / `sceneUrlById` / `templateUrlById` / `urlById(kind,id)`.
Both modes share one cache per resolved URL. Catalogs:
`backgrounds()`/`persons()`/`scripts()`/`scenes()`/`templates()` →
`{id, path}` entries. `misc/` is not registered — audio/video/JSON/text
are ByPath-only by exact path.

## Workflow: description → playable game

1. **Read the brief.** Extract: title, premise, characters (names,
   emotions/sprites if assets exist), locations/backgrounds, scene
   outline, choices and branches, variables/stats the story tracks.
2. **Create the game** via API (`POST /api/games`) or scaffold the folder
   above locally with the minimal templates from Templates v2 above.
3. **Place assets.** Upload each image with its kind (background /
   sprite with person+emotion / template / script / misc) so it registers itself;
   locally, put files in `bg/`, `sprites/<person>/`, `misc/` and add the
   matching descriptor entries yourself.
4. **Register cast and stats.** Persons and their emotions, stats —
   via sprite uploads (auto-register) or descriptor edits. Keep ids
   lowercase `a-z0-9_-`.
5. **Write scenes.** One `.act` file per descriptor scene (`scenes/1.ru.act`
   …). Prefer small groups: one beat per group makes branching obvious.
   Name choice keys after what they mean (`ans1`, `door_opened`), branch
   with `if(...): label`, rejoin with `goto`.
6. **Save via API** (`POST .../scenes/{file}` with the full text) or write
   the files. New scene files cannot be saved through the scene endpoint
   (existing files only) — create the file locally or import a zip.
7. **Validate.** Open the game (`game.html?game_resource=...&game_descriptor_uri=...`
   or the index page → game): no fatal-error overlay, title shows, first
   line renders, every choice branch reachable, inserted `{variables}`
   show values. Fix descriptor mismatches (missing files/slots) reported
   by the import validator or the fatal overlay text.
8. **Package** when done: `GET /api/games/{id}/archive` (zip or tar.gz),
   or assemble a zip yourself for the import endpoint to re-check.

> Note: the editor also has an «🤖 Ассистент» panel (OpenCode + MCP tools
> scoped strictly to the selected game, with a pre-run snapshot and
> rollback). It runs its own `validate_game` at the end of each run, but
> the checklist below still applies before declaring a game done.

## Validation checklist (before declaring done)

- Every file referenced from `descriptor.toml` exists (scenes,
  backgrounds, sprites, templates, styles).
- Templates contain their required slots (above).
- Every `.act` parses: unique labels, known actions only, jump targets
  exist, `if` lines have `: target`.
- Variables used in conditions/texts are actually set somewhere before
  use; stats referenced exist in `[stats]`.
- The game actually loads and reaches the first choice without errors.
