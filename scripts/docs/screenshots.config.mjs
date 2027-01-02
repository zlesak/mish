// What the screenshots of each guide show, declaratively (M2-13). `node scripts/docs/capture-screenshots.mjs --base <url>`
// (or `pnpm docs:screenshots --base <url>`) replays these against a dedicated stack with the docs dataset (#488:
// `node scripts/seed/seed.ts --dataset docs`, scripts/seed/docs-data.ts; runbook docs/runbooks/guide-screenshots.md) and
// writes `<guide>-<shot>.webp` (and `-dark.webp`) into apps/shell/public/docs/img (public guides) or apps/api/guides/img
// (role guides, served by the API, M2-14a). After a UI change run it again and the guides' pictures are current; the
// guide JSON names the files it uses.
//
// guide:   { user, themes?, viewport?, shots }   user = a docs persona (horakova teacher, kral admin, novakova student,
//          kucera a student in no group; docs-data.ts DOCS_ROLES); viewport (default 1280 × 800) narrower where a
//          scene and its area list should fit one picture
// shot:    { name, steps, region? }   steps run in order, the screenshot is taken after the last one
// step:    { goto: '/path' } | { click: { role, name } } | { fill: { label, text } } | { press: 'Enter' }
//          | { select: { label, option } } (a native select) | { waitForText: 'text' } | { waitForSelector: 'css' } | { waitForCount: { text, count } } (at least)
//          | { upload: { files: ['repo/path', …], assets: ['femur.obj', { name, as?, append?, dropArea? }, …],
//                        inline: [{ name, text }] } } (into the page's first file input; assets from MISH_DOCS_ASSETS)
//          | { selectText: 'text' } (in the chapter editor) | { type: { selector, text } } (click it, then type)
//          | { scrollTo: 'css' } (centre it) | { scrollTo: { selector, top } } (its top `top` px under the window's)
//          | { wait: ms } | { signInAs: 'horakova' } (another persona from here on) | { offline: true|false }
//          | { chooseLetter: { area, csv } } (in a texture question: the letter of the area's colour in that CSV of
//            MISH_DOCS_ASSETS, read from the attempt the page loaded)
// region:  { selector, padding?, until? } = shoot that element instead of the viewport (padding: that many pixels of
//          the page around it, for a part that starts at the page's edge; until: end where that element ends, for a
//          part that stretches to the window)
//
// Names are matched as regular expressions (Czech texts are in packages/i18n/locales/cs). The order of the guides is
// the run order: quiz-view submits an attempt that every later picture (profile, overview, results) then shows.

/** The docs dataset (scripts/seed/docs-data.ts). */
const CHAPTER = 'Stehenní kost: proximální konec';
const BODY = 'Stehenní kost: tělo';
const GROUP = '1\\. ročník VL – kruh 3';
const QUIZ = 'Stehenní kost: procvičení';

const openChapter = (name) => [
  { goto: `/chapters?q=${name}` },
  { click: { role: 'link', name: `^${name}$` } },
  { waitForText: 'Obsah kapitoly' },
];
const editChapter = [
  ...openChapter(CHAPTER),
  { click: { role: 'link', name: '^Upravit kapitolu$' } },
  { waitForSelector: '[data-editor-ready="true"]' },
  { wait: 800 },
];
const openModel = [
  { goto: '/models?q=Stehenní kost' },
  { click: { role: 'link', name: '^Stehenní kost \\(femur\\)$' } },
  { waitForText: 'pojmenovan' },
];
/** The scene has drawn the model with its texture (the viewer's state, as e2e/lib/scene.ts waits for it). */
const sceneReady = [{ waitForSelector: '[data-viewer-state="idle"]' }, { wait: 2000 }];
/**
 * The panel "Textura a oblasti" (open from the start at the width these pictures are taken at), the areas texture in
 * "Textura modelu", then one area in "Oblasti modelu" (as e2e/lib/scene.ts).
 */
const showArea = (area) => [
  { waitForSelector: '[data-panel-toggle="panel"] button[aria-expanded="true"]' },
  { click: { role: 'radio', name: '^Výběžky a plochy( \\(\\d+\\))?$' } },
  { fill: { label: '^Oblasti modelu', text: area } },
  { press: 'ArrowDown' },
  { press: 'Enter' },
];
/** The femur files of the asset folder (MISH_DOCS_ASSETS): model, main texture, two areas textures and their CSVs. */
const FEMUR = [
  'femur.obj',
  'femur.1001.jpg',
  'femur.1001-parts1.jpg',
  'femur.1001-parts1.csv',
  'femur.1001-parts2.jpg',
  'femur.1001-parts2.csv',
];

const openQuiz = [
  { goto: `/quizzes?q=${QUIZ}` },
  { click: { role: 'link', name: `^${QUIZ}$` } },
  { waitForText: 'O kvízu' },
];
const startQuiz = [{ click: { role: 'link', name: '^Spustit kvíz$' } }, { waitForText: '^Otázka 1 z 6$' }];
const goToQuestion = (n) => ({ click: { role: 'button', name: `^Otázka ${n}, ` } });
/** A question card of the editor, by its number (the card is a section named by its heading). */
const card = (n) => `section[aria-labelledby$="-title"]:has(h3:text-matches("^Otázka ${n}[^0-9]"))`;
const editQuiz = [
  ...openQuiz,
  { click: { role: 'link', name: '^Upravit kvíz$' } },
  { waitForText: '^Název a nastavení$' },
  { wait: 800 },
];
const ACCESS = 'section[aria-labelledby]:has(h2:text-is("Zpřístupnění"))';
const COURSE = 'Kosti dolní končetiny: stehenní kost';
const DRAFT = 'Stehenní kost: distální konec';
/** A section of a page by its heading (a region named by its h2 or h3). */
const section = (heading, level = 2) => `section:has(> h${level}:text-is("${heading}"))`;
const editDraft = [
  ...openChapter(DRAFT),
  { click: { role: 'link', name: '^Upravit kapitolu$' } },
  { waitForSelector: '[data-editor-ready="true"]' },
  { wait: 800 },
];
/** The publish dialog of the draft chapter with "Jen vybraným skupinám a studentům" chosen (not published). */
const publishToChosen = [
  ...editDraft,
  { click: { role: 'button', name: '^Publikovat$' } },
  { waitForText: '^Komu kapitolu zpřístupnit$' },
  { click: { role: 'button', name: 'Komu$' } },
  { click: { role: 'option', name: '^Jen vybraným' } },
  { waitForText: 'Po publikování kapitolu uvidí' },
];
/** A new browser first shows the notice about learning data and, once it is hidden, offers the guided tour; the
 * pictures hide the one ("Skrýt") and decline the other ("Teď ne"). */
const dashboard = [
  { goto: '/dashboard' },
  { click: { role: 'button', name: '^Skrýt$' } },
  { click: { role: 'button', name: '^Teď ne$' } },
  { wait: 300 },
];

export const guides = {
  // First: Tereza's second practice attempt is then the latest result every other picture of her shows.
  'quiz-view': {
    user: 'novakova',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/quizzes' }, { waitForText: QUIZ }, { wait: 500 }] },
      {
        name: 'chapter',
        steps: [
          ...openChapter(CHAPTER),
          { waitForText: 'Ověřte si znalosti' },
          { scrollTo: 'section:has(:is(h2, h3):text-is("Ověřte si znalosti"))' },
          { wait: 500 },
        ],
        region: { selector: 'section:has(:is(h2, h3):text-is("Ověřte si znalosti"))' },
      },
      { name: 'detail', steps: [...openQuiz, { wait: 500 }] },
      {
        name: 'question',
        steps: [
          ...startQuiz,
          { click: { role: 'radio', name: '^Hlavice \\(caput femoris\\)$' } },
          { waitForText: '^Uloženo$' },
        ],
      },
      {
        // Tereza answers the rest as a student who read the chapter: all right but the ordering (the player never
        // offers its items in the right order, and she confirms the order shown), 9 of 11 points.
        name: 'texture',
        steps: [
          goToQuestion(2),
          { click: { role: 'checkbox', name: '^trochanter major$' } },
          { click: { role: 'checkbox', name: '^trochanter minor$' } },
          { click: { role: 'checkbox', name: '^linea intertrochanterica$' } },
          { waitForText: '^Uloženo$' },
          goToQuestion(4),
          { select: { label: '^Přiřazení k: caput femoris', option: 'proximální konec' } },
          { select: { label: '^Přiřazení k: linea aspera', option: 'tělo' } },
          { select: { label: '^Přiřazení k: condylus medialis', option: 'distální konec' } },
          { waitForText: '^Uloženo$' },
          goToQuestion(5),
          { waitForText: '^Otázka 5 z 6' },
          // The order shown counts only once it is confirmed (or moved).
          { click: { role: 'button', name: '^Pořadí je správně$' } },
          { waitForText: '^Uloženo$' },
          goToQuestion(6),
          { waitForText: 'Nebo vyberte oblast podle písmene' },
          { waitForSelector: '[data-viewer-state="idle"]' },
          // The letters are drawn for each attempt: the one whose colour is the head's.
          { chooseLetter: { area: 'caput femoris', csv: 'femur.1001-parts1.csv' } },
          { waitForText: '^Uloženo$' },
          { wait: 2000 },
          // Choosing flies the camera to the area; the default view shows the whole bone with the head highlighted.
          { click: { role: 'button', name: '^Zobrazit ovládání modelu$' } },
          { click: { role: 'button', name: '^Výchozí pohled$' } },
          { click: { role: 'button', name: '^Skrýt ovládání modelu$' } },
          // At the top of the page: scrolled, the picture would show the hidden skip link over its edge.
          { scrollTo: { selector: 'h1', top: 200 } },
          { wait: 2000 },
        ],
        region: { selector: 'main' },
      },
      {
        // V11-3 (#137): the network drops, the open answer is typed anyway; back online it is saved before the summary.
        name: 'offline',
        steps: [
          { offline: true },
          goToQuestion(3),
          { fill: { label: '^Vaše odpověď', text: 'collum femoris' } },
          { waitForText: 'Spojení se serverem se přerušilo' },
          { wait: 2500 },
        ],
      },
      {
        name: 'summary',
        steps: [
          { offline: false },
          { waitForText: '^Uloženo$' },
          { click: { role: 'button', name: '^Shrnutí před odesláním$' } },
          { waitForText: '^Všech 6 otázek je zodpovězeno$' },
        ],
      },
      {
        name: 'result',
        steps: [
          // With every question answered the summary's button is "Odeslat kvíz" ("Opravdu odeslat" with gaps).
          { click: { role: 'button', name: '^Odeslat kvíz$' } },
          { waitForText: '^Výsledek: ' },
          { wait: 800 },
        ],
      },
    ],
  },
  'chapter-find': {
    user: 'novakova',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/chapters' }, { waitForText: CHAPTER }, { wait: 500 }] },
      {
        name: 'search',
        steps: [{ goto: '/chapters' }, { fill: { label: 'Hledat kapitoly', text: 'aspera' } }, { waitForText: '^1 kapitola' }, { wait: 1000 }],
      },
      {
        name: 'filters',
        steps: [
          { goto: '/chapters' },
          { waitForText: CHAPTER },
          { click: { role: 'button', name: '^Filtry' } },
          { wait: 500 },
        ],
      },
      {
        // Opened from the list without a search, so no word of the text is highlighted.
        name: 'reader',
        steps: [
          { goto: '/chapters' },
          { click: { role: 'link', name: `^${CHAPTER}$` } },
          { waitForText: 'Obsah kapitoly' },
          ...sceneReady,
        ],
      },
    ],
  },
  'profile-roles': {
    user: 'novakova',
    themes: ['light'],
    shots: [
      { name: 'profile', steps: [{ goto: '/profile' }, { waitForText: 'Odhlásit se' }, { wait: 1500 }] },
      {
        name: 'settings',
        steps: [{ scrollTo: { selector: section('Nastavení'), top: 80 } }, { wait: 500 }],
      },
    ],
  },
  'chapter-view': {
    user: 'novakova',
    themes: ['light'],
    viewport: { width: 960, height: 900 },
    shots: [
      {
        name: 'toc',
        steps: [
          ...openChapter(CHAPTER),
          { click: { role: 'button', name: 'Obsah kapitoly' } },
          { fill: { label: 'Hledat v kapitole', text: 'chocholík' } },
          { wait: 800 },
        ],
        // The panel covers the window: the picture ends a little below the last found subchapter.
        region: {
          selector: 'div[role="region"]:has(ol[class*="tocList"])',
          until: 'ol[class*="tocList"] > li:last-child',
          padding: 24,
        },
      },
      {
        name: 'area',
        steps: [
          ...openChapter(CHAPTER),
          // The reader opens where Tereza stopped; the link is in the first subchapter.
          { click: { role: 'button', name: '^1\\. Hlavice a krček' } },
          ...sceneReady,
          { click: { role: 'button', name: '^Hlavice stehenní kosti \\(caput femoris\\)$' } },
          { scrollTo: 'canvas[role="application"]' },
          { wait: 2000 },
        ],
        region: { selector: 'section:has(h2:text-matches("^Model: "))' },
      },
      {
        // V11-11 (#88): Tereza has read the first subchapter of the second chapter; the bar and its count.
        name: 'progress',
        steps: [...openChapter(BODY), { waitForText: '^Přečteno 1 z 3$' }, { wait: 500 }],
        // From the chapter's title to the progress bar and its count (a clip of the whole page, so the model pinned
        // above the text does not cover the title).
        region: { selector: 'main div:has(> h1)', until: '[class*="progressBar"]', padding: 10 },
      },
      {
        // The question before a link out of MISH: a link typed into the editor and followed in the preview (not saved).
        name: 'link',
        steps: [
          { signInAs: 'horakova' },
          ...editChapter,
          { selectText: 'kolodiafyzární úhel' },
          { click: { role: 'button', name: '^Odkaz$' } },
          { fill: { label: '^Adresa odkazu', text: 'https://www.wikiskripta.eu/w/Femur' } },
          { click: { role: 'button', name: '^Použít$' } },
          { click: { role: 'button', name: 'Náhled pro studenty' } },
          { wait: 1500 },
          { click: { role: 'link', name: '^kolodiafyzární úhel' } },
          { waitForText: 'wikiskripta' },
          { wait: 500 },
        ],
        region: { selector: '[role="alertdialog"], [role="dialog"]:has-text("wikiskripta")' },
      },
    ],
  },
  'model-view': {
    user: 'novakova',
    themes: ['light'],
    viewport: { width: 1280, height: 900 },
    shots: [
      { name: 'detail', steps: [...openModel, ...sceneReady] },
      {
        name: 'area',
        steps: [
          ...openModel,
          ...sceneReady,
          ...showArea('caput femoris'),
          { scrollTo: 'canvas[role="application"]' },
          { wait: 2000 },
        ],
      },
      {
        // The model has an anatomical orientation: the view cube names its faces (Anterior, Cranialis…).
        name: 'orientation',
        steps: [
          ...openModel,
          ...sceneReady,
          { click: { role: 'button', name: '^Zobrazit kostku pohledů$' } },
          { scrollTo: 'canvas[role="application"]' },
          { wait: 2000 },
        ],
      },
    ],
  },
  'model-create': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'form',
        steps: [
          { goto: '/models/new' },
          { fill: { label: '^Název modelu', text: 'Stehenní kost, nový sken' } },
          { upload: { assets: FEMUR } },
          { waitForCount: { text: '^bez virů$', count: FEMUR.length } },
          { wait: 1000 },
        ],
      },
      {
        // The same form: the anatomical orientation of the femur and the main texture (not saved).
        name: 'orientation',
        steps: [
          { click: { role: 'button', name: '^Nastavit orientaci$' } },
          { select: { label: '^Dopředu \\(anteriorně\\) míří osa', option: '+Z' } },
          { select: { label: '^Nahoru \\(kraniálně\\) míří osa', option: '−X' } },
          { wait: 500 },
        ],
        region: { selector: 'div[role="group"]:has(> span > span:text-is("Anatomická orientace"))' },
      },
      {
        name: 'warning',
        steps: [
          { goto: '/models/new' },
          { fill: { label: '^Název modelu', text: 'Stehenní kost, nový sken' } },
          // One area more than the mask paints: the colour check warns before anything is saved (#43).
          {
            upload: {
              assets: [
                ...FEMUR.slice(0, 3),
                { name: 'femur.1001-parts1.csv', append: '#ffff80;tuberculum adductorium' },
              ],
            },
          },
          { waitForCount: { text: '^bez virů$', count: 4 } },
          { click: { role: 'button', name: '^Celý seznam' } },
          { waitForText: 'tuberculum adductorium' },
          { wait: 500 },
        ],
        region: { selector: 'section:has(> div > :is(h2, h3):text-is("Kontrola"))' },
      },
      {
        name: 'publish',
        steps: [{ click: { role: 'button', name: '^Publikovat$' } }, { waitForText: 'Publikovat model s upozorněními' }],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'model-edit': {
    user: 'horakova',
    themes: ['light'],
    // The whole bone in the owner's detail.
    viewport: { width: 1280, height: 1000 },
    shots: [
      { name: 'detail', steps: [...openModel, ...sceneReady] },
      {
        name: 'form',
        steps: [
          ...openModel,
          { click: { role: 'link', name: '^Upravit model$' } },
          { waitForText: 'Anatomická orientace' },
          { wait: 800 },
        ],
      },
      {
        name: 'picture',
        steps: [
          ...openModel,
          { click: { role: 'link', name: '^Upravit model$' } },
          { waitForText: '^Automatický obrázek$' },
          { wait: 1500 },
        ],
        region: { selector: 'section:has(> :is(h2, h3):text-is("Obrázek modelu"))', padding: 8 },
      },
      {
        // A new CSV for "Výběžky a plochy" without caput femoris (a new CSV pairs with a stored texture by the texture's
        // name, #244): the practice quiz and the first chapter point at it, so the impact dialog lists them (not saved).
        name: 'impact',
        steps: [
          { click: { role: 'button', name: '^Odebrat femur\\.1001-parts1\\.csv$' } },
          {
            upload: {
              assets: [{ name: 'femur.1001-parts1.csv', as: 'Výběžky a plochy.csv', dropArea: 'caput femoris' }],
            },
          },
          { waitForText: '^bez virů$' },
          { click: { role: 'button', name: '^Uložit změny$' } },
          { waitForText: 'Odebrané oblasti' },
          { wait: 800 },
        ],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'model-delete': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [
          ...openModel,
          { click: { role: 'button', name: '^Smazat model$' } },
          { waitForSelector: '[role="alertdialog"]:has-text("smazat ho nejde")' },
          { wait: 300 },
        ],
        region: { selector: '[role="alertdialog"]' },
      },
    ],
  },
  'chapter-create': {
    user: 'horakova',
    themes: ['light'],
    // The editor's first line of text whole under the name and the check.
    viewport: { width: 1280, height: 900 },
    shots: [
      {
        // A new chapter: its name and the first lines of text (not saved).
        name: 'content',
        steps: [
          { goto: '/chapters/new' },
          { waitForSelector: '[data-editor-ready="true"]' },
          { fill: { label: '^Název kapitoly', text: 'Kyčelní kloub' } },
          {
            type: {
              selector: '[contenteditable="true"]',
              text: 'Kyčelní kloub spojuje hlavici stehenní kosti s jamkou pánevní kosti.',
            },
          },
          // Back to the top: the heading and the name above the text.
          { scrollTo: { selector: 'main h1', top: 24 } },
          { wait: 500 },
        ],
      },
      {
        // The default model above the outline and the model of each subchapter in it.
        name: 'models',
        steps: [...editChapter, { wait: 500 }],
        region: { selector: 'div[class^="outline-"]', padding: 16 },
      },
      {
        name: 'area',
        steps: [
          ...editChapter,
          { selectText: 'kolodiafyzární úhel' },
          { click: { role: 'button', name: '^Vložit' } },
          { click: { role: 'menuitem', name: '^Oblast modelu' } },
          { waitForText: 'Propojit text s oblastí modelu' },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        name: 'import',
        steps: [
          { goto: '/chapters' },
          { click: { role: 'button', name: 'Importovat z Moodle' } },
          { waitForText: 'Přetáhněte sem soubor ZIP' },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        // Writing by subchapter: the second one alone. Last: the browser remembers the choice.
        name: 'parts',
        steps: [
          ...editChapter,
          { click: { role: 'button', name: '^Po podkapitolách$' } },
          { click: { role: 'button', name: '^2\\. Velký a malý chocholík' } },
          { wait: 1500 },
        ],
      },
    ],
  },
  'chapter-edit': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      { name: 'editor', steps: [...editChapter] },
      {
        name: 'preview',
        steps: [...editChapter, { click: { role: 'button', name: 'Náhled pro studenty' } }, { wait: 2000 }],
      },
      {
        name: 'image',
        steps: [
          ...editChapter,
          { click: { role: 'button', name: '^Vložit' } },
          { click: { role: 'menuitem', name: '^Obrázek' } },
          { waitForText: 'Velký obrázek se před nahráním zmenší' },
        ],
        // Just inside the dialog's edge (it has 24 px of padding): its half pixel would show the page behind.
        region: {
          selector: '[role="dialog"] > [class^="header"]',
          until: '[role="dialog"] > [class^="actions"]',
          padding: 23,
        },
      },
      {
        name: 'link',
        steps: [
          ...editChapter,
          { selectText: 'kyčelním kloubu' },
          { click: { role: 'button', name: '^Odkaz$' } },
          { click: { role: 'tab', name: '^V aplikaci$' } },
          { waitForText: BODY },
          { wait: 500 },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        // The seed saved the chapter twice: the first save is in its history.
        name: 'history',
        steps: [
          ...editChapter,
          { click: { role: 'button', name: '^Historie verzí$' } },
          { waitForText: '^Verze 1 · ' },
          { wait: 300 },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        name: 'restore',
        steps: [{ click: { role: 'button', name: '^Zobrazit' } }, { waitForText: '^Obnovit tuto verzi$' }, { wait: 500 }],
        region: { selector: '[role="dialog"]' },
      },
      {
        // Publishing the draft asks who may read it (not published).
        name: 'publish',
        steps: [...publishToChosen, { wait: 300 }],
        region: { selector: '[role="dialog"], [role="alertdialog"]' },
      },
      {
        name: 'import',
        steps: [
          ...editChapter,
          { click: { role: 'button', name: '^Importovat z Moodle$' } },
          { waitForText: '^Import z Moodle do kapitoly$' },
          { wait: 300 },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        // The administrator's dialog before a chapter becomes the public sample (not confirmed).
        name: 'sample',
        steps: [
          { signInAs: 'kral' },
          ...openChapter(CHAPTER),
          { click: { role: 'button', name: '^Nastavit jako veřejnou ukázku$' } },
          { waitForSelector: '[role="dialog"], [role="alertdialog"]' },
          { wait: 1500 },
        ],
        region: { selector: '[role="dialog"], [role="alertdialog"]' },
      },
    ],
  },
  'chapter-delete': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [
          ...editChapter,
          { click: { role: 'button', name: '^Smazat kapitolu$' } },
          { waitForText: '^Smaže se:$' },
        ],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'owner-change': {
    user: 'kral',
    themes: ['light'],
    shots: [
      {
        name: 'pick',
        steps: [
          ...openModel,
          { click: { role: 'button', name: '^Změnit vlastníka$' } },
          { waitForText: 'Nabízejí se učitelé' },
          { click: { role: 'button', name: '^doc\\. MUDr\\. Petr Svoboda' } },
          { wait: 500 },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        name: 'confirm',
        steps: [{ click: { role: 'button', name: '^Vybrat' } }, { waitForText: 'Původní vlastník' }],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'quiz-create': {
    user: 'horakova',
    themes: ['light'],
    // Tall enough for the basics, "Spjatá kapitola" too, above the sticky save bar.
    viewport: { width: 1280, height: 1300 },
    shots: [
      // The page without the empty rest of the tall window.
      {
        name: 'list',
        steps: [{ goto: '/quizzes' }, { waitForText: '^Nový kvíz$' }, { waitForText: QUIZ }],
        region: { selector: 'main', until: 'main > :last-child' },
      },
      {
        // Before anything is written: the bar at the bottom says what is still missing.
        name: 'check',
        steps: [{ goto: '/quizzes/new' }, { waitForText: '^Název a nastavení$' }, { waitForText: 'Před publikováním zbývá' }, { wait: 500 }],
        region: { selector: '[aria-label="Akce editoru kvízu"]' },
      },
      {
        name: 'basics',
        steps: [
          { fill: { label: '^Název kvízu', text: 'Kosti dolní končetiny: opakování' } },
          { fill: { label: '^Popis', text: 'Opakování názvosloví kostí dolní končetiny před zápočtem.' } },
          { fill: { label: '^Časový limit', text: '15' } },
          { wait: 500 },
        ],
        region: { selector: 'section:has(> h2:text-is("Název a nastavení"))' },
      },
      {
        name: 'question',
        steps: [
          { click: { role: 'button', name: '^1\\s*Bez znění' } },
          { fill: { label: '^Text otázky', text: 'Která kost je nejdelší v lidském těle?' } },
          { fill: { label: '^Možnost 1', text: 'Stehenní kost (femur)' } },
          { fill: { label: '^Možnost 2', text: 'Holenní kost (tibia)' } },
          { click: { role: 'radio', name: '^Správná odpověď: možnost 1$' } },
          { wait: 500 },
        ],
        region: { selector: card(1) },
      },
    ],
  },
  'quiz-edit': {
    user: 'horakova',
    themes: ['light'],
    // Tall enough for the texture question's card (its scene keeps 4 : 3) above the sticky save bar.
    viewport: { width: 1280, height: 1500 },
    shots: [
      // The page without the empty rest of the tall window.
      {
        name: 'detail',
        steps: [...openQuiz, { wait: 500 }],
        region: { selector: 'main', until: 'main > :last-child' },
      },
      {
        name: 'editor',
        steps: [...editQuiz, { click: { role: 'button', name: '^1\\s*Která část' } }, { wait: 500 }],
        // Without the empty rest of the tall window and the bar at its bottom.
        region: { selector: 'main', until: 'main section[aria-labelledby$="-questions"]' },
      },
      {
        name: 'matching',
        steps: [{ click: { role: 'button', name: '^4\\s*Přiřaďte' } }, { wait: 500 }],
        region: { selector: card(4) },
      },
      {
        name: 'ordering',
        steps: [{ click: { role: 'button', name: '^5\\s*Seřaďte' } }, { wait: 500 }],
        region: { selector: card(5) },
      },
      {
        name: 'texture',
        steps: [
          { click: { role: 'button', name: '^6\\s*Označte' } },
          { click: { role: 'button', name: '^Ukázat model$' } },
          { waitForSelector: '[data-viewer-state="idle"]' },
          { wait: 1500 },
          // The scene flies to the question's area; the default view shows the whole bone with the area in colour.
          { click: { role: 'button', name: '^Zobrazit ovládání modelu$' } },
          { click: { role: 'button', name: '^Výchozí pohled$' } },
          { click: { role: 'button', name: '^Skrýt ovládání modelu$' } },
          // The card under the sticky action bar, so the bar stays out of the picture.
          { scrollTo: { selector: card(6), top: 120 } },
          { wait: 2000 },
        ],
        region: { selector: card(6) },
      },
    ],
  },
  'quiz-delete': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [
          ...openQuiz,
          { click: { role: 'button', name: '^Smazat kvíz$' } },
          { waitForText: '^Smaže se:$' },
        ],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  // After quiz-view: Tereza's new attempt is the newest result.
  'quiz-results': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'list',
        steps: [{ goto: '/quizzes/results' }, { waitForText: '^Výsledky kvízů$' }, { waitForText: QUIZ }, { wait: 500 }],
      },
      {
        name: 'filters',
        steps: [{ click: { role: 'button', name: '^Filtry' } }, { waitForText: '^Odesláno od$' }, { wait: 300 }],
        region: { selector: '[role="search"]', padding: 16 },
      },
      {
        name: 'overview',
        steps: [
          { click: { role: 'link', name: '^Přehled kvízu$' } },
          { waitForText: 'Úspěšnost po otázkách' },
          { waitForText: 'Kvalita otázek' },
          { wait: 1000 },
        ],
      },
    ],
  },
  dashboard: {
    user: 'novakova',
    themes: ['light'],
    shots: [
      { name: 'student', steps: [...dashboard, { waitForText: '^Pokračovat ve čtení$' }, { wait: 1500 }] },
      {
        // The tour, started from the account menu.
        name: 'tour',
        steps: [
          { click: { role: 'button', name: '^Účet' } },
          { click: { role: 'menuitem', name: '^Prohlídka systému$' } },
          { waitForText: '^Krok 1 z ' },
          // The welcome step frames nothing; the second one frames a part of the page.
          { click: { role: 'button', name: '^Další$' } },
          { waitForText: '^Krok 2 z ' },
          { wait: 800 },
        ],
      },
      {
        name: 'teacher',
        steps: [
          { signInAs: 'horakova' },
          ...dashboard,
          { waitForText: '^Vyžaduje pozornost$' },
          { waitForText: BODY },
          { wait: 1500 },
        ],
      },
      {
        name: 'admin',
        steps: [{ signInAs: 'kral' }, ...dashboard, { waitForText: '^Nově publikováno$' }, { wait: 1500 }],
      },
      {
        name: 'people',
        steps: [
          { goto: '/people' },
          { fill: { label: '^Hledat podle jména', text: 'horák' } },
          { waitForText: 'Jana Horáková' },
          { wait: 800 },
        ],
        region: { selector: 'main', until: 'main > :last-child' },
      },
      {
        name: 'use',
        steps: [{ goto: '/use-summary' }, { waitForText: '^Po měsících$' }, { wait: 800 }],
      },
    ],
  },
  'my-study': {
    user: 'novakova',
    themes: ['light'],
    shots: [
      {
        name: 'study',
        steps: [{ goto: '/profile' }, { waitForText: '^Co si zopakovat$' }, { wait: 800 }],
        region: { selector: section('Moje studium') },
      },
      {
        name: 'data',
        steps: [{ waitForText: '^Co se o mně zaznamenalo$' }, { wait: 300 }],
        region: { selector: section('Data o mém učení') },
      },
    ],
  },
  'learning-analytics': {
    user: 'horakova',
    themes: ['light'],
    shots: [
      {
        name: 'reach',
        steps: [...openChapter(CHAPTER), { waitForText: '^Kapitolu otevřelo ' }, { wait: 500 }],
        region: { selector: section('Dosah kapitoly') },
      },
      {
        name: 'problems',
        steps: [...openModel, { waitForText: '^Ze 2 vašich kvízů' }, { wait: 500 }],
        region: { selector: section('Problémové oblasti') },
      },
      {
        name: 'heatmap',
        steps: [
          { click: { role: 'button', name: '^Zobrazit výběry studentů$' } },
          { waitForText: '^Na texturu klikalo ' },
          { wait: 3000 },
        ],
        region: { selector: section('Výběry studentů na textuře') },
      },
      {
        name: 'quality',
        steps: [
          ...openQuiz,
          { click: { role: 'link', name: '^Výsledky studentů$' } },
          { waitForText: '^Kvalita otázek$' },
          { click: { role: 'button', name: '^Zobrazit podrobnosti otázky 6$' } },
          { waitForText: '^Kterou oblast studenti vybírali$' },
          // Back to the top: scrolled, the picture would show the hidden skip link over its edge.
          { scrollTo: { selector: 'h1', top: 200 } },
          { wait: 500 },
        ],
        region: { selector: section('Kvalita otázek'), padding: 16 },
      },
      {
        name: 'study',
        steps: [{ waitForText: '^Dočetli kapitolu$' }, { wait: 300 }],
        region: { selector: section('Studium a výsledek'), padding: 16 },
      },
    ],
  },
  groups: {
    user: 'horakova',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/courses/groups' }, { waitForText: GROUP }, { wait: 500 }] },
      {
        name: 'detail',
        steps: [{ click: { role: 'link', name: GROUP } }, { waitForText: '^12 členů$' }, { waitForText: 'Nováková' }, { wait: 500 }],
        // The whole page, down to the members of the group.
        region: { selector: 'main', until: 'main' },
      },
      {
        name: 'code',
        steps: [{ click: { role: 'button', name: '^Vygenerovat nový kód$' } }, { waitForText: '^Nový kód pro zápis$' }],
        region: { selector: '[role="alertdialog"]:has(h2:text-is("Nový kód pro zápis"))' },
      },
    ],
  },
  'group-join': {
    user: 'kucera',
    themes: ['light'],
    shots: [
      {
        name: 'form',
        steps: [{ goto: '/courses/join' }, { fill: { label: '^Kód pro zápis', text: 'k7mp-3qxa' } }, { wait: 300 }],
      },
    ],
  },
  'chapter-access': {
    user: 'horakova',
    themes: ['light'],
    // Tall enough for the panel with the open form under the header.
    viewport: { width: 1280, height: 1100 },
    shots: [
      {
        name: 'panel',
        steps: [
          ...openChapter(CHAPTER),
          { waitForText: `Skupina ${GROUP}` },
          { scrollTo: ACCESS },
          { wait: 300 },
        ],
        region: { selector: ACCESS },
      },
      {
        // The form for a new grant: to a group, picked from the teacher's groups (not saved).
        name: 'add',
        steps: [
          { click: { role: 'button', name: '^Přidat zpřístupnění$' } },
          { click: { role: 'button', name: 'Komu' } },
          { click: { role: 'option', name: '^Skupině$' } },
          { click: { role: 'button', name: 'Skupina$' } },
          { click: { role: 'option', name: `^${GROUP}` } },
          { scrollTo: { selector: `${ACCESS} h3`, top: 80 } },
          { wait: 500 },
        ],
        region: { selector: ACCESS },
      },
      {
        // When publishing: "Jen vybraným skupinám a studentům", a group picked in its dialog (not published).
        name: 'picker',
        steps: [
          ...publishToChosen,
          { click: { role: 'button', name: '^Přidat skupinu$' } },
          { waitForText: '^Vybrat skupinu$' },
          { click: { role: 'button', name: `^${GROUP}` } },
          { wait: 500 },
        ],
        region: { selector: '[role="dialog"]:has(h2:text-is("Vybrat skupinu"))' },
      },
      {
        // The administrator's page of one student: what she can open and why.
        name: 'person',
        steps: [
          { signInAs: 'kral' },
          { goto: '/people' },
          { fill: { label: '^Hledat podle jména', text: 'novakova' } },
          { click: { role: 'link', name: 'Tereza Nováková' } },
          { waitForText: '^Co může otevřít$' },
          { waitForText: BODY },
          { scrollTo: { selector: 'h2:text-is("Co může otevřít")', top: 80 } },
          { wait: 800 },
        ],
        region: {
          // From "what this person can open" to the end of the quizzes.
          selector: 'main section:nth-of-type(1)',
          until: 'main section:nth-of-type(3)',
          padding: 16,
        },
      },
    ],
  },
  'course-view': {
    user: 'novakova',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/courses' }, { waitForText: COURSE }, { wait: 500 }] },
      {
        name: 'page',
        steps: [{ click: { role: 'link', name: `^${COURSE}$` } }, { waitForText: '^Zpět na kurzy$' }, { wait: 500 }],
      },
      {
        // Opened from the course: its last subchapter ends with where the chapter is in the course and the next one.
        name: 'reader',
        steps: [
          { click: { role: 'link', name: '^Pokračovat: ' } },
          { waitForText: '^Přečteno ' },
          { click: { role: 'link', name: '^Další podkapitola' } },
          { wait: 800 },
          { click: { role: 'link', name: '^Další podkapitola' } },
          { waitForText: '^Kapitola \\d+ z \\d+ v kurzu' },
          // From the subchapter's text (whole lines) down to the course navigation.
          { scrollTo: { selector: '[role="region"][aria-label^="Text: "]', top: 24 } },
          { wait: 1500 },
        ],
      },
    ],
  },
  'course-manage': {
    user: 'horakova',
    themes: ['light'],
    // Tall enough for the whole editor of the course: the form with its three chapters, the owners and the sharing card.
    viewport: { width: 1280, height: 1550 },
    shots: [
      // The page without the empty rest of the tall window.
      {
        name: 'list',
        steps: [{ goto: '/courses' }, { waitForText: COURSE }, { wait: 500 }],
        region: { selector: 'main', until: 'main > :last-child' },
      },
      {
        name: 'editor',
        steps: [
          { click: { role: 'link', name: `^Upravit kurz ${COURSE}$` } },
          { waitForText: '^Kapitoly kurzu \\(3\\)$' },
          { wait: 500 },
        ],
      },
      {
        name: 'owners',
        steps: [
          { scrollTo: { selector: section('Vlastníci'), top: 80 } },
          { wait: 300 },
        ],
        region: { selector: section('Vlastníci'), padding: 16 },
      },
      {
        name: 'access',
        steps: [{ scrollTo: { selector: section('Zpřístupnění kurzu'), top: 80 } }, { wait: 300 }],
        region: { selector: section('Zpřístupnění kurzu') },
      },
    ],
  },
};
