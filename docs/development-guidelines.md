# Vývojové zásady

> **Stav: schváleno** uživatelem 28. 11. 2026 (#123). Platí od prvního řádku kódu
> fáze 1. Odchylka od pravidla jen s ADR (`docs/adr/`).

Zásady existují proto, že systém píše a provozuje jeden člověk a po v1 ho má umět převzít někdo
další (bus factor, #97). Každé pravidlo proto říká, **proč** platí, a kde to jde, **čím se hlídá
automaticky**. Pravidlo, které hlídá jen review, se časem ztratí.

Pravidla navazují na [ADR 0001](adr/0001-stack-v1.md) (modulární monolit, mikrofrontendy
nasazované společně, outbox bez Kafky) a používají pojmy ze [slovníku](glossary.md).

## Jak číst

Každé pravidlo má identifikátor (`AR-01`), na který jde odkázat v review. Sloupec **Hlídá**:

- **CI (#13)** – automatická kontrola, PR bez ní nejde sloučit. V CI (`.github/workflows/ci.yml`) běží lint
  (hranice modulů a remotů, texty natvrdo, KD-01, VO-04, DS-01, stylelint), Prettier, typecheck, testy, build,
  commitlint, gitleaks a kontrola závislostí; Spectral nad `docs/api` zvlášť (`.github/workflows/api-lint.yml`).
  Kontrola závislostí (`pnpm audit`, high a critical) blokuje jen PR, který mění závislosti (`pnpm-lock.yaml`,
  `pnpm-workspace.yaml` nebo některý `package.json`); nové advisory u závislostí, které už jsou na `main`, hlásí
  noční běh (`.github/workflows/audit-nightly.yml`) do jednoho otevřeného issue se štítkem `security`.
  Kontroly, které vyžadují pozdější balíčky (Storybook, rozpočty, e2e, mutační testy), zapínají jejich úkoly.
- **review** – kontrola v nezávislém review podle šablony PR (`.github/pull_request_template.md`).
- Číslo issue – kde vzniká nástroj nebo knihovna, která pravidlo umožní.

Kde je uvedeno víc nástrojů („A nebo B“), rozhoduje [ADR 0004](adr/0004-nastroje-platformy-v1.md) (R1–R24); co zůstává
otevřené, je v [Otevřených bodech](#otevřené-body).

## Architektura

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| AR-01 | **Jeden slovník pojmů** ([`glossary.md`](glossary.md), cs ↔ en) stejně v kódu, kontraktech, testech i UI. Nový pojem se nejdřív zapíše do slovníku. | Dnes se tentýž pojem jmenuje jinak v UI, katalogu a kódu (např. „odpověď“ pro tři různé věci); každý překlad mezi nimi je místo pro chybu. | — | review |
| AR-02 | **Moduly monolitu jsou ohraničené kontexty** (DDD): `models`, `chapters`, `quizzes`, `assessment`, `search`, `docs`, `courses` ([ADR 0003](adr/0003-kurzy-a-pristup.md)), `operations`; názvy podle [slovníku](glossary.md#moduly-a-remoty). Každý vlastní své kolekce s prefixem modulu, do cizí nesahá. | Jen tak jde modul později vyčlenit do služby (#2) bez přepisu dat. | — | review; kolekce v integračních testech |
| AR-03 | **Import jen přes veřejné API modulu** (`index.ts` modulu); ve frontendu viz MF-02. | Hranice, které nikdo nehlídá, se do roka rozpadnou (ADR 0001). | `eslint-plugin-boundaries` (ADR 0004 R3) | **CI (#13)** |
| AR-04 | **Agregáty drží invarianty v doméně**: model, kapitola, kvíz, pokus, výsledek, kurz, skupina. Změna jde přes metodu / funkci agregátu, ne přes přímý zápis pole z controlleru. | Pravidla z katalogu (`docs/domain-rules.md`) pak mají jedno místo a jeden test. | — | review |
| AR-05 | **Funkční jádro, imperativní obal:** doménová logika (hodnocení, validace kvízu, výpočet přístupu ke kapitole) jsou čisté funkce bez I/O. Mongo, HTTP, fronta a hodiny jsou na okrajích (porty a adaptéry); čas se předává jako parametr. | Čisté funkce jdou testovat bez Monga a s generovanými vstupy (TS-03) a pravidlo z katalogu se dá ověřit jedním `it()`. | — | review; mutační testy (TS-04) ukážou logiku, která se testem nedá zasáhnout |
| AR-06 | **SOLID pragmaticky:** malé jednoúčelové třídy, závislosti přes rozhraní a DI NestJS. Ve frontendu jen kde pomáhá; vzor Model-View-Presenter se nezavádí. Funkce v `src/` má nejvýš 100 řádků (bez prázdných a komentářů), React komponenta a hook 150, složitost vždy nejvýš 20; delší z doby zavedení pravidla jsou v `function-limits.txt` svého balíčku a smějí jen ubývat (`pnpm lint:limits`). | Výměna adaptéru (Mongo outbox → Kafka, #16) má být změna jednoho providera. MVP ve Reactu přidává vrstvu bez užitku. | NestJS DI; ESLint `mish/function-limits` | **CI** (velikost funkcí), review |
| AR-07 | **KISS, YAGNI:** ve v1 žádný event sourcing, ságy, plná Clean Architecture, mikroslužby ani nezávisle vydávané remoty (MF ano, ale jedna verze, ADR 0001). Složitější vzor jen s ADR. | Každá vrstva navíc je práce jednoho vývojáře, která nepřibližuje paritu se starým systémem (ADR 0001). | — | review; ADR |

## Frontend a CSS

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| FE-01 | **Vrstvy:** tokeny → primitiva → vzory (`@mish/ui`) → doménové komponenty v remotech řezů → stránky. Vrstva smí používat jen nižší vrstvy. Podrobně v #19. | Vzhled a přístupnost se opraví jednou ve vzoru, ne v každé stránce. | `eslint-plugin-boundaries` (stejná pravidla jako AR-03) | **CI (#13)**, #19 |
| FE-02 | **CSS Modules + CSS proměnné z tokenů.** Žádné natvrdo zapsané barvy a pixely; globální CSS jen reset a tokeny. | Kontrasty (WCAG 2.2 AA) a tmavý režim se pak hlídají na jednom místě, v tokenech. | stylelint (`stylelint-declaration-strict-value` nebo vlastní pravidlo pro barvy a `px`) | **CI (#13)**, tokeny v #19 |
| FE-03 | **Komponenta = vzhled a interakce.** Data, volání API a logika jsou v hoocích a čistých funkcích. | Logika v hoocích jde testovat ve Vitestu bez vykreslení; komponenta jde ukázat ve Storybooku bez backendu. | — | review |
| FE-04 | **Každá komponenta má story se všemi stavy** (výchozí, načítání, prázdno, chyba, zakázáno, …) a story projde **axe**. | Stav, který nikdo neviděl, je stav, který nikdo netestoval; přístupnost se kontroluje u zdroje, ne až v e2e. | Storybook + `@storybook/addon-a11y` / test-runner s axe | **CI (#13)**, #19 |
| FE-05 | **Container queries** pro rozvržení komponent, **`prefers-reduced-motion`** u každé animace (včetně scény 3D, kde to jde), **viditelný focus**, **jednotná šířka obsahu** (token). | Komponenta se použije v různě širokých místech; WCAG 2.2 AA (#39) vyžaduje viditelný focus a obsah na šířce 320 CSS px (viz [`nfr.md`](nfr.md)). | stylelint (zakázané `outline: none` bez náhrady), axe, vizuální regrese (TS-07) | **CI (#13)**, review |
| FE-06 | **Žádné texty natvrdo** v komponentách; texty z katalogu (`@mish/i18n`) podle klíče, chyby podle `code` + `params` (KD-02). | Jednotné texty a překlady (#109); UI skládá hlášku, server jen kód. | ESLint pravidlo proti literálům v JSX (např. `i18next/no-literal-string` nebo vlastní), pseudo-locale v e2e (#109) | **CI (#13)** |
| FE-07 | **RUM:** frontend posílá web-vitals (LCP, INP, CLS po routě a remotu) a chyby z prohlížeče do monitoringu, **bez osobních údajů a bez cookies** (žádné `sub`, jméno, obsah formulářů ani plné URL s ID; jen šablona routy, verze vydání, prohlížeč). | Laboratorní měření v CI neukáže pomalé zařízení studenta ani chybu, která nastane jen v Safari; bez osobních údajů a cookies nevzniká potřeba souhlasu (#68, #110). Nejde o analytiku učení (ta se ve v1 nesbírá). | `web-vitals`, `window.onerror` / `unhandledrejection`, odesílání přes `navigator.sendBeacon` na vlastní endpoint | #96; review (kontrola obsahu událostí) |
| FE-08 | **Kompozice místo konfigurace:** složené komponenty (`<FilterBar><FilterBar.Search/>…</FilterBar>`) místo komponenty s desítkami parametrů. | Komponenta s mnoha přepínači roste s každou obrazovkou a nedá se otestovat ve všech kombinacích; složené části se testují a ukazují ve Storybooku samostatně. | React (kontext složené komponenty) | review; story (FE-04) |
| FE-09 | **Tokeny z jednoho zdroje:** barvy, typografie, mezery a šířky definované jednou; CSS proměnné, TS typy a dokumentace tokenů se z té definice generují. | Ruční kopie tokenů v CSS a TS se rozejdou; kontrasty (WCAG) a tmavý režim se ověřují nad jednou definicí. | Style Dictionary (ADR 0004 R14), #19 | **CI (#13)**: vygenerované soubory odpovídají definici |

## Data a stav (frontend)

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| DS-01 | **Serverová data přes TanStack Query:** cache, invalidace, opakování, optimistické úpravy (odpověď v kvízu) a jednotné stavy načítání a chyby. Globální stav jen přihlášený uživatel a nastavení; Redux ani jiný velký store ne. | Většina „stavu“ v této aplikaci jsou data ze serveru; vlastní cache v každém remotu by se rozcházela a každá obrazovka by znovu řešila načítání a chyby. | TanStack Query (sdílený singleton jako `react`, MF-01) nad `@mish/api-client` | review; ESLint zákaz importu Redux / jiných store knihoven (#13) |
| DS-02 | **Stav v URL:** filtry, stránka výpisu, podkapitola, otázka kvízu, záložky. | Odkaz jde sdílet a uložit, tlačítko Zpět funguje (starý systém to neuměl, `user-testing-findings.md`); remoty spolu mluví přes URL (MF-02). | router shellu, typované parametry rout | review; e2e „Zpět“ a sdílený odkaz (#15) |
| DS-03 | **Formuláře: React Hook Form + zod schéma sdílené s backendem** (generované z OpenAPI v `docs/api`), hlášky z katalogu podle `code` (#109). | Pravidla tvaru platí stejně v prohlížeči i na serveru; změna kontraktu se projeví v obou bez ručního přepisu. | React Hook Form, zod, orval z OpenAPI (ADR 0004 R18) | **CI (#13)**: vygenerovaná schémata odpovídají `docs/api` |
| DS-04 | **URL anglicky, texty česky** (URL paths and query keys are English; UI text is Czech): segmenty cest, klíče query, jejich hodnoty i kotvy jsou anglická slova malými písmeny se spojovníkem (`/courses/new`, `/sign-in?return=…`, `/chapters?scope=mine-drafts&state=published&author=…&from=…&to=…`, `/info#contact`); co vidí uživatel, je česky (FE-06). Cesty remotu jsou v jeho `routes.ts`, shellu v `apps/shell/src/paths.ts`, klíče filtrů výpisů ve `filters.ts` (`filterSchema`). Klíče čtečky kapitol jsou konstanty `*_PARAM` v `apps/chapters/src/routes.ts` (`COURSE_PARAM` spolu s odkazy mezi čtečkou a stránkami kurzů v `@mish/course-context`, #381), návrat po přihlášení `RETURN_PARAM` v `apps/shell/src/auth/config.ts`; několik klíčů je jen místních u stránky, která je čte (`SCOPE_PARAM` výpisu kurzů v `CourseList.tsx`, `group` a `course` přehledu kvízu v `QuizOverviewPage.tsx` a `OverviewScope.tsx`). | Jeden jazyk v adrese (dřív anglické kořeny modulů, české podcesty a klíče, anglické hodnoty, #380); klíče filtrů jsou zároveň názvy vlastností v kódu. | `routes.ts`, `paths.ts`, `filters.ts` | review; testy rout a filtrů |

## Výkon a odolnost (frontend)

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| VO-01 | **Výkonnostní rozpočty v CI:** LCP, INP, CLS a velikost bundlu po routách s prahy z [`nfr.md`](nfr.md) (#112). | Výkon se zhoršuje po malých krocích, které v review nikdo nevidí. | viz TS-06 a MF-05 | **CI (#13)** |
| VO-02 | **Rozdělení kódu po routách:** Three.js a editor kapitol (Tiptap) se načtou jen na routách, které je potřebují (dynamický import). | Výpis kapitol nebo výsledků nesmí čekat na stovky kB knihovny scény nebo editoru (rozpočty v `nfr.md`). | dynamický `import()`, `React.lazy`; kontrola manifestu | **CI (#13)**: rozpočet routy bez scény |
| VO-03 | **Error boundaries po sekcích stránky,** ne jen kolem remotu (MF-06): pád prohlížeče modelu nezastaví text kapitoly ani kvíz. Chyba jde do RUM (FE-07). | WebGL na slabém zařízení nebo poškozený model jsou nejčastější chyby; student má dál číst a odpovídat. | React error boundary kolem scény, editoru a jiných samostatných sekcí | review; e2e s vynuceným pádem scény (#15) |
| VO-04 | **Bezpečné vykreslování:** obsah kapitoly (bloky ve tvaru Editor.js, `packages/content/src/types.ts`; editor je Tiptap) se vykresluje jako komponenty z bloků, **nikdy `dangerouslySetInnerHTML`**; přísné CSP bez `unsafe-inline` (#94, #115). | Obsah kapitol píší uživatelé a přichází i z importu z Moodlu; HTML vložené do stránky je cesta pro XSS. | ESLint `@eslint-react/dom-no-dangerously-set-innerhtml`; hlavička CSP z nginx, test hlaviček | **CI (#13)**; test CSP (#94) |
| VO-05 | **RUM** podle FE-07: web-vitals a chyby z prohlížeče do monitoringu (#96), bez osobních údajů a cookies. | viz FE-07 | viz FE-07 | #96 |
| VO-06 | **Bez SSR / Next.js.** Aplikace je za přihlášením; veřejnou úvodní stránku (#116) stačí předgenerovat. | SSR by přidal serverový běh frontendu (další komponenta, ADR 0001) bez užitku pro obsah za přihlášením. | předgenerování úvodní stránky při buildu | review; ADR při odchylce |

## Mikrofrontendy (Module Federation)

Ve v1 shell + jeden remote za řez, **stavěné a nasazované společně, jedna verze** ([ADR 0001](adr/0001-stack-v1.md)).

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| MF-01 | **Sdílené singletony:** `react` (+ `react-dom`, router), `@tanstack/react-query` (jeden `QueryClient`, DS-01), `@mish/ui`, `@mish/3d-viewer` a `three`, `@mish/i18n`, `@mish/auth`; `singleton: true` a verze z jednoho lockfile. Remote si je nesmí přibalit. | Dva Reacty rozbijí hooky a kontexty (i18n, přihlášení), dva `QueryClient`y znamenají dvě cache stejných dat; dvojí Three.js je megabajty navíc a dvě scény bez sdílené cache. | konfigurace Module Federation; manifest buildu (`mf-manifest.json`) | **CI (#13)**: kontrola, že každý singleton je v manifestu jen ve sdíleném chunku a ve stejné verzi |
| MF-02 | **Žádné importy mezi remoty.** Remote smí importovat jen sdílené balíčky (`packages/`); s jiným remotem mluví jen přes URL (routu) a malý typovaný event bus ze shellu, žádný sdílený globální store. | Remoty se po v1 budou vydávat nezávisle (druhý tým); skrytá závislost mezi nimi to znemožní. | `eslint-plugin-boundaries` / dependency-cruiser (jako AR-03) | **CI (#13)** |
| MF-03 | **Kontrakt remotu:** remote vystavuje shellu jen typované rozhraní (routy, komponenta stránky, metadata pro navigaci) z jednoho souboru `expose`. Shell nesahá do vnitřku remotu. | Při jedné verzi kontrakt hlídá překladač; po v1 se z něj stane verzovaný kontrakt bez přepisu. | TypeScript nad monorepem | **CI (#13)** (typecheck) |
| MF-04 | **Jedna pipeline, jedno vydání:** shell a všechny remoty se staví spolu a nasazují do adresáře s verzí; nginx přepne vydání atomicky. Remote se nevydává ani nevrací zvlášť. | Starý shell s novým remotem (nebo naopak) je kombinace, kterou nikdo netestoval. | CI pipeline (#13), vydávání (#101) | **CI (#13)**, #101 |
| MF-05 | **Rozpočet velikosti** pro shell, každý remote a sdílené chunky; `remoteEntry` aktivní routy se přednačítá. Lazy loading po routách. | Každý remote přidává požadavky před prvním vykreslením; bez rozpočtu LCP potichu roste. | `size-limit` nebo kontrola nad manifestem; rozpočty v [`nfr.md`](nfr.md) | **CI (#13)** |
| MF-06 | **Chyba remotu neshodí shell:** načtení remotu má error boundary a srozumitelnou hlášku (text z katalogu), chyba jde do RUM (FE-07). | Výpadek jednoho řezu nesmí zablokovat navigaci a ostatní řezy. | React error boundary ve shellu | review; e2e s nedostupným `remoteEntry` (#15) |

## Kód

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| KD-01 | **TypeScript `strict`**, ESLint + Prettier, **žádné `any`**, **žádné tiché `catch`** (prázdné nebo jen spolknutá chyba bez logu a bez převodu na `Result`). | Typy jsou jediná dokumentace, která nezastará; spolknutá chyba se v provozu hledá nejdéle. | `tsconfig` `strict: true`; `@typescript-eslint/no-explicit-any`, `no-empty`, `no-floating-promises`, `no-misused-promises`, `mish/no-dropped-rejection`; Prettier `--check` | **CI (#13)**; spolknutí s logem hlídá review |
| KD-02 | **Očekávané chyby jako hodnota** (`Result`) s `code` + `params` (kódy v `docs/api/common.yaml`, `ProblemCode`; #109, #117). Výjimky jen pro neočekávané stavy; na hranici HTTP se `Result` převede na `Problem`. Objekt, který uživatel nesmí vidět (koncept, kapitola nebo kurz bez platného zpřístupnění), vrací `404 NOT_FOUND`, ne `403` (rozhodnutí [D7](adr/README.md#rozhodnutí-m0)). | Volající musí očekávanou chybu ošetřit (typ ho donutí); UI podle kódu vybere text. | malý vlastní typ `Result` v `@mish/service-kit` nebo knihovna (např. neverthrow) — rozhodne #17 | review; Spectral hlídá, že kódy v kontraktu existují |
| KD-03 | **Validace na hranicích schématem:** HTTP požadavky, Moodle LTI, nahrané soubory (typ, velikost, struktura), konfigurace. Uvnitř domény se už nevaliduje tvar, jen doménová pravidla. | Doména pak pracuje s ověřenými typy; jedno místo pro chybové hlášky polí (`ProblemFieldError`). | zod; typy z OpenAPI (`openapi-typescript`) | review; kontraktové testy proti `docs/api` |
| KD-04 | **Neměnná data v doméně** (`readonly`, `Readonly<>`, nové hodnoty místo úprav). | Čisté funkce (AR-05) bez skrytých vedlejších efektů. | `readonly` typy; volitelně ESLint pravidlo pro doménové složky | review |
| KD-05 | **Konfigurace podle 12-factor:** z proměnných prostředí, ověřená schématem při startu (chybná konfigurace = aplikace nenaběhne), žádná tajemství v repu. | Staging a produkce se liší jen prostředím (ADR 0002); chyba konfigurace se ukáže při nasazení, ne v noci. | zod nad `process.env` | review; skener tajemství v CI (#13) |

## Testy

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| TS-01 | **TDD povinně** pro doménová pravidla z katalogu (jedno pravidlo = jeden `it()`, název začíná ID pravidla) a pro **opravy chyb** (nejdřív test, který chybu ukáže). | Katalog je specifikace přenosu (epic #1); test před kódem dokazuje, že test chybu opravdu chytá. | Vitest | review (test v commitu před opravou); pokrytí katalogu skriptem nad názvy testů (#13) |
| TS-02 | **BDD:** akceptační scénáře z katalogu v Gherkinu česky (`# language: cs`), spouštěné přes Playwright jako e2e sada řezu. Každá nová funkce má aspoň jeden scénář. Klíčová slova dialektu `cs` (`gherkin-languages.json` z cucumber/gherkin): `Požadavek`, `Scénář`, **`Za předpokladu` / `Když` / `Pak`**, `A`. #123 píše „Dané“, které dialekt nezná; pro Given se používá `Za předpokladu` (`Pokud` zní jako podmínka). | Scénář je čitelný pro učitele v pilotu i pro vývojáře; e2e řezu je podmínka hotovosti (#22). | `playwright-bdd` | **CI (#13)**, #15 |
| TS-03 | **Testy s generovanými vstupy** pro hodnocení, párování, řazení a výpočet přístupu ke kapitole (#119). | Tam jsou okrajové případy (prázdné páry, duplicity, hranice intervalu od–do), na které příklady nepomyslí. | fast-check | review |
| TS-04 | **Mutační testy** pro doménová jádra (assessment, quizzes, přístup v chapters) s prahem v CI. | Pokrytí řádků neříká, zda test něco ověřuje; mutant, který přežije, ano. | Stryker (`@stryker-mutator/vitest-runner`); práh 80 % (`quiz-core`, R53) | **CI (#13)** |
| TS-05 | **Pyramida:** hodně unit testů, integrační testy proti skutečnému Mongu (replica set, kvůli transakcím a outboxu), málo e2e. | Mock Monga neodhalí chybu v dotazu ani v transakci; e2e jsou pomalé a křehké. | Vitest, Testcontainers (MongoDB) | review |
| TS-06 | **Architektonické kontroly v CI:** hranice modulů a remotů (AR-03, FE-01, MF-02), texty natvrdo (FE-06), sdílené singletony (MF-01), **výkonnostní rozpočty po routách: LCP, INP, CLS a velikost bundlu** (MF-05), prahy API z [`nfr.md`](nfr.md). | Co hlídá stroj, nemusí hlídat review. | ESLint/dependency-cruiser, `size-limit` nebo kontrola manifestu, Playwright + `web-vitals` nebo Lighthouse CI pro LCP/INP/CLS, k6 (#95, #15) | **CI (#13)** |
| TS-07 | **Vizuální regresní testy komponent** (Storybook) ve **světlém i tmavém režimu**. | Změna tokenu nebo vzoru se projeví na desítkách míst; snímky ukážou kde. | Storybook + Playwright `toHaveScreenshot` (bez externí služby) nebo jiný nástroj zvolený v #13 | **CI (#13)**, #19 |
| TS-08 | **Časové limity UI testů řídí CI, ne jednotlivý test:** s nastaveným `CI` (GitHub ho nastavuje) mají všechny sady s Testing Library `asyncUtilTimeout` 5 s (`findBy*`, `waitFor`), `testTimeout` 20 s a `hookTimeout` 30 s; lokálně zůstávají výchozí hodnoty (1 s / 5 s / 10 s). Nastavení je na jednom místě, `vitest.ci.ts` a `vitest.ci.setup.ts` v kořeni, a `vitest.config.ts` každé sady ho zapíná přes `withCiTimeouts(...)`; nová sada s Testing Library ho musí použít. Limit u konkrétního testu (`{ timeout }`) má přednost a zůstává. Node sady (`apps/api`, `@mish/service-kit`) berou `testTimeout` / `hookTimeout` z `ciTimeouts(...)`. **Absolutní časová mez uvnitř testu** (hostile-input test „do 3 s“, dlouhý `timeout`, `settle`/`poll`) se píše `ciMs(3_000)` z `@mish/service-kit/testing` (na CI × 3); mez musí zůstat o řád pod chováním, které hlídá (kvadratický průchod nebo zasekání trvá desítky sekund až minuty), jinak se test místo toho píše jako poměr růstu n → 4n z CPU času (`packages/content/tests/scaling.ts`; pro backend `measureScaling` z `@mish/service-kit/testing`). **Výkonový test měří CPU čas vlákna nebo růst, ne čas hodin** (`threadCpuMs`, `cpuMsOf` z `@mish/service-kit/testing`, ve 3D prohlížeči `packages/3d-viewer/tests/cpu.ts`): na vytíženém runneru je čas hodin hlavně čekání na jádro (#497). Kde jde o I/O, test počítá čtení nebo dotazy místo měření času. Čekání v testu je podmínka (`waitFor`, `findBy*`) nebo falešný čas (`vi.useFakeTimers`), ne skutečný `setTimeout`. Mongo v testech má vlastní velkorysý `MONGO_SERVER_SELECTION_TIMEOUT_MS` (`testConfig`), krátký `OUTBOUND_TIMEOUT_MS` zůstává jen pro odchozí volání. Test, který na CI selhává „Unable to find …“ nebo timeoutem při prvním vykreslení, se nespravuje zahřátím nebo vlastním limitem v tom jednom souboru. | Runnery GitHub Actions jsou 2–4× pomalejší než vývojářský stroj a první (studený) render souboru trvá nejdéle; opravovat to soubor po souboru (#192, #195, #197, #212) bylo whack-a-mole. Lokálně limity záměrně nezvedáme, aby se pomalý test poznal na Macu. | Vitest, `@testing-library/dom` `configure`; `CI` je v `turbo.json` součástí klíče cache testů | review |
| TS-09 | **Testy v `tests/`, ne v `src/`:** každá aplikace, balíček a nástroj má vedle `src/` složku `tests/` se stejnou strukturou (`packages/3d-viewer/src/scene/partsKey.ts` → `packages/3d-viewer/tests/scene/partsKey.test.ts`); pomocné soubory a fixtures jen pro testy patří tam taky. `tests/` zrcadlí `src/`; pomocné soubory ze `src/test/` leží v kořeni `tests/` (`src/test/fake-jwt.ts` → `tests/fake-jwt.ts`). V `src/` zůstávají jen stories (`*.stories.tsx`, Storybook je čte ze `src`) a `packages/service-kit/src/testing` (publikované API pro testy). Pro testy backendového modulu v `apps/api/tests/modules/<modul>/` platí AR-03 stejně jako dřív: smí sahat do vnitřku svého modulu, do cizího jen přes `index.ts`. Produkční kód nikdy neimportuje nic z `tests/` (pomocník v `tests/` smí používat `@mish/service-kit/testing`). CSS v `tests/` kontroluje stylelint stejně jako v `src/`. Testy jsou jen v `tests/`: žádný soubor `*.test.*` ani `*.spec.*` nesmí ležet v žádné složce `src/`, výjimky ani allow-list nejsou. Lint hlídá statické importy; dynamický `import()` z `tests/` v produkčním kódu zatím nehlídá nic, jen review (#500). | Implementace se čte bez testů a build ani publikované balíčky je nemohou omylem zahrnout. | Vitest `include` a `tsconfig.json` obou složek; ESLint bere `tests/` pracovního prostoru jako testy a zakazuje import z `tests/` v produkčním kódu | **CI:** guard `tools/guards/tests/test-layout.test.ts` (jakýkoli test v kterékoli složce `src/`, soubor `*.test.*` nebo `*.spec.*`, který vitest nespustí nebo `tsconfig.json` nezkontroluje) |

## Komunikace a asynchronní zpracování

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| AS-01 | **Dlouhé operace** (zpracování modelu včetně antiviru a výpočtu textur, import z Moodlu, reindex, výmaz osobních dat #110, po v1 synchronizace z Moodlu #121) vrací **`202 Accepted`** a zdroj **operace** (`/operations/{operationId}`, `docs/api/operations.yaml`). Průběh přes **SSE** (`/operations/{id}/events`), záloha dotazováním podle `Retry-After`. | HTTP požadavek nesmí čekat desítky sekund (timeouty nginx, mobil); uživatel vidí, co se děje, a jedno UI umí všechny druhy operací. | `Operation`, `OperationKind`, `OperationState` v `common.yaml` | Spectral; review |
| AS-02 | **Fronta úloh v Mongu** s opakováním s exponenciálním backoffem, limitem pokusů, limitem souběhu podle druhu úlohy a **dead-letter** (+ alert, #96). Těžké úlohy běží v **odděleném poolu** od obsluhy požadavků (bulkhead). | Výpočet textur 150MB modelu nesmí zpomalit studenty, kteří zrovna píšou kvíz. | vlastní malá fronta v `@mish/service-kit` (ADR 0004 R17), #17 | review; integrační test opakování a dead-letter (#17) |
| AS-03 | **Události v outboxu s obálkou:** `eventId`, `type`, **`version`** (verze schématu události), `occurredAt`, `correlationId` (+ ID agregátu a data). Zapisují se v jedné transakci s daty. | Po v1 se outbox přesměruje do Kafky (#16) beze změny producentů; verze dovolí měnit tvar události zpětně kompatibilně. | `DomainEventPublisher` v `@mish/service-kit` | review; test v #17 |
| AS-04 | **Idempotence:** odevzdání kvízu, ukládání odpovědí, nahrávání, synchronizace a každý konzument události. Přirozený klíč, kde existuje (pokus = uživatel + kvíz, ASM-001; odpověď = pokus + otázka; skupina z Moodlu = externí ID), jinak hlavička `Idempotency-Key`; konzument deduplikuje podle `eventId`. | Při výpadku sítě klient opakuje; automatické odeslání při vypršení času (ASM-013) a ruční odeslání se mohou potkat. Fronta i outbox doručují aspoň jednou. | — | test idempotence u každé takové operace (review) |
| AS-05 | **Konečná konzistence v UI:** pro každý odvozený pohled (index hledání, souhrny, zděděná zpřístupnění) je řečeno, co UI ukáže, než doběhne. **Primární data mají přednost** (detail se čte z modulu, ne z indexu). | Uživatel nesmí vidět „smazanou“ kapitolu ani přijít o právě uloženou. | — | review; BDD scénář u funkce s odvozeným pohledem |
| AS-06 | **Kompenzace** u vícekrokových operací (soubory v GridFS + dokument): pořadí kroků takové, aby výpadek nechal nanejvýš osiřelé soubory (jako MOD-008), a pravidelná úloha je uklidí. | Mongo transakce nepokrývají rozumně velké soubory v GridFS; ságy ve v1 nechceme (AR-07). | úloha ve frontě (AS-02) | review; integrační test úklidu |
| AS-07 | **Timeouty, opakování a circuit breaker** u každého externího volání: clamd, Keycloak, Moodle. | Pomalý clamd nebo Keycloak nesmí vyčerpat všechny požadavky aplikace; degradované režimy z #95. | např. cockatiel — rozhodne #17 | review; testy výpadku (#95) |

Antivirus (rozhodnutí [D3](adr/README.md#rozhodnutí-m0), [ADR 0001](adr/0001-stack-v1.md)): nahrání modelu vrátí `202` a operaci
`model-processing`; úloha zavolá clamd **přímo** (ne přes událost nebo broker) jako krok `VIRUS_SCAN`
a soubor se nikde nepoužije, dokud kontrolou neprojde.

## Proces

| ID | Pravidlo | Proč | Nástroj | Hlídá |
|---|---|---|---|---|
| PR-01 | **Conventional Commits** (`feat:`, `fix:`, `docs:`, …). | Changelog a verze se z nich dají generovat (#101); historie jde číst. | commitlint | **CI (#13)** |
| PR-02 | **Malé PR, krátké větve**, nehotové funkce za **feature flagem** přes **systém příznaků už ve v1** (rozhodnutí [D4](adr/README.md#rozhodnutí-m0)): jednotné API v backendu i frontendu, jednoduchý provider od M1, příznak se po dokončení funkce odstraní. | Velký PR nikdo pořádně nezreviduje; dlouhá větev se nedá sloučit. Jednotné API dovolí zapnout funkci jen pro pilotní skupinu (#103) a později vyměnit provider bez změny kódu. | OpenFeature SDK (server i web) s jednoduchým providerem (např. příznaky z konfigurace / databáze) — #101 | review; seznam aktivních příznaků v #101 |
| PR-03 | **Každý PR: nezávislé review + zelená CI** před sloučením do `main`. | Jeden vývojář nevidí vlastní chyby; review je i předávání znalostí (#97). | pravidla větve `main` na GitHubu | GitHub |
| PR-04 | **ADR pro každé architektonické rozhodnutí** a pro každou odchylku od těchto zásad. | Za rok nikdo nebude vědět proč (viz [`adr/README.md`](adr/README.md)). | — | review |
| PR-05 | **Definice hotovo** pro PR, viz šablona `.github/pull_request_template.md`: testy (u funkce BDD scénář), axe bez `serious`/`critical`, u nové komponenty story se všemi stavy, texty v katalogu, aktualizovaný kontrakt, dokumentace. | Hotovo znamená totéž pro každý PR. | šablona PR | review |

## Otevřené body

- Výběry „A nebo B“ rozhodl [ADR 0004](adr/0004-nastroje-platformy-v1.md): AR-03 / FE-01 / MF-02
  `eslint-plugin-boundaries` (R3), FE-09 Style Dictionary (R14), DS-03 orval se zod (R18), AS-02 vlastní fronta nad Mongem (R17), TS-04 Stryker 70 % nočně (R24), TS-07
  Playwright `toHaveScreenshot` (R14), rozpočet `remoteEntry` 15 kB gzip (R15). Otevřené zůstávají `Result`
  (KD-02) a knihovna odolnosti (AS-07), rozhodne #17; stylelint pravidlo přímo nad tokeny (FE-02) #19.
- **Zvoleno v #13** (monorepo, M1): pnpm workspaces + Turborepo, Node 24 LTS (`.nvmrc`), TypeScript `strict`
  (`tsconfig.base.json`), ESLint (flat config, `eslint.config.js`) + Prettier, Vitest všude (NestJS přes SWC kvůli
  metadatům dekorátorů). AR-03, MF-02 a FE-01: **`eslint-plugin-boundaries`** (modul backendu =
  `apps/api/src/modules/<modul>`, veřejné API = jeho `index.ts`; remote = každá aplikace v `apps/` kromě `api` a
  `shell`). FE-06: `eslint-plugin-i18next` (`no-literal-string` pro text i viditelné atributy v JSX). VO-04:
  `@eslint-react` (`dom-no-dangerously-set-innerhtml`; `eslint-plugin-react` nepodporuje ESLint 10). DS-01:
  `no-restricted-imports` (Redux, MobX, Zustand, Jotai, Recoil, Valtio). KD-01: `no-explicit-any`, `no-empty` a zákaz
  `catch` jen s komentářem. Sliby (typový lint): `no-floating-promises` a `no-misused-promises`; v backendu
  (`apps/api/src`, `packages/service-kit/src`) a ve web workerech (`*.worker.ts`) ani `void` nestačí: v Node
  neošetřené odmítnutí ukončí proces a z workeru se nedostane na stránku ani do RUM (to poslouchá jen na `window`).
  Jinde ve frontendu `void` znamená „nečeká se“ (odmítnutí hlásí RUM). `mish/no-dropped-rejection` zakazuje obsluhu
  `.catch` a `.then`, která chybu zahodí; bezpečné zahození má nad sebou `// eslint-disable-next-line
  mish/no-dropped-rejection -- důvod` (testy a e2e jsou vyňaté). FE-02 / FE-05: stylelint (`color-no-hex`,
  `color-named`, zakázané barevné funkce, `px`, `stylelint-declaration-strict-value` pro barvy, zákaz `outline: none`;
  výjimka jen pro zdroj tokenů). PR-01: commitlint (`@commitlint/config-conventional`). KD-05: gitleaks (historie gitu
  v CI). Že kontroly zabírají, dokazují mutanty v `tools/guards` (běží s testy v CI).
- Nástroj Module Federation je rozhodnutý: Rsbuild + `@module-federation/enhanced` (rsbuild-plugin),
  [ADR 0004](adr/0004-nastroje-platformy-v1.md) R5, podle prototypu [`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf) (odstraněn v #498). Tvar event busu (MF-02) určí #18.
- INP v CI (TS-06) jde měřit jen se skriptovanou interakcí; laboratorní hodnota je orientační,
  rozhoduje RUM (FE-07).
- Práh mutačních testů 70 % (TS-04) potvrdil ADR 0004 (R24, noční běh).
- Gherkin (TS-02): odchylka od textu #123 — místo „Dané“ `Za předpokladu` (ověřeno v dialektu `cs`);
  potvrdit, případně opravit #123.
- Bulkhead (AS-02) ve v1 jako oddělený pool v procesu app. Samostatný kontejner workeru (stejný
  image) by byl sedmá komponenta proti ADR 0001; jen pokud k6 ukáže potřebu.
