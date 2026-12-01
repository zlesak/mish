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
| `specs/perf.spec.ts` | LCP < 2,5 s a CLS ≤ 0,1 (p75 ze 4 studených načtení) na každé routě, referenční síť 10 Mbit/s a 40 ms RTT ([nfr.md](../nfr.md)); **M2-14:** všechny routy M2 přihlášeně nad seed daty (alice každou včetně úprav, bart výpisy a detaily), **M3-12:** všechny routy kvízů přihlášeně (alice nad seed kvízem, bart výpis, detail, Moje výsledky, start pokusu a výsledek nad kvízem a pokusem vytvořeným pro běh) a první zobrazení seed modelu (otevření detailu → scéna s texturou) < 5 s p75 na síti 50 Mbit/s a 20 ms; LCP se čte až po nahlášení záznamu (`readVitals`, viz Flaky testy) | Chromium (projekt `perf`, běží sám po ostatních) |
| `specs/scene.spec.ts` | `three` a prohlížeč scény stažené jednou i při přechodu mezi scénami obou remotů (MF-01 v síťovém logu); scéna v každém prohlížeči (bez WebGL 2 náhradní hláška) | Chromium; scéna všechny tři |
| `specs/budgets.spec.ts` | rozpočty MF-05 po routách (z map chunků vydání) | Chromium |
| `specs/shell.spec.ts`, `navigation.spec.ts` | navigace, MF-06, líné menu, toasty, písma, CSP hashe React Aria, 404 | Chromium; navigace, MF-06, menu všechny tři |
| `specs/chapter-crud.spec.ts`, `chapters-list.spec.ts`, `admin-redirect.spec.ts` | **M2-14 (F13, staré specy):** smazání kapitoly z editoru (zmizí z výpisu, API i z použití modelu; CH-009 bez kvízů), ořezání hledaného textu a řazení výpisu (SRC-013/016/018), student na každé stránce učitele (`/models/novy`, `/chapters/novy`, úprava modelu i kapitoly) dostane 403 s důvodem | Chromium |
| `features/kvizy-*.feature`, `specs/quiz-editor.spec.ts`, `specs/quiz-network.spec.ts`, `specs/quiz-security.spec.ts` | **M3 (kvízy):** tvorba všech šesti typů a Kontrola (M3-8), výpis a publikování (M3-7), vyplnění po jedné otázce, pokračování po zavření okna, mobil, skutečný 1min pokus (automatické odeslání a uzavření serverem) a síťové S1/S3/R47/R51 (M3-9), výsledky a přehled (M3-10); **M3-12** ochrana klíče přes API na nasazeném image: kanárek i názvy polí klíče v žádné odpovědi studentovi, 8 položek řazení a pravý sloupec nikdy v autorském pořadí, cizí výsledek pro barta i danu 403/404 | Chromium |
| `specs/release-stack.spec.ts` | M1 exit (W11): vydání = commit z `/api/health`, `/api/ping`, PKCE přihlášení alice/bart a token přijatý API | Chromium, jen `@stack` |
| `perf/smoke.js` | k6 smoke (3 VU, 30 s): shell, `remoteEntry`, `/api/health`, discovery Keycloaku; prahy jen „vše prošlo“ | – |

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
2 kapitoly) dělá `scripts/seed/seed.ts`, viz [deploy.md](deploy.md#seed-data-d8-m2-14).

**Rozpočet nahrávání (M2-7):** nginx pouští na `/api/models/uploads` 30 požadavků/min s burstem **40** z jedné adresy
(`infra/nginx/templates/default.conf.template`, zóna `upload`). Sada `@models` nahraje za běh kolem 40 souborů (seed
přes API, BDD, EICAR, konflikty, 8 souborů, vypršení přihlášení), tedy na hraně burstu: jeden běh na čerstvém stacku
projde, opakovaný běh na stejném stacku do ~80 s může dostat 429. Formulář 429 a 503 sám zopakuje s odstupem
(2, 5, 10 s) a pak nabídne „Zkusit znovu“; při ladění mezi běhy chvíli počkejte.

**Nová stránka nebo routa** se zapisuje do seznamu své aplikace (`paths.ts` shellu, `routes.ts` remotu, parametr
s `example`) a aplikace ji z něj vykresluje; sweep ji pak navštíví sám. Routu, kterou sweep otevírat nemá (dnes
jen `/prihlaseni`, která hned přesměruje do Keycloaku), uvádí `notSwept` v `e2e/lib/route-list.ts` s důvodem.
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

Stack má vlastní projekt `mishv1-e2e` a stav v `e2e/.stack/`, takže se svazky staging-like stacku nemíchá. Porty:
testovací realm přijímá přesměrování klienta `mish-spa` jen na 9543 (staging-like) a 9443 (vývojový stack); když je
9543 obsazený, `E2E_PORT=9443 e2e/scripts/stack.sh up <verze>` a `BASE_URL=https://localhost:9443`.

Bez stacku: `pnpm build:release`, potom `cd e2e && pnpm e2e` (server vydání nastartuje Playwright sám).

## Doba běhu (lokální gate místo GitHubu)

**Od varianty B ([ci.md](ci.md)) běží `e2e.yml` znovu na GitHubu:** Chromium na každém PR (kromě čistě
dokumentačních), všechny tři prohlížeče v noci po změně `main` (nad sloučeným stavem) a Firefox a WebKit se štítkem
`full-ci`. Měřeno na GitHubu (29. 11. 2026):
`Release images` ~4 min, `E2E (chromium)` ~8 min, Firefox a WebKit ~4 min. Níže je historie z doby lokální brány.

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
- **perf LCP „no largest-contentful-paint entry“ (např. `/informace`)**: Chromium hlásí záznam LCP až po vykreslení
  snímku a pozorovatelům ho doručí v úloze s nízkou prioritou; čtení hned po `networkidle` to na vytíženém stroji
  předběhlo. `readVitals` (`e2e/lib/vitals.ts`) teď na záznam čeká (`waitForFunction`, při každém pokusu
  `takeRecords()` pozorovatelů) a `null` zapíše jen stránka, která ho nenahlásí ani za 15 s; jiná chyba než timeout
  test shodí. Sdílí ho `perf.spec.ts`, `models-listing.spec.ts` a `chapters-reader.spec.ts` (dřív tři kopie).

## Test nahrání 150 MB (ruční)

`perf/upload-150mb.ts` nahraje jeden syntetický OBJ o 150 MB (vygenerovaný v paměti, ~250 MB RSS) přes nginx do
odkládací oblasti a počká na `file-check` (velikost, typ podle obsahu, clamd). Selže, když kontrola neuspěje nebo
nahrání + kontrola trvá déle než 60 s (cíl nfr.md „Nahrání modelu“, `--limit-s`). Zatím se spouští jen ručně;
noční workflow přijde v další fázi (lokální brána zrcadlí jen existující workflow). Lokálně, s přiděleným slotem:

```bash
infra/deploy/build-images.sh                      # nebo existující image
e2e/scripts/stack.sh up <verze>
node perf/upload-150mb.ts --base-url https://localhost:9543
e2e/scripts/stack.sh down
```

Nahrávací zóna nginx pouští 30 požadavků/min; test pošle jeden, takže běh hned po e2e sadě nevadí.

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
- Testovací uživatelé jen z realmu `infra/keycloak/realm-mish.json` (hesla se čtou odtud). Chybné heslo ve scénáři je
  záměrně jednoduchá hodnota.
