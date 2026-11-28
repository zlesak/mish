# Prototyp: shell + 2 remoty přes Module Federation

Jednorázový prototyp k #5 (bod 3 „Varianta s mikrofrontendy“) a k [ADR 0001](../../docs/adr/0001-stack-v1.md),
sekce „Zbývá“. Ověřuje, že frontend v1 jako **shell + remoty se sdílenými singletony, stavěné a
nasazované společně**, drží rozpočty z [`nfr.md`](../../docs/nfr.md) a že se Three.js a React stahují
jen jednou.

**Není to základ monorepa.** Skutečné uspořádání (`apps/`, `packages/`, lint hranic, CI) řeší #13 v M1;
odsud se dá převzít konfigurace Module Federation a měřicí skripty, ne struktura. **Backend (NestJS
modul `models`, outbox) není součástí prototypu**: data jsou statické JSON soubory (`mock-api/`),
modely jsou soubory z testovacích dat starého systému.

## Co obsahuje

| Část | Co dělá |
|---|---|
| `apps/shell` | host: layout, skip link, navigace, routing (`react-router`), jeden `QueryClient`, `UiProvider`; remoty načítá líně, error boundary kolem remotu (MF-06), přednačte remote aktivní routy (MF-05) |
| `apps/models` | remote `models`: výpis modelů a detail se scénou |
| `apps/chapters` | remote `chapters`: výpis kapitol a detail s textem a scénou |
| `packages/ui` | `@mish/ui`: tokeny, `Button`, `Card` a kontext `UiProvider`/`useUi` (zástupce `@mish/i18n`/`@mish/auth`: kontext ze shellu čtený v remotech) |
| `packages/3d-viewer` | `@mish/3d-viewer`: Three.js scéna, načte GLB nebo OBJ + texturu, orbit; po prvním snímku s modelem zapíše `performance.mark('mish:model-rendered')` a ověří pixely, že model je opravdu vidět |
| `scripts/shared.mjs` | sdílené singletony (MF-01): `react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, `react-router`, `@tanstack/react-query`, `@mish/ui`, `@mish/3d-viewer`, `three`; `singleton`, `strictVersion`, verze z `scripts/versions.mjs` = jeden lockfile |
| `scripts/release.mjs` | složí **jedno vydání** (`release/`): shell v kořeni, remoty pod `/remotes/<name>/` (MF-04) |
| `scripts/serve.mjs` | statický server místo nginx: gzip (úroveň 6) pro JS/CSS/HTML/JSON, modely bez komprese, SPA fallback, `no-store` |
| `e2e/` | měření v Playwright (níže) |

Modely: `ukazka` = `simple_model.glb` (3,9 MB, GLB s texturou), `femur` = `femur.obj` (10,9 MB) +
`femur.1001.jpg` (2,0 MB), obojí ze `src/test/resources` repa zlesak/mishappfrontend. Do repa se
nekopírují; `scripts/fixtures.mjs` je při buildu zkopíruje z vedlejší kopie starého repa (cesta
v `MISH_LEGACY_REPO`, jinak se hledá vedle).

## Volba nástroje Module Federation

**Rsbuild 2.3 (Rspack) + `@module-federation/rsbuild-plugin` 2.9.4** (tj. `@module-federation/enhanced`).

Proč: `enhanced` je referenční implementace MF 2 od autorů Module Federation; manifest
(`mf-manifest.json`), sdílení, `shareStrategy` i externí runtime jsou v ní první, kdežto
`@module-federation/vite` je port, který musí sdílení emulovat nad Rollupem a má s ním historicky
nejvíc problémů. Rsbuild drží konfiguraci podobně krátkou jako Vite (React, CSS Modules, TS bez
dalšího nastavování). `@module-federation/vite` jsem nezkoušel; srovnání zůstává otevřené pro #13,
pokud by Vite bylo potřeba z jiného důvodu.

### Na co jsem narazil (a jak je to vyřešené v konfiguraci)

1. **`remoteEntry.js` měl ~34 kB gzip (výpis buildu Rsbuild)** (každý remote si přibalil runtime MF). Zmenšeno na 14,2 kB:
   shell runtime poskytuje (`experiments.provideExternalRuntime`), remoty ho nepřibalují
   (`experiments.externalRuntime`), plus `optimization: { disableSnapshot: true, target: 'web' }`.
   Zbytek je bundler runtime a metadata sdílení; **rozpočet 10 kB to nesplní** (viz výsledky).
2. **Výchozí `shareStrategy: 'version-first'` stáhne při startu `remoteEntry.js` všech remotů**, aby
   porovnal verze — i na úvodní stránce. S jednou verzí z jednoho lockfile je to zbytečné:
   `shareStrategy: 'loaded-first'`, `remoteEntry` se stáhne až s routou remotu.
3. **Výchozí dělení chunků (Rsbuild `split-by-experience`)** dalo loadery a `OrbitControls`
   z `three/examples` do samostatného chunku, který manifest přiřadil k `expose` remotu, ne ke
   sdílenému `@mish/3d-viewer`. Fungovalo to, ale kontrola rozpočtu nad manifestem by počítala
   prohlížeč jako kód remotu. `performance.chunkSplit.strategy: 'all-in-one'`: každý sdílený
   modul a každý `expose` je jeden ucelený chunk.
4. **Sdílené moduly se netreeshakují**: `three` jde celý (179,4 kB gzip). Rozpočet 250 kB pro
   prohlížeč + `three` se tím vejde (199,9 kB), ale rezerva je malá.
5. **Error boundary kolem remotu „ulpěla“**: po pádu jednoho remotu zůstala chyba i po přechodu na
   jiný, protože React znovu použil stejnou instanci boundary. Řešení: `key` podle remotu
   (`apps/shell/src/App.tsx`). Chytil to test `resilience`.
6. **Kontrola identity přes `import * as React` nefunguje**: jmenný prostor modulu je v každém buildu
   jiný objekt, i když je React jeden. Porovnávají se funkce (`React.createElement` atd.).
7. Headless shell Playwright nemá na tomto Macu WebGL: testy běží v plném Chromiu (`channel: 'chromium'`).
8. **Kontrola „three jednou“ jen nad soubory, které manifest označí jako sdílené, nestačí** (review
   DEVCR): remote bez sdílení `three` (vlastní kopie 154,9 kB) i hluboký import `three/src/math/*` do
   remotu prošly. Test proto čte mapu modulů ze stats buildu a kontroluje každý stažený soubor; oba
   mutanty ho teď shodí (ověřeno v dočasné kopii, viz níže).

## Jak spustit

```sh
cd prototypes/mf
pnpm install            # za proxy Zscaler: NODE_EXTRA_CA_CERTS=<zscaler.pem> pnpm install
pnpm build              # fixtures + build shellu a obou remotů + složení release/ (jeden příkaz)
pnpm serve              # http://localhost:4310
pnpm measure            # všechna měření (spustí server sám), výsledky do results/*.json
pnpm all                # build + measure
pnpm typecheck
```

Prohlížeč pro Playwright: `npx playwright install chromium` (verze 1.58.2). Počet opakování měření
výkonu: `RUNS=5` (výchozí).

## Měření

| Test | Co ověřuje |
|---|---|
| `e2e/singletons.spec.ts` | průchod shell → models (detail GLB) → chapters (detail OBJ) → models (druhý detail): síťový log + manifesty + **mapa modulů** (`module-map.json` z Rspack stats, plugin `scripts/module-map.mjs`: kód kterých balíčků každý soubor obsahuje); kód jádra `three` stažen v jediném souboru a kód každého singletonu jen ze sdílených souborů jedné aplikace (vidí i nesdílenou nebo částečnou kopii), `three` staženo jednou, každý singleton z jednoho poskytovatele, žádný soubor dvakrát, jádro `three` v buildu jen v souborech, které manifest uvádí jako sdílený `three`, jedna verze každého singletonu ve všech manifestech; identita React, ReactDOM, router, `@mish/ui`, `QueryClient` a kontextu ze shellu napříč aplikacemi; `models.json` stažen jednou (jedna cache) |
| `e2e/sizes.spec.ts` | gzip JS (velikost na drátě) při prvním načtení každé routy, rozdělené podle řádků rozpočtu v `nfr.md` pomocí manifestů |
| `e2e/vitals.spec.ts` | LCP a CLS (`PerformanceObserver`) při 10 Mbit/s / 40 ms; doba do prvního snímku modelu při 50 Mbit/s / 20 ms; INP orientačně (Event Timing, dva kliky v navigaci); studená cache, nový kontext v každém běhu, 5 běhů, p75 |
| `e2e/axe.spec.ts` | axe 4.14.1 (WCAG 2.0/2.1/2.2 A+AA, best-practice) na úvodu, výpisech a obou detailech se scénou |
| `e2e/resilience.spec.ts` | nedostupný `remoteEntry` remotu `chapters`: shell ukáže hlášku, `models` dál funguje (MF-06) |

## Výsledky

Běh 28. 11. 2026 00:03 UTC (01:03 místního času, round 2 po zesílení kontroly singletonů), `pnpm build && npx playwright test`
(11 testů prošlo), Apple Silicon Mac, Chromium 1208 z Playwright 1.58.2, server
`scripts/serve.mjs` na localhostu, síť emulovaná přes CDP, **bez škrcení CPU**. Surová data:
[`results/`](results/).

### Jednou stažené singletony

| Kontrola | Výsledek |
|---|---|
| `three` při průchodu shell → models → chapters → models | **staženo 1×** (`/remotes/models/.../8.c5a1bc5465.js`, 179,4 kB gzip); remote `chapters` použil kopii od `models` |
| Kód jádra `three` ve stažených souborech (mapa modulů) | v **1** souboru, sdíleném chunku `three`; kód singletonů jen ve sdílených souborech jedné aplikace |
| Jádro `three` v buildu (mapa modulů i hledání řetězce) | jen ve 2 souborech, které manifesty `models` a `chapters` uvádějí jako sdílený `three` (záložní kopie každého remotu, stáhne se jedna) |
| Poskytovatel singletonů | `react`, `react-dom`, `react-router`, `@tanstack/react-query`, `@mish/ui`: shell; `three`, `@mish/3d-viewer`: první remote se scénou; každý z jediné aplikace, žádný soubor dvakrát |
| Verze v manifestech | každý singleton jedna verze ve všech třech manifestech |
| React, ReactDOM, router, `@mish/ui`, `QueryClient`, kontext `UiProvider` | stejné instance ve shellu, `models` i `chapters` (React 19.2.0) |
| Sdílená cache | `models.json` stažen 1×, ačkoli ho čtou oba remoty |

### Mutanty kontroly „three jednou“ (round 2)

V dočasné kopii prototypu (mimo worktree), `pnpm build && npx playwright test singletons`:

| Mutant | Co se stáhne navíc | Výsledek testu |
|---|---|---|
| bez změny | — | prošel |
| `chapters` nesdílí `three` ani `@mish/3d-viewer` | vlastní kopie `three` v `chapters` (154,9 kB gzip) | **selhal**: kód jádra `three` ve 2 stažených souborech |
| `chapters` importuje `three/src/math/Matrix4.js` a `Quaternion.js` | část `three` v `expose` chunku `chapters` (7,7 kB gzip) | **selhal**: kód jádra `three` ve 2 stažených souborech |

Kopie byla po mutantech vrácena do stavu shodného s worktree (`diff -r`).

### Velikosti (gzip JS, kB = 1000 B)

| Část (řádek `nfr.md`) | Naměřeno | Rozpočet | |
|---|---|---|---|
| Shell bez singletonů (vč. runtime MF, který poskytuje remotům) | 34,1 | ≤ 80 | ✅ |
| Singletony bez Three.js (`react`, `react-dom`, router, Query, `@mish/ui`; **bez `@mish/i18n` a `@mish/auth`**) | 132,8 | ≤ 150 | ✅, rezerva 17 kB na i18n a auth |
| `@mish/3d-viewer` + `three` | 199,9 | ≤ 250 | ✅ |
| `remoteEntry` jednoho remotu | 14,2 | ≤ 10 | ❌ |
| Vstupní chunk remotu | 1,0 | ≤ 100 | ✅ (remoty prototypu jsou malé, rozpočet tím neověřen) |
| Route bez scény (`/models`, `/chapters`) | 182,1 | ≤ 350 | ✅ |
| Úvod `/` (jen shell) | 166,9 | ≤ 350 | ✅ |
| Route se scénou (`/models/ukazka`, `/chapters/kosti-dolni-koncetiny`) | 382,0 | ≤ 600 | ✅ |

### Výkon (5 běhů, studená cache, p75; v závorce min–max)

| Metrika | Stránka | Naměřeno | Cíl |
|---|---|---|---|
| LCP (10 Mbit/s, 40 ms) | `/` | 332 ms (320–336) | < 2 500 ms |
| | `/models` | 684 ms (680–688) | |
| | `/models/ukazka` | 688 ms (672–696) | |
| | `/chapters/kosti-dolni-koncetiny` | 680 ms (668–684) | |
| CLS | `/models` | 0,0021 | ≤ 0,1 |
| | ostatní tři | 0 | |
| První zobrazení modelu, přímé otevření URL (50 Mbit/s, 20 ms) | `/models/ukazka` (GLB 3,9 MB) | 1 607 ms (1 597–1 607) | < 5 000 ms |
| | `/chapters/kosti-dolni-koncetiny` (OBJ + JPG 12,9 MB) | 3 196 ms (3 189–3 208) | |
| Klik „Otevřít model“ ve výpisu → první snímek (prohlížeč, `three` i model se teprve stahují) | `ukazka` | 1 164 ms (1 155–1 165) | < 5 000 ms |
| | `femur` | 2 730 ms (2 711–2 735) | |
| INP orientačně (2 kliky v navigaci, které načtou remote) | | 32 ms (24–32) | ≤ 200 ms |
| axe `serious`/`critical` | 5 stránek | 0 porušení (žádné ani nižší závažnosti) | 0 |
| Nedostupný remote | `/chapters` bez `remoteEntry` | hláška ve shellu, `models` funguje | — |

LCP prvek na stránkách se scénou je text (nadpis nebo odstavec), ne plátno: canvas se do LCP
nepočítá, proto se scéna měří zvlášť jako „první zobrazení modelu“. Přechod shell → remote přidá na
referenční síti k LCP asi 350 ms proti úvodu bez remotu (řetězec `remoteEntry` → `expose` → data).
Starý systém má v `e2e/model-load.perf.spec.ts` práh 10 s pro „open-to-canvas“, uložená naměřená
čísla k porovnání v repu nejsou.

### Co měření neříká

- Laboratorní čísla z localhostu a rychlého CPU; slabý telefon studenta ani skutečný staging
  neukazují (to je #15 a RUM #96).
- Síť je emulace CDP: zpoždění přidané ke každému požadavku přes HTTP/1.1 na localhostu, bez TLS,
  bez skutečných handshaků a RTT. LCP na stagingu bude vyšší než naměřených ~0,7 s.
- Remoty mají ~1 kB vlastního kódu; rozpočet vstupního chunku remotu (100 kB) tím ověřený není.
- `@mish/i18n` a `@mish/auth` v prototypu nejsou; kontext ze shellu ověřuje zástupný `UiProvider`.
- Největší model má 12,9 MB, referenční model v `nfr.md` je „do 20 MB“; doba je u obou modelů
  hlavně přenos (12,9 MB při 50 Mbit/s je ~2,1 s), 20 MB model nebyl měřen.
- Backend, lint hranic a outbox nejsou součástí prototypu.
