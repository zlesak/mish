# 0004 – Nástroje platformy v1

- **Stav:** přijato
- **Datum:** 2026-11-28
- **Issue:** #12 (fáze 1, platforma), rozhodnutí uživatele 28. 11. 2026 v plánu M1; dotčená issues
  #13, #17, #18, #19, #20, #21, #76, #77, #80, #81, #96, #100, #101, #109, #112
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, MF nasazované společně, outbox),
  [0002](0002-hosting.md) (compose na jednom VM), [0003](0003-kurzy-a-pristup.md),
  rozhodnutí M0 [D1–D8](README.md#rozhodnutí-m0), [vývojové zásady](../development-guidelines.md),
  [nefunkční požadavky](../nfr.md)

## Kontext

ADR 0001 určilo tvar systému, vývojové zásady (#123) pravidla. Na mnoha místech ale nechaly výběr
konkrétního nástroje na zakládání monorepa („A nebo B, rozhodne #13 / #17 / #19“) a několik
otevřených otázek z katalogu a kontraktů (#76, #77, #80, #81) blokuje první kód M1. Kdyby se
rozhodovalo až v jednotlivých PR, každý agent nebo vývojář by zvolil jinak a v monorepu by vedle sebe
žily dva testovací běhy, dva generátory klienta nebo dvě fronty.

Omezení, která rozhodují (stejná jako v ADR 0001):

- **Jeden vývojář a bus factor (#97).** Méně nástrojů a méně komponent; nástroj s velkou komunitou
  a dokumentací má přednost před „nejlepším“ nástrojem, který zná málokdo.
- **Šest komponent v1 (ADR 0001).** Nástroj, který přidá běžící službu (Redis, flagd, Sentry,
  Tolgee), se ve v1 nebere bez nového ADR.
- **Jedna verze, jedno vydání (MF-04).** Nástroje pro nezávislé verze balíčků nebo remotů nemají ve
  v1 co dělat.
- **Hlídá stroj, ne review** ([vývojové zásady](../development-guidelines.md), úvod). Volba nástroje
  musí dovolit kontrolu v CI.

Doporučení R1–R24 sestavil plánovací agent M1 (plán M1, §2); uživatel 28. 11. 2026 přijal všechna
(R1 pnpm + Turborepo, R2 Node 24 LTS výslovně) a u stagingu (R19, R20) rozhodl jinak než doporučení:
v M1 jen lokální prostředí „staging-like“.

## Rozhodnutí

| R | Oblast | Rozhodnutí | Dotčená issues |
|---|---|---|---|
| [R1](#r1--monorepo-pnpm-workspaces--turborepo) | monorepo | **pnpm workspaces + Turborepo** | #13 |
| [R2](#r2--běhové-prostředí-node-24-lts) | běhové prostředí | **Node 24 LTS** | #13, #14 |
| [R3](#r3--lint-hranic-eslint-plugin-boundaries) | hranice modulů a remotů | **`eslint-plugin-boundaries`** | #13 (AR-03, FE-01, MF-02) |
| [R4](#r4--testy-vitest-všude-nest-přes-swc) | testy | **Vitest všude**, NestJS přes SWC | #13, #17 |
| [R5](#r5--build-frontendu-rsbuild--module-federation-enhanced) | build frontendu | **Rsbuild + `@module-federation/enhanced`** (rsbuild-plugin) | #18 |
| [R6](#r6--moduly-monolitu-jako-složky-v-appsapi) | struktura backendu | moduly jako složky **`apps/api/src/modules/<modul>`** | #13, #17 |
| [R7](#r7--přístup-k-mongu-nativní-driver--zod--migrate-mongo) | přístup k datům | **nativní MongoDB driver + zod**, migrace `migrate-mongo` | #17 |
| [R8](#r8--audit-stažení-souborů-jen-zamítnutí-a-selhání) | audit stažení (#77) | **jen `denied` a `failure`**, úspěšné stažení ne | #77, #17 |
| [R9](#r9--audit-jako-ecs-proud-mishaudit) | úložiště auditu | **ECS log, `event.dataset: mish.audit`**, žádná kolekce | #77, #17, #96 |
| [R10](#r10--pořadí-kontrol-rozhodnuto-v-auth-021) | pořadí kontrol (#80) | rozhodnuto dřív: **AUTH-021**, `checkOrder` | #80, #17 |
| [R11](#r11--locale-a-časová-zóna) | locale a zóna (#76) | **locale z `@mish/i18n`, zóna z prohlížeče, API v UTC** | #76, #21, #109 |
| [R12](#r12--knihovna-textů-i18next--icu) | knihovna textů | **i18next + ICU MessageFormat** | #109, #21 |
| [R13](#r13--nástroj-na-správu-textů-ve-v1-žádný) | nástroj na texty | **ve v1 žádný**, texty jen v repu (odloženo) | #109 |
| [R14](#r14--design-system-react-aria-style-dictionary-storybook-rsbuild) | design system | **React Aria + Style Dictionary + Storybook (`storybook-rsbuild`)** | #19 |
| [R15](#r15--rozpočet-remoteentry-15-kb) | rozpočet `remoteEntry` | **15 kB gzip** | #112, #18 |
| [R16](#r16--tokeny-v-prohlížeči-soubory-modelu-a-sse-81) | tokeny, soubory, SSE (#81) | **PKCE, tokeny jen v paměti, `Authorization` i pro soubory a SSE** | #81, #20, #21, #17 |
| [R17](#r17--fronta-úloh-vlastní-nad-mongem) | fronta úloh | **vlastní malá fronta nad Mongem** v `@mish/service-kit` | #17 (AS-02) |
| [R18](#r18--generátor-klienta-orval) | klient API | **orval** (klient, hooky TanStack Query, zod) | #21 (DS-03) |
| [R19](#r19-a-r20--staging-a-doména-v-m1-jen-lokálně) | staging | **v M1 jen lokální „staging-like“**, skutečný staging v M4 | #100, #99, #114 |
| [R20](#r19-a-r20--staging-a-doména-v-m1-jen-lokálně) | doména a TLS | **odloženo s R19** do M4 | #100, #114 |
| [R21](#r21--verze-a-changelog-release-please) | vydávání | **release-please**, jedna verze | #101 |
| [R22](#r22--příznaky-funkcí-openfeature-s-providerem-z-konfigurace) | příznaky funkcí (D4) | **OpenFeature + provider z konfigurace** | #101 |
| [R23](#r23--rum-vlastní-endpoint--ecs-log) | RUM | **vlastní endpoint → ECS log** | #96 (FE-07) |
| [R24](#r24--mutační-testy-stryker-70--nočně) | mutační testy | **Stryker, práh 70 %, nočně** | #13 (TS-04) |

Každé rozhodnutí níže má varianty, volbu, důvod a **spouštěč** (kdy ho otevřít znovu). Kde je u
čísla „předpoklad“, ověří se během M1. Spouštěč, který nastane, znamená nové ADR (pravidla v
[README](README.md#pravidla)), ne tichou změnu.

### R1 – Monorepo: pnpm workspaces + Turborepo

- **Varianty:** Nx; pnpm workspaces + Turborepo; npm/pnpm workspaces bez orchestrátoru.
- **Volba:** pnpm workspaces (verze v `packageManager`, přes corepack) a Turborepo pro cache úloh a
  `--filter` pro `affected` lint a testy.
- **Proč:** Nx nese vlastní generátory, pluginy a model projektů, které je potřeba udržovat a znát;
  jeho hlavní výhody (generátory, `enforce-module-boundaries`, distribuované spouštění) jeden
  vývojář s jedním vydáním nevyužije a hranice hlídá R3. Turborepo je jen orchestrace skriptů nad
  `package.json`, takže projekt jde pochopit bez znalosti nástroje. pnpm drží striktní
  `node_modules` (balíček nevidí nedeklarovanou závislost), což podporuje hranice. `affected` slouží
  jen lintu a testům; build a vydání jsou vždy celé (MF-04).
- **Otevřít znovu:** CI na `main` trvá i s cache Turborepa déle než 20 minut, nebo přijde druhý tým,
  který potřebuje generátory a vynucené hranice projektů napříč repozitáři (pak Nx).

### R2 – Běhové prostředí: Node 24 LTS

- **Varianty:** Node 22 LTS (maintenance); Node 24 LTS; Node 26 (LTS od října 2026).
- **Volba:** Node 24 LTS v CI, v image app i lokálně (`.nvmrc` / `engines`).
- **Proč:** Node 22 končí podporu dřív, než v1 doběhne první rok provozu. Node 26 je v LTS teprve
  krátce a ne všechny nástroje řetězce (NestJS, Rsbuild, Playwright, Stryker, základní image)
  ho mají ověřený; Node 24 je podporovaný do dubna 2028, tedy přes pilot i první semestr provozu.
- **Otevřít znovu:** nejpozději 6 měsíců před koncem podpory Node 24 (tj. do 30. 10. 2027) přejít
  na tehdejší aktivní LTS; dřív, pokud bezpečnostní oprava vyjde jen pro novější řadu.

### R3 – Lint hranic: `eslint-plugin-boundaries`

- **Varianty:** Nx `enforce-module-boundaries` (jen s Nx, R1 ho vylučuje); `eslint-plugin-boundaries`;
  dependency-cruiser.
- **Volba:** `eslint-plugin-boundaries` pro AR-03, FE-01 a MF-02; jedna konfigurace typů prvků
  (modul, veřejné API modulu, remote, sdílený balíček, vrstva `@mish/ui`).
- **Proč:** běží v ESLintu, který stejně běží v editoru i v CI, takže porušení hranice vývojář vidí
  hned při psaní; dependency-cruiser je další nástroj s vlastním formátem pravidel a během.
- **Otevřít znovu:** pravidlo, které hranice potřebují, nejde v pluginu vyjádřit (např. tranzitivní
  závislost přes třetí balíček), nebo lint celého repa přesáhne 3 minuty → dependency-cruiser jako
  samostatný krok CI.

### R4 – Testy: Vitest všude, Nest přes SWC

- **Varianty:** Jest pro backend + Vitest pro frontend; Vitest všude; `node:test`.
- **Volba:** Vitest pro všechny balíčky i `apps/api`; NestJS přes `unplugin-swc`, aby fungovala
  metadata dekorátorů (`emitDecoratorMetadata`), která esbuild neumí.
- **Proč:** jeden běh, jedna konfigurace pokrytí a jeden runner pro Stryker (R24); názvy testů podle
  ID pravidel katalogu (TS-01) se kontrolují jedním skriptem. Riziko (plán M1, §5): Nest DI bez
  metadat selže až za běhu; proto první test `apps/api` spouští skutečný Nest modul.
- **Otevřít znovu:** problém s dekorátory nebo SWC, který blokuje vývoj déle než jeden pracovní den
  a nemá opravu v upstreamu → Jest jen pro `apps/api`.

### R5 – Build frontendu: Rsbuild + Module Federation enhanced

- **Varianty:** Rsbuild + `@module-federation/rsbuild-plugin` (`@module-federation/enhanced`);
  Vite + `@module-federation/vite`; webpack 5.
- **Volba:** Rsbuild podle prototypu [`prototypes/mf/`](https://github.com/zlesak/mish/tree/46b7b01/prototypes/mf) (odstraněn v #498; odkaz vede na stav v commitu 46b7b01), včetně
  nastavení z [výsledku prototypu](0001-stack-v1.md#výsledek-prototypu) (`externalRuntime`,
  `shareStrategy: 'loaded-first'`, `chunkSplit: 'all-in-one'`). Singletony podle MF-01, mezi nimi i
  `react-router`.
- **Proč:** jediná varianta ověřená měřením (ADR 0001): Three.js i React se stáhnou jednou a rozpočty
  drží. Vite plugin emuluje sdílení nad Rollupem a nebyl zkoušen; webpack je pomalejší se stejným
  runtime MF.
- **Otevřít znovu:** chyba Rsbuild nebo MF pluginu bez obejití, která blokuje vydání déle než týden,
  nebo kontrola MF-05 ukáže, že rozpočty z [`nfr.md`](../nfr.md) nejdou s Rsbuild udržet.

### R6 – Moduly monolitu jako složky v `apps/api`

- **Varianty:** složky `apps/api/src/modules/<modul>` s `index.ts` jako veřejným API; samostatný
  balíček za modul (`packages/<modul>`, `@mish/<modul>-api`).
- **Volba:** složky. Veřejné API modulu je jeho `index.ts`; sdílené typy událostí a kontraktů jsou
  v `packages/`.
- **Proč:** balíček za modul znamená osm `package.json`, buildů a cest v `tsconfig` bez užitku,
  dokud se modul nevyčleňuje; hranici stejně hlídá R3. ADR 0001 dovoluje obě podoby („`index.ts`
  modulu, resp. balíček“).
- **Otevřít znovu:** první modul se vyčleňuje do služby (spouštěče v ADR 0001) nebo jeho veřejné API
  potřebuje použít jiná aplikace než `apps/api` → ten modul jako balíček.

### R7 – Přístup k Mongu: nativní driver + zod + migrate-mongo

- **Varianty:** Mongoose; nativní driver `mongodb` + zod; Prisma / TypeORM.
- **Volba:** nativní driver, tvar dokumentů jako zod schémata (stejná knihovna jako kontrakty a
  konfigurace, KD-03, KD-05), repozitáře v modulu; indexy a změny dat jako migrace `migrate-mongo`
  spouštěné při nasazení (#101).
- **Proč:** outbox a fronta (R17) potřebují explicitní transakce a `session` v každém zápisu,
  GridFS je v nativním driveru přímo. Mongoose přidává druhý jazyk schémat vedle zod, middleware
  a implicitní chování (`save`, hooks), které se v transakcích hledá špatně. Prisma podporuje Mongo
  omezeně (bez GridFS, s vlastním modelem relací).
- **Otevřít znovu:** ve dvou řezech po sobě se opakují chyby mapování dokumentů, které by schéma ORM
  chytilo, nebo ruční repozitáře zaberou víc než čtvrtinu kódu modulu.

### R8 – Audit stažení souborů: jen zamítnutí a selhání

Odpověď na #77 (katalog, otevřená otázka 12).

- **Varianty:** zapisovat i úspěšná stažení; jen `denied` a `failure`; akci `download` zrušit.
- **Volba:** úspěšné stažení souboru modelu se do auditu **nezapisuje**; zamítnuté (soubor mimo
  strom modelu nebo model bez přístupu, odpověď `404`) se zapíše jako `download` / `denied`
  a selhání čtení z úložiště jako `download` / `failure` (AUD-005, nové AUD-009).
- **Proč:** každé zobrazení scény stahuje několik souborů a celý ročník otevírá modely naráz; úspěšná
  stažení by tvořila většinu auditu a skryla v něm zápisy, kvůli kterým audit existuje. Zamítnutí
  jsou vzácná a ukazují zkoušení cizích ID (FILE-019). Objem čtení, pokud bude potřeba, ukáže
  přístupový log nginx a RUM (R23), ne audit.
- **Otevřít znovu:** licence modelů (#107) nebo pověřenec (#110) bude vyžadovat evidenci, kdo který
  model stáhl, nebo incident ukáže, že bez úspěšných stažení nejde dohledat únik.

### R9 – Audit jako ECS proud `mish.audit`

- **Varianty:** kolekce `audit` v Mongu; ECS log s `event.dataset: mish.audit`; obojí.
- **Volba:** auditní záznam je řádek ECS logu se `event.dataset: mish.audit` (AUD-003) zapisovaný
  přes `@mish/service-kit`; žádná kolekce v Mongu. Odděluje se od běžných logů filtrem podle datasetu
  v úložišti logů (#96) a má vlastní dobu uchování (#110).
- **Proč:** jeden kanál pro logy i audit (stejné korelační ID, AUD-006, AUD-007), žádný další zápis
  do databáze v každé transakci a žádná kolekce, kterou je potřeba zálohovat a mazat podle retence.
  Ve v1 neexistuje obrazovka, která by audit četla (administrační centrum se ruší, #28).
- **Otevřít znovu:** v aplikaci vznikne obrazovka auditu nebo dotaz „co udělal uživatel X“ pro
  správce, nebo pověřenec (#110) požaduje auditní stopu odolnou proti úpravě a delší uchování, než
  dovolí úložiště logů → kolekce nebo samostatné úložiště s ADR.

### R10 – Pořadí kontrol: rozhodnuto v AUTH-021

Rozhodnuto už v M0 (#80, [`docs/security/permissions.yaml`](../security/permissions.yaml)
`checkOrder`, pravidlo AUTH-021 v [katalogu](../domain-rules.md#přihlášení-role-a-oprávnění-auth)):
autentizace → role → existence → podmínka matice → validace → podmíněný zápis s verzí. Tady se jen
zapisuje, že ho `@mish/service-kit` (#17) implementuje jako jedno pořadí pro všechny moduly; #80 se
zavírá jako rozhodnuté. Spouštěč: žádný samostatný, platí spouštěče matice oprávnění.

Doplněno v #368 (sladění s kontraktem): hned za autentizaci patří metoda a typ těla, tedy
autentizace (401) → metoda (405 s hlavičkou `Allow`) → typ těla (415) → role → … Metodu kit odmítá
před routerem podle registrovaných tras (neznámá cesta dál 404), typ těla guard podle toho, zda route
bere JSON tělo (`@Body`); formulářový parser se nepoužívá. Nahrávání a import čtou `multipart/form-data`
samy a beze změny.

### R11 – Locale a časová zóna

Odpověď na #76 (katalog, otevřené otázky 10 a 11).

- **Varianty:** zóna a formát ze serveru (dnešní stav, UTC v kontejneru); pevná zóna
  `Europe/Prague`; zóna prohlížeče; zóna v profilu uživatele.
- **Volba:**
  - **API posílá a přijímá čas jen v UTC** (ISO 8601 s `Z`) a čísla jako čísla (procento jako
    `number`, nikdy formátovaný řetězec).
  - **Locale** formátování je jazyk zvolený v `@mish/i18n` (ve v1 `cs`); čísla, procenta a data se
    formátují přes `Intl` (`NumberFormat`, `DateTimeFormat`) v `@mish/i18n`, žádné ruční vzory.
  - **Časová zóna** je zóna prohlížeče (`Intl.DateTimeFormat().resolvedOptions().timeZone`).
  - Filtry „od–do“ podle dne převede UI na okamžiky v UTC podle zóny uživatele (začátek a konec
    místního dne); server s místním časem nepracuje.
- **Proč:** server neví, kde uživatel je; zóna prohlížeče je správná pro všechny uživatele v ČR
  i na výjezdu a odpovídá tomu, jak už dnes funguje filtr (SRC-015). Formátování na klientovi
  odstraní závislost na locale serveru (`33,33` vs. `33.33`). Zóna v profilu by byla další nastavení
  bez užitku, dokud všichni uživatelé jsou v jedné zóně.
- **Otevřít znovu:** termíny kvízů nebo zpřístupnění od–do se mají zobrazovat v zóně kurzu, ne
  uživatele (např. studenti v zahraničí u zkoušky), nebo uživatelé hlásí rozdíl mezi časem
  v aplikaci a v Moodlu → zóna kurzu nebo profilu.

### R12 – Knihovna textů: i18next + ICU

- **Varianty:** i18next + `i18next-icu`; FormatJS (`react-intl`); Lingui.
- **Volba:** i18next s pluginem ICU MessageFormat, `react-i18next`, jmenné prostory po remotech
  načítané líně; `@mish/i18n` je singleton (MF-01). Lint natvrdo zapsaných textů
  `eslint-plugin-i18next` (`no-literal-string`), kontrola ICU syntaxe a shody klíčů `cs`/`en`
  skriptem v CI (#109).
- **Proč:** i18next má nejširší podporu líného načítání jmenných prostorů (potřeba pro remoty) a
  existující ESLint pravidlo; ICU plugin dává české plurály (1 / 2–4 / 5+) podle #109. FormatJS umí
  ICU nativně, ale líné načítání po remotech a lint by se psaly ručně; Lingui potřebuje krok
  kompilace katalogu v buildu každého remotu.
- **Otevřít znovu:** `@mish/i18n` s pluginem překročí rezervu rozpočtu singletonů (17 kB nad
  změřeným stavem, ADR 0001), nebo `i18next-icu` přestane být udržovaný (žádné vydání 12 měsíců
  a otevřená chyba, která nás blokuje).
- **Spouštěč otevření nastal (28. 11. 2026, W5):** build shellu, který `@mish/i18n` importuje, ukázal sdílený
  chunk 118,6 kB po minifikaci, **38,2 kB gzip** (i18next ~15,7 kB, intl-messageformat s parserem ~9,7 kB,
  i18next-icu ~2,7 kB, zbytek react-i18next a vlastní kód; sdílené moduly se netreeshakují) proti rezervě 17 kB.
  **Rozhodnutí uživatele:** R12 platí dál (i18next + ICU); rozpočet sdílených singletonů v [`nfr.md`](../nfr.md)
  se zvyšuje ze 150 na **210 kB gzip** (stále k potvrzení; rozpočty rout a LCP beze změny) a balíček se zmenšil
  drobnostmi: pseudo-locale se generuje předem do katalogu, ne za běhu tiskárnou ICU (~1,5 kB). Lingui (kompilace
  katalogu, runtime ~3 kB) zůstává variantou, pokud by rozpočet rout nevyšel. Nový spouštěč: sdílené singletony
  překročí 210 kB nebo první načtení routy bez scény 350 kB (MF-05) a hlavní podíl má `@mish/i18n`.
- **Aktualizace (28. 11. 2026, #19):** rozpočet 210 kB pro všechny singletony nahradil rozpočet **225 kB sdíleného
  JavaScriptu na routu** (základní singletony + vstupní body `@mish/ui`, které routa vykreslí; podmínkou je uživatelské
  menu načítané až při otevření), viz [`nfr.md`](../nfr.md). Spouštěč R12 tedy zní: sdílený JavaScript některé routy
  překročí 225 kB nebo první načtení routy bez scény 350 kB (MF-05) a hlavní podíl má `@mish/i18n`.
- **Aktualizace (28. 11. 2026, W10, W12):** rozpočet sdíleného JavaScriptu na routu je **245 kB** (rozhodnutí
  uživatele: nejdřív 235 kB po změření `@mish/auth` s `OidcClient` z `oidc-client-ts`, +14,2 kB, a `@mish/rum`
  4,3 kB; pak 245 kB kvůli `@mish/flags/web`, 8,4 kB, na každé routě), viz [`nfr.md`](../nfr.md). Spouštěč R12:
  sdílený JavaScript některé routy překročí 245 kB nebo první načtení routy bez scény 350 kB (MF-05) a hlavní podíl
  má `@mish/i18n`.

### R13 – Nástroj na správu textů: ve v1 žádný

Rozhodnuto odložit (plán M1, §4).

- **Varianty:** Tolgee self-host; Weblate self-host; žádný nástroj, texty jen v repu.
- **Volba:** v M1 a až do pilotu **žádný nástroj**. Zdroj pravdy jsou soubory katalogu v repu
  (#109), změny textů jdou přes PR s review.
- **Proč:** obě self-host varianty jsou další běžící služba (proti šesti komponentám ADR 0001), kterou
  je potřeba zálohovat a aktualizovat, a dnes neexistuje nikdo mimo vývojáře, kdo by texty upravoval.
  #109 vyžaduje ADR k nástroji; toto ADR ho zapisuje jako „zatím žádný“.
- **Otevřít znovu:** před pilotem (#103, M4) nebo dřív, pokud někdo bez přístupu k repu (učitel,
  korektor, překladatel) má texty pravidelně upravovat, nebo pokud se rozhodne o úplném anglickém
  překladu → ADR s výběrem nástroje (Tolgee / Weblate), M4 nebo v1.1.

### R14 – Design system: React Aria, Style Dictionary, Storybook (rsbuild)

- **Varianty:** primitiva React Aria Components / Radix UI / Headless UI / vlastní; tokeny Style
  Dictionary / Tokens Studio; dokumentace komponent Storybook (builder Vite, nebo
  `storybook-rsbuild`) / Ladle.
- **Volba:** **React Aria Components** jako přístupná primitiva pod `@mish/ui`; **Style Dictionary**
  generuje z jedné definice tokenů CSS proměnné, TS typy a dokumentaci (FE-09); **Storybook**
  s builderem `storybook-rsbuild` (stejný bundler jako aplikace), axe přes test-runner (FE-04),
  vizuální regrese Playwright `toHaveScreenshot` bez externí služby (TS-07).
- **Proč:** React Aria má nejúplnější chování přístupnosti (klávesnice, oznámení odečítačům,
  mezinárodní formáty) bez vlastního vzhledu, což sedí na WCAG 2.2 AA (#39) a vlastní tokeny. Radix
  je méně úplný u formulářů a kolekcí. Style Dictionary je knihovna bez služby; Tokens Studio
  předpokládá Figmu. Storybook má addon a11y a test-runner, Ladle ne; builder rsbuild drží jednu
  konfiguraci bundleru (R5).
- **Otevřít znovu:** sdílený chunk `@mish/ui` s React Aria přesáhne rozpočet singletonů
  ([`nfr.md`](../nfr.md)), nebo `storybook-rsbuild` nepodporuje aktuální hlavní verzi Storybooku déle
  než 3 měsíce → builder Vite jen pro Storybook.

### R15 – Rozpočet `remoteEntry`: 15 kB

- **Varianty:** ponechat 10 kB z [`nfr.md`](../nfr.md); 15 kB podle prototypu; bez rozpočtu.
- **Volba:** **15 kB gzip** na `remoteEntry` jednoho remotu, kontrola MF-05 v CI zapíná shell a platforma MF (#18, W8).
- **Proč:** prototyp naměřil 14,2 kB i s externím runtime MF; zbytek je runtime bundleru a metadata
  sdílení, které konfigurací nezmizí ([výsledek prototypu](0001-stack-v1.md#výsledek-prototypu)).
  Rozdíl ~4 kB na remote se do rozpočtu routy vejde. Rozpočet v `nfr.md` byl „k potvrzení“ právě
  pro tuto kalibraci (#112).
- **Otevřít znovu:** kterýkoli `remoteEntry` přesáhne 15 kB (rozpočet se nezvedá, hledá se příčina),
  nebo nová verze MF runtime srazí `remoteEntry` pod 10 kB → rozpočet snížit.
- **Poznámka (28. 11. 2026, W10):** rozpočet `remoteEntry` se nemění (13,6–14,3 kB). Změnil se jen sousední řádek
  sdíleného JavaScriptu na routu: 225 → 235 → **245 kB** kvůli klientovi OIDC v `@mish/auth` (R16), `@mish/rum`
  a `@mish/flags/web` (D4), viz [`nfr.md`](../nfr.md).

### R16 – Tokeny v prohlížeči, soubory modelu a SSE (#81)

Odpověď na #81 a otevřenou otázku 11 v [kontraktech](../api/README.md#otevřené-otázky).

- **Varianty:**
  - tokeny: v paměti; v `localStorage` / `sessionStorage`; BFF se session cookie (backend for
    frontend drží tokeny, prohlížeč má jen `HttpOnly` cookie);
  - soubory modelu a SSE: hlavička `Authorization`; krátkodobá podepsaná URL / token v dotazu;
    cookie.
- **Volba:**
  1. **Přihlášení OIDC Authorization Code + PKCE (`S256`)** přes veřejného klienta `mish-spa`
     (realm [`realm-mish.json`](../../infra/keycloak/realm-mish.json)); implicitní flow a heslo
     přes API (direct grant) v produkčním realmu vypnuté.
  2. **Access i refresh token jen v paměti** `@mish/auth` (singleton, MF-01); nikdy `localStorage`,
     `sessionStorage`, cookie ani URL. Po obnovení stránky se token získá znovu přesměrováním na
     Keycloak, který díky své SSO session nepožádá o heslo.
  3. **Každý požadavek na API nese `Authorization: Bearer`**, i stažení souborů modelu
     (`downloadModelFile`) a proud SSE operací. `@mish/3d-viewer` stahuje soubory přes `fetch`
     z `@mish/auth` (hlavička se doplní u každého požadavku, i u textur a souborů, na které model
     odkazuje) a Three.js parsuje stažená data; přes `FileLoader.setRequestHeader` jen tam, kde
     loader jinou cestu nemá. Token se čte při startu každého požadavku, takže dlouhé stahování
     150MB modelu doběhne i po vypršení tokenu (server ho ověřil na začátku).
  4. **SSE přes `fetch` se streamem** (čtení `text/event-stream` z `ReadableStream`), ne
     `EventSource`, který hlavičku poslat neumí. Klient se po přerušení připojí znovu s aktuálním
     tokenem a `Last-Event-ID`. *Návrh pro #17:* server proud ukončí nejpozději v čase `exp` tokenu,
     aby odhlášení nebo odebrání role platilo i pro otevřený proud.
  5. **Adresa souboru je neměnná podle obsahu:** `fileId` označuje jeden obsah, náhrada souborů
     modelu vytvoří nové `fileId` (stará adresa po náhradě vrátí `404`). Odpověď nese
     `ETag` s hashem obsahu (SHA-256) a `Cache-Control: private, max-age=31536000, immutable`;
     prohlížeč soubor podruhé nestahuje, sdílená cache (nginx, proxy) ho neukládá.
- **Proč:**
  - Token v URL (podepsaná adresa nebo `?access_token=`) končí v přístupovém logu nginx, historii
    prohlížeče a hlavičce `Referer` a jeho platnost musí pokrýt načítání největšího modelu; podepisování
    je navíc další klíč a kód. Hlavička tyto problémy nemá a server ověřuje token stejně jako u
    ostatních operací (jedna cesta autorizace, AUTH-021).
  - Token v `localStorage` přečte jakýkoli skript na stránce (XSS, kompromitovaná závislost);
    v paměti je dostupný jen přes API `@mish/auth`. BFF by tokeny z prohlížeče odstranil úplně, ale
    znamená session na serveru, ochranu proti CSRF a jiný model pro SSE; ve v1 je to víc práce než
    přínosu, protože hlavní obrana proti XSS je přísné CSP (VO-04) a krátký access token (5 min).
  - Cache podle neměnné adresy vrací výkon, který by session cookie dávala (soubory se nestahují
    znovu), bez cookie a bez CSRF.
- **Důsledky:** `@mish/auth` musí obnovovat access token refresh tokenem před vypršením (rotace refresh
  tokenu v realmu); v nginx žádné `proxy_cache` pro `/api`; kontrakt `downloadModelFile` popisuje
  hlavičky cache; odvolání přístupu se nevztahuje na soubor, který už má uživatel v cache svého
  prohlížeče (přijaté: stejný uživatel, stejné zařízení). Hrozby a jejich ošetření jsou v
  [analýze hrozeb](../security/threat-model.md).
- **Provedení (W10, 28. 11. 2026):** `@mish/auth` používá z `oidc-client-ts` jen `OidcClient` (protokol), ne
  `UserManager` (+6,6 kB na každé routě). Po načtení stránky se relace obnoví bez opuštění stránky: požadavek
  `prompt=none` ve skrytém rámu, návrat na statickou stránku `/auth-callback.html`, která URL předá oknu aplikace
  přes `postMessage` jen na vlastní origin (příjemce kontroluje origin, zdroj i `state`) a kód hned smaže z adresy.
  Tato jediná cesta má v nginx `frame-ancestors 'self'`, ostatní stránky dál `'none'`. Po vypršení relace uprostřed
  práce se uživatel přihlásí znovu v okně (popup) z dialogu bez navigace a čekající požadavky se zopakují; jiný
  uživatel je nezdědí. Stav PKCE (`code_verifier`, `state`) je do návratu v `sessionStorage` záložky (není to token)
  a návrat ho smaže. Návratová adresa je jen cesta vlastního originu (ochrana proti open redirect, i po rozložení
  `..` a kódovaných lomítek). Kód a `state` se vracejí ve fragmentu (`response_mode=fragment`), takže nejsou v logu
  nginx ani v hlavičce `Referer`. Obnovu tokenu ukončí jen `invalid_grant`; výpadek Keycloaku nebo sítě se zkouší
  znovu s odstupem až do `exp`. Požadavek patří uživateli, pod kterým vznikl: po novém přihlášení jiného uživatele
  se neodešle znovu (`SessionUserChangedError`). Přihlásí-li se na stránce někdo jiný (v tomto dialogu, nebo v jiné
  záložce, o čemž se záložky téže aplikace informují přes `BroadcastChannel` identifikátorem `sub`), nový uživatel se
  do stránky vůbec nedostane: ta se skryje, už nic neodešle a celá se načte znovu na přehledu (`/dashboard`), takže z
  předchozí práce v paměti nic nezůstane. Ostatní záložky se tím načtou znovu bez dotazu a bez čekání: neuložené
  formuláře bez lokálního konceptu (model, kurz, skupiny, i text psaný při dosud otevřené nabídce konceptu) a
  probíhající nahrávání v nich zaniknou. To je záměr: přihlášení předchozího uživatele už skončilo. Když se nová
  stránka do tří vteřin neobjeví, na prázdné stránce se ukáže tlačítko, které ji načte. Editory ještě před tím zapíší
  rozepsaný text do lokálního konceptu svého autora, dotaz na opuštění stránky se nezobrazí a `sessionStorage` záložky
  se vyprázdní (i při odhlášení). Totéž přihlášení stejného uživatele nic nemění. Odhlášení ukončí i ostatní záložky
  téže osoby (AUTH-027): odhlašující záložka jim ho oznámí tímtéž kanálem, až ji Keycloak po ukončení relace vrátí
  (`state` v požadavku na ukončení relace a poznámka v `sessionStorage`), ty se skryjí, zakážou si otevírat IndexedDB,
  smažou lokální data a nahradí se úvodní stránkou. Mazání
  při návratu i v ostatních záložkách proběhne jen do minuty od kliknutí (čas nese poznámka i zpráva). Do logu jde z chyby přihlášení jen
  `name`, `error` a `error_description` (formulář s refresh tokenem nebo kódem nikdy).
- **Otevřít znovu:** nález XSS nebo kompromitované závislosti, kterou CSP nezastavilo (→ BFF s cookie),
  napojení univerzitního IdP, které vyžaduje jiný flow, nebo měření ukáže, že načítání přes `fetch`
  zpomalí první zobrazení modelu nad cíl z [`nfr.md`](../nfr.md).

### R17 – Fronta úloh: vlastní nad Mongem

- **Varianty:** vlastní malá fronta v `@mish/service-kit` nad kolekcí v Mongu; Agenda; pg-boss
  (Postgres Keycloaku); BullMQ (Redis).
- **Volba:** vlastní fronta: dokument úlohy zakládaný **ve stejné transakci** jako data a outbox,
  výběr úlohy atomickým `findOneAndUpdate` se zámkem a lhůtou, opakování s exponenciálním backoffem,
  limit pokusů a souběhu podle druhu, dead-letter jako stav úlohy, oddělený pool v procesu app
  (AS-02, bulkhead).
- **Proč:** BullMQ přidává Redis (sedmá komponenta), pg-boss by sdílel databázi Keycloaku, kterou
  aplikace nemá vidět. Agenda nepodporuje zápis úlohy v transakci s daty a její model zámků je
  určený pro plánované úlohy, ne pro frontu s dead-letter. Vlastní fronta je řádově stovky řádků se
  stejnými integračními testy, jaké by vyžadovala knihovna.
- **Otevřít znovu:** k6 (#95) nebo provoz ukáže, že dotazování fronty zatěžuje Mongo (víc než 5 %
  operací databáze), nebo údržba fronty zabere víc než 2 dny za milník, nebo přijde Kafka (#16).

### R18 – Generátor klienta: orval

- **Varianty:** orval; `openapi-typescript` + `openapi-fetch`; `@hey-api/openapi-ts`.
- **Volba:** **orval** z `docs/api/*.yaml` generuje `@mish/api-client`: typy, funkce, hooky TanStack
  Query (DS-01) a zod schémata pro formuláře (DS-03). CI kontroluje, že vygenerovaný kód odpovídá
  kontraktům.
- **Proč:** jeden generátor dává klienta, hooky i zod, které by jinak byly tři nástroje.
  `openapi-typescript` generuje jen typy.
- **Riziko:** polymorfní otázky, odpovědi a odevzdání (`oneOf` + `discriminator: _class`) a `$ref`
  mezi soubory; první krok #21 je vygenerovat klienta z dnešních kontraktů a zkontrolovat tyto typy.
- **Otevřít znovu:** orval nevygeneruje správně diskriminované sjednocení nebo odkazy mezi soubory
  a obejití je víc než malá úprava kontraktu → `openapi-typescript` + samostatný generátor zod.
- **Ověřeno (W10, 28. 11. 2026):** orval 8.48 vygeneroval všech 7 kontraktů včetně odkazů na `common.yaml` a mezi
  kontrakty (stačí povolit soubory v `parserOptions.externalRefs.allow`). Otázky a odpovědi s `_class` jsou v TS
  diskriminované sjednocení a zod je ověřuje (sjednocení větví s literálem `_class` a `type`; test odmítá smíšené
  varianty). Spouštěč otevření nenastal.

### R19 a R20 – Staging a doména: v M1 jen lokálně

Rozhodnuto odložit (rozhodnutí uživatele 28. 11. 2026, plán M1 §6). Doporučení plánu (dotaz na
univerzitu / CESNET s termínem, jinak komerční VM v EU; vlastní doména a Let's Encrypt) se v M1
neprovádí.

- **Varianty:** staging na VM provozovatele už v M1 ([ADR 0002](0002-hosting.md)); komerční VM jako
  dočasný staging; lokální prostředí „staging-like“.
- **Volba:** M1 končí nasazením prázdného modulu a shellu se dvěma remoty **release skriptem do
  lokálního compose „staging-like“** se stejnými image a postupem jako na VM (#100, #101). Skutečný
  staging, veřejná doména a certifikát vzniknou s výběrem provozovatele v **M4 s #114**.
- **Proč:** provozovatel je třetí strana a nejméně jistý článek roadmapy (ADR 0002, R-13); bez
  stagingu by se M1 zastavilo. Compose je přenositelný, takže lokální „staging-like“ ověří obraz,
  release skript a návrat k předchozí verzi stejně; chybí jen skutečná síť, TLS z veřejné CA a
  měření na cílovém stroji.
- **Důsledky:** mění bod „Pro M1 nesmí čekat na produkci“ v [ADR 0002](0002-hosting.md#důsledky)
  a úkol „Zřídit staging pro M1“ v jeho části Zbývá: staging na VM se v M1 nezřizuje. Tvar prostředí
  (compose na jednom VM) platí beze změny. k6 prahy z [`nfr.md`](../nfr.md) a měření paměti z ADR 0002 se v M1 ověřují jen
  orientačně (lokální stroj); TLS v M1 lokální CA; hlavičky (HSTS) se testují proti lokálnímu nginx.
- **Otevřít znovu:** provozovatel vybrán v #114, nebo pilot (#103) potřebuje přístup uživatelů mimo
  vývojářův stroj, nebo měření výkonu na cílovém prostředí je potřeba dřív než v M4 (např. k6 před
  řezem Assessment).

### R21 – Verze a changelog: release-please

- **Varianty:** release-please; changesets; semantic-release.
- **Volba:** **release-please** nad Conventional Commits (PR-01): jedna verze celého monorepa, PR
  s vydáním a changelogem, značka verze pro release skript (#101).
- **Proč:** jedna verze odpovídá jednomu vydání (MF-04). Changesets je určený pro nezávislé verze
  balíčků, semantic-release vydává bez PR, který jde zkontrolovat.
- **Otevřít znovu:** remoty nebo balíčky se začnou vydávat nezávisle (druhý tým, ADR 0001) →
  changesets.

### R22 – Příznaky funkcí: OpenFeature s providerem z konfigurace

- **Varianty:** OpenFeature + provider z konfigurace (proměnné prostředí / soubor vydání);
  OpenFeature + provider z Monga; flagd nebo Unleash jako služba.
- **Volba:** OpenFeature SDK na serveru i ve webu (D4, PR-02) s **providerem z konfigurace**
  ověřené schématem při startu (KD-05); web dostane hodnoty od app (jedna pravda).
- **Proč:** jednotné API od M1 dovolí později vyměnit provider bez změny kódu; flagd a Unleash jsou
  další služby, provider nad Mongem je kód navíc bez potřeby, dokud se příznak mění s vydáním.
- **Otevřít znovu:** pilot (#103) potřebuje zapnout funkci jen pro skupinu nebo přepnout příznak bez
  nasazení → provider nad Mongem (bez nové komponenty); externí služba jen s ADR.

### R23 – RUM: vlastní endpoint → ECS log

- **Varianty:** vlastní endpoint app → ECS log; Sentry / GlitchTip self-host; Grafana Faro; služba
  třetí strany.
- **Volba:** frontend posílá web-vitals a chyby přes `navigator.sendBeacon` na endpoint app
  (`/api/rum`, kontrakt vznikne v #96), app je po validaci schématem zapíše jako ECS log
  s `event.dataset: mish.rum`. Obsah podle FE-07: bez osobních údajů a cookies.
- **Proč:** žádná další komponenta ani třetí strana s daty studentů, žádný souhlas (#68, #110);
  logy už odcházejí do monitoringu (#96).
- **Důsledek:** `sendBeacon` neumí poslat hlavičku `Authorization`, endpoint proto přijímá i bez
  tokenu; musí mít limit velikosti, přísné schéma a omezení počtu požadavků (viz
  [analýza hrozeb](../security/threat-model.md)).
- **Otevřít znovu:** chyby z prohlížeče nejde rozumně třídit bez seskupování a source map (víc než
  hodina týdně na ruční procházení), nebo objem RUM přesáhne 10 % objemu logů → GlitchTip / Sentry
  self-host s ADR.

### R24 – Mutační testy: Stryker 70 % nočně

- **Varianty:** Stryker v každém PR (inkrementálně); Stryker nočně; bez mutačních testů.
- **Volba:** **Stryker** (`@stryker-mutator/vitest-runner`) nad doménovými jádry (assessment,
  quizzes, přístup v chapters, TS-04) **v noční pipeline** s prahem **70 %**; pád prahu je chyba
  noční pipeline, kterou vývojář řeší jako ostatní červený build.
- **Proč:** mutační běh nad celým jádrem trvá déle, než je rozumné čekat v PR; nočně neblokuje práci
  a pořád odhalí test, který nic neověřuje.
- **Otevřít znovu:** noční běh je červený déle než týden bez opravy (práh se nehlídá, → do PR
  s inkrementálním režimem), nebo inkrementální běh v PR trvá pod 5 minut (→ do PR); práh 70 %
  zvednout, když jádra drží přes 85 % dva milníky po sobě.

## Zvažované varianty

Varianty jsou u každého rozhodnutí výše. Společně se nezvolila jedna velká alternativa: **Nx
„se vším“** (monorepo, generátory, hranice, Module Federation pluginy, Jest/Vitest presety). Dala
by jeden nástroj místo R1, R3 a části R5, ale za cenu vazby na plugin Nx pro Rsbuild a MF, který
prototyp nepoužil, a za cenu nástroje, který další vývojář musí znát, aby rozuměl buildům.

## Důsledky

- Výběry „A nebo B“ ve [vývojových zásadách](../development-guidelines.md) (AR-03, FE-02 částečně,
  FE-09, DS-03, AS-02, TS-04, TS-07) jsou rozhodnuté tímto ADR; zásady na něj mají odkázat při
  nejbližší úpravě (W1 / #13). Nerozhodnuté zůstávají: stylelint pravidlo pro tokeny (FE-02),
  `Result` (KD-02) a knihovna odolnosti (AS-07), které určí #17 a #19 bez nového ADR, protože jde
  o knihovny uvnitř balíčku.
- Rozpočet `remoteEntry` v [`nfr.md`](../nfr.md) je změněný na 15 kB (R15); kontrolu v CI zapíná #18 (W8).
- Kontrakty: stažení souboru a SSE popisují hlavičku `Authorization` a cache (R16,
  [`docs/api/README.md`](../api/README.md), `model.yaml`).
- Katalog: otevřené otázky 10–12 a 15 jsou rozhodnuté a mají pravidla AUD-009, I18N-006, I18N-007
  ([`docs/domain-rules.md`](../domain-rules.md)).
- Analýza hrozeb a ASVS L2 ([`docs/security/`](../security/threat-model.md)) vycházejí z R16, R17,
  R23 a R9.
- Bez nové běžící komponenty: počet komponent v1 zůstává šest (ADR 0001).

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá, když se otevře ADR 0001 (služby, Kafka,
nezávislé vydávání remotů), protože většina voleb (R1, R6, R17, R21) předpokládá jedno vydání a
jeden proces.

## Zbývá

- [ ] #13: R1–R6, R24 v kostře monorepa a CI; aktualizovat odkazy ve vývojových zásadách.
- [ ] #17: R7–R10, R16 (SSE, `exp`), R17 v `@mish/service-kit`.
- [ ] #18: R5, kontrola rozpočtu R15 (MF-05) v CI. #19: R14. #20: R16 (stahování ve vieweru). #21: R11, R12, R16 (`@mish/auth`), R18.
- [ ] #96: R23 (kontrakt `/api/rum`). #101: R21, R22. #100: R19 / R20 lokální „staging-like“.
- [ ] Produkční realm bez klienta `mish-e2e` s direct grant, s politikou hesel a rotací refresh tokenu (R16 bod 1, [analýza hrozeb](../security/threat-model.md), riziko [R-23](../risks.md#registr)); rotaci vyzkoušet se dvěma záložkami (`@mish/auth` má v každé záložce vlastní řetěz tokenů, W10).

## Odkazy

- Plán M1 (28. 11. 2026): §2 doporučení R1–R24, §4 přesuny z M1, §6 rozhodnutí uživatele.
- Issues: #12, #13, #17, #18, #19, #20, #21, #76, #77, #80, #81, #94, #96, #100, #101, #103, #107,
  #109, #110, #112, #114.
- [ADR 0001](0001-stack-v1.md) (výsledek prototypu MF), [ADR 0002](0002-hosting.md),
  [vývojové zásady](../development-guidelines.md), [katalog](../domain-rules.md),
  [kontrakty](../api/README.md), [analýza hrozeb](../security/threat-model.md),
  [ASVS L2](../security/asvs-l2.md).
- OAuth 2.0 for Browser-Based Apps (IETF draft), RFC 7636 (PKCE), RFC 9111 (`Cache-Control:
  private`, `immutable` RFC 8246).
