# 0001 – Stack a architektura v1

- **Stav:** přijato; frontend změněn 27. 11., antivirus upřesněn 28. 11., frontend ověřen prototypem 28. 11.; **analytiku učení nahrazuje [0008](0008-analytika-uceni.md)** (2. 12.) (viz [Historie změn](#historie-změn))
- **Datum:** 2026-11-27
- **Issue:** #5 (validace stacku), rozhodnutí zapsané v jeho těle v sekci „Rozhodnutí“
- **Navazuje na:** epic #1, návrh služeb #2, Kafka #3, analytika #4, hosting [0002](0002-hosting.md),
  nefunkční požadavky [`nfr.md`](../nfr.md)

## Kontext

Epic #1 popisuje cílovou architekturu: shell a pět mikrofrontendů (Module Federation), šest
mikroslužeb v NestJS, Kafka se Schema Registry jako páteř událostí a ClickHouse pro analytiku učení.
Vše po epicu (#13, #16, #17, #18, README repa) s touto podobou počítalo, ačkoli #5 samo doporučovalo
jako mezicestu jednu SPA a #3 samo psalo, že Kafka je pro doménové události předimenzovaná. Validace
roadmapy to označila jako blokující nekonzistenci (F01).

Omezení, která rozhodují:

- **Jeden vývojář.** Starý systém má 249 souborů / 23 295 řádků Javy a 940 testů. Přepis je měsíce
  práce bez nových funkcí (rizika v #1).
- **Provoz bez týmu.** Cílová podoba znamená zhruba 14 nasaditelných komponent (6 služeb, shell,
  Kafka, Schema Registry, ClickHouse, Mongo, Keycloak + Postgres, nginx, clamd) plus monitoring. Každá
  z nich je něco, co musí jeden člověk umět aktualizovat, zálohovat, obnovit a ladit v noci před
  zkouškou. To přímo zhoršuje bus factor (#97).
- **Doménové hranice už existují.** Starý kód je dělený `api.contracts` → `backend.service` podle
  domén a #2 je zmapoval. Hranice proto nemusí vznikat distribucí; stačí je hlídat.
- **Nezávislé nasazování nikdo nepotřebuje.** Mikroslužby a nezávislé verze mikrofrontendů se
  vyplácejí, když více týmů vydává nezávisle nebo když se části výrazně liší zátěží. Nic z toho ve v1
  neplatí (#5, kritéria rozhodnutí).
- **Architekturu mikrofrontendů je ale levnější ověřit hned.** Rozdělit hotovou SPA na remoty později
  znamená přepsat routing, sdílení stavu a build; postavit řezy rovnou jako remoty stojí ve v1 jen
  konfiguraci buildu a disciplínu ve sdílených balíčcích, pokud se remoty nevydávají zvlášť
  (změna rozhodnutí uživatele, 27. 11. 2026).

## Rozhodnutí

Ve v1 se nasazuje **jednodušší podoba se stejnými doménovými hranicemi**: backend jako modulární
monolit, frontend už jako mikrofrontendy, ale bez nezávislých verzí. Cílová architektura z epicu
(služby, Kafka, nezávisle vydávané remoty) zůstává cílem po v1.

| Oblast | v1 | Po v1 |
|---|---|---|
| Backend | **modulární monolit v NestJS**: moduly `models`, `chapters`, `quizzes`, `assessment`, `search`, `docs`, `courses`, `operations` (společný zdroj dlouhých operací; frontu úloh dává `@mish/service-kit`) (kurzy podle [ADR 0003](0003-kurzy-a-pristup.md); názvy modulů ve [slovníku](../glossary.md#moduly-a-remoty)); každý vlastní své kolekce; hranice hlídané lintem | rozdělení na služby podle potřeby (#2) |
| Frontend | **mikrofrontendy přes Module Federation hned** (změna 27. 11. 2026): shell + jeden remote za každý řez, sdílené singletony `react`, `@mish/ui`, `@mish/3d-viewer` (Three.js), `@mish/i18n`, `@mish/auth`; **stavěné a nasazované společně** z monorepa, jedna verze | nezávislé buildy a nasazení remotů, až bude potřeba (druhý tým) |
| Události | **transactional outbox v MongoDB** + in-process konzumenti mezi moduly | Kafka + Schema Registry s analytikou (#3, #16) |
| Hledání | modul monolitu, index v Mongu | samostatná služba s #53 |
| Antivirus | **clamd přímým voláním** jako krok `VIRUS_SCAN` asynchronní operace zpracování modelu (`202` + stav operace, #117, #123); nezkontrolovaný soubor se nikde nepoužije (#86, rozhodnutí [D3](README.md#rozhodnutí-m0)) | — |
| Analytika učení | učební události se ve v1 **nesbírají** | fáze 3 (#29, #4) |
| Provoz | docker compose na jednom VM, viz [0002](0002-hosting.md) | k8s, HPA |

Nasaditelné komponenty v1 (6): **app** (NestJS), **frontend** (shell a remoty jako statické soubory
z jednoho buildu), **MongoDB**, **Keycloak + PostgreSQL**, **nginx** (TLS, gateway, servíruje
frontend), **clamd**. Mikrofrontendy počet komponent nezvyšují: remoty nejsou samostatně nasazované
služby, ale soubory jednoho vydání.

### Mikrofrontendy ve v1

- **Shell (host):** layout, navigace, routing, přihlášení (OIDC PKCE), lišta cookies, skip link (#18).
- **Remoty podle řezů:** `models`, `chapters`, `quiz-authoring`, `assessment`. Administrace se ruší
  (#28), takže Admin remote z epicu nevzniká. Dokumentace (`docs`) je pracovně součást shellu a kurzy
  (`courses`, obrazovky v1.1, #120) dostanou remote s obrazovkami — k potvrzení.
- **Sdílené singletony:** `react` (+ `react-dom`, router), `@tanstack/react-query` (jedna cache serverových dat), `@mish/ui`, `@mish/3d-viewer` a s ním
  `three`, `@mish/i18n`, `@mish/auth`. Verze určuje jeden lockfile monorepa.
- **Jedna verze:** shell a všechny remoty se staví v jedné pipeline a nasazují jako jedno vydání do
  adresáře s verzí; nginx přepne na nové vydání najednou, takže se nepotká starý shell s novým
  remotem.
- **Nástroj:** Module Federation 2 přes `@module-federation/enhanced` s Rspack (Rsbuild +
  `@module-federation/rsbuild-plugin`), ověřeno prototypem ([Výsledek prototypu](#výsledek-prototypu));
  #13 / #18 ho převezmou, pokud nenajdou důvod pro `@module-federation/vite`.

### Co znamená „hranice hlídané lintem“

Pravidla, která musí platit od prvního commitu, aby se monolit dal později rozříznout podle #2:

1. Modul importuje z jiného modulu **jen jeho veřejné API** (`index.ts` modulu, resp. balíček
   `@mish/<modul>-api`). Import do vnitřností cizího modulu shodí lint v CI. Konkrétní nástroj
   (pravidla Nx `enforce-module-boundaries`, `eslint-plugin-boundaries` nebo dependency-cruiser) určí
   #13 podle zvoleného monorepa.
2. **Každý modul vlastní své kolekce.** Do cizí kolekce se nečte ani nepíše; jména kolekcí mají prefix
   modulu. Jedna instance Monga je v pořádku (jak #2 předpokládá i pro služby).
3. **Mezi moduly se nevolá synchronně pro vedlejší efekty.** `ModelDeleted`, `ChapterDeleted`,
   `*Changed` → reindex jdou přes outbox a konzumenta, ne přímým voláním. Synchronní čtení přes veřejné
   API je dovolené tam, kde ho #2 počítá jako REST (např. snímek zadání kvízu při startu pokusu).
4. Moduly publikují přes rozhraní `DomainEventPublisher` nezávislé na brokeru (#3). Přechod na Kafku
   je výměna adaptéru, ne přepis modulů.

Totéž platí ve frontendu: remote nesahá do jiného remotu, jen do sdílených balíčků a přes URL
(a malý event bus, #5); pravidla jsou ve [vývojových zásadách](../development-guidelines.md) (MF-01 až MF-06).

## Zvažované varianty

### A. Cílová architektura hned (MF s nezávislými verzemi + 6 služeb + Kafka) — odloženo po v1

Podoba z epicu #1. Přináší nezávislé nasazování, škálování po službách, přehrávání historie událostí
a připravenost na analytiku. Z ní se do v1 bere jen rozdělení frontendu na shell a remoty, bez
nezávislých verzí.

Proč ne ve v1:

- **Režie bez užitku.** Nezávislé nasazování nemá kdo využít; jeden vývojář vydává vše najednou.
  Distribuované transakce, verzování API mezi službami, kontraktové testy, tracing přes služby,
  správa topiců a retence — to vše je práce, která nepřibližuje paritu se starým systémem.
- **Kafka nemá ve v1 co nést.** Doménových událostí jsou desítky až stovky denně (#3). Hlavní důvod
  pro Kafku je analytika učení, která se ve v1 nesbírá (F04). Odolná Kafka znamená KRaft cluster se
  třemi brokery a paměť navíc, což se na jeden VM nevejde rozumně.
- **Nezávislé verze remotů nemá kdo využít.** Verzování kontraktů mezi shellem a remoty, kompatibilita
  sdílených singletonů napříč vydáními a nasazení po částech jsou režie druhého týmu, ne jednoho
  vývojáře.
- **Riziko pro termín.** Pilot je vázaný na začátek semestru (#1, roadmapa). Každá komponenta navíc
  posouvá M1 (staging) a M4 (pilot).

### A2. Jedna React SPA s balíčky podle řezů — původní rozhodnutí, nahrazeno

Původní znění tohoto ADR (a návrh v #5 i ve validaci, sekce 5): jedna SPA, MF až s druhým týmem.
Výhody: Three.js a React se stahují jednou z principu, jednodušší build, žádné `remoteEntry` navíc
před vykreslením. Nevolí se, protože pozdější rozdělení hotové SPA na remoty je dražší než stavět
remoty od začátku, a protože cílová architektura s MF se má ověřit dřív, než na ní závisí druhý tým.
Hranice balíčků řezů, které tato varianta měla, platí dál; navíc je vynucuje i build.

### B. Dva procesy: content (modely, kapitoly, kvízy, hledání) + assessment

Navrženo ve validaci (sekce 5) jako mezikrok. Odděluje zátěžově odlišnou část (celý ročník píše kvíz
naráz) od obsahu. Ve v1 se nevolí, protože zátěž podle [`nfr.md`](../nfr.md) jeden proces unese
(ověří k6, #95) a druhý proces by přinesl síťové volání a vlastní nasazení bez prokázané potřeby. Díky
hranicím z bodu „hlídané lintem“ je to první kandidát na rozříznutí, pokud k6 ukáže opak.

### C. Zůstat u Java + Vaadin

Kritéria v #5 říkají, že přepis má smysl jen s JS/TS týmem nebo náborem, s Vaadinem jako prokázanou
překážkou, nebo s nezávislými týmy. Přepis do JS/TS je premisa epicu #1 a toto ADR ji nepřehodnocuje;
řeší, **jak** má v1 vypadat. Prototyp řezu (níže) je poslední kontrola: ukáže-li pracnost výrazně nad
odhadem, je to důvod otevřít otázku přepisu znovu v #5.

### D. RabbitMQ místo outboxu v Mongu

#3 ho zmiňuje jako dostatečný broker pro doménové události. Ve v1 je to další komponenta k provozu,
zálohování a monitoringu, kterou in-process konzumenti nepotřebují. Outbox zůstává i s brokerem
(žádný dual-write), takže se nic neztrácí, když broker přijde později rovnou jako Kafka.

### E. Antivirus přes události a broker — nezvoleno

Původní #86 počítal s kontrolou souboru po nahrání přes událost z Kafky. Bez Kafky ve v1 by to
znamenalo další komponentu a doručování přes broker jen kvůli jednomu kroku. Zvolená podoba ([D3](README.md#rozhodnutí-m0)):
nahrání vrátí `202` a operaci, úloha ve frontě zavolá clamd **přímo** jako krok `VIRUS_SCAN` a teprve
pak počítá textury; soubor, který kontrolou neprošel nebo ještě neprošel, se nikde nepoužije (F19).

### E2. clamd uvnitř HTTP požadavku nahrání — nezvoleno

Původní znění tohoto ADR („synchronní clamd v cestě nahrání“). Učitel by dostal výsledek hned, ale
požadavek se 150MB souborem by čekal na kontrolu i výpočet textur, narážel na timeouty nginx a
blokoval obsluhu ostatních požadavků. Dlouhé operace mají ve v1 jeden vzor (`202` + operace,
[vývojové zásady](../development-guidelines.md) AS-01), antivirus mezi ně patří.

## Důsledky

**Snazší**

- Šest komponent místo ~14; zálohuje se Mongo a Postgres, nic dalšího (#93). Mikrofrontendy
  počet nemění (jeden build statických souborů).
- Architektura MF (sdílené singletony, routing přes shell, hranice remotů) se ověří ve v1, takže
  pozdější nezávislé vydávání je změna pipeline, ne přepis frontendu.
- Lokální vývoj i staging jsou jeden `docker compose up`.
- Ladění je v jednom procesu a jednom logu; korelační ID (#17) se nemusí předávat přes síť.
- Konzistence mezi moduly je silnější než u služeb: outbox a data se zapisují v jedné transakci.

**Těžší nebo nové povinnosti**

- **Mongo musí běžet jako replica set** (stačí jednouzlový). Transakce přes více dokumentů, a tedy
  outbox, ani change streams na samostatné instanci nefungují. Týká se compose, záloh (#93) i testů
  (Testcontainers).
- **Hranice se mohou rozpadat potichu.** Bez lintu v CI se z modulárního monolitu stane obyčejný.
  Lint pravidla jsou proto součástí #13, ne „někdy později“.
- **Outbox a konzumenti musí být idempotentní** (deduplikace podle `eventId`, #3), i když běží
  v jednom procesu. Jinak je přechod na Kafku přepis, ne výměna adaptéru.
- **Jeden proces = jedna doména výpadku.** Pád app shodí vše kromě statického frontendu. Degradované režimy
  z #95 se ve v1 týkají hlavně Mongo, Keycloaku a clamd, ne výpadku jednotlivých služeb.
- **clamd v operaci zpracování modelu.** Limit souboru je dnes 150 MB (`application.properties`
  starého systému), výchozí `StreamMaxLength` v clamd je nižší a musí se zvednout. O kontrolu se
  prodlouží operace, ne HTTP požadavek; UI ukazuje krok `VIRUS_SCAN` a do konce kontroly s modelem
  nepracuje. Nedostupný clamd = operace selže nebo čeká na opakování (AS-07), soubor se nepoužije.
  clamd drží signatury v paměti, s tím počítá kapacita v [0002](0002-hosting.md).
- **Sdílené singletony musí sedět.** Remote, který si přibalí vlastní `react`, `three` nebo
  `@mish/ui`, rozbije stav (dva Reacty, dva kontexty i18n/auth) nebo stáhne Three.js dvakrát. Hlídá
  to kontrola v CI (#13): seznam a verze singletonů v manifestu buildu a velikost každého remotu.
- **Velikost a načítání.** Každý remote přidává `remoteEntry` a chunky; první zobrazení stránky čeká
  na shell → `remoteEntry` → chunk remotu. Rozpočty LCP, INP, CLS a velikosti po routách a remotech
  jsou v [`nfr.md`](../nfr.md) a hlídá je CI (#13); `remoteEntry` aktivní routy se přednačítá.
- **Jedna pipeline.** Build shellu a všech remotů běží spolu a vydání je atomické (adresář s verzí);
  remoty nejdou vydat zvlášť ani vrátit zvlášť (#101).
- **Kontrakt remotu** (co remote vystavuje shellu: routy, komponenta stránky, potřebné singletony) je
  typovaný a v monorepu se kontroluje překladem; při nezávislých verzích po v1 se z něj stane
  verzovaný kontrakt.
- **Issues psané pro služby a Kafku** (#2, #3, #4, #16, části #17, #95, #96) je potřeba číst ve
  smyslu v1 nebo přepsat (F21). #2 a #3 už mají komentář, že je nahrazuje toto rozhodnutí.

**Přijatá rizika**

- Kdyby po v1 přišel druhý tým dřív, než se monolit rozřízne, bude krátce pracovat v jednom
  nasazení. Hranice z lintu to zmírňují.
- Analytika učení začne až po v1; data z pilotu a prvního semestru se pro ni nezachytí (F04, #29).

## Výsledek prototypu

Prototyp shellu + remotů `models` a `chapters` se sdíleným `@mish/3d-viewer` (28. 11. 2026, #5):
[`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf) (z repozitáře odstraněn v #498; odkaz vede na stav v commitu 46b7b01, který ho ještě obsahuje). Je jednorázový (monorepo řeší #13) a **bez
backendu**: data jsou statické JSON, modely jsou testovací soubory starého systému (GLB 3,9 MB;
OBJ + JPG 12,9 MB). Čísla jsou z jednoho běhu `pnpm build && npx playwright test` v
`prototypes/mf` (Chromium 1208, Apple Silicon Mac, server na localhostu, síť emulovaná přes CDP,
bez škrcení CPU, 5 běhů se studenou cache, p75); surová data v [`prototypes/mf/results/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf/results).

**Nástroj:** Rsbuild 2.3 (Rspack) + `@module-federation/rsbuild-plugin` 2.9.4
(`@module-federation/enhanced`). Referenční implementace MF 2 s manifestem, `shareStrategy` a externím
runtime; `@module-federation/vite` emuluje sdílení nad Rollupem a nebyl zkoušen.

| Co | Naměřeno | Cíl ([`nfr.md`](../nfr.md)) | |
|---|---|---|---|
| `three` při průchodu shell → models → chapters → models | kód jádra `three` stažen v **1** souboru (179,4 kB gzip, sdílený chunk); podle mapy modulů z Rspack stats je v buildu jen ve sdílených chuncích | jednou | ✅ |
| React, ReactDOM, router, `@mish/ui`, `QueryClient`, kontext ze shellu | jedna instance ve všech aplikacích; každý singleton z jednoho poskytovatele a v jedné verzi ve všech manifestech; data modelů stažena 1× pro oba remoty | jedna | ✅ |
| Shell bez singletonů (gzip) | 34,1 kB | ≤ 80 kB | ✅ |
| Singletony bez Three.js | 132,8 kB (bez `@mish/i18n` a `@mish/auth`) | ≤ 150 kB | ✅, rezerva 17 kB |
| `@mish/3d-viewer` + `three` | 199,9 kB | ≤ 250 kB | ✅ |
| `remoteEntry` jednoho remotu | **14,2 kB** | ≤ 10 kB | ❌ |
| Vstupní chunk remotu | 1,0 kB (remoty prototypu jsou malé) | ≤ 100 kB | neověřeno |
| První načtení routy bez scény / se scénou | 182,1 kB / 382,0 kB | ≤ 350 / ≤ 600 kB | ✅ |
| LCP (10 Mbit/s, 40 ms) | 680–688 ms na výpisu a detailech s remotem, 332 ms na úvodu | < 2,5 s | ✅ |
| CLS | ≤ 0,0021 | ≤ 0,1 | ✅ |
| První zobrazení modelu (50 Mbit/s, 20 ms), přímé otevření URL | 1 607 ms (GLB 3,9 MB), 3 196 ms (OBJ + JPG 12,9 MB) | < 5 s | ✅ |
| Klik ve výpisu → první snímek modelu | 1 164 ms / 2 730 ms | < 5 s | ✅ |
| INP orientačně (kliky, které načtou remote) | 32 ms | ≤ 200 ms | ✅ |
| axe `serious`/`critical` (5 stránek vč. obou scén) | 0 (žádné porušení) | 0 | ✅ |
| Nedostupný `remoteEntry` | hláška ve shellu, druhý remote funguje (MF-06) | — | ✅ |

**Na co se narazilo** (vyřešeno v konfiguraci prototypu, převzít do #13 / #18):

- Každý `remoteEntry.js` si přibalí runtime MF (~34 kB gzip). Shell ho poskytuje
  (`experiments.provideExternalRuntime`), remoty ho nepřibalují (`experiments.externalRuntime`) a
  `optimization: { disableSnapshot, target: 'web' }` → 14,2 kB. Zbytek je bundler runtime a metadata
  sdílení; 10 kB se tím nedosáhne.
- Výchozí `shareStrategy: 'version-first'` stahuje při startu `remoteEntry` **všech** remotů; s jednou
  verzí z lockfile je správně `'loaded-first'`.
- Výchozí dělení chunků dá `three/examples` (loadery, `OrbitControls`) mimo sdílený chunk prohlížeče
  a manifest je přiřadí remotu; `chunkSplit: 'all-in-one'` drží sdílené moduly a `expose` ucelené,
  takže kontrola rozpočtu nad manifestem počítá správně.
- Sdílené moduly se netreeshakují: `three` jde celé (179,4 kB). Do rozpočtu se vejde, ale rezerva
  250 kB je hlavně na kód prohlížeče.
- Error boundary kolem remotu potřebuje `key` podle remotu, jinak chyba jednoho remotu „ulpí“ i na
  dalším (chytil test MF-06).
- Kontrola „jeden React“ musí porovnávat funkce, ne jmenný prostor `import * as React` (ten je
  v každém buildu jiný objekt).
- Kontrola jen nad soubory, které manifest MF označí jako sdílené, kopii `three` mimo ně nevidí.
  Review (DEVCR) to ukázalo dvěma mutanty: remote bez sdílení `three` (vlastní kopie 154,9 kB) a
  hluboký import `three/src/math/*` do kódu remotu (7,7 kB) prošly. Proto plugin
  [`prototypes/mf/scripts/module-map.mjs`](https://github.com/zlesak/mish/blob/46b7b01/prototypes/mf/scripts/module-map.mjs) (dnes `tools/mf-config/src/package-of.ts`) zapisuje ze stats buildu, kód kterých balíčků každý soubor
  obsahuje (včetně modulů spojených scope hoistingem), a test kontroluje každý stažený soubor. Oba
  mutanty teď test shodí („kód jádra `three` ve 2 souborech“); z toho má vzniknout kontrola MF-01 v CI (#13).

**Platí rozhodnutí?** Ano. Spouštěč „zpět k jedné SPA“ (MF nedrží rozpočty LCP nebo velikosti, nebo
singletony nejdou spolehlivě udržet) **nenastal**: LCP má rezervu přes 1,8 s, celkové velikosti rout
jsou na 52 % a 64 % rozpočtu, Three.js i React se stáhnou jednou a kontrola nad síťovým logem a
mapou modulů ze stats buildu to umí hlídat automaticky (ověřeno dvěma mutanty, viz výše). Jediné překročení je `remoteEntry` (14,2 proti 10 kB), tj. ~4 kB
navíc na remote, které se do rozpočtu routy vejdou; rozpočet v `nfr.md` je „k potvrzení“ a
prototyp ho měl zkalibrovat, návrh je **15 kB** (rozhodne uživatel v #112). Cena MF proti jedné SPA
je vidět v LCP: přechod na routu remotu přidá na referenční síti ~350 ms (řetězec `remoteEntry` →
`expose` → data), v absolutních číslech daleko od cíle.

Srovnání se starým systémem nebylo možné: `e2e/model-load.perf.spec.ts` a
`e2e/threejs-canvas-perf.spec.ts` mají jen prahy (např. 10 s „open-to-canvas“), uložená naměřená čísla
v repu nejsou.

Výhrady: laboratorní běh na localhostu a rychlém CPU (staging #15 a RUM #96 to musí potvrdit); síť
je emulace CDP, tj. zpoždění přidané ke každému požadavku přes HTTP/1.1 na localhostu bez TLS a bez
skutečných handshaků a RTT, takže LCP na stagingu bude vyšší než naměřených ~0,7 s (rezerva do 2,5 s
to unese);
remoty mají ~1 kB vlastního kódu, `@mish/i18n` a `@mish/auth` chybí (rezerva singletonů 17 kB),
největší model 12,9 MB místo referenčních „do 20 MB“ a backend, lint hranic ani outbox prototyp
nepokrývá.

## Kdy rozhodnutí otevřít znovu

- **Kafka (#16):** spouštěče teď určuje [ADR 0008 R82](0008-analytika-uceni.md#r82--kdy-kafka-a-clickhouse);
  sběr analytiky učení už spouštěčem není (fáze 3 běží v Mongu). Původní znění: začne se sbírat analytika
  učení, přibude další fakulta nebo škola, nebo je potřeba napojit LMS / datový sklad nebo přepočítávat historii.
- **Služby (#2):** k6 (#95) ukáže, že assessment při plném ročníku zpomaluje obsah, nebo vznikne druhý
  tým s vlastní doménou. První kandidát je Model Service (#2), případně assessment (varianta B).
- **Nezávislé vydávání remotů:** druhý tým, který potřebuje vydávat svůj řez nezávisle.
- **Zpět k jedné SPA:** prototyp nebo měření ukáže, že MF nedrží rozpočty z [`nfr.md`](../nfr.md)
  (LCP, velikost) ani po přednačítání, nebo že sdílené singletony nejdou spolehlivě udržet.
- **Search jako služba:** hledání napříč obsahem a pořadí (#53).

## Zbývá

- [x] **Frontendová část prototypu MF** (shell + `models` + `chapters`, sdílený `@mish/3d-viewer`) —
  hotovo bez backendu, měření v [Výsledku prototypu](#výsledek-prototypu). Zbývá z bodu níže: řez nad
  NestJS modulem `models`, výběr oblastí ve scéně, lint hranic a outbox (`ModelDeleted`), pracnost proti
  odhadu, **jeden kontext `@mish/i18n` / `@mish/auth` napříč remoty** (ověřen jen zástupný
  `UiProvider` z `@mish/ui`) a **srovnání se starým systémem** (jeho perf testy nemají uložená čísla;
  změřit je, nebo srovnání vypustit).
- [ ] **Prototyp vertikálního řezu jako MF:** shell + **dva remoty** (`models`: výpis a detail se
  scénou Three.js a výběrem oblastí; druhý remote se scénou, např. `chapters`) sdílející
  `@mish/3d-viewer`, nad NestJS modulem `models`. Ověřit a zapsat do #5:
  - **Three.js se stáhne jen jednou** (síťový log v Playwright při přechodu mezi remoty; v manifestu
    buildu je `three` jen ve sdíleném chunku),
  - jeden React a jeden kontext `@mish/i18n` / `@mish/auth` napříč remoty,
  - pracnost proti odhadu, velikost shellu, každého remotu a sdílených chunků,
  - LCP a dobu do prvního zobrazení modelu (porovnat s `e2e/threejs-canvas-perf.spec.ts` a
    `e2e/model-load.perf.spec.ts` starého systému a s cíli v [`nfr.md`](../nfr.md)),
  - axe bez `serious`/`critical`.
  V prototypu už platí lint hranic a outbox (aspoň `ModelDeleted`).
- [ ] Odhad pracnosti celého přepisu (obrazovky, formuláře, WCAG 2.2 AA, migrace testů) podle
  prototypu.
- [ ] Lint pravidla hranic modulů, balíčků a remotů v CI (#13).
- [ ] CI pro MF (#13): build shellu a remotů v jedné pipeline, kontrola sdílených singletonů a
  velikosti remotů, rozpočty LCP / INP / CLS a velikosti po routách.
- [ ] Outbox, relay a idempotentní konzument v `@mish/service-kit` (#17) s testem idempotence.
- [ ] Přepsat nebo zavřít #2, #3, #4 podle tohoto ADR (F21), upravit #16 a #18 (F01); #18 je
  shell (host) MF, řezy #23 a další jsou remoty (komentář v #23).

## Odkazy

- Issues: #1 (epic), #2 (služby), #3 (Kafka), #4 a #29 (analytika), #5 (toto rozhodnutí), #13
  (monorepo a CI), #16 (Kafka po v1), #17 (service-kit), #18 (shell), #53 (hledání napříč), #86
  (antivirus), #93 (zálohy), #95 (odolnost), #97 (rizika, bus factor), #99 (hosting), #112 (čísla);
  zlesak/mishappfrontend#66 (design review hranic), zlesak/mishappfrontend#67 (služby obecně).
- Komentáře k MF: #5 (změna rozhodnutí), #13 (CI pro MF a rozpočty), #23 (řez jako remote), #96 (RUM).
- Validace roadmapy (27. 11. 2026): F01 (ADR nerozhodnuté, vše předpokládá MF + služby + Kafku),
  F04 (analytika ve v1), F19 (clamd bez Kafky), F21 (Hotovo #2, #3, #4 psané pro Vaadin/Kafku),
  F22 (rozsah v1), sekce 5 „Riziko a zjednodušení“.
- [0002 – Hosting](0002-hosting.md), [nefunkční požadavky](../nfr.md),
  [katalog doménových pravidel](../domain-rules.md), [OpenAPI kontrakty](../api/README.md).

## Historie změn

| Datum | Změna | Proč |
|---|---|---|
| 2026-11-27 | Přijato: modulární monolit, **jedna React SPA**, outbox bez Kafky, synchronní clamd, bez analytiky, compose na jednom VM. | validace roadmapy F01, F19, F22, sekce 5 |
| 2026-11-27 | **Frontend změněn** (rozhodnutí uživatele v #5): místo jedné SPA **Module Federation hned** — shell + remote za řez, sdílené singletony, stavěné a nasazované společně, jedna verze. Původní varianta je teď A2. Backend beze změny. | ověřit architekturu MF už ve v1 bez režie nezávislých verzí |
| 2026-11-28 | **Antivirus upřesněn** (rozhodnutí uživatele [D3](README.md#rozhodnutí-m0)): clamd přímým voláním jako krok `VIRUS_SCAN` asynchronní operace zpracování modelu, ne uvnitř HTTP požadavku nahrání. Původní znění je varianta E2. | jeden vzor pro dlouhé operace (#123, #117); 150MB soubor nesmí držet HTTP požadavek |
| 2026-11-28 | **Výsledek prototypu MF** doplněn: nástroj Rsbuild + `@module-federation/enhanced`, Three.js a React se stahují jednou, rozpočty LCP, CLS a velikostí rout drženy, `remoteEntry` 14,2 kB nad rozpočtem 10 kB (návrh 15 kB); rozhodnutí platí. | prototyp v [`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf) (#5) |
| 2026-12-02 | **Analytiku učení nahrazuje [ADR 0008](0008-analytika-uceni.md)** (rozhodnutí uživatele R69, fáze 3): řádek „Analytika učení: učební události se ve v1 nesbírají“ (F04), přijaté riziko „data z pilotu a prvního semestru se nezachytí“ a spouštěč Kafky „začne se sbírat analytika učení“ už neplatí; analytika je modul v monolitu nad stávajícím outboxem (R70), spouštěče Kafky a ClickHouse jsou v ADR 0008 R82. Text výše se nepřepisuje. | aplikace nemá data (D8), analytika má sbírat od prvního dne pilotu |
