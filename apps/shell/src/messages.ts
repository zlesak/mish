// Placeholder message catalogue until @mish/i18n (#109) replaces it with keys + ICU messages. JSX takes texts only
// from a catalogue (FE-06), so the skeleton already follows the rule the lint enforces.
export const messages = {
  appName: 'MISH',
  navHome: 'Úvod',
  navModels: 'Modely',
  homeTitle: 'MISH',
  loadingRemote: 'Načítám…',
  remoteFailed: 'Tuto část aplikace se nepodařilo načíst. Zkuste stránku obnovit.',
  notFound: 'Stránka nenalezena',
} as const;
