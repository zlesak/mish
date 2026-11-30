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
};
