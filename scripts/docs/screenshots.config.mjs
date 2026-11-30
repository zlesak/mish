// What the screenshots of each guide show, declaratively (M2-13). `node scripts/docs/capture-screenshots.mjs --base <url>`
// replays these against a running stack with the seed data (the e2e warm-up seed: "Ukázková kapitola (e2e)", the
// seeded model) and writes `<guide>-<shot>.webp` (and `-dark.webp`) into apps/shell/public/docs/img (public guides) or
// apps/api/guides/img (role guides, served by the API, M2-14a). After a UI change
// run it again and the guides' pictures are current; the guide JSON names the files it uses.
//
// guide:   { user, themes?, shots }   user = a persona of the local realm (alice/dana teachers, bart student, carol admin)
// shot:    { name, steps, region? }   steps run in order, the screenshot is taken after the last one
// step:    { goto: '/path' } | { click: { role, name } } | { fill: { label, text } } | { press: 'Enter' }
//          | { waitForText: 'text' } | { wait: ms }
// region:  { selector } = shoot that element instead of the viewport
//
// Names are matched as regular expressions (Czech texts are in packages/i18n/locales/cs).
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
};
