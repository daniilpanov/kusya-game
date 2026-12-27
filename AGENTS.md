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
├── templater_typer_extension.js — регистрирует typer-инъекцию в Templater (side-effect при импорте)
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
    ├── templater/template-renderer.js — TemplateRenderer: рендер шаблонов v2 по слотам data-slot (+ legacy fallback на Templater)
    ├── templater/templater.js     — HTML-шаблонизатор (legacy data-bs-injection-*)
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

Порядок side-effect'ов гарантируется порядком импортов: `game.js` импортирует `Templater`, затем `templater_typer_extension.js`, который регистрирует typer-хендлер.

Работа через `file://` не поддерживается (CORS у модулей) — только через сервер (см. «Запуск»).

---

## Исполнение сцен и ошибки

Модель исполнения: группы — строго последовательно, экшны внутри группы — тоже последовательно, в порядке записи (v2-семантика: префикс группы эквивалентен состоянию сцены, что использует Live-редактор). Упавший экшн не прерывает группу (см. ниже).

Сохранение прогресса: чекпоинт в localStorage пишется в начале каждой группы (сцена, индекс группы, переменные, статы, фон, видимые персонажи с позициями — `lib/save/progress-save.js`); при загрузке игры чекпоинт восстанавливается (курсор ставится перед сохранённой группой, группа переисполняется из сохранённого состояния, эффекты не применяются дважды). `end()` и «Начать заново» в паузе чекпоинт очищают; на главной карточка с чекпоинтом предлагает «Продолжить». Куки не используются: прогресс не уходит по сети и ограничен только квотой storage.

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
action_setBackground([ bgKey ])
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

## Редактор сцен (`editor.html` + `js/editor.js`)

`ScenesEditor` — клиентский nocode-редактор .act-файлов. Флоу: выбор игры (`GET /api/games`) → `descriptor.toml` → сцена (ключи из `[scenes]`, файл по полю `RU`) → парсинг через `ActParser`.

- **Только сценовый редактор**: карточек как режима нет — сцена открывается сразу при выборе сцены. Действия вставляются пикером «+ Действие» (категории `ACTION_SPECS`, вставка в курсор), группы добавляются/переименовываются/удаляются кнопками на таймлайне.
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
- Старые шаблоны с `data-bs-injection-*` продолжают работать (legacy fallback в рендерере; превью редактора заполняет их вручную).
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
node js/lib/expressions/expressions.test.js # Expressions
node js/lib/expressions/humanize.test.js    # человекочитаемые условия
node js/lib/scene/stage-state.test.js       # редьюсер состояния сцены + source-трекинг
node js/lib/scene/drag-binding.test.js      # снап, pointer→anchor, умная запись драга
node js/tests/integration.test.js           # интеграционные
node js/lib/save/progress-save.test.js      # чекпоинты прогресса (localStorage)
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

Роутинг: Apache `.htaccess` (docker) или `router.php` для `php -S`. Ответы — JSON `{success, ...}` / `{success:false, error}`.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/games` | список игр (сканирует `resources/games/*`, читает `info.json`) |
| POST | `/api/games` | создать игру: body `{id,title,description?,language?}` — скаффолд папок, дефолтные v2-шаблоны, дескриптор и сцена-заглушка |
| DELETE | `/api/games/{gameId}` | удалить игру (rename в staging + рекурсивное удаление) |
| POST | `/api/games/{gameId}/info` | название/описание игры (`config/info.json`) |
| POST | `/api/games/{gameId}/duplicate` | дублировать игру: body `{newId,title?}` |
| GET | `/api/games/{gameId}/archive` | скачать игру `.zip` (без `*.bak`) |
| POST | `/api/games/{gameId}/assets` | загрузка ассета (multipart): `kind=background` → `bg/<файл>` + регистрация в дескрипторе; `kind=sprite` (+`person`, `name`=эмоция) → `sprites/<person>/<emotion>.<ext>` + регистрация персонажа; `kind=template` (+`slot`=dialog/choices/sceneTitle/styles) → корень игры; `kind=misc` → `misc/<файл>`. `replace=1` — перезапись |
| POST | `/api/games/{gameId}/scenes/{file}` | перезапись файла сцены (body `{"content": "<act текст>"}`) |

Правила write-эндпоинта (dev-only, без auth): перезаписываются только **существующие** файлы `resources/games/<gameId>/scenes/*.act`; `basename` + `realpath` против path traversal; атомарная запись (tmp+rename) с одноразовым бэкапом `<file>.bak`.

---

## Запуск

```bash
docker compose up -d       # http://localhost:8080
# без Docker (нужны -d флаги: дефолтный upload-лимит PHP 2M не пускает фоны по 4MB;
# для Apache тот же лимит задан в .user.ini в корне репо)
php -d upload_max_filesize=32M -d post_max_size=32M -S localhost:8080 router.php
```

Управление играми в редакторе (шапка): «+ Игра» (создание), «✎ Описание», «⧉ Дублировать», «⤓ Архив», «🗑 Удалить»; загрузка ассетов — кнопки «+» у палитры фонов и персонажей в тулбаре сцены (модалка с типом ассета). Дескриптор правится сервером через канонический round-trip (`api/descriptor.php` — подмножество TOML нашей схемы; регистрация фона при загрузке добавляет `position="static"`).