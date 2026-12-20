# E2E sada (W14, #15)

Jediná e2e sada je ve složce `e2e/` (balíček `@mish/e2e`). Dřívější `apps/shell/e2e` (W8, W10) a `apps/shell/e2e-staging`
(W11) jsou do ní přesunuté, takže nové testy patří do `e2e/specs/` (Playwright) nebo `e2e/features/` (Gherkin česky,
TS-02). Sada běží proti **compose stacku** s vydáním nasazeným stejným `infra/deploy/deploy.sh` jako staging-like
stack (W11). Bez stacku běží proti lokálnímu statickému serveru vydání s produkční CSP; testy se značkou `@stack`
(přihlášení, hlavičky nginx, API) se pak přeskočí.

## Co sada hlídá

| Soubor | Co | Prohlížeče |
|---|---|---|
| `features/modely.feature`, `specs/models-*.spec.ts` | modely (M2-7): nahrání OBJ+JPG+CSV a publikování, student vybere oblast, koncept student nevidí, cizí model (server 403), EICAR zablokován s auditem, vypršení přihlášení při nahrávání, konflikty souborů, filtry v URL, smazání s výčtem kapitol, LCP výpisu učitelky | feature, EICAR, přihlášení a konflikty všechny tři; ostatní Chromium |
| `features/prihlaseni.feature` | přihlášení a role (alice učitel, bart student), 403, obnovení relace po reloadu, odhlášení, chybné jméno nebo heslo = chyba přihlášení (ne timeout; zkouší se na neexistujícím jménu, aby Keycloak nezamkl alici ani barta), tokeny mimo Web Storage | všechny tři |
| `specs/sweep.spec.ts` | **všechny routy ze seznamů aplikací** (`apps/shell/src/paths.ts` + `apps/<remote>/src/routes.ts`, sestavené v `e2e/lib/route-list.ts`) pro anonyma, alici a barta; odkazy stránek a menu účtu jako doplněk. Selže, když routa ze seznamu nebyla navštívená, nebo když odkaz vede na routu, kterou žádný seznam nezná. Na každé stránce: jeden `h1`, titulek „`h1` – MISH“ unikátní (kromě sdílených stránek 404 a 403), axe 0 serious/critical, každý obrázek obsahu (`main figure img`) s neprázdným `alt` (axe bere `alt=""` jako dekoraci; seed kapitola obrázek má, M2-14), 0 porušení CSP, scéna vykreslená **s texturou**. Bezpečnostní hlavičky všech odpovědí aplikace (CSP, `frame-ancestors 'none'` kromě `/auth-callback.*`, XFO, HSTS, nosniff, Referrer-Policy, Permissions-Policy) | Chromium |
| `specs/perf.spec.ts` | LCP < 2,5 s a CLS ≤ 0,1 (p75 ze 4 studených načtení) na každé routě, referenční síť 10 Mbit/s a 40 ms RTT ([nfr.md](../nfr.md)); **M2-14:** všechny routy M2 přihlášeně nad seed daty (alice každou včetně úprav, bart výpisy a detaily), **M3-12:** všechny routy kvízů přihlášeně (alice nad seed kvízem, bart výpis, detail, Moje výsledky, start pokusu a výsledek nad kvízem a pokusem vytvořeným pro běh) a první zobrazení seed modelu (otevření detailu → scéna s texturou) < 5 s p75 na síti 50 Mbit/s a 20 ms; LCP se čte až po nahlášení záznamu (`readVitals`, viz Flaky testy) | Chromium (projekt `perf` = poloviny `perf-a` a `perf-b`; lokálně po projektu `chromium` a poloviny po sobě, `perf-b` až po `perf-a`, takže měří vždy jeden test; v CI ve dvou jobech `E2E (perf 1/2)` a `2/2`, každý s vlastním stackem, #336) |
| `specs/scene.spec.ts` | `three` a prohlížeč scény stažené jednou i při přechodu mezi scénami obou remotů (MF-01 v síťovém logu); scéna v každém prohlížeči (bez WebGL 2 náhradní hláška) | Chromium; scéna všechny tři |
| `specs/budgets.spec.ts` | rozpočty MF-05 po routách (z map chunků vydání) | Chromium |
| `specs/shell.spec.ts`, `navigation.spec.ts` | navigace, MF-06, líné menu, toasty, písma, CSP hashe React Aria, 404 | Chromium; navigace, MF-06, menu všechny tři |
| `specs/chapter-crud.spec.ts`, `chapters-list.spec.ts`, `admin-redirect.spec.ts` | **M2-14 (F13, staré specy):** smazání kapitoly z editoru (zmizí z výpisu, API i z použití modelu; CH-009 bez kvízů), ořezání hledaného textu a řazení výpisu (SRC-013/016/018), student na každé stránce učitele (`/models/new`, `/chapters/new`, úprava modelu i kapitoly) dostane 403 s důvodem | Chromium |
| `features/kvizy-*.feature`, `specs/quiz-editor.spec.ts`, `specs/quiz-network.spec.ts`, `specs/quiz-security.spec.ts` | **M3 (kvízy):** tvorba všech šesti typů a Kontrola (M3-8), výpis a publikování (M3-7), vyplnění po jedné otázce, pokračování po zavření okna, mobil, 1min pokus (automatické odeslání stránkou na hodinách Playwrightu `page.clock`, uzavření serverem na skutečném čase) a síťové S1/S3/R47/R51 (M3-9), výsledky a přehled (M3-10); **M3-12** ochrana klíče přes API na nasazeném image: kanárek i názvy polí klíče v žádné odpovědi studentovi, 8 položek řazení a pravý sloupec nikdy v autorském pořadí, cizí výsledek pro barta i danu 403/404 | Chromium |
| `specs/authz-sweep.spec.ts`, `lib/authz-sweep/` | **#365, regrese autorizace nad nasazeným vydáním:** každá operace kontraktů × identita (anonym, bart, erik, člen skupiny dany, alice, dana, carol) × třída objektu (vlastní, cizí, skrytý, koncept, neexistující, chybné id); očekávaná odpověď se za běhu generuje z `docs/security/permissions.yaml` a `docs/api/*.yaml` (checkOrder, buňky, `denyAs`). Zápisy se zkouší neplatným tělem nebo chybějící verzí, takže správná autorizace nic nezapíše. Navíc: 404 skrytého a neexistujícího objektu shodné v těle i hlavičkách (D7), režim operace jako dimenze (`mode`, `context`, `target` × vlastní, cizí, neexistující cíl), filtry výsledků cizí/neexistující skupinou a kurzem, odvozené pohledy (hledání, výpisy, kurzy, Moje kurzy, zpřístupnění, rozečtené) odpoví stavem podle matice a vrátí jen kapitoly čitelné přes `getChapter`; rozečtené navíc s postupem barta na čitelné kapitole (musí být ve výpisu) a na kapitole, které fixture zpřístupnění odebere (nesmí), prahy k ≥ 5 (heatmapa výběrů, dosah, srovnání studia, přehled výsledků) s malou podskupinou pro každý agregát. Klient ≤ 10 požadavků/s; běh ~2 960 buněk ≈ 7,5 min včetně warm-upu (15. 12. 2026), proto mimo PR. Rozpis buněk a odpovědí v `test-results/authz-sweep.json`. Lokálně: `perf/k6/create-users.sh mishv1-e2e-keycloak-1 100`, `DOCKER_HOST` na Docker stacku, `BASE_URL=… RELEASE_DIR=… pnpm exec playwright test --project=authz`. Test bez stacku selže, když operace kontraktu nemá řádek v `lib/authz-sweep/matrix.ts`. Fixture (`lib/authz-sweep/fixture.ts`) z warm-up seedu, `seed:pv1` a syntetických studentů 050–064 | Chromium, projekt `authz` (vybírá se výslovně; běh bez `--project` proti stacku ho zahrne jako `exit`; v CI job `E2E (authz)` s ostatními enginy: full-ci, noc, ručně) |
| `specs/release-stack.spec.ts` | M1 exit (W11): vydání = commit z `/api/health`, `/api/ping`, PKCE přihlášení alice/bart a token přijatý API | Chromium, jen `@stack` |
| `specs/gateway-auth-admin.spec.ts` | **#375, blokace správy identit na živé bráně (#369):** `/auth/admin`, `/auth/admin/`, `/auth/admin;x`, `/auth/ADMIN`, `/auth/admin/master/console/`, `//auth//admin`, `/auth/%61dmin`, `/auth%2Fadmin`, `/auth/admin%3Bx/master/console/`, `/auth/realms/master` a jeho certs dostanou 404 od nginx samotného (jeho stránka s `<center>nginx</center>`, 404 Keycloaku je JSON); zápisy s `./` a `..` jen v `smoke.sh` (Playwright je vyřeší před odesláním); kontrolně discovery a certs realmu `mish` 200 a `/auth/administrator` dojde do Keycloaku (404 JSON). Bez přihlášení, ≤ 10 požadavků/s | Chromium, jen `@stack` |
| `perf/smoke.js` | k6 smoke (3 VU, 30 s): shell, `remoteEntry`, `/api/health`, discovery Keycloaku; prahy jen „vše prošlo“ | – |
| `perf/k6/{exam,zones,bulkhead,search-cap}.js` | **M3-11 (#130), ručně a exkluzivně:** zkouškové (300 VU), kalibrace zón nginx, bulkhead proti 150 MB, měření nestránkovaného hledání; prahy z [nfr.md](../nfr.md) – viz „Zátěž k6“ níže | – |
| `perf/k6/learning.js` | **AN-10, ručně, souběžně s `exam.js`:** příjem učebních událostí 300 studentů z jedné IP; objem `perf/k6/seed-learning-volume.sh`; postup a prahy v [an-exit.md](an-exit.md) a [nfr.md](../nfr.md) | – |

**Seed dat pro routy s id ze serveru (M2-7):** routa, jejíž parametr je id vytvořené serverem (`/models/:modelId`),
má v `routes.ts` příklad `seed:<druh>` (dnes `seed:model`). Projekt `warm-up-<prohlížeč>` na stacku v **jednom**
sériovém kroku vytvoří přes API (`e2e/lib/seeding.ts`, token klienta `mish-e2e` z testovacího realmu) jednu položku
každého druhu – dnes publikovaný model alice z `e2e/fixtures/models` – a zapíše ji atomicky (dočasný soubor + rename)
do vlastního souboru `e2e/.auth/seed-<druh>.json`; `e2e/lib/route-list.ts` z nich příklad doplní (`e2e/lib/seed.ts`).
Seed je v rámci běhu idempotentní (zapsané id, které `GET` vrátí jako seed, se použije znovu) a selhání vytvoření
nebo publikování shodí warm-up, takže na stacku se nikdy nepoužije náhradní id. Bez stacku (lokální server vydání)
dostane routa náhradní id, které navštíví jen nepřihlášený návštěvník (stránka modelů mu ukáže výzvu k přihlášení bez
dotazu na API). Nový druh (kapitola v M2-8) je další položka `seeders` v `seeding.ts` za modelem, žádný zámek není
potřeba. **M2-14:** e2e seed zůstává (testy potřebují přesně jeho strukturu: 4 podkapitoly, model v konceptu);
kapitola dostala obrázek se syntetickým PNG ze `scripts/seed/data.ts`. Ukázková data staging-like stacku (3 modely,
2 kapitoly) dělá `scripts/seed/seed.ts`, viz [deploy.md](deploy.md#seed-data-d8-m2-14-m3-12-v11-11).
**Seedovaná kapitola se jen čte (#463):** čtecí scénáře (`kapitoly-cteni.feature`: podkapitola 4 nad modelem,
který warm-up zrušil z publikování) na ní stojí, takže test, který kapitolu ukládá, publikuje, předává nebo obnovuje,
si vytvoří vlastní (`lib/editor.ts` `createOwnChapter`, `lib/chapters.ts` `ownChapterFixture`,
`lib/api.ts` `createChapterViaApi`). Hlídá to `e2e/lib/seed-guard.ts` ve dvou místech. Warm-up po seedu přečte
kapitolu a model podkapitoly 4: když už čtecím scénářům neslouží (není publikovaná, jiný název, modely podkapitol jinde
než na 3 a 4, model podkapitoly 4 znovu publikovaný), selže hned s výzvou založit stack znovu (`stack.sh down`, `up`;
warm-up seed použije znovu a neopraví ho); verze jiná než 2 bez takové vady je jen varování. Pak zapíše výchozí stav
tohoto běhu do souboru svého prohlížeče, `e2e/.auth/seed-guard-baseline-<prohlížeč>.json` (warm-up jiného
prohlížeče, který selže, tak nevypne hlídání ostatních). Teardown warm-upu, projekt `seed-guard-<prohlížeč>`
(`e2e/setup/seed-guard.teardown.ts`), po všech projektech, které warm-up použily, porovná: jiná verze (každý verzovaný
zápis ji zvýší) je zápis během tohoto běhu, k tomu stejné kontroly jako warm-up. Hláška začíná tím, co se změnilo, a časem
posledního zápisu: kapitola (`updated` kapitoly), nebo při stejné verzi kapitoly jen model podkapitoly 4 (`updated`
modelu); test, který tehdy běžel, najdeš v `test-results/results.json` (`startTime`, `duration`). Bez
výchozího stavu tohoto běhu a prohlížeče (warm-up selhal před seedem, soubor seedu jiného stacku) se teardown přeskočí. Zapojení
hlídá `e2e/lib/seed-guard-wiring.test.ts`, soubory výchozího stavu `e2e/lib/seed-guard-io.test.ts`.

**Rozpočet nahrávání (M2-7):** nginx pouští na `/api/models/uploads` 30 požadavků/min s burstem **40** z jedné adresy
(`infra/nginx/templates/default.conf.template`, zóna `upload`). Sada `@models` nahraje za běh kolem 40 souborů (seed
přes API, BDD, EICAR, konflikty, 8 souborů, vypršení přihlášení), tedy na hraně burstu: jeden běh na čerstvém stacku
projde, opakovaný běh na stejném stacku do ~80 s může dostat 429. Formulář 429 a 503 sám zopakuje s odstupem
(2, 5, 10 s) a pak nabídne „Zkusit znovu“; při ladění mezi běhy chvíli počkejte.

**Nová stránka nebo routa** se zapisuje do seznamu své aplikace (`paths.ts` shellu, `routes.ts` remotu, parametr
s `example`) a aplikace ji z něj vykresluje; sweep ji pak navštíví sám. Routu, kterou sweep otevírat nemá (dnes
jen `/sign-in`, která hned přesměruje do Keycloaku), uvádí `notSwept` v `e2e/lib/route-list.ts` s důvodem.
Nový remote musí být i v `remoteRoutes` tamtéž.

Značky po řezech: `@auth`, `@shell`, `@models`, `@chapters`, `@platform`, `@a11y`, `@perf`; `@stack` = potřebuje stack,
`@cross-browser` = běží i ve Firefoxu a WebKitu. Výběr: `pnpm exec playwright test -g @models`.

## Spuštění proti stacku (jako v CI)

```bash
infra/deploy/build-images.sh                 # čistý strom; za proxy EXTRA_CA_FILE=…, viz deploy.md
e2e/scripts/stack.sh up <verze>              # compose config -q, deploy.sh (+ verify.sh), vybalí vydání do release/<verze>
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> \
  pnpm exec playwright test --project=chromium --project=chromium-bdd --project=perf
e2e/scripts/stack.sh down                    # vždy; smaže i svazky
```

Lokálně čeká `perf` na celý projekt `chromium`; `--project=perf` (i `pnpm e2e`) pustí obě poloviny **po sobě**:
`perf-b` závisí na `perf-a`, takže měří vždy jeden test jako dřív jediný sériový projekt (a selhání v `perf-a`
přeskočí `perf-b`, jako dřív sériový režim přeskočil zbytek). Projekt `perf` sám testy nemá. Jako dřív může vedle perf
lokálně běžet jiný projekt, který na `chromium` nečeká (`chromium-bdd`); pro čisté měření pusť perf zvlášť. Jen perf
bez sady: `E2E_PERF_ALONE=1 … playwright test --project=perf` (před ním jen warm-up: přihlášení a seed; poloviny dál po
sobě). Jedna polovina samostatně jako job `E2E (perf 1/2)` / `2/2` v CI: `E2E_PERF_ALONE=1 E2E_PERF_HALF=1 …
--project=perf-a` / `perf-b` (bez `E2E_PERF_HALF` by `--project=perf-b` pustil i `perf-a`). `perf-a` vybírá testy podle
názvu (`PERF_A_TITLES` v `lib/perf-split.ts`, hlídá `lib/perf-split.test.ts`: přejmenovaný test perf-a test shodí),
`perf-b` bere ostatní: nový perf test patří do `perf-b`, dokud se nepřidá do `PERF_A_TITLES`. Jeden shard jako v CI:
`… playwright test --project=chromium --project=chromium-bdd --shard=1/3` (warm-up běží v každém shardu); s
`E2E_BLOB=<jméno>` místo reportů jeden blob `blob-report/<jméno>.zip` a spojení
`pnpm exec playwright merge-reports --config merge.config.ts <adresář se ziply>`.

Stack má vlastní projekt `mishv1-e2e` a stav v `e2e/.stack/`, takže se svazky staging-like stacku nemíchá. Porty:
testovací realm přijímá přesměrování klienta `mish-spa` jen na 9543 (staging-like) a 9443 (vývojový stack); když je
9543 obsazený, `E2E_PORT=9443 e2e/scripts/stack.sh up <verze>` a `BASE_URL=https://localhost:9443`.

**Dva sloty souběžně.** Druhý stack vedle výchozího se liší projektem, stavem i portem; stejné proměnné patří i k běhu
sady, protože `e2e/lib/stack-env.ts` z nich (stejně jako `stack.sh`) odvodí kontejnery stacku a jeho env soubor
(`ENV_FILE` výslovně má přednost; relativní `STATE_DIR` i `ENV_FILE` se berou od kořene repozitáře).
`STATE_DIR` smí být jen adresář `e2e/.stack*` tohoto checkoutu (ne symlink), protože ho `stack.sh down` maže; jinou
hodnotu `stack.sh` odmítne s kódem 2 dřív, než cokoli spustí:

| Slot | `COMPOSE_PROJECT_NAME` | `STATE_DIR` | Port (`E2E_PORT`, `BASE_URL`) |
|---|---|---|---|
| 1 (výchozí) | `mishv1-e2e` | `e2e/.stack` | 9543 |
| 2 | `mishv1-e2e2` | `e2e/.stack2` | 9443 |

```bash
( # subshell: proměnné slotu 2 nezůstanou v shellu pro pozdější deploy.sh nebo stack.sh výchozího slotu
  export COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2
  E2E_PORT=9443 e2e/scripts/stack.sh up <verze>
  (cd e2e && BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test …)
  e2e/scripts/stack.sh down
)
```

Jiné porty nejdou (redirect URI realmu). Stavové adresáře `e2e/.stack*/` git ignoruje.

Bez stacku: `pnpm build:release`, potom `cd e2e && pnpm e2e` (server vydání nastartuje Playwright sám).

## Doba běhu (lokální gate místo GitHubu)

**Od varianty B ([ci.md](ci.md)) běží `e2e.yml` znovu na GitHubu:** Chromium na každém PR (kromě čistě
dokumentačních), všechny tři prohlížeče v noci po změně `main` (nad sloučeným stavem) a Firefox a WebKit se štítkem
`full-ci`. Měřeno na GitHubu (29. 11. 2026):
`Release images` ~4 min, `E2E (chromium)` ~8 min, Firefox a WebKit ~4 min. Do 13. 12. 2026 sada narostla:
`E2E (chromium)` medián 19,6 min (max 22,3, limit 30; 13 PR), součet testů 32 min na 2 workerech (chromium 20,
chromium-bdd 6,2, perf 5,7 min na konci). **Od #336:** tři shardy chromium + chromium-bdd (odhad ~3,5 / ~4,8 / ~5,4 min sady,
3 × 87 testů + warm-up), perf souběžně ve dvou jobech (~2,8 a ~2,9 min testů) a test ASM-013/014 na `page.clock` (60 s → pár sekund);
nejdelší testy jsou teď ty, které potřebují čas serveru (ASM-048 a 4. scénář `kvizy-offline.feature`, ~78 s), a
sweep po personách (72 s a 60 s). Rozpis a zkouška 3 workerů: [ci.md](ci.md) „Doba běhu“ a „Počet workerů na shard“.
Níže je historie z doby lokální brány.

Od 29. 11. 2026 jsou těžké workflow na GitHubu vypnuté (šetření minut Actions) a celé CI včetně `e2e.yml` ve třech
prohlížečích běží v **lokálním gate** (`mish-gate <PR>`, PLAN-M2 §8); merge bez jeho záznamu pro hlavu PR nejde.
Cíl „`e2e.yml` ≤ 15 min z GitHubu“ se proto nahrazuje naměřenou dobou gate (celé CI: lint, typecheck, testy, build,
image, trivy, Storybooky a e2e Chromium/Firefox/WebKit, ne jen e2e):

| PR | Položka | Gate (s) |
|---|---|---|
| #169 | M2-5 | 1698 |
| #170 | M2-9 | 931 |
| #171 | M2-7 | 1537 |
| #173 | M2-8 | 1952 |
| #174 | M2-11 backend | 1760 |
| #175 | oprava workeru masek | 1835 |
| #177 | M2-13 | 2153 |
| #178 | M2-10 | 2184 |

Typicky 1500–2200 s (25–37 min) za celé CI na jednom Macu (Colima 16 GiB, 10 CPU), e2e je jeho největší část.
Na GitHubu by běžely prohlížeče paralelně na vlastních runnerech (cíl ≤ 15 min stále platí pro `e2e.yml`, až se
workflow zapne). Gate se pouští jen s přiděleným slotem, nikdy naslepo znovu.

## Flaky testy v v1.1

- **`svg.test` „time is linear in the input“** (timeout 120 s na GitHubu, #217, #223): `packages/content/src/test/
  scaling.ts` kalibroval dávku podle jednoho běhu měřeného časem CPU vlákna; Linux runnery ho čtou v tikách plánovače
  (4–10 ms), běh pod tik dal 0 ms a dávka měla 2000 běhů (minuty CPU). Oprava V11-11: dávka se zdvojuje, dokud
  nepřečte ≥ 30 ms CPU; `scaling.test.ts` to ověřuje falešnými hrubými hodinami (mutant stará kalibrace → 2000 běhů).
- **Firefox „Page crashed“ při axe** na obrazovkách skupin a přehledu (Full CI #225): chyba Firefoxu z Playwrightu;
  axe se v těch krocích ve Firefoxu přeskakuje, Chromium a WebKit kontrolují.
- **Zamčení `bart`** (`user_temporarily_disabled`) při paralelních password grantech: cache tokenů v `e2e/lib/api.ts`
  (V11-6).
- **Menu účtu během tichého obnovení přihlášení** (V11-3): kroky čekají na `expectSignedIn`; produktová oprava je
  follow-up.
- **`models-impact.spec.ts` axe v tmavém režimu**: axe četl dialog během barevného přechodu po přepnutí schématu;
  `emulateMedia` teď nastavuje i `reducedMotion: 'reduce'` (přechody okamžité, V11-11).
- **Token z předchozího stacku**: cache tokenů (`e2e/.auth/token-*`) přežije `stack.sh down`/`up` a warm-up pak
  dostane `401`; po novém stacku soubory smazat (follow-up: klíčovat cache i podle vydání).
- **Exit v1.1** (`exit-v11.feature`, projekt `exit`): mimo běžnou sadu, běží ručně podle
  [v11-exit.md](v11-exit.md) nad seedem.
- **Exit analytiky učení** (`exit-an.feature`, projekt `exit`, `--grep @exit-an`): mimo běžnou sadu, běží ručně podle
  [an-exit.md](an-exit.md) nad seedem, se syntetickými studenty k6 (`seed:analytics`) a s `DOCKER_HOST` na Docker
  stacku (čte Mongo stacku jen pro čtení, `e2e/lib/stack-db.ts`).
- **Exit Po v1** (`exit-pv1.feature`, projekty `exit`, `exit-webkit`, `exit-firefox`, `--grep @exit-pv1`; projekty
  jiných enginů jen s `E2E_EXIT_ENGINES=1`, všechny tři po jednom workeru z konfigurace): mimo běžnou sadu, běží ručně podle [pv1-exit.md](pv1-exit.md) nad seedem a `seed:pv1`
  (`e2e/lib/seed-pv1.ts`, syntetičtí studenti 031–044) s `DOCKER_HOST` na Docker stacku.

## Flaky testy v M3 (opravené)

Všechny měly stejnou příčinu: GitHub runner je 2–3× pomalejší než Mac a test čekal na čas, ne na stav (PLAN-M3 §8).

- **Líné chunky a první vykreslení** (`ChapterEditor.test`, `ModelForm.test`, routing testy remotu `quizzes`, M3-7,
  #192, #195): studené první vykreslení (React Aria, i18next, líný chunk) padalo do výchozího `findBy` 1 s nebo
  `testTimeout` 5 s. Oprava: warm-up v `beforeAll` s vlastním `asyncUtilTimeout` 30 s a hookem 60 s, chunky
  přednačtené v testu (`await import(...)`).
- **Škálovací testy** (`svg.test` linearita, #197): měření pod 1 ms CPU; teď poměr časů nad většími vstupy a vlastní
  timeout 120 s.
- **`QuizEditor.test`** (#205): timeouty 5 s a navazující selhání sdíleného stavu; rychlejší vstup (`fireEvent.change`),
  izolace stavu mezi testy, testy celého kvízu s vlastním limitem 60 s.
- **i18n `catalog-check` mutanty** (#205): `describe` s timeoutem 60 s.
- **gitleaks kanárek** (M3-7): náhodný klíč občas obsahoval stopword pravidla `generic-api-key`; skript losuje až 8
  klíčů.
- **M3-12 `QuizPlayerPage.test` R2-3**: test resynchronizace závisel na `performance.now()` > 5 s (pořadí testů); hodiny
  stránky teď připíná `playerClock`.
- **Ne flaky, artefakt lokálního image:** RUM test `shell-screens.spec.ts:141` padá na image s neverzovým jménem
  (`m39a`, `m314`), protože RUM se u takového vydání vypíná; na GitHubu a na image s verzí prochází.

## Flaky testy (opravené v M2-14b)

- **`tools/mf-config` „release-layout probe“** (`current never disappears…`): pod zátěží gate přetékal časový limit;
  30 celých sestavení vydání (po 400 kB) běželo proti vláknu, které ve smyčce volá `existsSync`, a na vytíženém macOS
  trvalo jedno malé sestavení 0,6–7,6 s. Vlastnost je o přepnutí `current`, takže test teď sleduje jen tento krok
  (`pointCurrentAt`, který `assembleRelease` volá) mezi dvěma sestavenými verzemi, 20×, a vlákno nejdřív ohlásí, že
  opravdu sonduje (přepnutí před jeho startem by nic nedokázala). Mutant „smazat `current` a vytvořit znovu“ test
  shodí 5/5; pod umělou zátěží 12 jader 6 s místo 18–50 s, v klidu 0,2 s.
- **perf LCP „no largest-contentful-paint entry“ (např. `/info`)**: Chromium hlásí záznam LCP až po vykreslení
  snímku a pozorovatelům ho doručí v úloze s nízkou prioritou; čtení hned po `networkidle` to na vytíženém stroji
  předběhlo. `readVitals` (`e2e/lib/vitals.ts`) teď na záznam čeká (`waitForFunction`, při každém pokusu
  `takeRecords()` pozorovatelů) a `null` zapíše jen stránka, která ho nenahlásí ani za 15 s; jiná chyba než timeout
  test shodí. Sdílí ho `perf.spec.ts`, `models-listing.spec.ts` a `chapters-reader.spec.ts` (dřív tři kopie).

## Test nahrání 150 MB (ruční)

`perf/upload-150mb.ts` nahraje jeden syntetický OBJ o 150 MB (vygenerovaný v paměti, ~250 MB RSS) přes nginx do
odkládací oblasti a počká na `file-check` (velikost, typ podle obsahu, clamd). Selže, když kontrola neuspěje nebo
nahrání + kontrola trvá déle než 60 s (cíl nfr.md „Nahrání modelu“, `--limit-s`). Zatím se spouští jen ručně;
noční workflow se zatím nezakládá (CI běží na GitHub Actions, `.github/workflows/e2e.yml`, a tento test neobsahuje). Lokálně, s přiděleným slotem:

```bash
infra/deploy/build-images.sh                      # nebo existující image
e2e/scripts/stack.sh up <verze>
node perf/upload-150mb.ts --base-url https://localhost:9543
e2e/scripts/stack.sh down
```

Nahrávací zóna nginx pouští 30 požadavků/min; test pošle jeden, takže běh hned po e2e sadě nevadí.

## Zátěž k6 (M3-11, #130; ruční, exkluzivně)

Čtyři scénáře v `perf/k6/` proti staging-like stacku se seedem. Běží **samotné**: žádný druhý stack ani gate, protože
číslo má říkat něco o aplikaci, ne o konkurenci o CPU Colimy (16 GiB, 10 CPU je dolní odhad produkce, ne produkce).
Všechny scénáře jedou z **jedné adresy** jako třída za
univerzitním NATem, takže zároveň ověřují zóny nginx: jakákoli `429` u třídy shodí běh.

| Soubor | Co dělá | Prahy |
|---|---|---|
| `exam.js` | 300 VU: start během 2 min, uložení odpovědi každých ~10 s po dobu 10 min (≈ 30 zápisů/s), 270 ručních odevzdání v poslední minutě (540–600 s), 30 pokusů (každý desátý) nechá uzavřít úlohou po `deadline` + 15 s – limit kvízu je start + 13 min, takže se uzavřou 3–5 min **po** ručních, ne ve stejné minutě (souběh 270 + 30 se neměřil); k tomu ověří, že výsledek úlohou uzavřeného pokusu existuje (bez čtení pokusu, které by ho uzavřelo líně) | `/api/**` p(95) < 300 ms celkem i zvlášť start, uložení, odevzdání; `http_req_failed` < 1 %; 0× `429`; žádné pozdní odevzdání |
| `zones.js` | kalibrace zón (R52): třída 300 projde přihlášením (600 požadavků na token endpoint během `LOGIN_SPREAD_S` = 10 s), startem (300 za 10 s), uložením ve stejné vteřině (jeden token = jeden koš) a odevzdáním (300 za 10 s) bez jediné `429`; pak zneuživatel: smyčka uložení jednoho tokenu a smyčka startů dostanou `429`, druhý token ze stejné adresy projde, po doplnění zóny adresa zase funguje | 0× `429` u třídy, 100 % u zneuživatele |
| `bulkhead.sh` (+ `bulkhead.js`) | 20 čtení/s studenta nejdřív v klidu (60 s), potom 150 s při dvou souběžných nahráních 150 MB OBJ (`perf/upload-150mb.ts`, nfr.md: 2 souběžná nahrání, opakovaně po dobu fáze; skript počítá úspěšná nahrání a s méně než dvěma skončí chybou 2 „zatížení se nekonalo“) | p(95) `/api` v zátěži ≤ 100 ms (R29; podmínka „≤ 2× klid“ zrušena 1. 12. 2026, viz nfr.md); verdikt počítá `bulkhead-verdict.ts` |
| `search-cap.js` | `GET /api/search/chapters` není stránkované: vytvoří 100, 250, 500, 1000 kapitol s hledaným slovem ve všech a pro každou velikost změří čas a velikost odpovědi vedle stránkovaného `listChapters` | informativní tabulka; p(95) < 300 ms jen jako ukazatel (rozhodnutí o stránkování patří orchestrátorovi) |

Postup (po `SEED=1` nasazení staging-like stacku, např. `e2e/scripts/stack.sh up <verze>`, projekt `mishv1-e2e`):

```bash
# 1. 300 testovacích studentů do testovacího realmu TOHOTO stacku (k6-student-001 .. 300, heslo jako u alice; skript
#    odmítne realm bez klienta mish-e2e, tedy produkční; idempotentní)
KEYCLOAK_ADMIN_PASSWORD=$(sed -n 's/^KEYCLOAK_ADMIN_PASSWORD=//p' e2e/.stack/stack.env) \
  perf/k6/create-users.sh mishv1-e2e-keycloak-1 300
# 2. nejdřív krátká zkouška stejného toku (~1 min, 20 studentů, všechny časy ×0,05), pak ostrý běh
K6="docker run --rm --network host -v $PWD/perf/k6:/k6:ro -e BASE_URL=https://localhost:9543 grafana/k6:1.0.0"
$K6 run -e SCALE=0.05 -e USERS=20 /k6/exam.js
$K6 run /k6/exam.js                                  # ~16 min: start 2 min, ukládání 10 min, uzavření úlohou
$K6 run /k6/zones.js                                 # ~3 min
perf/k6/bulkhead.sh https://localhost:9543           # ~4 min, potřebuje i Node 24 na hostiteli
$K6 run /k6/search-cap.js                            # naposled: kapitoly po sobě nechává (stack se stejně zahodí)
e2e/scripts/stack.sh down                            # uživatelé i data zmizí se svazky
```

Zóna `upload` pouští 30 požadavků/min na adresu; `bulkhead.sh` posílá dvě nahrání za cyklus, takže se do ní vejde.
Tokeny jsou z testovacího realmu (access token 5 min, VU ho obnovuje přes refresh token před vypršením; obnovení se
značkuje `scope:login` a do prahů `/api` se nepočítá). `RESERVE=1` pustí `exam.js` bez prahů výkonu (nfr.md „Rezerva“,
`USERS=600` po vytvoření 600 studentů).

Výsledky měření (M3-11) jsou v tabulce níže; zapisuje je ten, kdo běh provedl.

| Datum | Scénář | Výsledek |
|---|---|---|
| 30. 11. 2026 | `exam.js` 300 VU, 15 min (stack `mish-app:k6-m3-11` = main 68f00ca, Colima 16 GiB / 10 CPU, jediný stack) | **zelený:** `/api/**` p(95) 24,9 ms (start 27,2, uložení 24,7, odevzdání 22,0; max 47,5 ms), `http_req_failed` 0 % z 16 751 požadavků, 0× `429`, 0 pozdních odevzdání, 30 z 30 pokusů uzavřených úlohou má výsledek, 16 057 kontrol 100 % |
| 30. 11. 2026 | `zones.js` (třída 300 z jedné IP + zneuživatel) | **zelený** (3. běh): 0× `429` u třídy, smyčka jednoho tokenu a smyčka startů uříznuté, druhý token projde, adresa se po 30 s zotaví. Dřívější běhy: 1. špatné `__VU` ve skriptu a login vlna těsně po setupu → 136× `429` na `login` (viz local-stack.md, mez zóny); nic z toho není změna aplikace |
| 30. 11. 2026 | `bulkhead.sh` (20 čtení/s, dvě souběžná nahrání 150 MB opakovaně po 150 s) | **splněno podle kritéria z 1. 12. 2026 (≤ 100 ms), těsně:** p(95) v klidu 9,8 ms, při zátěži 95,6 ms (9,8× klid; původní podmínka 2× byla zrušena jako nedosažitelná). Samo nahrání + `file-check` trvá 3,0–6,2 s (cíl nfr 60 s). Profil: během nahrání běží kontejner `app` na ~120 % CPU (jediný proces Node), ostatní kontejnery (nginx, mongo, clamd) jsou skoro v klidu. Rozhodnutí: kritérium absolutních 100 ms, spouštěč R29 v [nfr.md](../nfr.md) |
| 30. 11. 2026 | `search-cap.js` (`GET /api/search/chapters`, všechny kapitoly zásah) | 100 kapitol: p(95) 4,5 ms, 47 kB; 250: 6,5 ms, 118 kB; 500 (nfr): 8,1 ms, 235 kB; 1000: 17,2 ms, 471 kB. Stránkovaný `listChapters` 2–5 ms. Čas není problém ani při 1000, roste lineárně i velikost odpovědi (≈ 0,47 kB na kapitolu); strop by měl smysl kvůli velikosti odpovědi, ne času |
| 14. 12. 2026 | `exam.js` 300 VU (PV-15, `mish-app:2026.12.14-30e8d3e`, Colima 16 GiB / 10 CPU) | **zelený:** `/api/**` p(95) 11,9 ms (start 21,6, uložení 11,4, odevzdání 11,5; max 47,4 ms), `http_req_failed` 0 % z 16 774, 0× `429`, 0 pozdních odevzdání, 30 z 30 uzavřených úlohou s výsledkem |
| 14. 12. 2026 | `search-cap.js` `SIZES=500` (PV-15, po stropu `limit` SRC-025) | 500 kapitol: p(95) 10,3 ms, 35,6 kB, 50 prvků; stránkovaný `listChapters` 3,8 ms. Kontrola indexace opravena na min(počet, 50), stará „všech 500 v odpovědi“ se stropem nemůže projít; navíc čeká na nejnovější kapitolu velikosti. S tím p(95) 12,7 ms, stránkovaný 4,6 ms (stack už s ~1000 kapitolami předchozích běhů) |

## Poznámky k prostředí

- Chromium je plné (`channel: 'chromium'`), ne headless shell: WebGL přes SwiftShader na Linuxu.
- Headless Firefox na Linuxu bez GPU WebGL 2 nemá (ani s `webgl.force-enabled`); test scény to očekává podle enginu
  (Firefox: náhradní hláška prohlížeče, Chromium a WebKit: model s texturou), takže ztráta WebGL 2 jinde test shodí.
- Warm-up přihlášení běží v prohlížeči daného jobu (`warm-up-<prohlížeč>`), job Firefoxu nebo WebKitu tedy nepotřebuje
  Chromium.
- Na macOS v sandboxu agenta Firefox nenastartuje („Could not find profile folder“); Firefox a WebKit se lokálně
  pouštějí v kontejneru `mcr.microsoft.com/playwright:v1.65.1-noble` (`--network host`).
- Žádné pevné čekání: stav se čeká přes `expect`/`expect.poll` a `networkidle`. Jediné okno je 3 s v `budgets.spec.ts`
  (MF-05: skript stažený po nečinnosti sítě shodí test), převzaté z W8 a popsané v [nfr.md](../nfr.md).
- `settle()` (`e2e/lib/routes.ts`) nejdřív čeká, až shell vykreslí aktuální adresu (`data-rendered-location` na
  `<html>`, `apps/shell/src/layout/renderedLocation.ts`): router naviguje v přechodu (transition), adresa se změní
  hned, ale předchozí stránka zůstane vidět, dokud nová není hotová, a `networkidle` po navigaci uvnitř aplikace
  nečeká (Playwright sleduje stavy načtení po dokumentech). Pak čeká, až nezbude zástupce obsahu (`[data-loading]`),
  ověří právě jeden h1 a po úplném načtení počká na `networkidle` (#483). Zástupce, který stojí místo celé stránky
  (má vlastní h1: `PageLoading`, `AuthPending`, `Skeleton` z @mish/ui ve stránce), musí mít `data-loading`. Zástupce
  sekce bez h1 ho mít nemusí (např. `…` u polí data v `JoinCodeSection`, načítání scény nebo sekce kvízů); 3D
  prohlížeč, krok prohlídky a seznam při obnovování mají jen `aria-busy` a testy na ně čekají přes jejich vlastní stav.
- Testovací uživatelé jen z realmu `infra/keycloak/realm-mish.json` (hesla se čtou odtud). Chybné heslo ve scénáři je
  záměrně jednoduchá hodnota.
