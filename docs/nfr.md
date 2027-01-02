# Nefunkční požadavky v1

Cíle, podle kterých se rozhoduje o hostingu ([ADR 0002](adr/0002-hosting.md)), nastavují prahy
zátěžových testů (#95, #15), alerty monitoringu (#96) a zálohy (#93). Bez čísel by každá z těchto
věcí měla vlastní, tiše odlišný výklad toho, co je „dost rychlé“ (validace roadmapy, F03).

Zdroj: issue #112. Čísla mají jeden ze dvou stavů:

- **potvrzeno** – cíl v1 potvrzený uživatelem (hodnoty z těla #112).
- **k potvrzení** – pracovní hodnota navržená sem, aby k6 a monitoring měly prahy. Platí, dokud ji
  uživatel nepotvrdí nebo nezmění v #112; změna se zapíše sem.
- **naměřeno <datum>** – přípona ke stavu: k6 nebo jiné měření hodnotu ověřilo (čísla a podmínky měření v textu a v
  [runbooku e2e](runbooks/e2e.md), oddíl „Zátěž k6“); stav hodnoty (potvrzeno / k potvrzení) se tím nemění.
  Rozhodnutí uživatele mimo #112 se zapisuje jako „potvrzeno“ s datem.

Čísla se týkají **produkce a stagingu stejné velikosti** (ADR 0002). Lokální vývoj na nich nestojí.

## Výkon

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| Načtení stránky (LCP) | **< 2,5 s** (p75 opakovaných měření) | potvrzeno | Playwright na stagingu, `PerformanceObserver` pro `largest-contentful-paint`, studená cache, síť podle „Referenční síť“ níže; stránky: úvod, výpis modelů, detail kapitoly, start kvízu | perf testy v CI proti stagingu (#15, rozpočet po routách #13); v provozu p75 z RUM (#96) |
| Odezva na interakci (INP) | **≤ 200 ms** (p75) | k potvrzení (hranice „dobré“ podle Core Web Vitals) | v provozu RUM (`web-vitals`, #96) po routě a remotu; v CI orientačně Playwright se skriptovanou interakcí (otevření filtru, přepnutí textury, výběr odpovědi) | RUM a alert (#96); rozpočet v CI (#13) |
| Posun rozvržení (CLS) | **≤ 0,1** (p75) | k potvrzení (hranice „dobré“ podle Core Web Vitals) | Playwright na stagingu (stejné stránky jako LCP, včetně načtení remotu) a RUM | rozpočet v CI (#13); RUM (#96) |
| Odezva API | **p95 < 300 ms** | potvrzeno; **naměřeno 30. 11. 2026 (M3-11)** při 300 VU: p95 24,9 ms (start 27, uložení 25, odevzdání 22 ms), na Colima 16 GiB jako dolní odhad; **naměřeno 14. 12. 2026 (PV-15, Po v1)** p95 11,9 ms (start 21,6, uložení 11,4, odevzdání 11,5 ms), 0× `429` | k6, metrika `http_req_duration` pro `/api/**` mimo nahrání a stažení souborů, při zátěži z „Kapacita“ | k6 práh `p(95)<300` (#95); alert v monitoringu (#96) při překročení 15 min v kuse |
| První zobrazení modelu | **< 5 s** od otevření detailu po vykreslenou scénu s texturou | potvrzeno; **naměřeno 14. 12. 2026 (PV-15)** p75 1,02 s z 12 vzorků (50 Mbit/s, 20 ms) nad malým syntetickým modelem seedu, ne referenčním 20 MB ([acceptance-pv1.md](history/acceptance-pv1.md), R97) | Playwright, scénář jako `e2e/model-load.perf.spec.ts` a `e2e/threejs-canvas-perf.spec.ts` starého systému, referenční model a síť níže | perf testy v CI proti stagingu (#15); prototyp řezu (#5) |
| Chybovost při zátěži | < 1 % požadavků | k potvrzení; naměřeno 0 % z 16 751 požadavků (M3-11, `perf/k6/exam.js`); 0 % z 16 774 (PV-15, 14. 12. 2026) | k6, `http_req_failed` | k6 práh `rate<0.01` (#95), dnes stejný práh v `perf/smoke.js` starého systému |
| Nahrání modelu | soubor 150 MB: operace zpracování modelu včetně antiviru (clamd) a výpočtu textur doběhne **< 60 s** od přijetí souboru | k potvrzení; naměřeno 3,0–6,2 s nahrání + `file-check` (M3-11, Colima 16 GiB; dva souběžné, 14 běhů) | integrační test / k6 s jedním souborem na hraně limitu | k6 (#95); ADR 0001 (clamd jako krok `VIRUS_SCAN` operace zpracování modelu, [D3](adr/README.md#rozhodnutí-m0)) |
| Odezva API při převodu modelu (bulkhead) | **p95 `/api` ≤ 100 ms** během dvou souběžných nahrání a kontrol 150 MB souboru (a samo nahrání + kontrola do 60 s, řádek výše) | potvrzeno 1. 12. 2026 (uživatel, M3-11); naměřeno 95,6 ms (klid 9,8 ms), 3,0–6,2 s na nahrání | k6 `perf/k6/bulkhead.sh`: 20 čtení/s studenta v klidu a při souběžných nahráních (`perf/upload-150mb.ts`) | původní návrh „≤ 2× klid a ≤ 100 ms“ se zrušil: při klidu ~10 ms je 2× = 20 ms nedosažitelné s jednou event loop Node (kontrola souboru běží v procesu API, ~120 % CPU), kdežto 100 ms platí. **Spouštěč R29 k novému rozhodnutí:** když p95 v produkci nebo na stagingu při převodu přesáhne 100 ms (naměřeno 95,6 ms je těsně pod), přesune se kontrola souboru do worker threadu nebo samostatného procesu |
| Příjem učebních událostí (`POST /api/learning-events`, fáze 3) | **p95 < 100 ms** při 300 studentech (1 dávka / 30 s / student ≈ 10 req/s, 3× špička 30 req/s), bez `429` od nginx | k potvrzení ([ADR 0008](adr/0008-analytika-uceni.md) R78, R79); **naměřeno 11. 12. 2026 (AN-10)**: 300 studentů × 1 dávka (3 události) / 30 s × 10 min z jedné IP souběžně s `exam.js` (300 VU, tatáž IP) nad ~900 000 záznamy v `analytics_statements`: příjem p95 13 ms (medián 5,3, max 45,5 ms), `/api` p95 16,8 ms, 0 % chyb, 0× `429`, každá dávka doby čtení uložená (300/300); `exam.js` současně p95 `/api` 9,4 ms (start 20,4, uložení 8,9, odevzdání 12,1 ms), 0× `429`; Colima 16 GiB jako dolní odhad | k6 `perf/k6/learning.js` z jedné IP (NAT třídy) souběžně s `exam.js` (AN-10) | k6 práh (AN-10): `http_req_duration{op:ingest}` p95 < 100, `{scope:api}` p95 < 300, `http_reqs{status:429}` = 0 |
| Dotazy přehledů analytiky (dosah, problémové oblasti, studium a výsledek, Moje studium) | **p95 < 300 ms** nad seedem 1 M záznamů v `analytics_statements` | k potvrzení (ADR 0008 R70); **naměřeno 11. 12. 2026 (AN-10)** jen pro „Data o mém učení“ (`GET /api/analytics/me/data`, ~3 000 záznamů na studenta, ~900 000 celkem): p95 141 ms při 300 souběžných studentech (medián 4,7 ms, p90 17 ms; ocas nejspíš tvoří výchozí dotazy všech 300 VU ve stejné chvíli na začátku běhu, neověřeno), v klidu ~8 ms; přehledy učitele k6 neměří | integrační měření s `ciMs` (AN-5); k6 `learning.js` (`op:me-data`, práh p95 < 300) | test výkonu AN-5; spouštěč R82: p95 > 1 s při indexech v pořádku |
| Odezva zkoušky s producenty T1 | start, uložení a odevzdání **p95 < 300 ms**, bulkhead ≤ 100 ms (prahy beze změny) | k potvrzení (ADR 0008 R72); **naměřeno 3. 12. 2026 (AN-3)** při 300 VU se zapnutým `analytics.collect`: p95 `/api` 15,4 ms (start 27,6, uložení 14,8, odevzdání 19,7 ms), stejný běh bez producentů (main `cf092ea`) 17,4 ms (start 27,2, uložení 16,2, odevzdání 27,5 ms), 0 % chyb, 0× `429`, Colima 16 GiB jako dolní odhad; **bulkhead neověřen**: sdílený VM (lokální stack a cizí kontejnery), globální OOM Monga při nahrávání, i main 130,8 ms – k přeměření exkluzivně | k6 `perf/k6/exam.js` beze změny skriptu se zapnutým `analytics.collect` (AN-3) | k6 prahy (AN-3) |

### Rozpočty velikosti (mikrofrontendy)

Frontend je shell + remoty se sdílenými singletony ([ADR 0001](adr/0001-stack-v1.md)). LCP závisí na
tom, kolik JS musí přijít před prvním vykreslením (shell → `remoteEntry` → chunk remotu), proto má
rozpočet každá vrstva. Velikosti jsou JS **po kompresi (gzip)** pro první načtení routy, bez
obrázků, modelů a fontů. **Všechny hodnoty jsou k potvrzení** a zkalibruje je prototyp shellu +
2 remotů (ADR 0001, „Zbývá“).

| Část | Rozpočet | Stav |
|---|---|---|
| Shell (vlastní kód, bez sdílených singletonů) | ≤ 80 kB | k potvrzení |
| Sdílený **JavaScript** jedné routy bez Three.js: singletony (`react`, `react-dom`, router, `@tanstack/react-query`, `@mish/i18n`, `@mish/auth`) + vstupní body `@mish/ui`, které routa vykreslí; CSS se nepočítá | ≤ 270 kB na routu | rozhodnuto 29. 11. 2026 (uživatel, PLAN-M2 §8) pod podmínkou, že uživatelské menu v hlavičce stáhne kód popoveru až při prvním otevření a výpisy načítají pole panelu Filtry (`date-field`) líně a nepoužívají `TextField`; původně ≤ 150 kB, pak ≤ 210 kB pro všechny singletony najednou, pak ≤ 225 kB, pak ≤ 235 kB, pak ≤ 245 kB; v 245 kB je i `@mish/rum` (~4,3 kB) a `@mish/flags/web` (~8,4 kB), které shell načítá na každé routě |
| `@mish/3d-viewer` včetně `three` (jen routy se scénou, stáhne se jednou) | ≤ 250 kB | k potvrzení |
| Knihovna editoru kapitol (Tiptap a ProseMirror) s kódem v jejím chunku (jen routy editoru, líně) | ≤ 160 kB | rozhodnuto 29. 11. 2026 (M2-10: Tiptap naměřen ~150 kB, SPIKE-editor) |
| `remoteEntry` jednoho remotu | ≤ 16 kB | rozhodnuto 29. 11. 2026 (uživatel, mandát ke zvýšení limitů V3, PLAN-M2 §8): ~12 kB je runtime MF v každém remotu a každý sdílený modul, který remote odebírá, přidá do tabulky odběrů ~45 B gzip (měření M2-8), takže skutečný řez dojde k 15 kB bez vlastního kódu; dříve ≤ 15 kB ([ADR 0004](adr/0004-nastroje-platformy-v1.md#r15--rozpočet-remoteentry-15-kb) R15), původně ≤ 10 kB, prototyp naměřil 14,2 kB i s externím runtime MF |
| Vstupní chunk jednoho remotu (bez sdílených) | ≤ 100 kB | k potvrzení |
| **Celkem pro první načtení routy bez scény** | ≤ 350 kB | k potvrzení |
| **Celkem pro první načtení routy se scénou nebo s editorem kapitol** | ≤ 600 kB | k potvrzení |

Naměřené hodnoty z prototypu shellu + 2 remotů jsou v [ADR 0001, Výsledek prototypu](adr/0001-stack-v1.md#výsledek-prototypu)
(měřicí skripty byly v [`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf), odstraněném v #498); rozpočty výše tím nejsou změněné kromě `remoteEntry` (10 → 15 kB
28. 11. 2026, ADR 0004 R15: zbytek nad 10 kB je runtime bundleru a metadata sdílení, které konfigurací nezmizí;
15 → 16 kB 29. 11. 2026, viz tabulka) a
sdílených singletonů. Ty se měnily pětkrát:

- **150 → 210 kB** (28. 11. 2026, rozhodnutí uživatele k ADR 0004 R12): prototyp naměřil 132,8 kB singletonů bez
  `@mish/i18n` a `@mish/auth`, samotný `@mish/i18n` (i18next, react-i18next, i18next-icu, intl-messageformat
  s parserem ICU) má 38,2 kB gzip, protože sdílené moduly se netreeshakují.
- **210 kB pro všechny singletony → 225 kB sdíleného kódu na routu** (28. 11. 2026, rozhodnutí uživatele po
  přeměření s `@mish/ui`, #19). `@mish/ui` jako jeden singleton měl 72,1 kB gzip a všechny singletony dohromady
  253 kB. Proto se `@mish/ui` sdílí po komponentách (`@mish/ui/button`, `@mish/ui/dialog`, …; poskytuje je jen shell)
  a routa stáhne jen ty, které vykreslí. Rozpočet se tím počítá **na routu**: základ, který potřebuje každá routa,
  plus vstupní body `@mish/ui` té routy. Naměřeno (gzip): základ 183,0 kB (`react` a `react-dom` 69,9, `react-router`
  61,3, TanStack Query 13,5, `@mish/i18n` 38,2), k tomu `@mish/ui` pro stránku jen s tlačítkem 26,4 kB (celkem
  209,4 kB) a pro typický výpis (šablona stránky, hlavička, patička, pole, hlášení, skeleton, prázdný stav,
  stránkování, toasty) 38,0 kB (celkem 221,0 kB).
- **Počítá se jen JavaScript** (gzip), stejně jako u ostatních řádků tabulky. CSS se do tohoto rozpočtu
  nepočítá: tokeny, globální CSS a CSS Modules komponent `@mish/ui` mají na typickém výpisu ~7,5 kB gzip
  (naměřeno 7 479 B), s nimi by výpis vyšel na ~228,5 kB. CSS hlídá rozpočet celé routy (350 kB) a LCP.
- **225 → 235 → 245 kB** (28. 11. 2026, dvě rozhodnutí uživatele po změření `@mish/auth` ve W10 a příchodu
  `@mish/flags/web` z W12). Rezerva 225 kB byla po odečtení `@mish/rum` (W12, 4,3 kB, shell ho načítá na každé routě)
  jen 7,6 kB na routě se scénou a 9,4–10,5 kB jinde. Klient OIDC naměřený ve skutečném shellu: celý `UserManager` z
  `oidc-client-ts` +17,0 kB, samotný `OidcClient` (požadavek s PKCE, výměna kódu, obnova tokenu) +10,4 kB.
  Přihlášení se proto načítá hned při startu (obnova relace z SSO Keycloaku ve skrytém rámu pro každého návštěvníka,
  ADR 0004 R16), ale jen s `OidcClient`; tichou obnovu a přihlášení v okně si dělá `@mish/auth` sám. Tím vznikl
  rozpočet 235 kB. Potom uživatel rozhodl, že shell načte na každé routě i webové SDK OpenFeature
  (`@mish/flags/web`, 8,4 kB, D4), a rozpočet zvýšil na **245 kB**. Složení přírůstku proti 225 kB: `@mish/auth`
  +14,2 kB (`OidcClient` 10,4 + vlastní kód ~3,8), `@mish/rum` 4,3 kB, `@mish/flags/web` 8,4 kB. Naměřeno na vydání
  (gzip, s `@mish/auth`, ještě bez `@mish/rum` a `@mish/flags/web`): sdílený JS `/` 224,4 kB, `/models` 225,4,
  `/chapters` 225,5, `/models/ukazka` 227,3 kB (před W10 210,2–213,1). S oběma balíčky W12 vychází nejhorší routa
  odhadem ~240,0 kB ≤ 245. Varianta bez obnovy při startu (klient OIDC až po kliknutí na přihlášení) by ušetřila
  ~10 kB, ale po obnovení stránky by přihlášený uživatel vypadal jako nepřihlášený; vlastní klient PKCE místo
  `oidc-client-ts` by odporoval R16. Generovaný `@mish/api-client` (funkce, hooky, zod) do prvního načtení
  nepatří: stahuje ho jen remote, který ho použije, ve svém vlastním kódu.
- **245 → 270 kB** (29. 11. 2026, rozhodnutí uživatele „zvednout limity, ale tak, aby byly pořád přijatelné“ před
  vlnou V3, PLAN-M2 §8). Typický výpis s lištou filtrů (`@mish/ui/filter-bar`, M2-3) naměřil 244,6 kB, tedy rezervu
  0,4 kB, a skutečné výpisy modelů a kapitol (M2-7, M2-8) by se do 245 kB nevešly. 270 kB dává ~25 kB rezervy nad
  naměřeným výpisem. Pravidla zůstávají, aby se rezerva nespotřebovala hned: pole panelu Filtry (`date-field`) se
  načítají líně až po otevření panelu, výpis nepoužívá `TextField` a první načtení výpisu smí stáhnout jen vstupní
  body `@mish/ui` z `listingFirstLoadUiEntries` (`@mish/mf-config/checks`). Výpis nad 260 kB se hlásí orchestrátorovi
  před sloučením. Řádek scény (250 kB), vstupní chunk remotu (100 kB) ani celkové rozpočty
  rout (350 / 600 kB) se nemění. Naměřeno v M2-7 (report M2-7 v `runs-m2`): výpis modelů nepřihlášeného i přihlášené
  učitelky, detail se scénou.
- **Sdílený `react-router` jen s tím, co aplikace používají** (3. 12. 2026, bez změny limitů): sdílený modul se
  netreeshakuje a index `react-router` 8 má 65,1 kB gzip (7.18: 61,2 kB), takže `/models/new` překročil 350 kB
  (350,6). Shell proto poskytuje singleton ze vstupu `apps/shell/src/shared/react-router.ts`, který re-exportuje
  jen použité symboly: 13,5 kB gzip, tedy o ~52 kB méně na každé routě. Že vstup obsahuje každý symbol, který
  aplikace z `react-router` importují, hlídá `tools/guards/tests/react-router-surface.test.ts` (chybějící symbol by
  byl ve vydání `undefined`, jednotkové testy importují skutečný balíček).
- **Podmínka:** uživatelské menu v hlavičce stáhne kód popoveru (zásobník overlay z React Aria, ~38 kB) až při
  prvním otevření. Kdyby se načítalo s hlavičkou, typický výpis vyjde na 259 kB a rozpočet neplatí. Líné menu
  dodá shell (#18).

Rozpočty celé routy (350 / 600 kB) a cíle LCP se nemění a zůstávají závazné: víc pro sdílený kód znamená méně pro
vlastní kód shellu a remotů.

**Kontrola v CI (MF-05, #18):** e2e sada (`e2e/specs/budgets.spec.ts`, workflow `e2e.yml` proti compose stacku s nasazeným vydáním; do W14 `mf-checks.yml`) otevře každou routu
v Chromiu (úvod, stránky shellu a u každého remotu jeho úvodní stránku i podstránku) a každý stažený skript zařadí do
řádku tabulky podle **mapy chunků ze statistik buildu**
(`chunk-map.json`, `@mish/mf-config/checks`), ne podle `mf-manifest.json` (ten u vstupů `@mish/ui` žádné soubory
neuvádí). Velikost = gzip -9 souboru z vydání. Překročení kteréhokoli řádku (shell, `remoteEntry`, vlastní kód
remotu, sdílený JS, prohlížeč + `three`, celá routa) shodí CI; každý řádek je ověřený mutantem (W8). **První
načtení** = všechny skripty vyžádané do chvíle, kdy je síť nečinná; skript vyžádaný ještě 3 s potom test shodí
(kód, který se má načíst později, čeká na akci uživatele jako uživatelské menu). Naměřeno 28. 11. 2026 na vydání se
shellem, `models` a `chapters` (zástupné stránky), po W10 s `@mish/auth` (obnova relace při startu; za nginx a s
Keycloakem stacku, nepřihlášený návštěvník; `@mish/rum` a `@mish/flags/web` ještě nejsou zapojené):

| Routa | Shell | Sdílený JS (základ + `@mish/ui`) | `remoteEntry` | Remote | Celkem |
|---|---|---|---|---|---|
| `/` (úvod, také `/info`, 404) | 38,9 | 224,4 | – | – | 263,2 |
| `/models` (podstránka 404 stejně) | 38,9 | 225,4 | 14,3 | 0,8 | 279,4 |
| `/chapters` (podstránka 404: 278,2) | 38,9 | 225,5 | 13,6 | 0,4 | 278,4 |
| `/models/ukazka` (scéna) | 38,9 | 227,3 | 14,3 | 0,8 | **500,8** (z toho `three` 184,5 + prohlížeč s addony 35,0 = **219,5**) |

Před W10 byl sdílený JS 210,2 / 211,1 / 211,3 / 213,1 kB a shell 37,0 kB. Shell nese navíc obrazovky přihlášení,
dialog pro nové přihlášení (líně načítaný) a skript návratové stránky přihlášení (`/auth-callback.js`, 0,4 kB), který se
stáhne ve skrytém rámu obnovy relace.

Základ (183,1 kB: `react`, `react-dom`, `react-router`, TanStack Query, `@mish/i18n` s katalogem shellu) je teď
změřený na skutečném shellu místo konstanty z fixture. `@mish/ui` na každé routě = šablona stránky, hlavička,
patička a oblast toastů (27,0 kB); uživatelské menu v hlavičce se stahuje až při prvním otevření (podmínka
rozpočtu je splněná a hlídaná testem). Routa se scénou (`/models/ukazka`, zástupný detail s testovacím
modelem `@mish/3d-viewer`) se měří po vykreslení modelu: řádek prohlížeče a `three` 219,5 kB ≤ 250, celá routa
500,8 kB ≤ 600; routy bez scény kód scény nestahují (test). Worker prohlížeče (maska oblastí a natočení kamery na
oblast, #268) se stahuje při prvním zvýraznění oblasti a patří do řádku scény: v detailu modelu až při výběru
oblasti, ve čtečce kapitoly už při prvním načtení, když se podkapitola otevře na oblasti (#615). Naměřeno
23. 12. 2026: 10,3 kB gzip; čtečka s ním celkem 564 kB JS ≤ 600, řádek scény 215,6 kB ≤ 250 (zástupná data).

**Naměřeno 31. 12. 2026** (#609; vydání v Chromiu, ukázková data e2e; bez změny limitů):

| Routa | Sdílený JS | Prohlížeč + `three` (≤ 250) | Celkem |
|---|---|---|---|
| detail modelu | 211,8 | 215,0 | 521,6 |
| čtečka kapitoly (otevřená na scéně) | 219,2 | 225,6 | 547,2 |
| úvod po spuštění scény | 198,3 | 215,9 | 487,5 |

Sdílené `three` a TanStack Query re-exportují jen použité symboly (`apps/shell/src/shared`, hlídá
`tools/guards/tests/shared-surface.test.ts`). Panel nápovědy „?“ u ovládání prohlížeče (popover z React Aria, 39,3 kB
gzip) se stahuje až při najetí, fokusu, dotyku nebo stisku tlačítka, ne s první scénou.

Singletony (zásada MF-01 ve [vývojových zásadách](development-guidelines.md)): `pnpm build:release` selže, když je kód
singletonu (včetně jeho závislostí, např. React Aria pod `@mish/ui`) v souboru, který manifest dané aplikace
neuvádí jako jeho sdílený chunk, nebo když má singleton ve vydání dvě verze. Oba mutanty z prototypu (remote bez
sdílení `three`, hluboký import `three/src/math/*`) hlídá test na fixture se `three` v `tools/mf-config` a ověřené jsou
i na skutečném buildu `models`. Na vydání je jádro `three` v jediném souboru (sdílený chunk `three`) a addony jen
uvnitř chunku `@mish/3d-viewer`; e2e ověřuje, že se při průchodu výpis → scéna → zpět → scéna stáhnou jednou.
Vlastní líně načítaný chunk singletonu je povolený, když ho načítají jen sdílené chunky téhož singletonu (mapa chunků
uvádí u chunku na požádání `loadedFrom`): načte ho kopie singletonu, která se používá, takže to není druhá kopie
(#453: kód popisků oblastí, sledování bodů a průchod ID oblastí, 5,5 kB gzip, se stahuje až se zapnutými popisky
a patří do řádku scény; bez popisků se nestahuje).

**Naměřeno 31. 12. 2026** (#1015; produkční build v Chromiu, 390 × 844, 1,6 Mbit/s a 150 ms, procesor 4× pomalejší,
studená mezipaměť, medián ze tří načtení; API a přihlášení z místní náhrady s malými daty, obrázek modelu 16 kB; LCP
před úpravou → po ní, CLS): výpis modelů 4,86 → 4,32 s (0,001; největším prvkem už není obrázek, ale název modelu),
výpis kapitol 4,80 → 4,39 s (0,001), detail kvízu 4,40 → 4,40 s (0,002), přehled studenta 4,94 → 2,80 s (0;
největším prvkem je nadpis při ověřování přihlášení, ne obrázek kapitoly), výpis kvízů 4,52 → 4,49 s (0,142 před
i po: štítek s posledním výsledkem přijde druhým požadavkem a posune řádky). Cíl LCP platí pro referenční síť níže.

### Referenční síť a referenční model

„Běžná síť“ z #112 je potřeba zafixovat, jinak cíl 5 s pro model nejde měřit: model o 30 MB se při
10 Mbit/s stahuje přes 24 s, při 100 Mbit/s asi 2,4 s.

| Parametr | Pracovní hodnota | Stav |
|---|---|---|
| Síť pro LCP | 10 Mbit/s dolů, 40 ms RTT (emulace v Playwright / Chrome DevTools) | k potvrzení |
| Síť pro první zobrazení modelu | 50 Mbit/s dolů, 20 ms RTT (univerzitní síť, domácí připojení) | k potvrzení |
| Referenční model | typický model z produkce, **do 20 MB** včetně hlavní textury | k potvrzení (skutečné velikosti modelů neznáme) |

Pro modely nad referenční velikost platí místo cíle 5 s požadavek na viditelný průběh načítání.

## Kapacita

Čísla, se kterými počítá k6 a dimenzování VM. #112 se na ně ptá, ale neuvádí je; níže jsou
**pracovní hodnoty k potvrzení**.

| Veličina | Pracovní hodnota | Stav | Proč tato hodnota |
|---|---|---|---|
| Studentů za rok | 1 000 | k potvrzení | předpoklad: několik ročníků po stovkách studentů |
| Učitelů | 30 | k potvrzení | předpoklad |
| Souběžně aktivních, běžný den | 100 | k potvrzení | ~10 % studentů za rok |
| Souběžně aktivních, zkouškové | 300 | k potvrzení | jeden celý ročník |
| **Kvíz: souběžně píšících** | **300** (celý ročník na cvičení) | k potvrzení; ověřeno k6 30. 11. 2026 (M3-11), prahy splněny | návrhová zátěž pro k6 |
| Kvíz: start | 300 pokusů během 2 min | k potvrzení; naměřeno p95 27 ms, 0× `429` (M3-11) | všichni začínají na pokyn |
| Kvíz: odevzdání | 300 odevzdání během poslední 1 min (vč. automatického odeslání při vypršení času) | k potvrzení; naměřeno p95 22 ms u 270 ručních odevzdání v poslední minutě (M3-11); 30 pokusů uzavřených úlohou skončilo 3–5 min po nich a **souběh 270 ručních + 30 automatických v téže minutě se neměřil** (omezení, follow-up) | nejhorší špička: automatické odeslání při vypršení (ASM-013) soustředí odevzdání do stejných sekund |
| Kvíz: průběžné ukládání odpovědí | 300 studentů, každý jeden zápis odpovědi za ~10 s (≈ 30 zápisů/s) | k potvrzení; naměřeno p95 25 ms při ≈ 30 zápisech/s (M3-11) | otevřená odpověď se serveru hlásí po každé pauze v psaní (ASM-014); interval je odhad |
| Rezerva | jednorázový běh k6 na 2× návrhovou zátěž (600) bez pádu, prahy výkonu se při něm nevyžadují | k potvrzení | ověřuje, že systém při překročení degraduje, ne padá |
| Souběžná nahrání modelů | 2 | k potvrzení | nahrávají jen učitelé |

### Obsah

| Veličina | Pracovní hodnota | Stav |
|---|---|---|
| Počet modelů | 200, růst 30 % ročně | k potvrzení |
| Velikost modelu | průměr 30 MB, maximum **150 MB** na soubor | maximum převzaté ze starého systému (`spring.servlet.multipart.max-file-size=150MB`), průměr k potvrzení |
| Kapitoly | 500 | k potvrzení |
| Historie verzí kapitol (`chapters_versions`, PV-13) | nejvýš 20 verzí na kapitolu, nejdéle 180 dní (CH-042), a k tomu nejvýš 10 pojmenovaných (CH-080); verze drží název, obsah a nastavení kapitoly, obsah má strop 2 MiB (`CONTENT_LIMITS.documentBytes`), tedy nejhůř ≈ 60 MiB na kapitolu (500 kapitol ≈ 30 GB jen teoreticky); běžně 20 × desítky kB ≈ jednotky MB na kapitolu, řádově GB celkem | odhad ([ADR 0009](adr/0009-po-v1.md) R92), k potvrzení měřením |
| Kvízy | 300 | k potvrzení |
| Výsledky kvízů | 20 000 ročně (1 000 studentů × 20 pokusů) | k potvrzení |
| Učební záznamy (`analytics_*`, fáze 3) | ~1–2 M záznamů ročně (1 000 studentů × ~20 pokusů × 2 + ~600 čtecích událostí + T2 ~1 000), **≤ 1 GB ročně** včetně indexů; surové záznamy 13 měsíců (TTL) | k potvrzení (odhad, [ADR 0008](adr/0008-analytika-uceni.md) R70, R73, R82) |

Z toho plyne řádově 6 GB modelů v GridFS po startu a jednotky GB ročně navíc; 200 GB disku z ADR 0002
s tím má rezervu. Data ze starého systému se nepřebírají ([D8](adr/README.md#rozhodnutí-m0)), takže čísla potvrdí až měření na stagingu a provoz pilotu (#103).

## Dostupnost a provoz

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| Dostupnost v semestru | **99,5 %** měsíčně (≈ 3,6 h výpadku) | potvrzeno | externí kontrola každou minutu: úvodní stránka a health endpoint app (#17), mimo sledovaný VM | monitoring a alert (#96) |
| Dostupnost ve zkouškovém | **vyšší než v semestru**; pracovně 99,9 % (≈ 45 min měsíčně) | „vyšší“ potvrzeno, číslo k potvrzení | jako výše | #96; zajišťuje se zákazem nasazování a údržby ve zkouškovém (ADR 0002) |
| Mimo semestr | bez cíle (best effort) | k potvrzení | — | — |
| Plánované odstávky | jen mimo výuku, ohlášené aspoň 3 pracovní dny předem; do dostupnosti se nepočítají | „mimo výuku“ potvrzeno, lhůta k potvrzení | kalendář odstávek | dohoda s provozovatelem (#114) |

## Zálohy a obnova

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| RPO (kolik dat smíme ztratit) | 24 h | k potvrzení (návrh z #93) | interval úspěšných záloh Monga (vč. GridFS) a Postgresu Keycloaku | alert na nepovedenou zálohu (#93, #96) |
| RTO (jak rychle obnovit) | 4 h | k potvrzení (návrh z #93) | zkouška obnovy na čistý VM, změřený čas od rozhodnutí po funkční systém | zkouška obnovy před přepnutím a jednou za semestr (#93) |
| Uchování záloh | denní 14 dní, týdenní 8 týdnů, měsíční 12 měsíců | k potvrzení (návrh z #93) | — | #93 |

RPO 24 h znamená, že výpadek večer po zkouškovém dni může vzít výsledky celého dne. Je potřeba
rozhodnout, zda to ve zkouškovém stačí (otevřený bod v #93).

## Podporované prohlížeče a zařízení

Scéna 3D modelu vyžaduje **WebGL 2**; prohlížeč bez něj dostane srozumitelnou hlášku, ne prázdné
plátno.

| Platforma | Prohlížeče | Stav |
|---|---|---|
| Desktop (Windows, macOS, Linux) | poslední 2 hlavní verze Chrome, Edge, Firefox; Safari poslední 2 verze; Firefox ESR | k potvrzení |
| Mobil a tablet | Safari na iOS / iPadOS poslední 2 verze; Chrome na Androidu poslední 2 verze | k potvrzení |

| Role a činnost | Zařízení | Stav |
|---|---|---|
| Student: kapitoly, modely, kvíz, výsledky | desktop i mobil (studenti používají mobil i notebook, `docs/user-testing-plan.md` starého systému) | k potvrzení |
| Učitel: tvorba kapitol a kvízů, nahrání modelů | desktop / notebook; na mobilu jen čtení a výsledky | k potvrzení |

Přístupnost: **WCAG 2.2 AA** (epic #1, #39), axe bez `serious`/`critical` pro každý řez. Z WCAG plyne
i šířka: obsah musí jít používat při 320 CSS px bez vodorovného posouvání (kritérium 1.4.10).

E2e testy (#15) běží v Chromiu, Firefoxu a WebKitu z Playwright; mobil se v CI emuluje (viewport a
dotyk), na skutečném zařízení se ověřuje v pilotu (#103).

## Odkazy

- #112 (zdroj čísel), #95 a #15 (k6, perf testy), #13 (CI), #18 (rozpočty MF v CI), #96 (monitoring, RUM), #93 (zálohy), #99 a
  [ADR 0002](adr/0002-hosting.md) (dimenzování VM), [ADR 0001](adr/0001-stack-v1.md) (komponenty v1),
  #39 (přístupnost), #103 (pilot), #114 (dohoda s provozovatelem).
- Validace roadmapy (27. 11. 2026): F03.
