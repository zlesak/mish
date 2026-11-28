// FE-02: CSS Modules + CSS custom properties from tokens; no raw colours or px outside the token source.
// FE-05: no `outline: none` (visible focus). Tokens themselves arrive with @mish/ui (#19, W6) in packages/tokens or
// packages/ui/src/tokens; those files are the only place allowed to define raw values.
/** @type {import('stylelint').Config} */
export default {
  extends: ['stylelint-config-standard'],
  plugins: ['stylelint-declaration-strict-value'],
  ignoreFiles: ['**/dist/**', '**/node_modules/**', 'prototypes/**', 'docs/**'],
  rules: {
    // CSS Modules class names are camelCase (styles.cardTitle).
    'selector-class-pattern': null,
    'color-no-hex': true,
    'color-named': 'never',
    'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color'],
    'unit-disallowed-list': ['px'],
    'scale-unlimited/declaration-strict-value': [
      ['/color$/', 'fill', 'stroke', 'background', 'box-shadow', 'z-index'],
      { ignoreValues: ['currentcolor', 'transparent', 'inherit', 'initial', 'unset', 'none', '0'] },
    ],
    'declaration-property-value-disallowed-list': { outline: ['none', '0'], 'outline-width': ['0'] },
  },
  overrides: [
    {
      files: ['packages/tokens/**/*.css', 'packages/ui/src/tokens/**/*.css'],
      rules: {
        'color-no-hex': null,
        'color-named': null,
        'function-disallowed-list': null,
        'unit-disallowed-list': null,
        'scale-unlimited/declaration-strict-value': null,
      },
    },
  ],
};
