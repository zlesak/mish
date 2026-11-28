// PR-01: Conventional Commits, checked on every PR commit in CI (.github/workflows/ci.yml).
// Bodies explain *why* in prose, so long lines there are only a warning; the header stays strict.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'body-max-line-length': [1, 'always', 120],
    'footer-max-line-length': [1, 'always', 120],
  },
};
