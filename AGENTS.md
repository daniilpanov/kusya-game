# Kusya Novell Platform

Платформа для разработки и хостинга визуальных новелл. Клиент — vanilla JS, сервер — PHP 8.2.

---

## Архитектура (Frontend)

```
index.html / game.html / editor.html — главная / игра / редактор сцен
css/  — style.css (общие), app.css (главная), game.css (игровой экран), editor.css (редактор)
js/
├── app.js          — NovelPlatformApp: список игр (GET /api/games)
├── game.js         — Game: ядро, загрузка descriptor.toml, управление сценами
├── scene.js        — SceneController: загрузка action-групп из .act
├── actions.js      — createHandlersMap(): все обработчики экшнов + getKnownActionNames()
├── action-specs.js — ACTION_SPECS: реестр экшнов для редактора (категории, типы полей)
├── editor.js       — ScenesEditor: UI редактора (только сцена + граф-модалка)
├── editor-fields.js — конвертеры formValues ↔ args для типизированных карточек
├── editor-graph.js — FlowGraphView: граф переходов сцены на Drawflow (модалка из сцены)
├── editor-stage.js — LiveStageView: живой режим сцены «🎬 Сцена» (сцена, таймлайн, драг, inline-правки)
├── editor-preview.js — createStagePreview: live-превью сцены 16:9 из настоящих шаблонов игры
├── editor-context.js — buildEditorContext: ресурсы игры (persons/backgrounds/templates) с URL для превью
├── person.js       — PersonController: спрайты персонажей
├── typer-extension.js — TyperExtension: печатающийся текст для слотов шаблонов (typeText рендерера)
├── resource-manager.js — ResourceManager: ассеты игры по путям и id для движка и скриптов (кэш, каталоги дескриптора)
├── editor-assistant.js — панель ИИ-ассистента в редакторе (серверная часть: assistant/)
├── scripts/
│   ├── script-module.js — валидация контракта встраиваемых скриптов (up/down/run) и загрузка модулей с кэшем
│   └── script-runner.js — жизненный цикл встраиваемого скрипта (ctx, yieldBack, down, root/signal/save)
└── lib/
    ├── act/act-parser.js          — ActParser: парсер .act-файлов → AST { groups }; статический ActParser.parseArgs()
    ├── act/act-serializer.js      — ActSerializer: AST → текст .act (round-trip к парсеру)
    ├── act/ast-editor.js          — чистые CRUD-хелперы над AST групп/экшнов
    ├── expressions/expressions.js — ExpressionsParser: парсер и вычисление выражений
    ├── flow/flow-graph.js        — buildFlowGraph: AST → {nodes, edges}; resolveEdgeAction
    ├── flow/flow-layout.js       — layoutGraph: раскладка узлов графа (ряды × колонки)
    ├── drawflow/drawflow.js      — вендорная либа Drawflow (ES-модуль, MIT; стили css/vendor-drawflow.css)
    ├── layout/anchor.js          — computeAnchorStyles: чистая математика якорей 0..1 (непрерывная нормализованная позиция спрайта; рантайм и превью)
    ├── save/progress-save.js     — чекпоинты прогресса игры в localStorage (валидация формы, best-effort)
    ├── scene/stage-state.js      — редьюсер состояния сцены: applyActionToStage + buildStageSnapshot (фон/персонажи/оверлей + source-акции)
    ├── scene/drag-binding.js     — чистая логика драга Live-сцены: snap к бортикам, pointerToAnchor, умная запись (update/insert-move)
    ├── templater/template-renderer.js — TemplateRenderer: рендер шаблонов v2 по слотам data-slot
    ├── toml/toml.js               — вендорная либа (глобаль toml, классический скрипт)
    └── typer/typer.js             — печатающийся текст
package.json         — {"type":"module"} + алиасы "#/*" для Node
js/tests/            — интеграционные и рантайм-тесты
run-tests.sh         — запуск всех тестов
```

---

## Модули и импорты

Весь JS — ES-модули. Алиас `#/` указывает на `./js/`:
- в браузере — через `<script type="importmap">` в index.html/game.html;
- в Node (тесты) — через `"imports"` в package.json.

```js
import { Game } from '#/game.js';
import { ActParser } from '#/lib/act/act-parser.js';
```

Исключение — `js/lib/toml/toml.js`: вендорная библиотека подключается классическим скриптом и даёт глобаль `toml` (используется в `Utils.fetchTOML`).

Порядок side-effect'ов гарантируется порядком импортов: `game.js` импортирует `typer-extension.js`, чей `TyperExtension.type` используется как `typeText` в `TemplateRenderer`.

Работа через `file://` не поддерживается (CORS у модулей) — только через сервер (см. «Запуск»).

---

## Исполнение сцен и ошибки

Модель исполнения: группы — строго последовательно, экшны внутри группы — тоже последовательно, в порядке записи (v2-семантика: префикс группы эквивалентен состоянию сцены, что использует Live-редактор). Упавший экшн не прерывает группу (см. ниже).

Пауза по клику — только между группами: визуальные экшны (`showPhrase*`/`showTitle`/`showChoice*`) рендерятся синхронно и ждать клика внутри группы не умеют, а `goto`/`if`/`gotoNext`/`gotoScene`/`gotoNextScene`/`end()` исполняют следующую группу/сцену в том же тике. Поэтому читаемый бит (реплика/тайтл/выбор) обязан быть последним визуальным экшном своей группы, а переходы — отдельной следующей группой: иначе предыдущий визуал перезаписывается до того, как игрок его увидит (состояние — статы/переменные/фон/персонажи — при этом применяется по порядку и не теряется; выбор с переходом в той же группе — софтлок). Граница любых групп очищает оверлеи (`_onGroupStart`/`_clearOverlays` в `js/game.js`, после захвата чекпоинта): диалог/выбор/тайтл живут только до конца группы, которая их нарисовала, и следующая группа любой природы входит с чистыми оверлеями — визуал новой группы переактивирует тот же контейнер в том же тике, поэтому последовательные реплики печатаются в том же боксе без прыжка, а восстановление чекпоинта (оверлеи в нём не хранятся) совпадает с живым видом на каждой границе. Смена сцены (`_loadScene`) дополнительно сбрасывает состояние сцены полностью: персонажи прячутся со сбросом спрайта и якоря (зеркально `stage-state` редактора), оверлеи чистятся в `_switchToScene`.

Сохранение прогресса: чекпоинт в localStorage пишется в начале каждой группы (сцена, индекс группы, переменные, статы, фон, видимые персонажи с позициями — `lib/save/progress-save.js`); при загрузке игры чекпоинт восстанавливается (курсор ставится перед сохранённой группой, группа переисполняется из сохранённого состояния, эффекты не применяются дважды; визуальное состояние применяется при первом переходе после загрузки, когда спрайты уже в DOM и получили класс `hidden` — иначе восстановленные персонажи пропадают, если группа не показывает их заново). Чекпоинт v2 дополнительно хранит слоты состояния встраиваемых скриптов (`scripts: {runId: {scriptId, state}}`): живой `ctx.save()` скрипта сразу переписывает чекпоинт, а при восстановлении группа переисполняется и скрипт получает свой слот в `up()` как `restoredState`; завершившийся скрипт свой слот очищает. `end()` и «Начать заново» в паузе чекпоинт очищают; на главной карточка с чекпоинтом предлагает «Продолжить». Куки не используются: прогресс не уходит по сети и ограничен только квотой storage. Ключ чекпоинта нормализуется по ресурсу игры (ведущий слэш в `/resources/games/...` отрезается), поэтому сохранения по прямым ссылкам без слэша находятся и с главной; записи под донормализационными ключами не читаются (legacy-фолбэка нет, проект локальный). На главной карточка с чекпоинтом показывает «Продолжить» и «Начать заново» (подтверждение потери прогресса + очистка сохранения перед запуском); без чекпоинта — «Начать игру».

Политика ошибок:
- **Упавшая нода не мешает соседним**: исключение (sync или async) изолируется, репортится через `onActionError({ sceneKey, groupKey, action, error })` (дефолт — `console.error` с контекстом), группа завершается, игра продолжается.
- **Фатальные ошибки загрузки** (descriptor.toml, шаблоны, .act-файл, HTTP != 200) — оверлей `showFatalError()` поверх игры + кнопка «В меню»; страховка — обработчик `unhandledrejection` в game.html.
- Все игровые ресурсы грузятся через `Utils.fetch` (проверяет `response.ok`).
- Хендлеры бросают понятные ошибки вместо TypeError: `Person "x" not found`, `Sprite "y" not found for person "x"`, `Background "x" not found`, `Stat "x" not found`, `Unknown action "x"`.

---

## .act файлы (синтаксис)

Группы экшнов с метками. Аргументы — через запятую; строки в кавычках; `true`, `false`, `null` распознаются; числа парсятся; всё остальное — сырые строки (выражения).

```act
[0]
setBackground(1)
showTitle("Первая сцена")

[1]
movePersonSprite(vi, 0, 0)
showPhrasePerson(vi.default, "Голос", "Где я???")

[2]
showChoice(ans1, "Сколько будет 2 + 2?", "3", "4", "5")

[3]
if(ans1 == "4"): 4
if(ans1 != "4"): 5

[4]
setVar(score, score + 1)
setVar(bonus, score ** 2)
addStats(alive, bonus)
gotoNextScene()

[5]
end()
```

Условный переход: `if(выражение): метка` — `выражение` вычисляется через `ExpressionsParser`.

### Диагностика парсера

- Любая синтаксическая ошибка → `ActParseError extends Error` с полем `lineNumber` (1-based, пустые строки и комментарии учитываются) и суффиксом `(line N)` в сообщении.
- Ошибки вместо молчаливых пропусков: экшн вне группы, строка без скобок / без имени экшна, непарная `(`, мусор после закрывающей скобки (кроме условной формы `: метка`), пустой `[]` и дублирующийся лейбл группы.
- Комментарии парсер отбрасывает — это официальное поведение: сохранение через сериализатор нормализует файл.

### Сериализация (AST → .act)

```js
const text = new ActSerializer({ groups }).serialize(); // или serialize(parseResult)
```

- Каноническая форма условия: `if(условие): метка` (последний аргумент — цель).
- Строки эмитятся без кавычек, если репарсинг вернёт их без изменений; иначе — в кавычках (`"` или `'`, тот тип, которого нет внутри строки). **Backslash-эскейпов нет** — парсер сохраняет `\` буквально.
- Невыразимые значения → `ActSerializeError` с контекстом группы/экшна: `NaN`, `Infinity`, `undefined`, объекты/массивы/функции, перевод строки внутри строки, строки с обоими типами кавычек.
- Гарантия round-trip: `parse(serialize(parse(src)))` deep-equals `parse(src)` (покрыто тестами на реальных сценах). Комментарии при round-trip теряются (см. «Диагностика парсера»).

---

## Action handlers (`js/actions.js`)

```js
action_setBackground([ bgKey ])          // картинка заполняет сцену на любом соотношении экрана; поля фона fit/focus_x/focus_y и опциональный portrait_src для портретных вьюпортов (lib/layout/background-style.js, ветка dev)
action_showTitle([ title ])              // оверлей-тайтл; переход дальше — кликом (без авто-gotoNext)
action_showPhrase([ text ])              // делегирует showPhrasePerson с personSprite=null
action_showPhrasePerson([ personSprite, pseudoName?, text, hideAllOther? ])  // hideAllOther по умолчанию false; говорящий всегда становится виден
action_hidePerson([ personSprite ])      // явное скрытие персонажа (без hideAll-магии)
action_showChoice([ choiceKey, text, ...choices ])   // делегирует showChoicePerson
action_showChoicePerson([ choiceKey, personSprite, text, ...choices ])  // trailing bool = hideAllOther, по умолчанию false
action_if([ condition, target ])         // evaluate(condition) → if truthy, goto(target)
action_goto([ groupKey ]) / action_gotoNext()
action_gotoScene([ sceneKey ])           // переход к другой сцене по ключу
action_gotoNextScene()
action_cloneVar([ oldVarName, newVarName ])
action_setVar([ varName, value ])        // value вычисляется как выражение
action_addVar([ varName, value ])        // value вычисляется как выражение
action_addStats([ statName, value ])     // value вычисляется как выражение
action_movePersonSprite([ personSprite, x, y ])   // позиция; никогда не показанный персонаж появляется, скрытый раньше остаётся скрыт
action_showPersonSprite([ personSprite, hideAllOther?, x?, y? ])
action_runScript([ scriptId, ...args ])  // блокирующий запуск встраиваемого скрипта (см. «Встраиваемые JS-скрипты»)
action_end()                             // редирект на главную
```

Все хендлеры получают плоский массив аргументов (деструктуризация). `_showDialog` и `_showChoices` — внутренние helpers для рендера UI. Тексты реплик/выбора/тайтла интерполируют `{выражение}` через `ExpressionsParser` (напр. `{bonus}`, `{stats.alive}`); варианты выбора не интерполируются (значение записалось бы в переменную).

Явные примитивы вместо скрытых эффектов: `say/choice` сами никого не прячут (только обеспечивают видимость говорящего), скрытие — только через `hidePerson` или явный `hideAllOther=true`. Семантику сцены зеркалит чистый редьюсер `js/lib/scene/stage-state.js` (`applyActionToStage`/`buildStageSnapshot` с курсором и source-указателями оверлея/фона) — его использует Live-редактор.

---

## Expressions (`js/lib/expressions/expressions.js`)

Операторы (приоритет сверху вниз):
- Унарные: `!` `-`
- Экспонента: `**` `^`
- Мультипликативные: `*` `/`
- Аддитивные: `+` `-` (конкатенация строк, если хоть один операнд — строка)
- Сравнения: `==` `!=` `<` `>` `<=` `>=`
- Логические: `&&` `||`

Литералы: числа, строки в кавычках (`"abc"`, `'abc'`), `true`, `false`, `null`.

Контекст (в `Game`): переменные `this.variables[name]`, статы `this.stats[name].value` через `stats.имя`.

```js
const parser = new ExpressionsParser({
    expression: "x + y * 2 > 10",
    getFromContextCallback: name => context[name],
});
const result = parser.evaluate(); // число, строка или boolean
```

---

## Встраиваемые JS-скрипты (`js/scripts/`, `js/resource-manager.js`)

Скрипт — ES-модуль `scripts/<id>.js` игры (секция дескриптора `[scripts] <id> = "scripts/<id>.js"`), экспортирующий **ровно** три функции: `up(ctx)`, `down(ctx)`, `run(ctx, yieldBack)` (все могут быть `async`). Вызов из сцены — блокирующий экшн `runScript(<id>, ...args)`: сначала `up`, затем `run`; сцена ждёт, пока скрипт не вернёт управление (`yieldBack()` или резолюция промиса `run` — что раньше), после чего движок зовёт `down(ctx)` ровно один раз, абортит `ctx.signal`, чистит root и идёт дальше. Если `runScript` — последнее действие группы (и скрипт не прыгнул между сценами сам), движок сразу после завершения сдвигает чекпоинт на следующую группу с уже актуальным состоянием сцены — перезагрузка в ожидании клика после скрипта не переигрывает его. Ошибки `up/run` изолируются как ошибки экшнов (сцена продолжается), ошибка `down` только логируется; вложенный `runScript` при активном скрипте запрещён. Оверлеи на входе в скрипт уже пусты: группа с `runScript` начинается с очищенными диалогом/выбором/тайтлом (граница групп), реплика-подводка предыдущей группы поверх интерфейса не остаётся.

`ctx = { game, resources, scriptId, runId, args, restoredState, root, signal, save(state) }`:

- `game` — полный `Game` (переменные/статы/персонажи/`handlersMap.action_*`/`expressionsParser`); ответственность за побочные эффекты — на авторе скрипта. Движковые выборы `showChoice*` внутри скрипта не промисные — свой UI на `root`.
- `root` — div на слое `#scriptLayer` (над фоном, под персонажами; слой прозрачен и `pointer-events: none`, интерактивным элементам — класс `script-interactive`). Пока скрипт активен, клики сцену не двигают (`Game.tryDoNextActionsGroup` — no-op); шаги и ввод скрипт ведёт сам.
- `signal` — `AbortSignal` жизненного цикла: слушатели с `{signal}` снимаются при завершении автоматически.
- `save(state)` — JSON-сериализуемое состояние в слот чекпоинта (`runId` = `сцена:группа:индексЭкшна`, пишется немедленно). При перезагрузке посередине сцена восстанавливается снепшотом группы, группа переисполняется, и `up` получает слот как `restoredState` — восстановление UI/шага полностью на скрипте (`up` должен быть идемпотентным: `down` при перезагрузке страницы не зовётся). Завершившийся скрипт слот очищает.

Валидация в двух местах: редактор импортирует файл blob-URL **до** POST на сервер (top-level код при этом выполняется в редакторе — держать его чистым, только определения), а `Game.init()` предзагружает и валидирует все `[scripts]` — битый модуль это фатальный оверлей при старте, а не в середине прохождения. В превью редактора скрипты не исполняются (`stage-state` — no-op), в графе переходов рёбер у `runScript` нет. Загрузка — `kind=script` в assets API (id из `name` или имени файла); PHP JS не исполняет и проверяет только расширение/id.

### ResourceManager (`game.resources`, в скрипте — `ctx.resources`)

- **ByPath** (относительный путь от корня игры): `url(path)`, `loadImageByPath` / `loadAudioByPath` / `loadVideoByPath` (опция `{clone: true}` — свежий элемент), `loadJSONByPath` (свежий объект на вызов), `loadTextByPath`, `loadScriptModuleByPath`, `preloadByPath(paths)` (тип по расширению, `allSettled`).
- **ById** (дескриптор → путь → та же загрузка, кэш общий по URL): `loadImageById('1')` — фон, `loadImageById('vi.smile')` — спрайт (`person.emotion`, как в .act), `loadScriptModuleById(id)`, `backgroundUrlById` / `spriteUrlById` / `scriptUrlById` / `sceneUrlById` / `templateUrlById` / `urlById(kind, id)`. Неизвестный id — понятная ошибка в стиле хендлеров.
- Каталоги `backgrounds()` / `persons()` / `scripts()` / `scenes()` / `templates()` — записи `{id, path}` (у persons — вложенные sprites). Кэш на каждый тип по резолвленному URL, in-flight дедупится, неудачная загрузка не кэшируется; картинки идут через общий `Utils.imageCache`. `misc/` в дескрипторе не регистрируется — аудио/видео/JSON/текст доступны только ByPath по точному пути. Пути валидируются (без абсолютных URL и `..`).

---

## ИИ-ассистент создания игр (OpenCode + MCP, `assistant/`)

Панель «🤖 Ассистент» в шапке редактора (`js/editor-assistant.js`) работает только с файлами ВЫБРАННОЙ игры: браузер → PHP (`api/assistant.php`) → эфемерный `opencode run --standalone --agent kusya-assistant --format json` (cwd = папка игры, конфиг генерится на запуск в стейт-директорию) → MCP-сервер `assistant/mcp-server.mjs`. В простое процессов нет; на запуск — один приватный сервер OpenCode и один MCP-процесс.

Разграничение (fail-closed, в глубину):

- Браузер не передаёт пути и session id: PHP берёт gameId только из URL, резолвит `realpath` игры и хранит маппинг `gameId → sessionId` OpenCode в стейте (`KUSYA_ASSISTANT_STATE`, по умолчанию sys temp — вне веб-корня репозитория, иначе `php -S` отдаст состояние статикой).
- Агент `kusya-assistant`: явный deny-list опасных действий (шелл, встроенные read/edit/glob/grep, web, субагенты, скиллы, `external_directory`, `generate_image`) + guard `*_* deny` перед `allow kusya_*` — так модель не может использовать ни встроенные файловые инструменты, ни чужие MCP-серверы хоста. Catch-all `{"action":"*"}` вместо этого ставить нельзя: эмпирически с ним бесплатные модели OpenCode уходят в `provider.free-limit` (проверено на `big-pickle`, 2026-12-28). `--auto` deny-правила не пробивает. Перед запуском PHP-префлайт (`opencode debug agents --standalone` с тем же конфигом) требует, чтобы агент реально был виден OpenCode, иначе запуск отклоняется вместо работы под чужим агентом.
- Интернет-режим — тоггл «🌐 Интернет» в панели, флаг `web` на запуск: `websearch` разрешён, `webfetch` — только `https://*`, MCP получает `KUSYA_ALLOW_DOWNLOADS=1` и тул `download_file` (только https без кредов и нестандартных портов, SSRF-гард по резолву на каждом редиекте ≤5, кап 16 МБ и 30 с, только медиа content-type и расширений назначения, запись только внутрь игры через тот же path-guard). Шелл запрещён в обоих режимах: скачивание не требует исполнения, а шелл сломал бы границу игры (чужие игры, код платформы, креды хоста). Агент обязан проверять лицензию источника и перечислять источники/лицензии в финале.
- Сессии чатов: реестр вкладок на игру (`games/<id>.sessions.json`; свежий стор стартует с дефолтной сессии `main`), история вкладки собирается из логов её запусков (`GET .../sessions/{sid}/history`), прунинг — по 5 завершённых запусков на сессию. После завершения запуска с **ошибками** валидации сервер автоматически ставит follow-up запуск в той же сессии с промптом-списком замечаний (`ASSISTANT_AUTO_FIX_ATTEMPTS`, по умолчанию 2; warnings автопочинку не запускают, а показываются в панели); откат цепочки идёт по снапшоту исходного запуска. Глубокая валидация в `validate_game`: перекрёстные ссылки `.act ↔ descriptor` (`setBackground`, спрайты, `hidePerson`, `addStats`, `runScript`) и HTML-сущности в отображаемых строках — ошибками; перекрытия видимых спрайтов (боксы по `stage-state` и размерам картинок) и неподключённые файлы — предупреждениями. Агент может вызывать `validate_game` в любой момент сам.
- Точечные режимы панели (Мини-игра/Шаблоны/Сюжет) добавляются к тексту запуска серверной инструкцией; импорт источника `POST .../assistant/import`: `.txt` → `misc/source.txt`, `.docx` разбирается в `misc/source.md` с плейсхолдерами `[IMAGE n: путь]`, картинки — в `misc/imported/` + `misc/import-manifest.json` (кап `ASSISTANT_IMPORT_MAX_MB`, по умолчанию 20 МБ); агент сам сравнивает импортированное с существующими ассетами и решает, что переиспользовать.
- MCP-сервер (`assistant/mcp-server.mjs`, ноль npm-зависимостей, legacy-протокол по stdio): корень фиксирован env `KUSYA_GAME_DIR` (строго внутри `KUSYA_GAMES_ROOT`, иначе отказ старта), каждая операция перепроверяет `realpath` существующих предков (`../`, абсолютные пути и симлинки наружу отклоняются). Инструменты: `get_game_context`, `list_files`, `read_file` (только текст, кап 256 КБ, возвращает sha256), `write_file`/`replace_text` (валидация до записи: `.act` — парсер + round-trip, `.toml`, `.json`, синтаксис `.js`; `expectedHash` — защита от гонок с открытым редактором), `search_text`, `copy_file`/`move_file`/`delete_file` (включая бинарные ассеты), `validate_game` (ссылки descriptor'а существуют, все сцены парсятся, экшны известны, цели переходов валидны, слоты шаблонов на месте). Тот же валидатор запускается из PHP после успешного завершения (`--validate`, пост-валидация в meta запуска). Инструкции агента — `assistant/prompt.md`.
- Жизненный цикл запуска (`assistant/run-launcher.sh`: `setsid` + `flock` на игру + `timeout`): снапшот всей игры перед запуском (кап `ASSISTANT_SNAPSHOT_MAX_MB`=200, иначе запуск без отката), один активный запуск на игру + глобальный кап `ASSISTANT_MAX_CONCURRENT`=2, таймаут `ASSISTANT_TIMEOUT`=900 с, события — поллинг `events.jsonl` по byte-offset с нормализацией в `text`/`tool`/`error`, `stop` (TERM → KILL по процесс-группе), `rollback` из снапшота, чистка старых запусков (последние 5 на игру). Модель пинится env `ASSISTANT_MODEL` (по умолчанию `opencode/big-pickle` — бесплатная модель провайдера `opencode`).
- Предусловия хоста: бинари `opencode` и `node` в PATH (`KUSYA_OPENCODE_BIN`/`KUSYA_NODE_BIN`). Под docker образу PHP нужны оба бинаря и rw-подмонтирование `resources/games` (сейчас compose монтирует репозиторий `:ro`). Авторизации нет — ассистент наследует dev-модель write-API, ограниченную выбранной игрой и откатом по снапшоту.

## Редактор сцен (`editor.html` + `js/editor.js`)

`ScenesEditor` — клиентский nocode-редактор .act-файлов. Флоу: выбор игры (`GET /api/games`) → `descriptor.toml` → сцена (ключи из `[scenes]`, файл по полю `RU`) → парсинг через `ActParser`.

- **Только сценовый редактор**: карточек как режима нет — сцена открывается сразу при выборе сцены. Действия вставляются пикером «+ Действие» (категории `ACTION_SPECS`, вставка в курсор), группы добавляются/переименовываются/удаляются кнопками на таймлайне.
- **CRUD сцен и сущностей**: кнопки у селекта сцены — создать (`POST /scenes {op:create}`, пустая `[0]`), переименовать ключ (файл `<ключ>.ru.act` + реврайт `gotoScene` везде), удалить (последняя сцена и сцена с входящими `gotoScene` блокируются). Сущности (фоны/персонажи+эмоции/скрипты/статы): создание персонажа и стата, правка имени/описания, переименование и удаление с серверной проверкой использования (`api/act-scan.php` сканирует сцены по первому аргументу экшнов и паттерны скриптов — вызовы ResourceManager по id, `stats.<id>`; удаление используемого — 409 со списком; переименование переписывает ссылки автоматически). Эмоцию `default` переименовывать нельзя (голые ссылки на персонажа означают её).
- **Единый диалог «Структура и файлы»** («🗂 Структура», `js/editor-files.js`, `POST /files`): слева структура игры (сцены, фоны, персонажи+эмоции, скрипты, характеристики, шаблоны/стили, прочие файлы без регистрации — симлинки наружу не показываются), справа единый просмотрщик фиксированной высоты: предпросмотр картинок (+лайтбокс по даблклику), текст в двух режимах — просмотр 👁 / редактирование ✎ в том же контейнере (даблклик открывает редактирование, если доступно, иначе просмотр), карточки сущностей без файла (персонаж, стат). Редактируемы `.act` (сейв только после AST-парсинга в браузере: нет групп или неизвестные экшены — ошибка, сохранение не уходит), шаблоны/стили (валидация слотов/`isValid`), скрипты (валидация модуля), txt/md/json; `descriptor.toml` — только просмотр, текстовый кап 256 КБ. Действия: скачать, загрузить с заменой (то же расширение), переименовать файл (каскад в пути descriptor и литеральные пути в скриптах/текстах) или сущность (авто-реврайт ссылок), удалить файл или сущность (проверка использования; зарегистрированный файл без ссылок снимает регистрацию). Шаблоны и основной стиль удалить нельзя никогда (переименование файла — с авто-обновлением `[templates]`). Пока диалог открыт, панель ассистента заблокирована; при активном запуске ассистента диалог — только чтение.
- **Инспектор действия** (`editor-action-form.js`): форма по спеке для курсорного экшна любого типа, включая невизуальные (`setVar`/`if`/`goto`); поля рендерятся по спеке, конвертеры — `editor-fields.js` (formValues ↔ args), селекты из descriptor и AST, у `showChoice*` — вариадик список вариантов.
- **Превью сцены и контекст ресурсов**: `createStagePreview` (`editor-preview.js`) строит бокс 16:9 из настоящих шаблонов и стилей игры (per-game styles.css инжектится со скоупом под `.stage-preview`); ресурсы берутся из `buildEditorContext` (`editor-context.js`: persons/sprites/backgrounds/scenes/templates с URL). Геометрия спрайтов — `computeAnchorStyles` из `js/lib/layout/anchor.js`, одна математика для игры и превью.


### Граф переходов (`js/editor-graph.js`, модалка из сцены)

Визуальный граф сцены на Drawflow: группы — ноды, переходы — провода (`js/lib/flow/flow-graph.js`: `buildFlowGraph` умеет goto/if/gotoScene/gotoNextScene и implicit fall-through; `flow-layout.js` раскладывает ряды по самой длинной цепочке). Открывается кнопкой «⬡ Граф» в тулбаре сцены модальным окном поверх сцены (на мобильных — bottom-sheet); клик по ноде двигает курсор сцены. Условия правятся в инспекторе ребра (клик по проводу или подписи): сырое выражение + человеческий превью-текст, цель, удаление; инспектор ноды разбит на секции «Название» (ключ группы, переименование/удаление), «Действия» (клик по действию открывает его форму прямо в инспекторе, переходы — инспектор ребра; у каждого действия есть ✕-удаление; кнопка «+ Действие» добавляет действие в конец группы) и «Автоматический переход» (implicit fall-through как ссылка на следующую группу, открывающая её в графе, плюс явные переходы и их создание: селект целевой группы + «+ goto»/«+ if…»). Инспектор ноды переживает перестройку графа после правок AST. На сцене у любого курсорного действия есть кнопка «Открыть в графе» (переход — инспектор ребра, остальное — узел группы с выбранным действием). Подписи условий на рёбрах — человеческим языком (`js/lib/expressions/humanize.js`: `&&`→И, `||`→ИЛИ, `!`→НЕ, сравнения → словами, `stats.x` → имя стата). Позиции нод хранятся в localStorage per игра+сцена.

### Live-сцена (`js/editor-stage.js`) — единственный режим редактора

Сцена 16:9 из настоящих шаблонов игры, таймлайн групп/экшнов (курсор = выбранный экшн), инспектор справа. Состояние сцены на курсоре даёт чистый редьюсер `lib/scene/stage-state.js` (`buildStageSnapshot(groups, cursor)` — префикс AST в порядке записи, те же source-указатели `overlaySource`/`backgroundSource`).

- **Драг персонажей мышью**: захват спрайта (не фона), снап к бортикам/центру (`x∈{0,.2,.5,.8,1}`, `y∈{0,.5,1}`, направляющие), запись на `pointerup`. Куда пишется — решает `resolveDragDestination` (`lib/scene/drag-binding.js`): правит позиционирующий экшн под курсором, иначе ближайший до курсора, иначе вставляет `movePersonSprite` перед курсорным экшном. Драг работает и сквозь заставку сцены (оверлей пропускает захваты спрайтов, клик без движения по-прежнему открывает inline-правку текста). Убрать персонажа с места курсора можно кнопкой «Убрать со сцены» в инспекторе, правым кликом по спрайту, клавишей Delete по выбранному персонажу или перетаскиванием за край сцены (удаляет позиционирующие экшны в группе курсора; если персонаж пришёл из ранней группы — вставляет `hidePerson`) — в отличие от кнопки «Скрыть с этого места», которая только вставляет `hidePerson`. Отдельное действие в группе удаляется кнопкой в инспекторе курсорного действия и ✕ в графе. Персонажа с палитры можно перетащить на сцену (создастся `showPersonSprite` в точке дропа) или кликнуть (появится в центре). Фон меняется палитрой миниатюр (правит source-`setBackground` или вставляет в начало группы).
- **Inline-правки в оверлее**: клик по тексту диалога/автору/тайтлу/вопросу/варианту на сцене открывает редактор прямо поверх блока; коммит — blur/Enter (Ctrl+Enter в textarea), Esc — отмена; запись в AST — через spec-конвертеры (`editor-fields.js`).
- **Инспектор**: выбранный персонаж — спрайт, числовые X/Y, пресеты «слева/центр/справа», «Скрыть персонажа» (вставляет `hidePerson` перед курсором и двигает курсор на него); стрелки с клавиатуры не используются, undo/redo — Ctrl+Z/Ctrl+Y (стек снимков AST).
- Масштаб: сцена рендерится в дизайн-координатах 1280×720 и CSS-transform'ом вписывается в контейнер (`ResizeObserver`); геометрия спрайтов — тот же `anchor.js`.

### Шаблоны игр v2 (`TemplateRenderer`)

HTML-шаблоны диалогов/выборов/тайтла — контракт v2 на нативных `<template>`:

```html
<template data-template="dialog">
  <div class="dialog">
    <span data-slot="author"></span>
    <span data-slot="text"></span>
  </div>
</template>
<template data-template="choices">
  <div>
    <span data-slot="author"></span><span data-slot="text"></span>
    <div data-slot="items"><button data-item-template><span data-slot="value"></span></button></div>
  </div>
</template>
```

- Обязательные слоты: dialog — `text`; choices — `items` (плюс опц. `author`/`text`); sceneTitle — `title`. Отсутствие слота = понятная ошибка загрузки. Классы внутри — свободные (префикс `ng--` — конвенция демо).
- `TemplateRenderer` (`js/lib/templater/template-renderer.js`) один для игры и редактора: свежий клон на каждый рендер, текст через `textContent` (`data-html` на слоте — явный opt-in для HTML), тайпер — опция рендера только в игре. Варианты выбора клонируются из `[data-item-template]`, получают `dataset.choiceVariant/choiceId`.
- Стили шаблонов должны быть относительны контейнеру (`%`, `cqh`), а не вьюпорту (`100dvw` ломает масштабированное превью редактора).

### Тестовый прогон в разных разрешениях

`viewport.html?game=game_1_demo&w=1280&h=720` — iframe ровно w×h c letterbox-масштабом: внутри честные `window.innerWidth`, media-queries и matchMedia. Пресеты в тулбаре. Автотесты геометрии — матрица разрешений в `js/lib/layout/anchor.test.js`.
- Правка: CRUD и reorder групп/экшнов через чистые хелперы `lib/act/ast-editor.js`.
- Валидация: имя экшна сверяется со списком `getKnownActionNames()` (экспорт `actions.js`); тест гарантирует равенство множеств `ACTION_SPECS` ↔ хендлеры; ключи групп проверяются на уникальность; ошибки аргументов показываются инлайн в форме инспектора.
- Сохранение: «Скачать .act» (Blob-download `<имя сцены>.ru.act`) или «Сохранить на сервер» (`POST /api/games/{id}/scenes/{file}`); перед обоими — контрольный round-trip `parse(serialize(ast))` должен дать идентичный AST.
- Комментарии при экспорте теряются (см. «Диагностика парсера») — сохранение нормализует файл.

---

## Тесты

```bash
./run-tests.sh                              # все тесты сразу
node js/lib/act/act-parser.test.js          # ActParser
node js/lib/act/act-serializer.test.js      # ActSerializer + round-trip
node js/lib/act/ast-editor.test.js          # AST-хелперы редактора
node js/action-specs.test.js                # реестр экшнов + конвертеры полей
node js/lib/flow/flow-graph.test.js         # модель графа переходов
node js/lib/flow/flow-layout.test.js        # раскладка графа
node js/lib/layout/anchor.test.js           # математика якорей, матрица разрешений
node js/editor-context.test.js              # контекст ресурсов редактора
node js/editor-files.test.js                # файловый менеджер: классификация, режимы открытия, AST-гейт .act
node js/lib/expressions/expressions.test.js # Expressions
node js/lib/expressions/humanize.test.js    # человекочитаемые условия
node js/lib/scene/stage-state.test.js       # редьюсер состояния сцены + source-трекинг
node js/lib/scene/drag-binding.test.js      # снап, pointer→anchor, умная запись драга
node js/tests/integration.test.js           # интеграционные
node js/lib/save/progress-save.test.js      # чекпоинты прогресса (localStorage)
node js/scripts/script-module.test.js       # валидация и загрузка модулей скриптов
node js/scripts/script-runner.test.js       # жизненный цикл встраиваемых скриптов
node js/resource-manager.test.js            # менеджер ресурсов (ByPath/ById, каталоги, кэш)
node assistant/mcp-server.test.js           # MCP-тулзы ассистента: изоляция путей, валидация .act до записи
node js/tests/runtime-errors.test.js        # изоляция упавших нод, guards
```

При добавлении фичи: обновить парсер/движок → добавить тесты → `./run-tests.sh`.

---

## Коммиты

Формат: `<scope>: <краткое описание в нижнем регистре>`, scope — путь или компонент (`js/lib/act:`, `js/scene:`, `resources/games/demo:`). Тесты кладутся вместе с фичей одним коммитом.

---

## Игровые ресурсы

```
resources/games/<game_id>/
├── config/
│   ├── descriptor.toml  — мета-описание (сцены, фоны, персонажи, шаблоны, статы)
│   └── info.json        — название, описание, язык
├── scenes/*.ru.act       — сцены
├── bg/                   — фоны
├── sprites/              — спрайты
└── *.html                — шаблоны (dialog, choices, sceneTitle)
```

`setVar` и `addStats` вычисляют значение-аргумент через `ExpressionsParser`, поэтому можно писать `setVar(score, score + 1)` или `addStats(alive, bonus)`.

---

## API

Роутинг: Apache `.htaccess` (docker) или `router.php` для `php -S`. Ответы — JSON `{success, ...}` / `{success:false, error}`. Страницы — чистые URL без `.html` (`/auth`, `/admin`, `/editor`, `/viewport`), игра — `/game/<id>` (несуществующий id и прочие неизвестные пути — `404.html` с 404-статусом; аноним в редакторе и не-админ в админке редиректятся на `/404` клиентски). Legacy-ссылки с `game.html?game_resource=…` продолжают работать.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/games` | список игр (сканирует `resources/games/*`, читает `info.json`) |
| POST | `/api/games` | создать игру: body `{id,title,description?,language?}` — скаффолд папок, дефолтные v2-шаблоны, дескриптор и сцена-заглушка |
| DELETE | `/api/games/{gameId}` | удалить игру (rename в staging + рекурсивное удаление) |
| POST | `/api/games/{gameId}/info` | название/описание игры (`config/info.json`) |
| POST | `/api/games/{gameId}/duplicate` | дублировать игру: body `{newId,title?}` |
| GET | `/api/games/{gameId}/archive` | скачать игру `.zip` (без `*.bak`) |
| * | `/api/auth/{register,login,logout,me,change-password,deactivate-self,admin/users,admin/create,admin/delete,admin/set-active,admin/set-password}` | набросок аккаунтов (ветка dev): сторы в проектном `db/` (`users.json`, `games-state.json`, сессии в `db/sessions/`; web-доступ к `db/` запрещён), `password_hash`, PHP-сессия с валидацией по стору; вход — отдельная страница `/auth.html` (на главной только ссылка «Войти» и чип пользователя; ошибки логина декодируются по HTTP-статусам в `js/lib/auth-errors.js` — 401/400/403/409/429/5xx без сырых кодов, длина пароля проверяется и на клиенте); админка — отдельная `/admin.html` с сайдбаром (игры, пользователи, сброс пароля), на главной админских кнопок нет (у админа — ссылка «Перейти в админку»); админ сидится из `KUSYA_ADMIN_USER`/`KUSYA_ADMIN_PASS`; владелец и активация игр — только в серверном реестре (`api/game-state.php`), не в info.json; создание игр — только вошедшим пользователям (включая админа), правка/удаление/сцены/сущности/файлы/ассеты — владельцу или админу; деактивация аккаунтов и игр (`POST /api/games/{id}/deactivate`) скрывает игры из общего списка, админскую деактивацию снимает только админ. Ассистент пока не охраняется |
| POST | `/api/games/{gameId}/assets` | загрузка ассета (multipart): `kind=background` → `bg/<файл>` + регистрация в дескрипторе; `kind=sprite` (+`person`, `name`=эмоция) → `sprites/<person>/<emotion>.<ext>` + регистрация персонажа; `kind=template` (+`slot`=dialog/choices/sceneTitle/styles) → корень игры; `kind=script` (+`name`=id) → `scripts/<id>.js` + регистрация в `[scripts]`; `kind=misc` → `misc/<файл>`. `replace=1` — перезапись |
| POST | `/api/games/{gameId}/scenes/{file}` | перезапись файла сцены (body `{"content": "<act текст>"}`) |
| POST | `/api/games/{gameId}/scenes` | операции над сценами (body `{op:create,key}` / `{op:rename,from,to}` / `{op:delete,key}`): создание с пустой `[0]`, переименование ключа (+файл `<ключ>.ru.act`, реврайт `gotoScene`), удаление (запрещено для последней сцены и при входящих `gotoScene` из других сцен) |
| POST | `/api/games/{gameId}/entities` | операции над сущностями (body `{entity:background\|person\|emotion\|script\|stat, op:create\|update\|rename\|delete, ...}`): создание персонажа/стата, правка метаданных, переименование с авто-реврайтом ссылок в сценах и скриптах, удаление с проверкой использования (409 со списком мест) |
| POST | `/api/games/{gameId}/files` | файловый менеджер (body `{op:list\|read\|save\|delete\|rename, path/from/to/content}`; `op:replace` — multipart `path`+`file`, то же расширение): список с флагами protected/registered/editable, чтение/запись текста (капы 256 КБ/1 МБ, descriptor.toml на запись запрещён), удаление с блокировками (защищённые шаблоны/стили, используемые сущности/пути), переименование с каскадом в descriptor и литеральные пути скриптов |
| * | `/api/games/{gameId}/assistant/...` | ИИ-ассистент: `GET session`, `POST runs`, `GET runs/{runId}`, `GET runs/{runId}/events?after=<offset>`, `POST runs/{runId}/stop`, `POST runs/{runId}/rollback` (см. «ИИ-ассистент создания игр»); на dev-ветке требуется вход владельца игры или админа |

Правила write-эндпоинта (dev-only, без auth): перезаписываются только **существующие** файлы `resources/games/<gameId>/scenes/*.act`; `basename` + `realpath` против path traversal; атомарная запись (tmp+rename) с одноразовым бэкапом `<file>.bak`.

---

## Запуск

```bash
cp .env.example .env       # задать KUSYA_ADMIN_PASS (сид админа)
chmod -R a+rwX db resources/games   # контейнерный www-data пишет только в db/ и игры (код монтируется ro по нужным путям)
docker compose up -d --build       # http://localhost:8080 (в образе также node + opencode v2 для ассистента)
# без Docker (нужны -d флаги: дефолтный upload-лимит PHP 2M не пускает фоны по 4MB;
# для Apache тот же лимит задан в .user.ini в корне репо)
php -d upload_max_filesize=32M -d post_max_size=32M -S localhost:8080 router.php
```

Управление играми в редакторе (шапка): «+ Игра» (создание), «✎ Описание», «⧉ Дублировать», «⤓ Архив», «🗑 Удалить»; загрузка ассетов — кнопки «+» у палитры фонов и персонажей в тулбаре сцены (модалка с типом ассета). Дескриптор правится сервером через канонический round-trip (`api/descriptor.php` — подмножество TOML нашей схемы; регистрация фона при загрузке добавляет `position="static"`).