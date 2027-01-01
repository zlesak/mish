# packages/

Sdílené knihovny monorepa.

- `service-kit/` (`@mish/service-kit`, #17): společné jádro backendu – JWT a matice oprávnění, `Result` / `Problem`,
  ověřená konfigurace, logy ECS a audit, health, odolnost a asynchronní jádro (outbox, fronta úloh, `Idempotency-Key`,
  krok clamd); `@mish/service-kit/testing` dává testům `ciMs` a `ciTimeouts` (TS-08). Jen pro backend.
- `i18n/` (`@mish/i18n`, #109, #76): katalog textů (i18next + ICU, jmenné prostory po remotech načítané líně, `cs`,
  `en`, pseudo-locale `cs-XA`), texty kódů chyb `ProblemCode`, formáty čísel a dat přes `Intl` a filtry podle dne;
  kontrola `check:i18n`. Sdílený singleton MF. Návod: [`docs/i18n.md`](../docs/i18n.md).

- `tokens/` (`@mish/tokens`, #19, FE-09): design tokeny v jedné definici (Style Dictionary), generované CSS
  proměnné (světlý i tmavý režim), TS a dokumentace `generated/TOKENS.md`; testy hlídají shodu s definicí a kontrast
  textových párů (WCAG). Mění se jen `src/*.json`, pak `pnpm --filter @mish/tokens generate`.
- `ui/` (`@mish/ui`, #19, #66): design system nad React Aria Components – primitiva a vzory (hlavička, patička,
  šablona stránky). **Jeden vstupní bod na komponentu** (`@mish/ui/button`, `@mish/ui/dialog`, …), každý je
  samostatný singleton MF, který poskytuje jen shell; remoty ho jen konzumují. Shell načte jednou
  `@mish/ui/global.css` (tokeny, reset). Storybook, axe ve světlém i tmavém režimu, vizuální regrese.
  Komponenty obsahu (M2): `filter-bar` (lišta filtrů výpisů, stav v URL přes `useFilterState`), `date-field`,
  `checkbox`, `chip`, `file-list`, `drop-zone`, `progress`, `check-panel`, `select-dialog`; kromě `select-dialog`
  stojí na nativních prvcích (bez React Aria), aby se výpis s lištou filtrů vešel do limitu 270 kB sdíleného JS. Pole
  panelu Filtry vykresluje lišta jen při otevřeném panelu, takže je výpis může načítat líně (`React.lazy`).
  **Na výpisu nikdy neimportovat `@mish/ui/date-field` (ani `menu`, `dialog`, `text-field`, komponenty nahrávání)
  staticky:** při prvním načtení smí výpis stáhnout jen `listingFirstLoadUiEntries` z `@mish/mf-config/checks`; e2e výpisů to ověří
  `unexpectedListingUiEntries(uiEntriesIn(requested))`. Stavy souborů
  oznamuje `FileList` ve vlastním live regionu; hlášky o celém formuláři (průběh kontroly, nedostupný antivir) dává
  stránka (`notification`).
  **Líně načítané části** se píší přes `lazyRetry` a `LazySection` / `LazyDialog` z `@mish/ui/notification`, ne přes
  `React.lazy`: nedorazí-li kód, stojí místo části zpráva s opakováním a zbytek stránky funguje. Otázka před odchodem
  se bez kódu dialogu zeptá přímo ve zprávě (`question`); dialog, který přichází dlouho, se po chvíli ohlásí
  (Escape ho vzdá). Zprávy nad stránkou a toasty se skládají nad sebe (CSS
  anchor positioning). Líné stránky a části shellu mají místo ní `lazyOr` (`apps/shell/src/errors/PartFailed.tsx`)
  s obnovením stránky, aby `notification` nebyla v prvním načtení každé routy.

- `quiz-core/` (`@mish/quiz-core`, #26, #27, ADR 0006 R40–R45, R50): jádro kvízů jako čisté funkce bez I/O (AR-05).
  Hlavní vstup (prohlížeč i server): typy, limity R42 (`QUIZ_LIMITS`), `normalizeQuiz` (id otázek podle QZ-025…027,
  `itemId` přiděluje server – zachová jen id uložené verze téže otázky, R41), `validateQuiz` s `pointer` a číslem
  otázky (QZ-011), kontrola odkazů a publikování (R43), `maxScore`. **Jen server:** `@mish/quiz-core/attempt`
  (snímek s klíčem, míchání a písmena, studentský tvar bez klíče, kontrola odpovědi) a `@mish/quiz-core/grading`
  (`grade`, `resultView` s whitelistem polí, R47). Remoty a shell je importovat nesmí (S4, ESLint + mutanty v
  `tools/guards`). Mutační testy lokálně: `pnpm --filter @mish/quiz-core mutation` (Stryker, R53, práh 80 %).

- `3d-viewer/` (`@mish/3d-viewer`, #20): 3D scéna (Three.js) jako React komponenta `ModelViewer` – modely a textury
  přes props, výběr oblastí jako události (kliknutím i z comboboxu oblastí s hledáním z klávesnice), ovládání kamery z
  klávesnice, průběh načítání se zrušením, chyba s opakováním a náhradní zobrazení bez WebGL 2. Soubory stahuje
  `fetch` s hlavičkou `Authorization` (R16), odchod ze stránky stahování zruší. Sdílený singleton MF spolu s `three`
  (peer dependency, stejná přesná verze ve shellu i remotech). Texty v jmenném prostoru `viewer` katalogu
  `@mish/i18n`. Storybook s axe a kontrolou, že WebGL model opravdu vykreslí.

- `auth/` (`@mish/auth`, #21, #81, ADR 0004 R16): přihlášení OIDC Authorization Code + PKCE (`OidcClient` z
  `oidc-client-ts`), tokeny jen v paměti, obnova tokenu minutu před vypršením, obnova relace po načtení stránky ve
  skrytém rámu (`prompt=none`), odhlášení, role jen z `realm_access` (D2), `useAuth`, `authFetch` (hlavička
  `Authorization` a `X-Request-Id`) a `getAccessToken`. Když relace vyprší uprostřed práce, požadavky počkají na nové
  přihlášení v okně a zopakují se (shell ukáže dialog, stránka zůstane). Sdílený singleton MF, poskytuje ho jen shell
  (`configureAuth` + `startAuth` v `bootstrap`).
- `api-client/` (`@mish/api-client`, #21, ADR 0004 R18, DS-03): klient API generovaný orvalem z `docs/api/*.yaml`,
  jeden vstupní bod na modul (`@mish/api-client/quizzes`: typy, funkce, hooky TanStack Query;
  `@mish/api-client/quizzes/zod`: schémata zod), požadavky přes `authFetch`, chyby jako `ApiError` ve tvaru `Problem`
  (`ProblemCode`), průběh operací přes SSE (`followOperation`, pravidla události `closed`) a `queryDefaults` – výchozí
  volby `QueryClient` shellu (#410): `retryUnlessRefused` neopakuje 4xx kromě 408/429 (ani 401), 5xx a chybu sítě
  ano. Chybu pozná podle tvaru `Problem`, ne přes `instanceof`. Není singleton: remote si přibalí jen svůj modul.
  Po změně kontraktu `pnpm --filter @mish/api-client generate`; `check:generated` (v `lint`) shodí build, když
  vygenerovaný kód neodpovídá kontraktům.
- `flags/` (`@mish/flags`, D4, PR-02, R22): typovaný seznam příznaků funkcí, provider OpenFeature z konfigurace
  (`FEATURE_FLAGS`, ověřená při startu) pro server (`@mish/flags/server`) a web (`@mish/flags/web`:
  `initWebFlags` načte `GET /api/flags` s časovým limitem 3 s, hook `useFlag` překreslí i po pozdním načtení,
  při chybě výchozí hodnoty). Web se načítá na každé routě, proto test hlídá velikost (≤ 9 000 B gzip, dnes
  8 530 B). Přehled: [`docs/feature-flags.md`](../docs/feature-flags.md). Shell ho inicializuje při startu
  (`apps/shell/src/bootstrap.tsx`) a je sdílený singleton MF.
- `rum/` (`@mish/rum`, FE-07, R23): web-vitals a chyby z prohlížeče jako malé dávky přes `navigator.sendBeacon`
  na `POST /api/rum`, bez osobních údajů a cookies (`@mish/rum/privacy`: uzavřené formáty – šablona routy, verze
  vydání, třída chyby – a čištění textu chyby; sdílí ho i app). Načítá se na každé routě, proto test hlídá
  velikost (≤ 5 000 B gzip, dnes 4 601 B).
  Shell ho spouští v `apps/shell/src/observability/rum.ts`; zda sbírá, řídí příznak funkce (`@mish/flags`).
  `@mish/rum/failure`: událost na `window`, kterou shellu hlásí svá selhání `@mish/3d-viewer` a `LazySection`
  z `@mish/ui` (kód líně načítané části nedorazil); jen druh, třída chyby a HTTP status.
- `learning/` (`@mish/learning`, ADR 0008 R78, AN-046): sběrač učebních událostí v prohlížeči – čas v podkapitolách,
  zobrazení modelů a výběry oblastí sbírá v paměti a posílá nejvýš jednou za 30 s a při skrytí stránky (`fetch` s
  `keepalive` a tokenem) na `POST /api/learning-events`. Sběrač je líný chunk, který se načte jen se zapnutým příznakem
  `analytics.client` a bez námitky studenta; shell importuje jen malý vstup `@mish/learning/signal` (oznámení námitky).
  Přibalí si ho remoty `chapters`, `models` a `quizzes` (není sdílený modul MF); test hlídá velikost sběrače (≤ 3 000 B gzip).
- `model-files/` (`@mish/model-files`, #23, #43, #44, #46, ADR 0005 R30): soubory modelu jako data – typ souboru podle
  obsahu, pravidla stromu souborů (FILE-001…005, FILE-013, MOD-001), **přísný parser CSV oblastí** (FILE-010; chybné
  řádky hlásí s číslem), přiřazení CSV k textuře (FILE-012), textury a oblasti modelu, kontrola OBJ a bezpečná jména
  souborů. Čistý TypeScript pro prohlížeč i server; je to brána nahrávání (shovívavý parser scény v `3d-viewer` je
  oddělený schválně).
- `content/` (`@mish/content`, #25, #49, #50, #74, R33, R34): obsah kapitoly jako data – typy dokumentu ve tvaru Editor.js
  (editor kapitol je Tiptap) pro bloky v1, **jeden whitelist inline HTML** pro server i prohlížeč (`sanitizeInline`, `parseInline`), text pro
  hledání (`extractText`, bez diakritiky), osnova podle id bloku (`buildOutline`), kontrola kapitoly jako čistá funkce
  (`checkChapter`, kódy nálezů s `blockId`). `@mish/content/schema`: schéma zod/mini a `parseContent` (chyby
  `CONTENT_INVALID` s ukazatelem) pro server a editor. `@mish/content/react`: renderer pro čtení bez
  `dangerouslySetInnerHTML`. Jádro a renderer jsou sdílené moduly MF, stahují se jen na routách s obsahem; test hlídá
  velikost (≤ 15 000 B gzip, dnes 7 386 B). Hranice B7 v [analýze hrozeb](../docs/security/threat-model.md).

- `course-context/` (`@mish/course-context`, #381): co sdílí čtečka kapitol (remote `chapters`) a stránky kurzů (remote
  `courses`): klíč `?course=` (`COURSE_PARAM`), paměť kurzu kapitoly pro kartu (`sessionStorage`), prefix klíče dotazu
  průběhu čtení kurzu (`COURSE_PROGRESS_KEY`, čtečka ho po zápisu průběhu zneplatní, #389) a odkazy mezi oběma remoty
  (`courseHref`, `chapterInCourseHref`; základní cesty hlídá test shellu proti `remotes.ts`). Čisté TS bez závislostí,
  přibalí si ho každý z obou remotů (není sdílený modul MF).
- `access/` (`@mish/access`, #381): formulář „Přidat zpřístupnění“ (`@mish/access/form`, líný chunk, jmenný prostor
  `access`) pro zpřístupnění kapitoly i kurzu a jeho pomůcky (`useStudentSearch`, `isSearchable`, `useGroupSearch`,
  `intervalToUtc`), které používá i publikování kapitoly a členové skupiny. Odkaz „Založit skupinu“ dostane formulář
  jako `groupsHref` (skupiny jsou stránky remotu `chapters`). Přibalí si ho remote, který ho použije (není sdílený
  modul MF).
- `remote-kit/` (`@mish/remote-kit`, #551): co remoty kolem svých dat dělají stejně: kdo se dívá
  (`./viewer`: `useViewer`, `managesOwned`), stránka jen pro přihlášené (`./sign-in-gate`: `SignInGate`), stav a
  stránka z URL výpisu a zapamatovaná volba Moje / Vše (`./listing`), tělo stránek se seznamem (`./use-listing`:
  `useListing`, `useSeenAuthors`, `filterChips`; `./listing-body`: `ListingBody`) a postup změny vlastníka (`./owner-change`:
  `useOwnerChange`, ztracená odpověď, přečtení stavu, konflikt). Texty, filtry, volání API, řádky seznamu a dialogy zůstávají v
  remotech. Přibalí si ho každý remote, který ho použije (není sdílený modul MF).

## Konvence

- **Jméno a složka:** `packages/<jméno>` → balíček `@mish/<jméno>`, `"private": true`, verze `0.0.0` (vydává se celé
  monorepo jednou verzí, MF-04).
- **Skripty**, které spouští Turborepo z kořene (`pnpm turbo run lint typecheck test build`): `lint` (`eslint .`,
  u CSS i `stylelint`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `build` jen pokud balíček něco vydává.
  Chybějící skript Turborepo přeskočí.
- **TypeScript:** `tsconfig.json` rozšiřuje `../../tsconfig.base.json` (KD-01, `strict`). Frontendové balíčky jako
  `apps/shell` (`moduleResolution: Bundler`, `jsx: react-jsx`), backendové jako `apps/api` (`NodeNext`, dekorátory).
- **Veřejné API** je jen `src/index.ts` (pole `exports` v `package.json`), u `@mish/ui` vstupní body komponent. Do
  vnitřku jiného balíčku se nesahá.
- **Závislosti:** přesné verze (bez `^`), `workspace:*` mezi balíčky. Balíček nesmí importovat z `apps/`
  (FE-01, hlídá `eslint-plugin-boundaries` v kořenovém `eslint.config.js`).
- **Sdílené singletony MF** (MF-01: `react`, router, TanStack Query, `@mish/ui`, `@mish/i18n`, `@mish/auth`,
  `@mish/3d-viewer`, `three`, `@mish/content`, `@mish/flags/web`): když balíček přibude mezi singletony, zapíše se do `tools/mf-config/index.js` a do
  `dependencies` shellu i každého remotu ve stejné verzi (kontroluje `tools/guards`).
- **Texty** jen z katalogu `@mish/i18n` (FE-06), **CSS** jen z tokenů (FE-02); hlídá ESLint a stylelint.
