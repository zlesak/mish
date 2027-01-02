# tools/

Nástroje monorepa, které nejsou součástí vydání.

- `mf-config/` (`@mish/mf-config`): platforma Module Federation — seznam sdílených singletonů (MF-01), `loaded-first`,
  runtime poskytovaný shellem, seznam remotů a cesta remotu ve vydání (`/remotes/<jméno>/`, MF-04); typovaný kontrakt
  shell ↔ remote (`@mish/mf-config/contract`, MF-03: šablona stránky, malý event bus); plugin `chunk-map.json`
  (který soubor obsahuje kód kterého balíčku) a kontroly nad ním (`checks`: MF-01 umístění a verze singletonů, MF-05
  rozpočty rout z `nfr.md`); `pnpm build:release` (složí `release/<verze>/` atomicky – dočasný adresář a přejmenování, existující verzi
  nepřepíše, `current` přepne jedním přejmenováním; metadata buildu do `release/meta/<verze>/`, ne do servírovaného
  adresáře – a spustí MF-01); statický server vydání
  s produkční CSP pro e2e (`src/serve.ts`). Test na fixture se `three` dokazuje, že MF-01 shodí oba mutanty
  z prototypu. Převzato a rozšířeno z prototypu [`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf) (odstraněn v #498).
- `guards/` (`@mish/guards`): mutanty, které dokazují, že kontroly v CI opravdu zabírají. Testy lintují virtuální
  soubory na skutečných cestách stromu (na disku neexistují) a čekají konkrétní pravidlo: hranice modulů a remotů
  (AR-03, MF-02, MF-03), texty natvrdo (FE-06), `any` a tichý `catch` (KD-01), `dangerouslySetInnerHTML` (VO-04),
  Redux (DS-01), stylelint (FE-02, FE-05), commitlint (PR-01), stejné verze singletonů a seznam remotů (MF-01, MF-04)
  a hashe stylů React Aria v CSP (VO-04, T-B1-02). Hlídají i limit
  velikosti funkcí a seznamy `function-limits.txt` (AR-06); `src/function-limits.ts` je příkaz `pnpm lint:limits`,
  jak se s nimi zachází, popisuje [CONTRIBUTING.md](../CONTRIBUTING.md).
  Když pravidlo
  někdo vypne nebo glob přestane sedět na strukturu složek, spadne `pnpm turbo run test`.
- `guards/gitleaks-canary.sh`: ověří, že gitleaks najde podstrčené tajemství (KD-05); běží v CI v jobu `secrets`.
- `ci/` (`@mish/ci`): pomocné skripty workflow s testy — `deps-changed.sh` (mění PR závislosti? podle toho
  `ci.yml` spouští blokující `pnpm audit`), `audit-report.mjs` (z `pnpm audit --json` udělá text issue pro
  `audit-nightly.yml`; na rozbitém výstupu auditu skončí chybou, aby noční běh tiše neprošel) a `full-ci-plan.mjs`
  (pravidla cest těžkých kontrol varianty B: filtry PR, noční běh, trivy v `e2e.yml`; plán pro `full-ci.yml`;
  [docs/runbooks/ci.md](../docs/runbooks/ci.md)) a `expected-checks.mjs` (kontroly, které musí PR hlásit zelené,
  odvozené ze změněných souborů a z workflow; používá je merge guard).
