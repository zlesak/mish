// What the screenshots of each guide show, declaratively (M2-13). `node scripts/docs/capture-screenshots.mjs --base <url>`
// replays these against a running stack with the seed data (the e2e warm-up seed: "Ukázková kapitola (e2e)", the
// seeded model; the staging seed of scripts/seed: "Základní tvary (ukázka)", "Koule (ukázka)", M2-14c) and writes `<guide>-<shot>.webp` (and `-dark.webp`) into apps/shell/public/docs/img (public guides) or
// apps/api/guides/img (role guides, served by the API, M2-14a). After a UI change
// run it again and the guides' pictures are current; the guide JSON names the files it uses.
//
// guide:   { user, themes?, viewport?, shots }   user = a persona of the local realm (alice/dana teachers, bart student,
//          carol admin); viewport (default 1280 × 800) narrower where a scene and its area list should fit one picture
// shot:    { name, steps, region? }   steps run in order, the screenshot is taken after the last one
// step:    { goto: '/path' } | { click: { role, name } } | { fill: { label, text } } | { press: 'Enter' }
//          | { waitForText: 'text' } | { waitForSelector: 'css' } | { waitForCount: { text, count } } (at least)
//          | { upload: { files: ['repo/path', …], inline: [{ name, text }] } } (into the page's first file input)
//          | { selectText: 'text' } (in the chapter editor) | { scrollTo: 'css' } (centre it) | { wait: ms }
//          | { signInAs: 'bart' } (another persona from here on, V11-11) | { offline: true|false } (the network, V11-11)
// region:  { selector } = shoot that element instead of the viewport
//
// Names are matched as regular expressions (Czech texts are in packages/i18n/locales/cs).
// The staging seed (scripts/seed): a chapter with two subchapters, an area link and a picture, and its main model.
const openTvary = [
  { goto: '/chapters?hledat=Základní tvary' },
  { click: { role: 'link', name: 'Základní tvary \\(ukázka\\)' } },
  { waitForText: 'Obsah kapitoly' },
];
const editTvary = [
  ...openTvary,
  { click: { role: 'link', name: '^Upravit kapitolu$' } },
  { waitForSelector: '[data-editor-ready="true"]' },
  { wait: 800 },
];
const openKoule = [
  { goto: '/models?hledat=Koule (ukázka)' },
  { click: { role: 'link', name: '^Koule \\(ukázka\\)$' } },
  { waitForText: 'pojmenované oblasti' },
];
/** koule-oblasti.csv with a fourth colour the texture does not have (the colour check's warning). */
const CSV_EXTRA = '#ff0000;Severní pól\n#00ff00;Rovník\n#0000ff;Jižní pól\n#808080;Šedá oblast\n';
/** The scene has drawn the model with its texture (the viewer's state, as e2e/lib/scene.ts waits for it). */
const sceneReady = [{ waitForSelector: '[data-viewer-state="idle"]' }, { wait: 1500 }];
/** The e2e fixture model: OBJ sphere, main texture, areas texture and its CSV (three areas). */
const MODEL_FILES = [
  'e2e/fixtures/models/koule.obj',
  'e2e/fixtures/models/koule.jpg',
  'e2e/fixtures/models/koule-oblasti.jpg',
  'e2e/fixtures/models/koule-oblasti.csv',
];

/** The seeded quiz with all six question types (scripts/seed/data.ts), opened from the listing. */
const QUIZ = 'Kvíz: základní tvary \\(ukázka\\)';
const openQuiz = [
  { goto: '/quizzes?hledat=Kvíz: základní tvary' },
  { click: { role: 'link', name: QUIZ } },
  { waitForText: 'O kvízu' },
];
const startQuiz = [{ click: { role: 'link', name: '^Spustit kvíz$' } }, { waitForText: '^Otázka 1 z 6$' }];
const goToQuestion = (n) => ({ click: { role: 'button', name: `^Otázka ${n}, ` } });
/** A question card of the editor, by its number (the card is a section named by its heading). */
const card = (n) => `section[aria-labelledby$="-title"]:has(h3:text-matches("^Otázka ${n}[^0-9]"))`;
const editQuiz = [...openQuiz, { click: { role: 'link', name: '^Upravit$' } }, { waitForText: '^Základní údaje$' }, { wait: 800 }];

export const guides = {
  'chapter-find': {
    user: 'bart',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/chapters' }, { waitForText: 'Ukázková kapitola' }] },
      {
        name: 'search',
        steps: [{ goto: '/chapters' }, { fill: { label: 'Hledat kapitoly', text: 'Ukázková' } }, { wait: 800 }],
      },
      {
        name: 'reader',
        steps: [
          { goto: '/chapters?hledat=Ukázková' },
          { click: { role: 'link', name: 'Ukázková kapitola' } },
          { waitForText: 'Obsah kapitoly' },
          { wait: 1500 },
        ],
      },
    ],
  },
  'profile-roles': {
    user: 'bart',
    themes: ['light'],
    shots: [{ name: 'profile', steps: [{ goto: '/profil' }, { waitForText: 'výchozí role' }] }],
  },
  'chapter-view': {
    user: 'bart',
    themes: ['light'],
    viewport: { width: 960, height: 900 },
    shots: [
      {
        name: 'toc',
        steps: [
          ...openTvary,
          { click: { role: 'button', name: 'Obsah kapitoly' } },
          { fill: { label: 'Hledat v kapitole', text: 'válec' } },
          { wait: 800 },
        ],
      },
      {
        name: 'area',
        steps: [
          ...openTvary,
          ...sceneReady,
          { click: { role: 'button', name: '^rovník$' } },
          { scrollTo: 'canvas[role="application"]' },
          { wait: 1500 },
        ],
      },
      {
        // V11-11 (#88): the bar after reading the first subchapter to its end and moving to the second.
        name: 'progress',
        steps: [
          ...openTvary,
          { click: { role: 'button', name: '^2\\. Válec' } },
          { waitForText: '^Přečteno 1 z 2$' },
          { wait: 500 },
        ],
      },
    ],
  },
  'model-view': {
    user: 'bart',
    themes: ['light'],
    viewport: { width: 960, height: 900 },
    shots: [
      { name: 'detail', steps: [...openKoule, ...sceneReady] },
      {
        name: 'area',
        steps: [
          ...openKoule,
          ...sceneReady,
          { click: { role: 'button', name: '^Rovník$' } },
          { scrollTo: 'canvas[role="application"]' },
          { wait: 1500 },
        ],
      },
    ],
  },
  'model-create': {
    user: 'alice',
    themes: ['light'],
    shots: [
      {
        name: 'form',
        steps: [
          { goto: '/models/novy' },
          { fill: { label: '^Název modelu', text: 'Koule s oblastmi' } },
          { upload: { files: MODEL_FILES } },
          { waitForCount: { text: '^bez virů$', count: 4 } },
          { wait: 1000 },
        ],
      },
      {
        name: 'warning',
        steps: [
          { goto: '/models/novy' },
          { fill: { label: '^Název modelu', text: 'Koule s oblastmi' } },
          // One colour more than the texture has: the colour check warns before anything is saved (#43).
          { upload: { files: MODEL_FILES.slice(0, 3), inline: [{ name: 'koule-oblasti.csv', text: CSV_EXTRA }] } },
          { waitForCount: { text: '^bez virů$', count: 4 } },
          { waitForText: 'v textuře koule-oblasti není' },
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
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'detail', steps: [...openKoule, ...sceneReady] },
      {
        name: 'form',
        steps: [...openKoule, { click: { role: 'link', name: '^Upravit model$' } }, { waitForText: 'Nahradit soubory' }],
      },
      {
        // V11-9: the seed quiz asks about the sphere's texture, so replacing its files shows the impact dialog (not saved).
        name: 'impact',
        steps: [
          { upload: { files: MODEL_FILES } },
          { waitForCount: { text: '^bez virů$', count: 4 } },
          { click: { role: 'button', name: '^Uložit změny$' } },
          { waitForText: 'Uložit změny modelu\\?' },
          { wait: 500 },
        ],
        region: { selector: '[role="alertdialog"]' },
      },
    ],
  },
  'model-delete': {
    user: 'alice',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [...openKoule, { click: { role: 'button', name: '^Smazat$' } }, { waitForText: 'nejde smazat' }],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'chapter-create': {
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'content', steps: [...editTvary, { scrollTo: '[contenteditable="true"]' }, { wait: 300 }] },
      {
        name: 'models',
        steps: [...editTvary, { waitForText: 'Modely podkapitol' }],
        region: { selector: 'section:has(h2:text-is("Modely podkapitol"))' },
      },
      {
        name: 'area',
        steps: [
          ...editTvary,
          { selectText: 'dva póly' },
          { click: { role: 'button', name: '^Oblast modelu$' } },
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
    ],
  },
  'chapter-edit': {
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'editor', steps: [...editTvary] },
      {
        name: 'preview',
        steps: [...editTvary, { click: { role: 'button', name: 'Náhled pro studenty' } }, { wait: 1500 }],
      },
      {
        name: 'image',
        steps: [
          ...editTvary,
          { click: { role: 'button', name: '^Vložit$' } },
          { click: { role: 'menuitem', name: '^Obrázek' } },
          { waitForText: 'Velký obrázek se před nahráním zmenší' },
        ],
        region: { selector: '[role="dialog"]' },
      },
      {
        name: 'link',
        steps: [
          ...editTvary,
          { selectText: 'dva póly' },
          { click: { role: 'button', name: '^Odkaz$' } },
          { click: { role: 'tab', name: '^V aplikaci$' } },
          { waitForText: 'Základní tvary \\(ukázka\\)' },
          { wait: 500 },
        ],
        region: { selector: '[role="dialog"]' },
      },
    ],
  },
  'chapter-delete': {
    user: 'alice',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [
          ...editTvary,
          { click: { role: 'button', name: '^Smazat kapitolu$' } },
          { waitForText: 'Smazání nejde vrátit' },
        ],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  'owner-change': {
    user: 'carol',
    themes: ['light'],
    shots: [
      {
        name: 'pick',
        steps: [
          ...openKoule,
          { click: { role: 'button', name: '^Změnit vlastníka$' } },
          { waitForText: 'Nabízejí se učitelé' },
          { click: { role: 'button', name: '^Dana Učitelka' } },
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
  'quiz-view': {
    user: 'bart',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/quizzes' }, { waitForText: 'Kvíz: základní tvary' }] },
      {
        name: 'chapter',
        steps: [
          ...openTvary,
          { waitForText: 'Ověřte si znalosti' },
          { scrollTo: 'section:has(:is(h2, h3):text-is("Ověřte si znalosti"))' },
          { wait: 300 },
        ],
        region: { selector: 'section:has(:is(h2, h3):text-is("Ověřte si znalosti"))' },
      },
      { name: 'detail', steps: [...openQuiz] },
      {
        name: 'question',
        steps: [...startQuiz, { click: { role: 'radio', name: '^Dva$' } }, { waitForText: '^Uloženo$' }],
      },
      {
        name: 'texture',
        steps: [
          goToQuestion(6),
          { waitForText: 'Nebo vyberte oblast podle písmene' },
          { waitForSelector: '[data-viewer-state="idle"]' },
          { click: { role: 'radio', name: '^Oblast B$' } },
          { wait: 1500 },
        ],
        region: { selector: 'main' },
      },
      {
        // V11-3 (#137): the network drops, the open answer is typed anyway; back online it is saved before the summary.
        name: 'offline',
        steps: [
          { offline: true },
          goToQuestion(3),
          { fill: { label: '^Vaše odpověď', text: 'rovník' } },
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
          { waitForText: 'Zbývá zodpovědět' },
        ],
      },
      {
        name: 'result',
        steps: [
          { click: { role: 'button', name: '^Opravdu odeslat$' } },
          { waitForText: '^Výsledek: ' },
          { wait: 500 },
        ],
      },
    ],
  },
  'quiz-create': {
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/quizzes' }, { waitForText: 'Vytvořit kvíz' }] },
      {
        name: 'basics',
        steps: [
          { goto: '/quizzes/novy' },
          { waitForText: '^Základní údaje$' },
          { fill: { label: '^Název kvízu', text: 'Kosti dolní končetiny' } },
          { fill: { label: '^Popis', text: 'Procvičení názvosloví kostí dolní končetiny.' } },
          { fill: { label: '^Časový limit', text: '15' } },
          { wait: 500 },
        ],
      },
      {
        name: 'question',
        steps: [
          { fill: { label: '^Text otázky', text: 'Která kost je nejdelší v lidském těle?' } },
          { fill: { label: '^Možnost 1', text: 'Stehenní kost' } },
          { fill: { label: '^Možnost 2', text: 'Holenní kost' } },
          { click: { role: 'radio', name: '^Správná odpověď: možnost 1$' } },
          { wait: 500 },
        ],
        region: { selector: card(1) },
      },
      {
        name: 'check',
        steps: [{ scrollTo: 'section:has(:is(h2, h3):text-is("Kontrola"))' }, { wait: 300 }],
        region: { selector: 'section:has(:is(h2, h3):text-is("Kontrola"))' },
      },
    ],
  },
  'quiz-edit': {
    user: 'alice',
    themes: ['light'],
    viewport: { width: 1280, height: 900 },
    shots: [
      { name: 'detail', steps: [...openQuiz] },
      { name: 'editor', steps: [...editQuiz] },
      {
        name: 'matching',
        steps: [{ click: { role: 'button', name: '^Rozbalit otázku 4$' } }, { wait: 300 }],
        region: { selector: card(4) },
      },
      {
        name: 'ordering',
        steps: [{ click: { role: 'button', name: '^Rozbalit otázku 5$' } }, { wait: 300 }],
        region: { selector: card(5) },
      },
      {
        name: 'texture',
        steps: [
          { click: { role: 'button', name: '^Rozbalit otázku 6$' } },
          { click: { role: 'button', name: '^Ukázat model$' } },
          { waitForSelector: '[data-viewer-state="idle"]' },
          { wait: 1500 },
        ],
        region: { selector: card(6) },
      },
    ],
  },
  'quiz-delete': {
    user: 'alice',
    themes: ['light'],
    shots: [
      {
        name: 'dialog',
        steps: [...openQuiz, { click: { role: 'button', name: '^Smazat$' } }, { waitForText: 'Opravdu chcete smazat kvíz' }],
        region: { selector: '[role="alertdialog"], [role="dialog"]' },
      },
    ],
  },
  // After quiz-view: needs the attempt bart submitted there (the config order is the run order).
  'quiz-results': {
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/quizzes/vysledky' }, { waitForText: '^Výsledky kvízů$' }, { waitForText: 'Kvíz: základní tvary' }] },
      {
        name: 'overview',
        steps: [
          { click: { role: 'link', name: '^Přehled kvízu$' } },
          { waitForText: 'Úspěšnost po otázkách' },
          { wait: 500 },
        ],
      },
    ],
  },
  // V11-11: the guides of v1.1 over the staging seed (group „1. ročník (ukázka)“ with bart, its chapter).
  dashboard: {
    user: 'bart',
    themes: ['light'],
    shots: [
      { name: 'student', steps: [{ goto: '/prehled' }, { waitForText: '^Pokračovat ve čtení$' }, { wait: 1500 }] },
      {
        name: 'teacher',
        steps: [{ signInAs: 'alice' }, { goto: '/prehled' }, { waitForText: '^Nově odevzdané kvízy$' }, { wait: 1500 }],
      },
    ],
  },
  groups: {
    user: 'alice',
    themes: ['light'],
    shots: [
      { name: 'list', steps: [{ goto: '/chapters/skupiny' }, { waitForText: '1\\. ročník \\(ukázka\\)' }] },
      {
        name: 'detail',
        steps: [
          { click: { role: 'link', name: '1\\. ročník \\(ukázka\\)' } },
          { waitForText: 'login bart' },
          { wait: 500 },
        ],
      },
      {
        name: 'code',
        steps: [{ click: { role: 'button', name: '^Vygenerovat nový kód$' } }, { waitForText: '^Nový kód pro zápis$' }],
        region: { selector: 'section:has(h2:text-is("Kód pro zápis"))' },
      },
    ],
  },
  'group-join': {
    user: 'erik',
    themes: ['light'],
    shots: [
      {
        name: 'form',
        steps: [{ goto: '/chapters/zapis' }, { fill: { label: '^Kód pro zápis', text: 'k7mp-3qxa' } }, { wait: 300 }],
      },
    ],
  },
  'chapter-access': {
    user: 'alice',
    themes: ['light'],
    shots: [
      {
        name: 'panel',
        steps: [
          { goto: '/chapters?hledat=Kapitola pro skupinu' },
          { click: { role: 'link', name: 'Kapitola pro skupinu \\(ukázka\\)' } },
          { waitForText: 'Skupina 1\\. ročník \\(ukázka\\)' },
          { scrollTo: 'section[aria-labelledby]:has(h2:text-is("Zpřístupnění"))' },
          { wait: 300 },
        ],
        region: { selector: 'section[aria-labelledby]:has(h2:text-is("Zpřístupnění"))' },
      },
      {
        name: 'add',
        steps: [
          { click: { role: 'button', name: '^Přidat zpřístupnění$' } },
          { click: { role: 'button', name: 'Komu' } },
          { click: { role: 'option', name: '^Skupině$' } },
          { wait: 500 },
        ],
        region: { selector: 'section[aria-labelledby]:has(h2:text-is("Zpřístupnění"))' },
      },
    ],
  },
};
