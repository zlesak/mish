# tools/

Nástroje monorepa, které nejsou součástí vydání.

- `mf-config/` (`@mish/mf-config`): nastavení Module Federation společné shellu a remotům — seznam sdílených
  singletonů (MF-01), `loaded-first`, runtime poskytovaný shellem, cesta remotu ve vydání (`/remotes/<jméno>/`, MF-04).
  Převzato z `prototypes/mf/`.
- `guards/` (`@mish/guards`): mutanty, které dokazují, že kontroly v CI opravdu zabírají. Testy lintují virtuální
  soubory na skutečných cestách stromu (na disku neexistují) a čekají konkrétní pravidlo: hranice modulů a remotů
  (AR-03, MF-02, MF-03), texty natvrdo (FE-06), `any` a tichý `catch` (KD-01), `dangerouslySetInnerHTML` (VO-04),
  Redux (DS-01), stylelint (FE-02, FE-05), commitlint (PR-01) a stejné verze singletonů (MF-01). Když pravidlo
  někdo vypne nebo glob přestane sedět na strukturu složek, spadne `pnpm turbo run test`.
- `guards/gitleaks-canary.sh`: ověří, že gitleaks najde podstrčené tajemství (KD-05); běží v CI v jobu `secrets`.
- `ci/` (`@mish/ci`): pomocné skripty workflow s testy — `deps-changed.sh` (mění PR závislosti? podle toho
  `ci.yml` spouští blokující `pnpm audit`) a `audit-report.mjs` (z `pnpm audit --json` udělá text issue pro
  `audit-nightly.yml`; na rozbitém výstupu auditu skončí chybou, aby noční běh tiše neprošel).
