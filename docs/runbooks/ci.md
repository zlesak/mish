# Runbook: CI na GitHubu (varianta B – hybridní)

Do 29. 11. 2026 běželo na každém PR celé CI (~55 min) a po sloučení totéž znovu na `main`; kvůli limitu minut
soukromého repozitáře se těžké workflow vypnuly a CI běželo v lokální bráně. Od zveřejnění repozitáře (MIT, PR #190)
jsou minuty Actions na standardních runnerech **neomezené**, takže rozpočet už není omezení. Struktura varianty B
zůstává, protože šetří **čas** (PR dostane výsledek dřív) a frontu runnerů (souběžných jobů je i u veřejného
repozitáře omezený počet):

- na každém PR běží to, co najde většinu chyb: lint, typecheck, testy, build, formát, commitlint, tajemství,
  závislosti, kontrakty a **e2e v Chromiu** na image vydání postavených **jednou za běh**;
- pomalé a málo se měnící kontroly (Firefox a WebKit, Storybooky pro širší vstupy, trivy nad image, záloha → obnova)
  běží, když je PR opravdu mění (filtr cest), **v noci** po změně `main` (tam i Chromium nad sloučeným stavem),
  **týdně** a na požádání štítkem **`full-ci`**;
- push na `main` spouští jen to, co potřebuje vydání (release-please, SBOM vydání), a levné kontroly;
- červený běh na `main`, který neukazuje žádný PR (noční, týdenní, ruční), otevře issue se štítkem `ci`
  (`ci-alert.yml`).

Pravidla cest jsou na jednom místě: `tools/ci/full-ci-plan.mjs`; `tools/ci/expected-checks.mjs` z nich (a z
`paths:` a názvů jobů ve workflow) odvodí kontroly, které musí PR hlásit zelené. Testy v `tools/ci/tests/` hlídají, že
filtry ve workflow sedí s modulem, že se na `main` nic těžkého neopakuje a že mezi kontrolami PR staví image jen `e2e.yml`
(po vydání je z tagovaného commitu staví znovu `release.yml` kvůli SBOM, nikam je nenahrává).

## Co běží kdy

| Workflow / kontrola (název checku) | Každý PR | Jen PR se změnou v… | Noc (02:17 UTC, jen po změně `main`) | Týdně (po 05:17 UTC) | Štítek `full-ci` / ručně | Push na `main` |
|---|---|---|---|---|---|---|
| **CI** `Lint, typecheck, build`, `Tests (server)`, `Tests (chapters and quizzes)`, `Tests (models and courses)`, `Tests (rest)` (části vedle sebe, každá s vlastní cache Turborepa), `Lint, typecheck, test, build` (souhrn: zelený jen se všemi částmi; povinný check) | ano (affected) | | | | | ano (vše; ohřívá cache pro PR) |
| **CI** `Secret scan (KD-05)` | ano | | | | | ano |
| **CI** `Dependency review` | ano (`pnpm audit` blokuje, jen když PR mění závislosti) | | | | | |
| **E2E** `Release images` (build + kontroly image, dřív `images.yml`) | ano, kromě PR jen s dokumentací (`docs/api`, `docs/security` se počítají jako kód) | | ano | ano | ano | |
| **E2E** `E2E (chromium 1/3)` … `E2E (chromium 3/3)` (sada chromium + chromium-bdd ve třech shardech), `E2E (perf 1/2)`, `E2E (perf 2/2)` (perf ve dvou polovinách, každá sama na vlastním stacku; k6 smoke jen po 1/2), `E2E (chromium)` (souhrn: spojený report, zelený jen se zelenými shardy a oběma polovinami perf; povinný check) | ano, kromě PR jen s dokumentací | | ano (po změně kódu; sloučený `main`) | | ručně (výchozí vstup) | |
| **E2E** `E2E (firefox 1/2, 2/2)`, `E2E (webkit 1/3 … 3/3)`, `E2E (engine reports)` (`engines.yml`; spojené reporty `e2e-firefox` a `e2e-webkit`) | | | ano (po změně kódu) | | ano | |
| **E2E** `E2E (authz)` (sweep matice oprávnění #365, projekt `authz` na vlastním stacku se syntetickými studenty) | | | ano (po změně kódu) | | ano | |
| **E2E** `Release images (mish-app, mish-web) and SBOM` (trivy + SBOM našich image) | | `infra/**`, `.dockerignore`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.trivyignore.yaml`, `e2e.yml` | | ano | ano | |
| **MF checks** `Release build and MF-01` | | shell, models, chapters, quizzes, courses, `packages/**`, mf-config, turbo, závislosti | | | | |
| **API lint** `Spectral (OpenAPI)` | | `docs/api/**`, `.spectral.yaml`, `scripts/api/**` | | | | ano (stejné cesty) |
| **Security matrix** `Matrix vs. contracts` (navíc krok s čistými testy sweepu autorizace `e2e/lib/authz-sweep`: řádek pro každou operaci kontraktů, shoda zdrojů, podmínky orákula, #365) | | `docs/security/**`, `docs/api/**`, service-kit, `e2e/lib/authz-sweep/**` | | | | ano (stejné cesty) |
| **Storybook** `Storybook axe and visual regression` | | `packages/ui/**`, `packages/tokens/**`, `stylelint.config.js` | závislosti, `.nvmrc`, mf-config, flags, content, i18n | | ano | |
| **3D viewer Storybook** `3D viewer axe and WebGL render` (Chromium; příběhy `cube-paint` i ve WebKitu, #319) | | `packages/3d-viewer/**` + design systém | závislosti, `.nvmrc`, i18n | | ano | |
| **Content Storybook** `Content reader axe and reflow` | | `packages/content/**` + design systém | závislosti, `.nvmrc` | | ano | |
| **Security scan** `Dependencies (pnpm-lock.yaml)`, `Third-party images of infra/compose.yaml` | | lockfile, workspace, `infra/compose.yaml`, `infra/security/**`, `.trivyignore.yaml` | | ano | ano | |
| **Backup and restore** `Seed → backup → down -v → restore → counts match` | | `infra/backup/**`, `infra/compose.yaml`, `infra/mongo/**`, `infra/keycloak/**` | | ano | ano | |
| **E2E** `Full CI result` (souhrn všeho, co přidá štítek) | jen se štítkem (jinak „skipped“) | | | | ano | |
| **Full CI** `Plan full CI` (volá `e2e.yml` a `checks.yml`) | | | ano | | ručně | |
| **CI alert** `Issue for a red run on main` | | | po každém nočním/týdenním/ručním běhu na `main` | ano | ano (na `main`) | |
| **Release** `Release PR and tag` (+ SBOM vydání) | | | | | | ano |
| **Dependency audit (nightly)** `pnpm audit on main` | | | každou noc (03:17) | | | |
| **Coverage** `Test coverage` (pokrytí testy, bez prahu) | | | každou noc (03:47) | | ručně | |

Každý workflow má i vlastní soubor workflow ve svém filtru cest, takže změna workflow spustí sama sebe.

### Úlohy, které čtou soubory mimo svůj balíček

`turbo --affected` vybírá balíčky jen podle souborů uvnitř nich, `inputs` mimo balíček nebere v úvahu. CI
má proto tři kroky navíc (#597):

- `Translation check` (každý PR i `main`): `check:i18n` přímo, bez turbo a bez cache;
- `Tasks that read other packages` a v každé části testů `Tests that read other packages` (jen PR): vyjmenované úlohy bez `--affected`. Turbo je bere
  z obnovené cache (poslední zelený běh PR, jinak poslední zelený běh `main`); úloha, jejíž vstupy v ní nejsou, se
  spustí celá, včetně testů `api`.

Začne-li nějaká úloha číst soubor mimo svůj balíček (a ten nepatří balíčku, na jehož úlohy čeká přes `dependsOn`, ani
do `globalDependencies`): doplnit ho do `inputs` té úlohy v `turbo.json` (s `$TURBO_DEFAULT$`), úlohu do kroku
`Tasks that read other packages` (testy do `outside` své části) a příklad cesty do `tools/ci/tests/outside-inputs.test.ts`.

### Lint a typecheck čtou typy závislostí

`lint` i `typecheck` mají v `turbo.json` `dependsOn: ["^build"]` (#936): typový lint čte typy balíčků, na kterých
balíček závisí. Bez hotového `dist` (nebo s rozestavěným) hlásí chyby, které tam nejsou, a jiné mu uniknou; a protože
jsou závislosti součástí klíče cache, změna v nich (nové `@deprecated`, funkce nově `async`) znovu zlintuje i nezměněné
volající. Hlídá to `tools/ci/tests/lint-builds.test.ts`. Výjimka jsou `@mish/guards` (aplikace jsou jejich závislosti jen
kvůli `--affected`, typy z nich nečtou). Soubory mimo workspaces (`scripts/`, `perf/`, konfigurace v kořeni) lintuje
`@mish/e2e#lint`.

### Části testů

Část testů vybírá balíčky filtrem v matici jobu `tests` v `ci.yml`. `Tests (rest)` bere všechno, co ostatní části
nejmenují, takže nový balíček se testuje bez zásahu. Přesune-li se balíček do jiné části, musí se jeho jméno přesunout
i ve výjimkách `rest`; hlídá to `tools/ci/tests/outside-inputs.test.ts`.

Každý job má vlastní cache Turborepa. Výsledky starší než 7 dní se z ní před během mažou, protože všechny cache
repozitáře mají dohromady limit 10 GB; smazaný výsledek se jen spočítá znovu.

`Tests (server)`: turbo tu vypisuje po řádcích a bez prefixu (`--log-order=stream --log-prefix=none`), ostatní
části až po doběhnutí balíčku. Běh testů, který se 5,5 minuty nikam nepohne nebo trvá přes 9 minut, se ukončí sám
a vypíše soubory, které začaly a neskončily (`Stuck test run in …`, `vitest.ci.ts`). Zablokovaný hlavní proces
(nekonečná smyčka v global setup nebo teardown) se takhle nepojmenuje: ukončí ho až limit kroku, 12 minut.

### Proč takhle (po workflow)

- **E2E**: image `mish-app` a `mish-web` se staví jednou v jobu `Release images`, zkontrolují (non-root, label commitu,
  žádný správce balíčků, `release.json`, odmítnutí špatné konfigurace) a jako artefakt jdou do e2e i do trivy. Chromium
  pokrývá celou sadu včetně sweepů, axe, rozpočtů a perf: od #336 ve **třech shardech** (`--shard=N/3`, každý na
  vlastním runneru s vlastním stackem) a perf ve **dvou souběžných jobech** `E2E (perf 1/2)` a `2/2`, každý s
  vlastním stackem (projekty `perf-a` a `perf-b` v `e2e/playwright.config.ts`, `E2E_PERF_HALF=1`: perf-a vybírá testy podle názvu, perf-b
  bere všechny ostatní, takže dohromady jsou přesně `specs/perf.spec.ts`; prahy a p75 beze změny). Měření nezatěžují
  jiné testy a nic na ně nečeká; k6 smoke běží jen v `E2E (perf 1/2)`, po měření. Job `E2E (chromium)` je jediný povinný check
  (ruleset i `expected-checks` beze změny jména): počká na shardy a obě poloviny perf, spojí jejich blob reporty
  (`playwright merge-reports`, `e2e/merge.config.ts`) do jednoho HTML/JUnit/JSON reportu v artefaktu `e2e-chromium`
  (výsledky, vitals a rozpočty částí v `test-results/<část>/`) a je zelený, jen když jsou zelené všechny; na PR
  zčervená i při selhání image (přeskočený povinný check by GitHub bral jako splněný). Firefox a WebKit spouštějí jen české featury a
  `@cross-browser` specy, kde se enginy liší; ty stačí ověřit v noci a se štítkem `full-ci` (RISKY PR). Push na
  `main` e2e neopakuje, ale **noc pouští všechny tři prohlížeče nad sloučeným `main`**: běh PR testuje head větve,
  ne sloučení s `main`, a dva zelené PR spolu můžou `main` rozbít.
- **trivy nad image** na PR jen při změně vstupů image (Dockerfile a infra, lockfile, výjimky); nová CVE ve stejných
  image najde týdenní běh (mění se databáze, ne image). Image se pro trivy už nestaví podruhé (dřív `security-scan.yml`).
- **Security scan** (lockfile a image třetích stran) jen při změně toho, co skenuje, a týdně; nové advisory u
  existujících závislostí hlásí i `audit-nightly.yml`.
- **Storybooky** na PR, když PR mění balíček nebo design systém, který vykresluje. Širší vstupy (lockfile, `.nvmrc`,
  i18n, flags, mf-config) mění skoro každý druhý PR, a přitom Storybook rozbijí zřídka; ty se proto ověří v noci
  na `main`. **PR, který mění lockfile nebo i18n, dostane `full-ci`** – `expected-checks.mjs` vrací
  `fullCiAdvised: true` a e2e na PR bez štítku vypíše varování.
- **Backup and restore** zůstává na PR se stejnými cestami jako dřív (běží zřídka, ~4 min), přibyl týdenní běh,
  protože image třetích stran se pod stejným tagem mění.
- **MF checks** na `main` neběží: PR je prošel a noční e2e na `main` staví vydání (včetně MF-01) znovu uvnitř image.
- **CI na `main`** zůstává: je rychlé (s cache ~2–3 min), chytí sloučení PR, který nebyl aktuální vůči `main`,
  a hlavně ohřívá cache (pnpm store, Turborepo): cache z větve PR jiný PR nevidí,
  cache z `main` vidí všechny.

## Jak si vyžádat plné CI

1. Na PR přidej štítek **`full-ci`** (`gh pr edit <číslo> --add-label full-ci`).
2. **Jeden běh E2E na commit.** Štítek sám nic nespouští: job `Release images` si ho po buildu a kontrolách image
   (1–4 min po otevření) přečte z API, takže štítek daný hned po otevření PR platí. **Přidáš-li ho později** (job už
   doběhl), spusť na běhu E2E **„Re-run all jobs“** (nebo pushni commit); „Re-run failed jobs“ štítek znovu nečte.
   Re-run běhu z doby **před #942** použije starý workflow: takový PR potřebuje nový push.
   Chyba API job shodí, nečte se jako „bez štítku“. Se štítkem je v **tom jednom běhu** všechno, takže každý job je
   kontrola PR pod svým jménem a image vydání se staví jen jednou:
   - Chromium jako na každém PR, navíc trivy a SBOM;
   - `Engines / …` (`engines.yml`): Firefox ve dvou shardech, WebKit ve třech, `E2E (authz)` a spojené reporty;
   - `Checks / …` (`checks.yml`): tři Storybooky, Security scan a Backup and restore, **jen ty, které PR nespustil už
     svým filtrem cest**. Co spustil filtr, je samostatná kontrola a guard ji vyžaduje jménem; v `Checks` je pak
     „skipped“ (jsou-li takhle všechny, je přeskočený jen jeden job `Checks`);
   - `Full CI result`: nic nespouští, jen přes `needs` sečte vše výše. Červený, když cokoli naplánovaného selhalo, bylo
     zrušeno, přetáhlo limit nebo se nespustilo; zelený, jen když všechno naplánované skončilo `success`. Spadne-li
     `Release images` dřív, než štítek přečte, je červený i bez štítku (neví, jestli ho PR chce).
3. Každý další push do PR se štítkem spustí totéž a běh staršího commitu zruší. Znovu otevřený PR a re-run běžící
   běh neruší, počkají na něj: zrušený běh nechává na commitu maticové joby pod nevyplněným jménem (`… ${{ matrix.… }}`)
   jako červené a guard takový commit odmítne. Po ručním zrušení běhu proto pushni nový commit.
4. PR z forku se štítkem dostane totéž co bez něj (jen Chromium); plnou sadu správce spustí z větve v repozitáři.
5. PR jen s dokumentací E2E vůbec nespouští, ani se štítkem, takže ani `Full CI result` (`expected-checks.mjs` ho tam
   nevyžaduje). **`docs/api/**` a `docs/security/**` dokumentace nejsou** (vstupy kontraktů a sweepu oprávnění): PR i
   noc s nimi běží jako s kódem.
6. Bez PR: Actions → **Full CI** → Run workflow na zvolené větvi (Firefox, WebKit, authz, trivy, Storybooky, Security
   scan, Backup and restore); nebo přímo jeden workflow (např. **E2E** se vstupem `browsers`).

**Zopakování selhané části:** „Re-run failed jobs“ na běhu spustí jen selhané joby a ty, které na ně čekají (tedy i
`Full CI result`), nad stejnými image (artefakt `release-images` má retenci 1 den; později „Re-run all jobs“).

E2E (Chromium, enginy, authz, trivy) testuje head větve. Storybooky, Security scan a Backup and restore běží jako na
každém PR nad sloučením s `main`. Před sloučením RISKY PR proto větev aktualizuj vůči `main` (rebase nebo merge) a
teprve potom čekej na zelené `full-ci`.

## Noční a týdenní běhy

`full-ci.yml` těžké workflow **volá** (`workflow_call`): `E2E / …` a `Checks / …` jsou joby jednoho běhu Full CI a
`Night and manual result` je červený, když kterákoli naplánovaná část neprošla. Volaný běh má vlastní skupinu concurrency podle id běhu, takže neruší běhy,
které spustily cesty PR nebo ruční spuštění.

- **Noc 02:17 UTC** (`full-ci.yml`): `git diff` mezi commitem **poslední zelené noci** a `main` (`gh run list`, job
  `Plan full CI` má pro to `actions: read`). Červená noc tak nechá své změny v diffu, takže co bylo červené, běží
  znovu, dokud neprojde, a issue zavře až noc, která to spustila a byla zelená. Bez zelené noci (první, nebo commit už
  v historii není) se bere celý strom, tedy všechno noční. Žádná změna nebo jen dokumentace = nic se
  nespustí. Po změně kódu e2e v **Chromiu, Firefoxu a WebKitu** nad sloučeným `main` (bez trivy, ten běžel na PR a
  běží týdně), po změně širších vstupů příslušné Storybooky.
- **Týdně v pondělí**: 05:17 UTC `e2e.yml` (jen image + trivy + SBOM) a `security-scan.yml`, 05:47 UTC
  `backup-restore.yml`.
- **Každou noc 03:17 UTC** `audit-nightly.yml` (beze změny, vede issue se štítkem `security`).
- **Každou noc 03:47 UTC** `coverage.yml`: [pokrytí testy](#pokrytí-testy), i když se `main` nezměnil.
- **Červený běh na `main`** (noční Full CI, týdenní, ruční): `ci-alert.yml` otevře
  nebo doplní issue `CI na main červené: <workflow> (<událost>)` se štítkem `ci`; další zelený běh téhož workflow a
  události ho zavře. O nočním běhu GitHub spolehlivě nikoho neupozorní. **Zrušený běh** (`cancelled`) je
  červený, jen když v něm některý job selhal: job přes časový limit končí také jako `cancelled`, ale souhrnný job
  (`Night and manual result`, `E2E (chromium)`) pak běží a selže. Ručně zrušený nebo ve frontě nahrazený běh issue
  neotevře ani nezavře. Workflow s joby bez souhrnu (Security scan, Backup and restore, Storybooky spuštěné samostatně)
  po překročení limitu issue neotevře, stejně jako dřív. Issue z dřívějších nočních běhů
  `… : E2E (workflow_dispatch)` a podobná noc už nezavře (noc je teď jeden běh Full CI). Oprava jde přes PR (ideálně se
  štítkem `full-ci`).

## Doba běhu

Doby jobů z posledních úspěšných běhů na GitHubu (29. 11. 2026, `gh api …/runs/<id>/jobs`):

| Job | Doba |
|---|---|
| CI `Lint, typecheck, test, build` (do 23. 12. 2026 vše v jednom jobu; PR affected / `main` s cache) | 100–370 s, velké PR až 900 s |
| CI `Lint, typecheck, build` / `Tests (server)` (23. 12. 2026, běh 51369897151, bez cache; ostatní části v něm měly jen pár úloh) | 93 s / 327 s |
| CI `Secret scan`, `Dependency review` | ~10 s |
| E2E `Release images` (build s cache, kontroly, `docker save`) | 200–270 s |
| E2E `E2E (chromium)` (do #336 celá sada + perf + k6 v jednom jobu; 13 PR 13. 12. 2026) | medián 19,6 min, max 22,3 min (sada 1179 s, stack 76 s) |
| E2E `E2E (chromium 1/3)` / `2/3` / `3/3` (#336, odhad z dob testů běhu 49160004179, 2 workery) | ~2,5 min režie (stack, prohlížeč) + ~3,5 / ~4,8 / ~5,4 min sada |
| E2E `E2E (perf 1/2)` / `2/2` (#336, odhad; perf-a: M2 přihlášeně, přehled, první model; perf-b: každá routa, M3) | ~2,5 min režie + warm-up ~0,3 min + ~2,8 / ~2,9 min perf (+ ~0,5 min k6 v 1/2) ≈ ~6,2 / ~5,8 min |
| E2E `E2E (chromium)` souhrn (#336) | ~1 min (instalace, `merge-reports`) |
| E2E Firefox / WebKit vcelku (do #942; tři dispatche 31. 12. 2026) | 10,3–10,5 min / 16,2–28,6 min |
| E2E `E2E (firefox N/2)` / `E2E (webkit N/3)` (#942, **odhad**) | ~6,5 / ~7–9 min (~2,5 min režie + díl sady) |
| E2E `E2E (authz)` (tytéž běhy) | 10,3–10,5 min |
| E2E `E2E (authz)` (#365, odhad z lokálního běhu: ~2 957 buněk při ≤ 10 požadavcích/s ≈ 7 min, fixture ~15 s, warm-up ~20 s) | ~2,5 min režie + ~7,5 min |
| E2E `… and SBOM` (trivy + syft, bez buildu) | ~150 s |
| Storybook / viewer / content | 340–420 / ~105 (+ ~20 s WebKit od #319, odhad z lokálního běhu) / ~100 s |
| Security scan (deps + third-party) | 40 + 95 s |
| Backup and restore | 170–190 s |
| MF checks, Spectral, matice | ~40–60 s |

Nejdelší testy (13. 12. 2026) čekají na čas serveru: ASM-048 a 4. scénář `kvizy-offline.feature` ~78 s; sweep po
personách má 72 a 60 s.

Wall time PR: do #336 ~25 min (image ~4,5 min + `E2E (chromium)` ~20 min). Od #336 odhad ~13,5 min: image ~4,5 min +
nejdelší část ~7,9 min (`E2E (chromium 3/3)`) + souhrn ~1 min; cíl ≤ 13 min. Perf v jednom jobu by trval ~9 min
(5,7 min testů sériově + warm-up + stack + k6) a čekání by určoval on (~14,5 min), proto je rozdělený na dvě
poloviny (~6,2 a ~5,8 min).

Proč tři shardy (#336, odhad stejným modelem nad během 49160004179, 2 workery na shard; součet testů / sada / job):

| Rozvržení | Shardy | Nejdelší job |
|---|---|---|
| 2 shardy, pořadí projektů chromium, chromium-bdd | 131 testů 10,0 / 5,3 / ~7,8 min; 130 testů 15,4 / 8,0 / ~10,5 min | ~10,5 min |
| 2 shardy, chromium-bdd první | 131 testů 11,6 / 6,1 / ~8,6 min; 130 testů 13,8 / 7,2 / ~9,7 min | ~9,7 min |
| **3 shardy, chromium, chromium-bdd (zvoleno)** | 87 testů 6,4 / 3,5 / ~6,0 min; 87 testů 8,9 / 4,8 / ~7,3 min; 87 testů 10,1 / 5,4 / ~7,9 min | **~7,9 min** |
| 3 shardy, chromium-bdd první | 87 testů 8,0 / 4,3; 6,7 / 3,7; 10,7 / 5,7 min | ~8,2 min |

Playwright dělí shardy podle počtu testů v pořadí projektů a souborů (soubory abecedně), ne podle doby; ze
zdokumentovaných prostředků jde měnit jen počet shardů a pořadí projektů. Pořadí souborů by znamenalo přejmenovat
specy a i dokonale vyvážené tři shardy (~8,5 min součtu, ~4,6 min sady) by ušetřily ≤ 1 min čekání PR. Váhy shardů (interní `PWTEST_SHARD_WEIGHTS`) se nepoužívají. Úložiště artefaktů a minuty standardních runnerů veřejného repozitáře se neúčtují, přesto mají image
(`release-images`) retenci 1 den a reporty e2e 14 dní.

**Se štítkem `full-ci` (#942, odhad z naměřených dob výše, volné runnery):** image ~3,5–4,5 min, po nich souběžně
nejdelší `E2E (authz)` ~10,5 min (WebKit ~7–9, Chromium ~8, Storybook ~7) a souhrn < 1 min, celkem **~15–16 min** od
pushe (dřív naměřeno 26 a 37 min). **Pět takových PR naráz na 20 runnerech:** jeden PR potřebuje řádově 120
runner-minut ve ~30 jobech, pět PR ~600, tedy ~30–40 min do posledního výsledku (hrubý odhad; dřív ~155 runner-minut na
PR včetně čekajícího `Full CI result`). Skutečné časy zapsat po prvních bězích.

## Počet workerů na shard (zkouška 3, #336)

Workery řídí `E2E_WORKERS` (`e2e/playwright.config.ts`, výchozí 2: runner nese i stack). Zkouška tří: Actions →
**E2E** → Run workflow na zvolené větvi, `browsers` = `chromium`, `scan` vypnout, `workers` = `3` (jen shardy; perf
běží sériově, Firefox a WebKit s výchozími 2). Ponechat 3 jen tehdy, když **≥ 3 běhy po sobě** projdou bez flaky
testu (report `E2E (chromium)`, záložka Flaky; retry na CI je 1) a bez zpomalení stacku (doby jednotlivých testů v
reportu a logy stacku proti běhu se 2). Jinak zůstávají 2 a výsledek se zapíše sem. Odhad z dob testů: 3 workery
se 3 shardy ~2,6 / ~3,2 / ~3,6 min sady (bez zpomalení stacku); nejdelší job by pak byl ~6,4 min (shard 3/3; `E2E (perf 1/2)` ~6,2 min), čekání PR ~12 min.

| Datum | Běhy | Výsledek |
|---|---|---|
| – | – | zkouška zatím neproběhla; výchozí 2 |

## Nastavení veřejného repozitáře

- **Fork PR**: Settings → Actions → General → „Require approval for all outside collaborators“ (workflow z forku
  se spustí až po schválení správcem). Žádný workflow nepoužívá `pull_request_target` ani `secrets.*` (test v
  `tools/ci/tests/full-ci-plan.test.ts`), takže kód z forku nedostane tajemství ani token se zápisem.
- **Výchozí `GITHUB_TOKEN` jen pro čtení**: Settings → Actions → General → Workflow permissions → „Read repository
  contents and packages permissions“. Každý workflow si zápis žádá sám (`release.yml` contents/pull-requests,
  `audit-nightly.yml` a `ci-alert.yml` issues). „Allow GitHub Actions to create
  and approve pull requests“ zůstává zapnuté kvůli release-please.
- **Secret scanning a push protection**: Settings → Code security → zapnout (u veřejných repozitářů zdarma); gitleaks
  v CI zůstává.
- **Následný krok**: připnout akce na SHA commitu (`uses: actions/checkout@<sha> # v7`) místo tagu; to přenechat
  Renovate (preset `helpers:pinGitHubActionDigests` v `renovate.json`), který SHA zároveň aktualizuje; ručně se nepřipíná.

## Pokrytí testy

`coverage.yml` (noc a ručně, nikdy na PR) pustí testy všech aplikací a balíčků (`tools/ci/coverage.mjs`, jeden po
druhém) s měřením V8. Nástroje (`tools/`) a sada `e2e/` se neměří. **Žádný práh není**, čísla nic neblokují.

- **Souhrn běhu**: tabulka po balíčcích. **Podrobnosti**: artefakt `coverage` (14 dní), v něm `<složka>/index.html`
  a `coverage-summary.json`. Lokálně totéž: `pnpm coverage <jméno> [--maxWorkers=1]` (bez jména všechny balíčky;
  `api` a `service-kit` potřebují Docker kvůli Mongu).
- **Co se počítá**: všechny `src/**/*.{ts,tsx,mts}`, i soubory, které žádný test nenačte (sloupec `Files never run`).
  Nepočítají se generovaný kód (`generated/`), deklarace typů (`*.d.ts`), stories, testy a pomůcky pro ně
  (`src/test/`, `src/testing/`), ani nic mimo `src/` (migrace, skripty, konfigurace).
- **Jak číst**: balíček měří jen vlastní `src/`. Kód pokrytý jen testy jiného balíčku nebo e2e se jeví jako
  nepokrytý. `Lines` a `Statements` říkají, co se provedlo, ne co je ověřené; `Branches` ukazuje neprošlé větve
  (v HTML zvýrazněné).
- **Lhůta celého běhu** je 50 minut včetně sestavení (`--deadline=<minuty>`), jeden balíček dostane nejvýše 25 minut
  nebo to, co zbývá. Na co nedojde, je v tabulce `not run` a běh je červený. Job má limit 60 minut, takže na tabulku a
  artefakt zbývá čas; job zrušený limitem by issue neotevřel.
- **Červený běh** znamená spadlé, nedoběhlé nebo nespuštěné testy (`ci-alert.yml` otevře issue jako u ostatních nočních běhů).
  Nejde-li po zelených testech sestavit report, běh zůstane zelený s varováním a v tabulce je `no report`.
  Měření testy zpomaluje; zaseknutý běh serverových testů se proto ukončí až po dvojnásobku obvyklé meze.

## Podmínka sloučení

Veřejný repozitář může mít ochranu větví (ruleset) i na bezplatném plánu. Povinné kontroly v rulesetu ale nesmí být
ty z filtru cest (PR, který je nemění, by čekal navždy), a ruleset neumí „tyhle kontroly podle změněných souborů“.
Proto dvě vrstvy:

1. **Ruleset na `main`** (nastavuje uživatel): PR povinný, povinné kontroly jen ty, které hlásí každý PR:
   `Lint, typecheck, test, build`, `Secret scan (KD-05)`, `Dependency review`. Bez rulesetu `--auto` sloučí hned,
   s ním počká na tyto tři.
2. **Merge guard** (orchestrátor před `gh pr merge`) odvodí zbytek ze změněných souborů:

   ```bash
   git fetch origin main
   expected="$(git diff --name-only --no-renames origin/main...HEAD | node tools/ci/expected-checks.mjs ${RISKY:+--full-ci})"
   # Vždy `--no-renames`: soubor přesunutý mimo chráněnou cestu by jinak byl vidět jen pod novým jménem. Totéž platí
   # pro `gh pr diff <N> --name-only` (vypíše jen nové jméno přejmenovaného souboru); bezpečná varianta pro guard:
   #   gh api --paginate "repos/zlesak/mish/pulls/<N>/files" | node tools/ci/expected-checks.mjs --files-json ...
   # (API vrací `previous_filename`, použije se staré i nové jméno).
   # { "checks": [...], "fullCiAdvised": true|false, "fullCiRequired": true|false }
   ```

   - každý název z `checks` je na head commitu PR `pass` (`gh pr checks "$PR" --json name,bucket`); chybějící
     název = workflow se nespustil (vypnutý v GitHubu, chyba YAML) → nesloučit;
   - žádná kontrola head commitu není `fail` ani `pending` (`skipping` je v pořádku; `cancel` jen tehdy, když stejně
     pojmenovaná kontrola z novějšího běhu téhož commitu prošla);
   - **RISKY PR** (a každý PR s `fullCiAdvised: true`): štítek `full-ci`, guard volaný s `--full-ci` (přidá jedinou
     kontrolu `Full CI result`, která sčítá E2E Firefox/WebKit, authz, trivy + SBOM a ty Storybooky, Security scan a
     Backup and restore, které nespustily cesty PR; u PR jen s dokumentací ji nepřidá), větev před tímto během
     aktualizovaná vůči `main`;
     dál platí schválení člověkem.
   - **PR, který mění samotné CI** (`fullCiRequired: true`: `.github/workflows/**`, `tools/ci/**`, `tools/guards/**`,
     `renovate.json`, `.spectral.yaml`, `.trivyignore.yaml` (výjimky trivy), `commitlint.config.js`, `scripts/security/**`,
     `scripts/api/**`, `e2e/scripts/**` a skripty bran `infra/security/{trivy-gate,sbom}.sh` a
     `infra/backup/test/backup-restore-test.sh`)
     je vždy RISKY: štítek **`full-ci`** je povinný (bez něj nesloučit), guard se volá s `--full-ci` a sloučení
     schvaluje člověk. Vlastní kontroly takového PR ho samy neosvědčí (může je přepsat), proto signál čte guard ze
     skriptu na `origin/main`, ne z větve PR. Guard tedy stačí rozšířit o podmínku
     `jq -e '.fullCiAdvised or .fullCiRequired'` pro `--full-ci` a k tomu u `fullCiRequired` vyžadovat štítek
     `full-ci` a schválení uživatele.

`expected-checks.mjs` čte `paths:`/`paths-ignore:` a názvy jobů přímo z `.github/workflows`; podmíněné joby
(`if:`) musí být zařazené v `CONDITIONS` nebo `ALWAYS_ON_PR`, jinak test spadne. Nová kontrola na PR se tak do
guardu dostane sama a nový podmíněný job vynutí rozhodnutí.

Sloučený `main` pak ještě ověří noční běh (všechny prohlížeče) a jeho selhání se objeví jako issue `ci`.

## Co dělat, když…

- **Guard hlásí chybějící kontrolu**: workflow je vypnutý (Actions → workflow → Enable) nebo má chybu (Actions ukáže
  „workflow file issue“); po opravě pushni nebo spusť znovu.
- **Kontrola z filtru cest se nespustila, i když měla**: zkontroluj cesty v `tools/ci/full-ci-plan.mjs` a ve
  workflow (test je drží stejné), případně přidej štítek `full-ci`.
- **Noční běh spustil Storybook, který na PR neběžel**: to je záměr (širší vstup, např. lockfile). Oprav v novém PR.
- **Release PR od release-please nemá kontroly**: PR otevřený přes `GITHUB_TOKEN` nespouští workflow; zavři a znovu
  otevři PR nebo pushni commit do jeho větve (viz `release.yml`).
