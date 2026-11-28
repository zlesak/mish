# packages/

Sdílené knihovny monorepa.

- `i18n/` (`@mish/i18n`, #109, #76): katalog textů (i18next + ICU, jmenné prostory po remotech načítané líně, `cs`,
  `en`, pseudo-locale `cs-XA`), texty kódů chyb `ProblemCode`, formáty čísel a dat přes `Intl` a filtry podle dne;
  kontrola `check:i18n`. Sdílený singleton MF. Návod: [`docs/i18n.md`](../docs/i18n.md).

Další přibudou: `@mish/ui` s tokeny (#19), `@mish/service-kit` (#17), `@mish/auth` a `@mish/api-client` (#21) a
`@mish/3d-viewer` (#20).

## Konvence

- **Jméno a složka:** `packages/<jméno>` → balíček `@mish/<jméno>`, `"private": true`, verze `0.0.0` (vydává se celé
  monorepo jednou verzí, MF-04).
- **Skripty**, které spouští Turborepo z kořene (`pnpm turbo run lint typecheck test build`): `lint` (`eslint .`,
  u CSS i `stylelint`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `build` jen pokud balíček něco vydává.
  Chybějící skript Turborepo přeskočí.
- **TypeScript:** `tsconfig.json` rozšiřuje `../../tsconfig.base.json` (KD-01, `strict`). Frontendové balíčky jako
  `apps/shell` (`moduleResolution: Bundler`, `jsx: react-jsx`), backendové jako `apps/api` (`NodeNext`, dekorátory).
- **Veřejné API** je jen `src/index.ts` (pole `exports` v `package.json`). Do vnitřku jiného balíčku se nesahá.
- **Závislosti:** přesné verze (bez `^`), `workspace:*` mezi balíčky. Balíček nesmí importovat z `apps/`
  (FE-01, hlídá `eslint-plugin-boundaries` v kořenovém `eslint.config.js`).
- **Sdílené singletony MF** (MF-01: `react`, router, TanStack Query, `@mish/ui`, `@mish/i18n`, `@mish/auth`,
  `@mish/3d-viewer`, `three`): když balíček přibude mezi singletony, zapíše se do `tools/mf-config/index.js` a do
  `dependencies` shellu i každého remotu ve stejné verzi (kontroluje `tools/guards`).
- **Texty** jen z katalogu `@mish/i18n` (FE-06), **CSS** jen z tokenů (FE-02); hlídá ESLint a stylelint.
