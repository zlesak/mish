// FE-02: CSS Modules + CSS custom properties from tokens; no raw colours or px outside the token source.
// FE-05: no `outline: none` in any spelling (visible focus; WCAG 2.4.7). A replacement ring must itself be an outline
// (`outline: var(--mish-focus-width) solid var(--mish-color-focus)`): box-shadow rings vanish in forced-colors mode.
// Tokens live in packages/tokens (#19): its generated CSS is the only place allowed to define raw values.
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
    'declaration-property-value-disallowed-list': {
      outline: ['/^0(\\s|$)/', '/(^|\\s)none(\\s|$)/'],
      'outline-style': ['none'],
      'outline-width': ['/^0[a-z]*$/'],
    },
  },
  overrides: [
    {
      files: ['packages/tokens/**/*.css'],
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
