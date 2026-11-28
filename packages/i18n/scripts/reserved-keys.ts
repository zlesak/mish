// Keys that exist in the catalog before code uses them. check:i18n fails on any other unused key, and on a reserved
// key that code already uses (then it is no longer an exception). `ns:*` reserves a whole namespace.
export const reservedKeys: Readonly<Record<string, string>> = {
  'common:points': 'I18N-004 (1 bod / 2 body / 5 bodů); first used by quiz results in the assessment remote (#21)',
};
