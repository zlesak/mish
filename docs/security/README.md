# Oprávnění MISH

Kdo smí jakou akci nad jakým objektem a za jaké podmínky. Jediným zdrojem pravdy je
[`permissions.yaml`](permissions.yaml) (zlesak/mish#111). Tabulka níže je z něj vykreslená;
když se liší, platí YAML.

**Proč jedna matice.** Bez ní si každý modul oprávnění vymyslí po svém a UI skrývá jiné akce,
než server zakazuje. Matice je strojově čitelná, aby z ní šly generovat kontroly v
`@mish/service-kit` (zlesak/mish#17), pravidla pro skrývání akcí v UI a test pro každou buňku.

## Z čeho matice vychází

Rozhodnutí, která matice jen zapisuje (znovu se tu nerozhodují). Označení D1–D8 jsou rozhodnutí M0
zapsaná v issues; přehled s odkazy je v [`docs/adr/README.md`](../adr/README.md#rozhodnutí-m0).

| Rozhodnutí | Co z něj plyne v matici |
|---|---|
| #65 – realmové role `student`, `teacher`, `admin` v `realm_access.roles`, přidělené skupinami (`MISH-ucitele` → `teacher`, `MISH-spravci` → `admin`), výchozí role `student` | Tři sloupce rolí; služby čtou role jen z tokenu, změna se projeví po dalším přihlášení. Staré role `create_chapter`, `create_quiz`, `student_action` končí. |
| #119 – přístup ke kapitole = platné zpřístupnění pro studenta, jeho skupinu nebo všechny přihlášené (od–do); kurz oprávnění nenese ([ADR 0003](../adr/0003-kurzy-a-pristup.md)) | `chapter.read-granted` s podmínkou `access-grant`; kvíz dědí přes `chapter-access`; objekty `course`, `group`, `enrollment`, `access-grant`. |
| #56 – učitel vidí výsledky kvízů, které vlastní ([ADR 0006](../adr/0006-kvizy-v1.md) R49; výsledky podle kurzu #119 až v1.1, Q12) | `result.read-others`, `result.read-correct-answers`, `result.read-overview` pro `teacher` s podmínkou `quiz-owner`. |
| #121 / #111 – LTI Instructor nedává `teacher`; skupiny `moodle` nejdou ručně měnit; kurzy, skupiny, zápisy a zpřístupnění spravují vlastníci a správce | poznámka u role `teacher`, podmínka `group-manual`, cizí kurz/skupina pro učitele `deny`. |
| #80 – oprávnění před validací | `checkOrder`: role a podmínky buňky se kontrolují dřív než tvar a doménová pravidla. |
| #64 – 403 vysvětlí, jak získat roli | Zamítnutí rolí vrací `ROLE_REQUIRED` s `params.roles`, zamítnutí buňkou `NOT_PERMITTED`. |
| #82 – smazání používaného modelu blokovat | Podmínka `not-in-use` u mazání modelu, jinak `409 MODEL_IN_USE`. |
| #46, #47, #58 – koncept vidí jen učitelé, koncept kvízu nejde spustit | Akce `read-draft` a `quiz.take` jen pro publikované. |
| #113 – změnu vlastníka dělá jen `admin` | Akce `change-owner`. |
| [D1](../adr/README.md#rozhodnutí-m0) (#111) – cizí kapitolu, model a kvíz upravuje, publikuje, maže a předává jen vlastník a správce (#45 varianta B) | `*.edit-others`, `*.publish-others`, `*.delete-others`: teacher ne, admin ano; obsah bez vlastníka jen správce. |
| [D2](../adr/README.md#rozhodnutí-m0) (#65) – `admin` nezahrnuje `teacher` | Tvorba obsahu (`*.create`, `group.create`, import) jen `teacher`. |
| [D5](../adr/README.md#rozhodnutí-m0) (#119), změněno v #990 – publikování kapitoly samo nikomu nic nezpřístupní; „všem přihlášeným“ jen výslovnou volbou | `chapter.publish-*` (`publishChapter`, `unpublishChapter`), CRS-013. |
| [ADR 0005](../adr/0005-obsah-v1.md) (R27, R30, R32, R35, R36) – obsah v1 | `chapter.read-others` pro učitele `allow` (R35, Q10 u kapitol), `?version=` u `DELETE` (R36, Q8), `model.upload-file` (R30), `model.read-usage` (R27), `user.read-teachers` (R32). |
| [ADR 0006](../adr/0006-kvizy-v1.md) (R41, R44, R47, R48, R49) – kvízy v1 | `quiz.read-questions` (otázky jen učitel a správce, R41), `quiz.read-others` pro učitele `allow` (Q10 A), Q11 A v podmínce `chapter-access`, Q16 `deny`, objekt `attempt` (vlastní pokus, cizí 404), `result.*` s `quiz-owner`, správce čte výsledky s auditem (Q4). |
| [ADR 0007](../adr/0007-rozsireni-v11.md) (R55, R56, R58, R61–R64) – rozšíření v1.1 | `chapter.reading-progress` (jen vlastní postup, nepřístupná kapitola 404), `chapter.upload-image` a `chapter.read-image` (přístup přes kapitolu), Q14 B (`group.read-others` učitel `deny` 404), `group.join-by-code` (kód kontroluje modul), `user.read-students` (samostatná operace `searchStudents`), `attempt.list-own`, `quiz.list-issues`, `model.preview-impact`, `model.read-previous-tree` (od V11-9 u `downloadModelFile`); nové akce u obsluhovaných operací mají do implementace `operations: []` (fail closed). |
| [ADR 0008](../adr/0008-analytika-uceni.md) (R74, R76–R78, R80) – analytika učení | `chapter.read-reach`, `model.read-problem-areas` (učitel `owner`), `quiz.read-study-impact` (učitel `quiz-owner`), správce vše; `analytics.read-own` a `analytics.preferences-own` (`self` = pseudonym z tokenu, žádná operace nebere id uživatele); `learning-event.ingest` s tokenem (ne veřejné jako RUM); `analytics.export` jen správce, stažení jen iniciátor (`analytics.export-download`; jiný správce `403`, protože cizí operaci vidí). Cizí obsah i export je `403`, ne `404` (výklad „jako dnes“ v ADR 0008 R77). Všechny operace `x-mish-status: planned`, žádná nová akce u obsluhované operace. |
| [ADR 0009](../adr/0009-po-v1.md) (R85–R93) – Po v1 | Q10 A pro kurzy (`course.read-others` učitel `allow`), Q15 ano (`course.manage-owners` vlastník kurzu, `user.search-teachers`), Q13 ne (rozpis zpřístupnění kurzu jen na kapitoly vlastníků kurzu – pravidlo modulu, buňka `course.grant-access` bez otázky); filtr výsledků podle skupiny a kurzu jen zužuje (`result.filter-group`, cizí skupina `404` přes `result.filter-group-others` a podmínku `not-group-owner`; `result.filter-course` jen vlastník kurzu, cizí kurz `403` – zúženo po review 13. 12. 2026, jinak by filtr prozradil zpřístupnění a členství cizích skupin, S3); historie a obnova verze kapitoly jen vlastník a správce (`chapter.read-history`, `chapter.restore-version`); import do existující kapitoly jako její úprava (`chapter.import-moodle-existing`, podmínka `import-target`); heatmapa výběrů jen vlastník modelu a správce (`model.read-selection-heatmap`); kapitoly s rozbitými odkazy (`chapter.list-issues`). Nové akce u obsluhovaných operací mají `operations: []` + `contractGap`; zápisy do kurzů zůstávají `planned` (R85). |
| [ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) (R99–R106) – spolupráce na kapitolách, krok 1 (#393) a krok 2 (#394) | Q3 pro kapitoly rozhodnutá: vlastník + spolupracovníci s právem `share` (podmínka `chapter-collaborator`, žádná buňka ji nepoužívá) nebo `edit` (spoluautor, podmínky `chapter-editor`/`not-chapter-editor`: akce `chapter.edit-collaborator`, `chapter.import-moodle-existing-collaborator`, `chapter.read-history-collaborator`, `chapter.restore-version-collaborator`, `chapter.read-collaborators`; publikovat, mazat, měnit vlastníka, spravovat spolupracovníky a přímá zpřístupnění, dosah a výsledky ne, O1–O6, T-B7-15); spolupracovníky spravuje jen vlastník kapitoly a správce (`chapter.manage-collaborators`, spolupracovník `403`); rozpis zpřístupnění kurzu podle jeho zakladatele (Q13 upřesněno, R100 – pravidlo modulu u `course.grant-access`); do kurzu jen vlastní nebo sdílená kapitola (R101, `CHAPTER_NOT_SHARED` – pravidlo modulu u `course.edit-own`, správce přes `course.edit-others` jakoukoli); `user.search-teachers` i pro výběr spolupracovníka. |
| [D6](../adr/README.md#rozhodnutí-m0) (#113) – samostatné `ownerId`, `creatorId` je historický autor | Podmínka `owner` = `ownerId`; změna vlastníka mění jen `ownerId`. |
| [D7](../adr/README.md#rozhodnutí-m0) (#119) – koncept a nezpřístupněný obsah jsou pro studenta 404 | `denyAs: 404` u `*.read-others` / `*.read-draft`. |
| #117 / #123 – dlouhé operace jako `202` + `/operations/{id}` | Objekt `operation`: číst a zrušit smí ten, kdo operaci spustil, a správce; `search.reindex` a `personal-data.erase` jen správce. |

## Formát `permissions.yaml`

- **`roles`** – řádky matice: `anonymous` (bez tokenu; nesmí nic, každá operace kromě seznamu `public` vyžaduje JWT,
  AUTH-017), `student`, `teacher`, `admin`. **Role se sčítají:** uživatel ve více skupinách má
  sjednocení oprávnění. `student` má každý (výchozí role realmu), takže učitel si může vyzkoušet
  kvíz a vidí své vlastní výsledky.
- **`conditions`** – pojmenované podmínky nad objektem (`owner`, `not-owner`, `published`, `draft`,
  `self`, `access-grant`, `chapter-access`, `course-owner`, `course-visible`, `course-teacher`, `quiz-owner`,
  `chapter-owner`, `group-owner`, `group-manual`, `enrolled-self`, `initiator`, `cancellable`,
  `show-correct-answers`, `not-in-use`, `entry-role`, `not-entry-role`; od v1.1 `chapter-readable`,
  `not-chapter-readable`, `image-chapter-access`, `not-image-chapter-access`, `attempt-snapshot`; po v1
  `not-group-owner`, `import-target`; ADR 0010 `chapter-collaborator`, `chapter-editor`, `not-chapter-editor`). Dřívější
  `join-code-valid` zanikla: kód pro zápis ověřuje modul až po oprávnění (ADR 0007 R62).
- **`checkOrder`** – pořadí kontrol v modulu a odpověď při neúspěchu: 401 → 405 metoda → 415 typ těla →
  403 role → 404 → 403 buňka → 400/422 validace → 409 při zápisu. Metodu (405 s hlavičkou `Allow`, seznam
  z registrovaných tras) a typ těla (JSON operace přijímá jen `application/json`) kit kontroluje až po
  autentizaci, takže nepřihlášený nezjistí víc než 401; neznámá cesta zůstává 404 (#368). Kontrola `version` je až u zápisu, protože je
  atomická se zápisem (podmíněný `findAndReplace`, jak to od zlesak/mishappfrontend#100 dělá i
  starý systém).
- **`questions`** – otevřené otázky (Q3, Q5, Q12; Q1, Q2, Q4, Q6–Q11 a Q13–Q16 jsou rozhodnuté nebo zrušené; Q10, Q13 a Q15 pro kurzy rozhodlo [ADR 0009](../adr/0009-po-v1.md) R86, Q13 upřesnilo a Q3 pro kapitoly rozhodlo [ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) R99, R100; Q3 trvá pro modely a kvízy; Q12 zůstává odložená, R87) s možnostmi a případným předpokladem.
- **`objects.<objekt>.actions.<akce>`** – jedna akce:
  - `operations` – `operationId` z [`docs/api`](../api/README.md), které akci provádějí. Prázdný
    seznam znamená, že operace v kontraktu zatím není (`contractGap` říká proč a kde vznikne), akce patří
    k operaci, kterou aplikace už obsluhuje, a připojí ji až uvedená položka (fail closed, ADR 0007), nebo
    akce do API nepatří.
  - `cells.<role>` – buňka: `effect` je `allow`, `deny` nebo `undecided`; `when` = seznam podmínek,
    které musí platit všechny; `denyAs` = jiný status než 403 (koncept pro studenta → 404, aby
    odpověď neprozradila existenci); `question` = odkaz na otázku. **Chybějící role = `deny`.**
  - `basis` – pravidla katalogu (`docs/domain-rules.md`) a issues, ze kterých buňky plynou.
  - `change` – co se mění proti starému systému.
- Identifikátor akce je `<objekt>.<akce>` (např. `chapter.edit-others`).
- **`public`** – operace, které přijímají požadavek **bez tokenu**, každá s `method` a `path` (její jediná
  route podle kontraktu, bez `/api`), `basis` (rozhodnutí) a `mitigations` (čím je omezená). Nejsou to buňky: `anonymous` dál žádnou buňku mít nesmí (kit takovou matici
  odmítne) a veřejná operace nesmí být v žádné akci. Ve v1 jen `ingestRumEvents` (RUM přes `sendBeacon`, který
  neumí `Authorization`; [ADR 0004 R23](../adr/0004-nastroje-platformy-v1.md), T-B1-06) a `getWebFlags`
  (hodnoty příznaků pro web i před přihlášením, R22, [příznaky](../feature-flags.md)) a čtyři čtení veřejné ukázkové kapitoly
  (`getPublicSampleStatus`, `getPublicSample`, `downloadPublicSampleImage`, `downloadPublicSampleModelFile`; CH-078, #1056,
  limit po IP `zone=sample`, `Cache-Control: no-store`). Nová veřejná operace
  potřebuje rozhodnutí (ADR nebo D*) a záznam v [analýze hrozeb](threat-model.md).

**`undecided`** znamená, že issues buňku nerozhodují. Do rozhodnutí ji `@mish/service-kit` vynucuje
jako `deny` (výchozí zamítnutí) a generátor pro ni vytvoří test zamítnutí, který v názvu nese otázku
(`PERM audit.read/admin: undecided (Q5) → denied …`). Po rozhodnutí se buňka přepíše na
`allow`/`deny`, otázka se odstraní a vygenerovaný test se změní s ní.

## Vazba na kontrakty

Každá operace v `docs/api/*.yaml` nese dvě rozšíření:

- **`x-mish-roles`** – hrubá brána bez načtení objektu: role, které mají v některé akci operace
  buňku `allow` nebo `undecided` (`[]` = kterýkoli přihlášený, protože `student` má každý).
  Kdo roli nemá, dostane `403 ROLE_REQUIRED` hned na vstupu.
- **`x-mish-permission`** – akce matice, podle kterých modul rozhodne o konkrétním objektu
  (např. `updateChapter` → `chapter.edit-own`, `chapter.edit-others`).

Spectral (`.spectral.yaml`) hlídá, že obě rozšíření jsou u každé operace a mají známý tvar. Shodu
`x-mish-roles` s maticí a to, že každá operace míří na existující akci a akce zpět na operaci, ověřuje
[`scripts/security/check-matrix.sh`](../../scripts/security/check-matrix.sh) (CLI `@mish/service-kit`,
stejný kód, jaký počítá bránu rolí v aplikaci) ve workflow `.github/workflows/security-matrix.yml`;
`check-matrix-canary.sh` tam dokazuje, že kontrola na změněném `x-mish-roles` selže.

**Veřejné operace** nesou místo obou rozšíření **`x-mish-public: true`** (a `security: []`). check-matrix hlídá,
že operace s `x-mish-public` jsou přesně seznam `public` matice a nemají `x-mish-roles` ani
`x-mish-permission`, a že `method` a `path` záznamu v `public` jsou metoda a cesta operace v kontraktu. V app má
taková route `@Public('<operationId>')` na metodě (ne na třídě); start app (RouteCheck v kitu) odmítne
`@Public(op)` mimo seznam `public`, na jiné metodě nebo cestě, než říká záznam, na víc než jedné route a na
třídě controlleru (DEVCR-V4 F1), a holé `@Public()` mimo sondy `GET health`, `health/live`, `health/ready`
a `ping` (`PROBE_ROUTES`) nebo s víc cestami najednou. Spectral nevyžaduje `x-mish-roles`, `x-mish-permission`
ani odpověď `401` jen u operace s `x-mish-public: true` (výjimka po operacích, ne po souborech; hlídá
`scripts/api/spectral-canary.sh` ve workflow API lint).

## Jak matici použijí moduly, UI a testy

1. **Moduly backendu (#17).** `@mish/service-kit` načte matici při startu jako data (chybná matice =
   aplikace nenaběhne). Trasa nese `@Operation('<operationId>', { load })`; brána rolí (= `x-mish-roles`)
   a akce operace (= `x-mish-permission`) se počítají z matice, shodu s kontrakty hlídá CI. Guard
   kontroluje v pořadí `checkOrder` (401 → 405 metoda → 415 typ těla → 403 `ROLE_REQUIRED` → načtení 404 →
   buňka 403 / `denyAs` 404), validace těla až po něm, a zamítnutí zapisuje do auditu (`denied`, AUD-005). Podmínky
   `owner`/`not-owner` počítá kit z `ownerId`, ostatní dodá loader modulu; nedodaná podmínka neplatí.
   Výpisy nevracejí 403: trasa `GET` s `{ filter: true }` dostane čekající podmínky (`@ListFilter()`)
   a převede je na filtr dotazu (student dostane jen publikované a jen své výsledky). Na dotaz do Mongo je
   v API převádí jediné místo, `compileFilter` (`apps/api/src/shared/compile-filter.ts`): modul mu dá dotaz ke
   každé podmínce, kterou umí; varianta s podmínkou, kterou nezná, nebo bez podmínky nevyhovuje žádnému
   dokumentu, a to celá, takže ji NEBO ani negace neotočí v přístup; neznámá podmínka se zapíše do logu jako chyba
   (jednou za proces). Nová podmínka v `permissions.yaml` neshodí překlad, shodí test výpisů modulu. Trasa, jejíž
   operace má buňku s podmínkou a nemá ani `load`, ani `filter`, zastaví start aplikace.
2. **UI.** Stejný strážce rozhodne, zda se akce (Upravit, Smazat, Publikovat, Změnit vlastníka)
   vůbec ukáže. Skrytí v UI je pohodlí, ne ochrana; rozhoduje server.
3. **Testy.** Generátor `cellCases` / `allActionCellCases` z `@mish/service-kit` udělá z každé
   buňky případy: `allow` = povoleno, když podmínky platí, a zamítnuto, když kterákoli z nich neplatí;
   `deny` = 403 (nebo `denyAs`); `undecided` = zamítnuto; chybějící role = zamítnuto. Očekávání čte
   z buňky, ne z rozhodovacího kódu. Případ se jmenuje podle akce a role, např.
   `PERM chapter.edit-others/teacher: …`. Kit je spouští nad celou maticí; modul je spouští přes HTTP
   pro své operace a ověřuje i to, že se nic nezměnilo (AUTH-011) a že vznikl auditní záznam.
   Případ, který na úrovni operace přebije jiná akce téže operace, generátor označí (`shadowedBy`)
   a test ho vypíše jako přeskočený. Nová buňka tak bez testu nevznikne. Podmínky, které rozhoduje až
   atomický zápis (`cancellable`, `not-in-use`, krok `write` v `checkOrder`), loader pro guard uvádí jako
   splněné a modul při jejich nesplnění vrátí 409; generátor je dostane ve volbě `writeStepConditions` a
   pro případ, kterému chybí jen taková podmínka, čeká 409 (rozhodnutí W7,
   [`packages/service-kit/README.md`](../../packages/service-kit/README.md#podmínky-kontrolované-až-při-zápisu)).

## Matice

Legenda: **ano** = povoleno (za pomlčkou podmínky), ne = zakázáno (403, v závorce jiný status),
**? Qn** = nerozhodnuto, do rozhodnutí zakázáno. `anonymous` nesmí nic (není ve sloupcích); veřejné operace jsou mimo tabulku v seznamu `public`.
Podmínky (generováno ze stejné mapy jako tabulka):

- *vlastník* (`owner`) – přihlášený je vlastníkem (`ownerId`, D6)
- *cizí* (`not-owner`) – přihlášený vlastníkem není, nebo objekt vlastníka nemá
- *publikované* (`published`) – stav Publikováno
- *koncept* (`draft`) – stav Koncept
- *vlastní* (`self`) – výsledek nebo pokus patří přihlášenému
- *kvíz ukazuje odpovědi* (`show-correct-answers`) – kvíz má zapnuté ukazování správných odpovědí
- *nepoužívaný* (`not-in-use`) – model nepoužívá kapitola ani kvíz
- *role návodu* (`entry-role`) – návod je veřejný nebo uvádí roli uživatele
- *návod jiné role* (`not-entry-role`) – návod uvádí role a uživatel žádnou z nich nemá
- *zpřístupněno* (`access-grant`) – platné zpřístupnění kapitoly pro uživatele, jeho skupinu nebo všechny
- *kapitola zpřístupněna* (`chapter-access`) – kvíz patří ke kapitole, kterou uživatel smí číst (jako `chapter-readable`), nebo ke kapitole nepatří (Q11 A)
- *vlastník kurzu* (`course-owner`) – přihlášený je mezi vlastníky kurzu
- *vidí kapitolu kurzu* (`course-visible`) – uživatel smí číst aspoň jednu kapitolu kurzu (jako `chapter-readable`)
- *student mého kurzu* (`course-teacher`) – student výsledku je zapsaný v kurzu, který uživatel vlastní (ve v1 nepoužito)
- *vlastník kvízu* (`quiz-owner`) – uživatel je aktuálním (po smazání posledním) vlastníkem kvízu výsledku
- *vlastník kapitoly* (`chapter-owner`) – přihlášený vlastní kapitolu zpřístupnění
- *vlastník skupiny* (`group-owner`) – přihlášený vlastní skupinu
- *cizí skupina* (`not-group-owner`) – skupinu z filtru výsledků vlastní jiný učitel (opak `group-owner`)
- *cíl importu* (`import-target`) – import z Moodlu míří do existující kapitoly (`targetChapterId`)
- *ruční skupina* (`group-manual`) – skupina má zdroj `manual`
- *vlastní zápis* (`enrolled-self`) – zápis se týká uživatele nebo jeho skupiny
- *čte kapitolu* (`chapter-readable`) – uživatel smí kapitolu číst (jako `getChapter`)
- *nečte kapitolu* (`not-chapter-readable`) – opak `chapter-readable`
- *čte kapitolu s obrázkem* (`image-chapter-access`) – obrázek je v kapitole, kterou uživatel smí číst, nebo ho drží živá verze kapitoly,
  jejíž historii smí číst (`chapter.read-history`, #347, CH-044), nebo ho nahrál a zatím není v žádné
- *nečte kapitolu s obrázkem* (`not-image-chapter-access`) – opak `image-chapter-access`
- *snímek pokusu* (`attempt-snapshot`) – soubor staršího stromu modelu je ve snímku pokusu nebo výsledku uživatele
- *spustil ji* (`initiator`) – uživatel operaci spustil
- *jde zrušit* (`cancellable`) – operace je `queued`/`running` a zrušení dovoluje

| Akce | Operace | student | teacher | admin | Změna proti starému systému |
|---|---|---|---|---|---|
| `chapter.read-granted` | `listChapters`, `getChapter`, `getChapterSummary`, `searchChapters` | **ano** – publikované, zpřístupněno | **ano** – publikované, zpřístupněno | **ano** – publikované, zpřístupněno | Dnes vidí každou kapitolu každý přihlášený. Nově publikovanou kapitolu uvidí student až se zpřístupněním, které zvolí učitel (CRS-013, #990). |
| `chapter.read-own` | `listChapters`, `getChapter`, `getChapterSummary`, `searchChapters` | ne | **ano** – vlastník | ne |  |
| `chapter.read-others` | `listChapters`, `getChapter`, `getChapterSummary`, `searchChapters` | ne (404) | **ano** – cizí | **ano** – cizí | Nové – starý systém koncepty ani zpřístupnění nemá. |
| `chapter.create` | `createChapter` | ne | **ano** | ne |  |
| `chapter.edit-own` | `updateChapter` | ne | **ano** – vlastník | ne | Autor, který ztratil roli teacher, svůj obsah už neupraví (dnes stačí autorství, AUTH-006). |
| `chapter.edit-others` | `updateChapter` | ne | ne (cizí, kde není spoluautor) | **ano** – cizí |  |
| `chapter.edit-collaborator` | `updateChapter` (#394) | ne | **ano** – spoluautor (`edit`) | ne | Nové (ADR 0010 R106), v jakémkoli stavu, bez publikování (O1). |
| `chapter.publish-own` | `publishChapter`, `unpublishChapter` | ne | **ano** – vlastník | ne |  |
| `chapter.publish-others` | `publishChapter`, `unpublishChapter` | ne | ne | **ano** – cizí |  |
| `chapter.delete-own` | `deleteChapter` | ne | **ano** – vlastník | ne |  |
| `chapter.delete-others` | `deleteChapter` | ne | ne | **ano** – cizí |  |
| `chapter.change-owner` | `changeChapterOwner` | ne | ne | **ano** | Nové – starý systém změnu vlastníka nemá. |
| `chapter.publish-sample` | `setChapterPublicSample`, `deleteChapterPublicSample` | ne | ne | **ano** | Veřejná ukázka (CH-078). |
| `chapter.read-sample-mark` | `getChapterPublicSample` | ne | **ano** | **ano** | Která kapitola je veřejnou ukázkou (CH-078). |
| `chapter.import-moodle` | `importChapterFromMoodle` | ne | **ano** | ne |  |
| `chapter.import-moodle-existing` | – (PV-12 připojí `importChapterFromMoodle` s `targetChapterId`) | ne | **ano** – cíl importu, vlastník | **ano** – cíl importu, cizí | Nové po v1 (#52). |
| `chapter.import-moodle-existing-collaborator` | – (`importChapterFromMoodle` s `targetChapterId`, #394) | ne | **ano** – cíl importu, spoluautor | ne | Nové (ADR 0010 R106, CH-040). |
| `chapter.reading-progress` | `getChapterReadingProgress`, `updateChapterReadingProgress`, `listChapterReadingProgress` | **ano** – čte kapitolu | **ano** – čte kapitolu | **ano** – čte kapitolu | Nové ve v1.1 (#88). |
| `chapter.reading-progress-hidden` | `getChapterReadingProgress`, `updateChapterReadingProgress`, `listChapterReadingProgress` | ne (404) – nečte kapitolu | ne (404) – nečte kapitolu | ne (404) – nečte kapitolu |  |
| `chapter.upload-image` | `uploadChapterImage` | ne | **ano** | **ano** | Nové ve v1.1 – dřív data URL v obsahu kapitoly. |
| `chapter.read-image` | `getChapterImage` | **ano** – čte kapitolu s obrázkem | **ano** – čte kapitolu s obrázkem | **ano** – čte kapitolu s obrázkem | Nové ve v1.1. |
| `chapter.read-image-hidden` | `getChapterImage` | ne (404) – nečte kapitolu s obrázkem | ne (404) – nečte kapitolu s obrázkem | ne (404) – nečte kapitolu s obrázkem |  |
| `chapter.read-reach` | `getChapterReach` (AN-5) | ne | **ano** – vlastník | **ano** | Nové ve fázi 3 (ADR 0008). |
| `chapter.list-issues` | `listChapters` (`hasIssues=true`, PV-8) | ne (prázdná stránka) | **ano** – vlastník | **ano** | Nové po v1. |
| `chapter.read-history` | `listChapterVersions`, `getChapterVersion` (PV-13), `setChapterVersionLabel` (#869) | ne | **ano** – vlastník | **ano** | Nové po v1 (#54). |
| `chapter.read-history-collaborator` | `listChapterVersions`, `getChapterVersion` (#394), `setChapterVersionLabel` (#869) | ne | **ano** – spoluautor | ne | Nové (ADR 0010 R106; T-SPK-R2). |
| `chapter.restore-version` | `restoreChapterVersion` (PV-13) | ne | **ano** – vlastník | **ano** | Nové po v1 (#54). |
| `chapter.restore-version-collaborator` | `restoreChapterVersion` (#394) | ne | **ano** – spoluautor | ne | Nové (ADR 0010 R106). |
| `chapter.manage-collaborators` | `listChapterCollaborators`, `putChapterCollaborator`, `deleteChapterCollaborator` (#393) | ne | **ano** – vlastník (spolupracovník ne) | **ano** | Nové (ADR 0010 R103). |
| `chapter.read-collaborators` | `listChapterCollaborators` (#394) | ne | **ano** – spoluautor, jen ke čtení | ne | Nové (ADR 0010 O6). |
| `model.read-published` | `listModels`, `listModelsByIds`, `getModel`, `getModelSummary`, `downloadModelFile`, `downloadModelPicture` | **ano** – publikované | **ano** | **ano** |  |
| `model.read-draft` | `listModels`, `listModelsByIds`, `getModel`, `getModelSummary`, `downloadModelFile`, `downloadModelPicture` | ne (404) | **ano** – koncept | **ano** – koncept | Nové – starý systém koncepty nemá. |
| `model.create` | `createModel` | ne | **ano** | ne |  |
| `model.upload-file` | `uploadModelFile`, `uploadModelPicture` | ne | **ano** | **ano** | Nové – starý systém nahrává celý model jedním požadavkem bez kontroly. |
| `model.edit-own` | `updateModel` | ne | **ano** – vlastník | ne | Autor bez role teacher svůj model už neupraví (dnes stačí autorství). |
| `model.edit-others` | `updateModel` | ne | ne | **ano** – cizí |  |
| `model.publish-own` | `publishModel`, `unpublishModel` | ne | **ano** – vlastník | ne |  |
| `model.publish-others` | `publishModel`, `unpublishModel` | ne | ne | **ano** – cizí |  |
| `model.delete-own` | `deleteModel` | ne | **ano** – vlastník, nepoužívaný | ne |  |
| `model.delete-others` | `deleteModel` | ne | ne | **ano** – cizí, nepoužívaný |  |
| `model.change-owner` | `changeModelOwner` | ne | ne | **ano** | Nové. |
| `model.read-usage` | `getModelUsage` | ne | **ano** | **ano** | Nové – starý systém výčet ukazuje jen v hlášce odmítnutého smazání. |
| `model.preview-impact` | `previewModelImpact` | ne | **ano** – vlastník | **ano** | Nové ve v1.1. |
| `model.read-previous-tree` | `downloadModelFile` | **ano** – snímek pokusu | **ano** – snímek pokusu | **ano** – snímek pokusu | Nové ve v1.1 – dřív náhrada souborů běžícímu pokusu i výsledku scénu vzala. |
| `model.read-problem-areas` | `getModelProblemAreas` (AN-5) | ne | **ano** – vlastník | **ano** | Nové ve fázi 3 (ADR 0008). |
| `model.read-selection-heatmap` | `getModelSelectionHeatmap` (PV-9) | ne | **ano** – vlastník | **ano** | Nové po v1 (#326). |
| `quiz.read-granted` | `listQuizzes`, `getQuizSummary` | **ano** – publikované, kapitola zpřístupněna | **ano** – publikované, kapitola zpřístupněna | **ano** – publikované, kapitola zpřístupněna | Dnes vidí každý kvíz každý přihlášený. |
| `quiz.read-own` | `listQuizzes`, `getQuizSummary` | ne | **ano** – vlastník | **ano** – vlastník |  |
| `quiz.read-others` | `listQuizzes`, `getQuizSummary` | ne (404) | **ano** – cizí | **ano** – cizí | Nové – starý systém koncepty ani zpřístupnění nemá. |
| `quiz.read-questions` | `getQuiz` | ne | **ano** | **ano** | Dnes čte otázky kvízu každý přihlášený (náhled bez klíče). |
| `quiz.read-answer-key` | `getQuizWithAnswers` | ne | **ano** – vlastník | **ano** | Dnes stačí role create_quiz pro jakýkoli kvíz; nově vlastník s rolí teacher a správce. |
| `quiz.read-answer-key-others` | `getQuizWithAnswers` | ne | ne | ne |  |
| `quiz.create` | `createQuiz` | ne | **ano** | ne |  |
| `quiz.edit-own` | `updateQuiz` | ne | **ano** – vlastník | ne | Autor bez role teacher svůj kvíz už neupraví. |
| `quiz.edit-others` | `updateQuiz` | ne | ne | **ano** – cizí |  |
| `quiz.publish-own` | `publishQuiz`, `unpublishQuiz` | ne | **ano** – vlastník | ne |  |
| `quiz.publish-others` | `publishQuiz`, `unpublishQuiz` | ne | ne | **ano** – cizí |  |
| `quiz.delete-own` | `deleteQuiz` | ne | **ano** – vlastník | ne |  |
| `quiz.delete-others` | `deleteQuiz` | ne | ne | **ano** – cizí |  |
| `quiz.change-owner` | `changeQuizOwner` | ne | ne | **ano** | Nové. |
| `quiz.take` | `startQuizAttempt` | **ano** – publikované, kapitola zpřístupněna | **ano** – publikované, kapitola zpřístupněna | **ano** – publikované, kapitola zpřístupněna | Dnes jde spustit každý kvíz; nově jen publikovaný a ze zpřístupněné kapitoly. |
| `quiz.try-own` | `startQuizTrial`, `scoreQuizTrial` | ne | **ano** – vlastník | **ano** – vlastník | Nové: zkouška kvízu, nic se neukládá. |
| `quiz.try-others` | `startQuizTrial`, `scoreQuizTrial` | ne | **ano** – publikované, kapitola zpřístupněna, klíč ne; vyhodnocení jen s `showCorrectAnswers` | **ano** | Nové. |
| `quiz.list-issues` | `listQuizzes` (`hasIssues=true`; `issueCount` v běžném výpisu) | ne | **ano** – vlastník | **ano** | Nové ve v1.1. |
| `quiz.read-study-impact` | `getQuizStudyImpact` (AN-5) | ne | **ano** – vlastník kvízu | **ano** | Nové ve fázi 3 (ADR 0008). |
| `attempt.take` | `getQuizAttemptState`, `getQuizAttempt`, `saveAttemptAnswer`, `submitQuizAttempt` | **ano** – vlastní | **ano** – vlastní | **ano** – vlastní | Nové – starý systém pokus klíčuje dvojicí uživatel + kvíz a stav pokusu nevystavuje. |
| `attempt.access-others` | `getQuizAttemptState`, `getQuizAttempt`, `saveAttemptAnswer`, `submitQuizAttempt` | ne (404) | ne (404) | ne (404) |  |
| `attempt.list-own` | `listMyAttempts` | **ano** – vlastní | **ano** – vlastní | **ano** – vlastní | Nové ve v1.1. |
| `result.read-own` | `listQuizResults`, `listQuizResultStudents`, `getQuizResult`, `getQuizResultSummary` | **ano** – vlastní | **ano** – vlastní | **ano** – vlastní |  |
| `result.read-others` | `listQuizResults`, `listQuizResultStudents`, `getQuizResult`, `getQuizResultSummary` | ne | **ano** – vlastník kvízu | **ano** | Dnes vidí učitel výsledky všech kvízů (AUTH-014); nově jen kvízů, které vlastní (R49); výsledky podle kurzu v1.1 (Q12). |
| `result.read-correct-answers` | `getQuizResult` | **ano** – vlastní, kvíz ukazuje odpovědi | **ano** – vlastník kvízu | **ano** | Dnes výsledek správné odpovědi neukazuje nikomu. |
| `result.read-overview` | `getQuizResultsOverview` | ne | **ano** – vlastník kvízu | **ano** | Nové. |
| `result.filter-group` | – (rozhoduje modul po bráně: `listQuizResults`, `getQuizResultsOverview` s `groupId`, PV-5; `getQuizStudyImpact` filtr nemá – diferencování, ADR 0009 R87 dodatek) | ne | **ano** – vlastník skupiny | **ano** | Nové po v1 (#229). |
| `result.filter-group-others` | – (s `result.filter-group`, PV-5) | ne | ne (404) – cizí skupina | ne |  |
| `result.filter-course` | – (rozhoduje modul po bráně, s `courseId`, PV-5) | ne | **ano** – vlastník kurzu (cizí kurz `403`) | **ano** | Nové po v1 (#229); zúženo po review 13. 12. 2026 (S3, Q14 B). |
| `result.edit-or-delete` | – (mimo API) | nikdo | nikdo | nikdo |  |
| `course.read-visible` | `listCourses`, `getCourse` (planned, PV-3) | **ano** – publikované, vidí kapitolu kurzu | **ano** – publikované, vidí kapitolu kurzu | **ano** – publikované, vidí kapitolu kurzu | Nové ve v1 (#119); obrazovky ve v1.1 (#120). |
| `course.read-own` | `listCourses`, `getCourse` | ne | **ano** – vlastník kurzu | ne |  |
| `course.read-others` | `listCourses`, `getCourse` | ne (404) | **ano** (Q10 A) | **ano** |  |
| `course.create` | `createCourse` | ne | **ano** | ne |  |
| `course.edit-own` | `updateCourse` | ne | **ano** – vlastník kurzu (přidá jen vlastní nebo sdílenou kapitolu, ADR 0010 R101) | ne |  |
| `course.edit-others` | `updateCourse` | ne | ne | **ano** |  |
| `course.manage-owners` | `updateCourse` | ne | **ano** – vlastník kurzu (Q15) | **ano** |  |
| `course.delete` | `deleteCourse` | ne | **ano** – vlastník kurzu | **ano** |  |
| `course.grant-access` | `listCourseAccessGrants`, `createCourseAccessGrant`, `deleteCourseAccessGrant` | ne | **ano** – vlastník kurzu (rozpis jen na kapitoly, které zakladatel zpřístupnění vlastní nebo sdílí, Q13 ne, ADR 0010 R100) | **ano** |  |
| `group.read-own` | `listGroups`, `getGroup` | ne | **ano** – vlastník skupiny | **ano** |  |
| `group.read-others` | `listGroups`, `getGroup` | ne | ne (404) | **ano** |  |
| `group.create` | `createGroup` | ne | **ano** | ne |  |
| `group.edit` | `updateGroup`, `addGroupMembers`, `removeGroupMember`, `createGroupJoinCode`, `deleteGroupJoinCode` | ne | **ano** – vlastník skupiny, ruční skupina | **ano** – ruční skupina |  |
| `group.delete` | `deleteGroup` | ne | **ano** – vlastník skupiny, ruční skupina | **ano** – ruční skupina |  |
| `group.change-owner` | `changeGroupOwner` | ne | ne | **ano** – ruční skupina | Nové (#1025). |
| `group.read-membership` | `listMyGroups` | **ano** | **ano** | **ano** |  |
| `group.join-by-code` | `joinGroup` | **ano** | **ano** | **ano** |  |
| `group.sync` | – (chybí v kontraktu) | nikdo | nikdo | nikdo |  |
| `enrollment.read-own` | `listMyEnrollments` | **ano** – vlastní zápis | **ano** – vlastní zápis | **ano** – vlastní zápis |  |
| `enrollment.manage` | `listEnrollments`, `createEnrollment`, `deleteEnrollment` | ne | **ano** – vlastník kurzu | **ano** |  |
| `access-grant.manage` | `listChapterAccessGrants`, `createChapterAccessGrant`, `deleteChapterAccessGrant` | ne | **ano** – vlastník kapitoly | **ano** | Nové ve v1 (#119). |
| `operation.read-own` | `listOperations`, `getOperation`, `streamOperationEvents` | **ano** – spustil ji | **ano** – spustil ji | **ano** – spustil ji | Nové ve v1 – starý systém dlouhé operace dělá synchronně. |
| `operation.read-others` | `listOperations`, `getOperation`, `streamOperationEvents` | ne (404) | ne (404) | **ano** |  |
| `operation.cancel-own` | `cancelOperation` | **ano** – spustil ji, jde zrušit | **ano** – spustil ji, jde zrušit | **ano** – spustil ji, jde zrušit |  |
| `operation.cancel-others` | `cancelOperation` | ne (404) | ne (404) | **ano** – jde zrušit |  |
| `search.reindex` | `reindexSearch` | ne | ne | **ano** | Nové ve v1. |
| `user.read-teachers` | `listUsers` | ne | ne | **ano** | Nové ve v1. |
| `user.read-people` | `searchPeople`, `getPerson` | ne | ne | **ano** | Nové (#1061): hledání osoby a její údaje; otevření cizí osoby se audituje (AUD-013). |
| `user.read-person-access` | `getPersonAccess` | ne | ne | **ano** | Nové (#1061): co osoba může otevřít a proč; zobrazení cizí osoby se audituje (AUD-014). |
| `user.read-students` | `searchStudents` | ne | **ano** | **ano** | Nové ve v1.1. |
| `user.search-teachers` | `searchTeachers` (PV-3) | ne | **ano** | **ano** | Nové po v1; i pro výběr spolupracovníka kapitoly (ADR 0010 R103). |
| `documentation.read` | `listDocsGuides`, `getDocsGuide`, `getDocsImage` | **ano** – role návodu | **ano** – role návodu | **ano** – role návodu | Starý systém filtruje návody na serveru podle rolí; M2-13 je měl jako statické soubory. |
| `documentation.read-other-roles` | `listDocsGuides`, `getDocsGuide`, `getDocsImage` | ne (404) – návod jiné role | ne (404) – návod jiné role | ne (404) – návod jiné role |  |
| `documentation.edit` | – (mimo API) | nikdo | nikdo | nikdo |  |
| `learning-event.ingest` | `ingestLearningEvents` (planned, AN-7) | **ano** | **ano** (záznam zahozen, AN-012) | **ano** (záznam zahozen) | Nové ve fázi 3 (ADR 0008). |
| `analytics.read-own` | `getMyLearningSummary` (AN-6), `getMyLearningData` (planned, AN-8) | **ano** – vlastní | **ano** – vlastní | **ano** – vlastní | Nové ve fázi 3. |
| `analytics.preferences-own` | `updateMyLearningPreferences` (planned, AN-8) | **ano** – vlastní | **ano** – vlastní | **ano** – vlastní | Nové ve fázi 3. |
| `analytics.export` | `startLearningExport` (AN-9) | ne | ne | **ano** | Nové ve fázi 3. |
| `analytics.export-download` | `downloadLearningExport` (AN-9) | ne | ne | **ano** – spustil ji (jinak 403) | Nové ve fázi 3. |
| `analytics.read-use-summary` | `getUseSummary` | ne | ne | **ano** | Nové (#1061): anonymní souhrn užívání; počty lidí na desítky a od 10 (AN-072). |
| `audit.read` | – (mimo API) | ne | ne | **? Q5** |  |
| `personal-data.erase` | `requestPersonalDataErasure` | ne | ne | **ano** |  |
| `personal-data.export-own` | – (mimo API) | nikdo | nikdo | nikdo |  |

Akce bez operace jsou v matici dopředu, aby je řezy fáze 2 (#120) dostaly s hotovým pravidlem; operace se
do kontraktu přidá s nimi (validace F05). Operace modelů a kapitol z M2 (#46, #47, #113) doplnila položka M2-1
([ADR 0005](../adr/0005-obsah-v1.md)), operace kvízů, pokusů a výsledků z M3 (#56, #58, #113) položka M3-1
([ADR 0006](../adr/0006-kvizy-v1.md)), operace v1.1 (postup čtení, obrázky, skupiny s kódem, hledání studentů,
vlastní pokusy, náhled dopadů) položka V11-1 ([ADR 0007](../adr/0007-rozsireni-v11.md)); dokud je položky vlny 2–4
neimplementují, nesou v kontraktu `x-mish-status: planned`. Operace analytiky učení (fáze 3) doplnila položka AN-1 ([ADR 0008](../adr/0008-analytika-uceni.md)); nesou
`x-mish-status: planned` a jmenují položku AN-5…AN-9, která je implementuje. Operace Po v1 (kurzy, hledání učitelů,
historie verzí kapitoly, heatmapa výběrů) doplnila položka PV-1 ([ADR 0009](../adr/0009-po-v1.md)); nesou `x-mish-status:
planned` a jmenují položku PV-3, PV-9 nebo PV-13; zápisy do kurzů zůstávají `planned` (R85).

## Otevřené otázky

Buňky `undecided` a předpoklady. Rozhodnutí se zapíše do issue, pak do `permissions.yaml`.

| # | Otázka | Možnosti / předpoklad | Buňky |
|---|---|---|---|
| Q3 | Má v1 spoluvlastníky obsahu („případně spoluvlastní“, #111)? | Pro kapitoly rozhodnuto ([ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) R99): jeden vlastník a spolupracovníci `share`/`edit`. Předpoklad pro model a kvíz: jeden vlastník; kurz má seznam vlastníků (#119). | podmínka `owner`, `chapter-collaborator` |
| Q5 | Kdo čte auditní stopu a kde? V aplikaci na to není obrazovka ani operace. (#17, #96) | – | `audit.read` (admin) |
| ~~Q1, Q2, Q6, Q9~~ | Rozhodnuto: Q1 = D1 (cizí obsah jen vlastník a správce), Q2 = D2 (admin ≠ teacher), Q6 = D7 (404), Q9 = D6 (`ownerId`). | – | – |
| ~~Q7~~ | Zrušena: pořadí kapitol je v kurzu (#119), mění ho vlastník kurzu (`course.edit-own`). | – | – |
| ~~Q4, Q11, Q16~~ | Rozhodnuto ([ADR 0006](../adr/0006-kvizy-v1.md) R49): Q4 správce čte všechny výsledky jen ke čtení s auditem; Q11 A publikovaný kvíz bez kapitoly vidí a spustí každý přihlášený; Q16 klíč cizího kvízu učitel nečte. | – | `result.*` (admin), `chapter-access`, `quiz.read-answer-key-others` |
| ~~Q8~~ | Rozhodnuto ([ADR 0005](../adr/0005-obsah-v1.md) R36): `DELETE` ověřuje `version` (`?version=`, `409 VERSION_CONFLICT`). | – | `*.delete-*` |
| ~~Q10~~ | Rozhodnuto, varianta A: učitel vidí všechny kapitoly ([ADR 0005](../adr/0005-obsah-v1.md) R35), kvízy bez klíče ([ADR 0006](../adr/0006-kvizy-v1.md) R49) a kurzy ([ADR 0009](../adr/0009-po-v1.md) R86). | – | `chapter.read-others`, `quiz.read-others`, `course.read-others` (teacher) |
| Q12 | Vidí učitel všechny výsledky studentů svého kurzu, nebo jen u kvízů z kapitol kurzu? (#56, #119) | Návrh: jen kvízy z kapitol kurzu. **Odloženo** s kurzy (ADR 0006 R49) a dál po Po v1: výsledky podle kurzu jsou jen filtr (`result.filter-course`, [ADR 0009](../adr/0009-po-v1.md) R87); učitel vidí výsledky kvízů, které vlastní (`quiz-owner`). | žádná (podmínka `course-teacher`) |
| ~~Q13~~ | Rozhodnuto ([ADR 0009](../adr/0009-po-v1.md) R86), ne: vlastník kurzu nezpřístupní kapitolu bez souhlasu jejího vlastníka (D1). Upřesněno [ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) R100: zpřístupnění kurzu se rozepíše na kapitoly, které jeho zakladatel vlastní nebo na nich má `share`/`edit` (zpřístupnění založené správcem na všechny). Pravidlo rozpisu v modulu, ne podmínka buňky. | – | `course.grant-access` (teacher) |
| ~~Q14~~ | Rozhodnuto ([ADR 0007](../adr/0007-rozsireni-v11.md) R61, varianta B): učitel vidí jen své skupiny, cizí skupina je pro něj `404`; správce všechny. | – | `group.read-others` (teacher `deny` 404) |
| ~~Q15~~ | Rozhodnuto ([ADR 0009](../adr/0009-po-v1.md) R86), ano: vlastník kurzu přidává a odebírá spoluvlastníky (`searchTeachers`), posledního odebrat nejde. | – | `course.manage-owners` (teacher), `user.search-teachers` |

## Jak matici změnit

1. Změna oprávnění začíná v issue (rozhodnutí), ne v kódu.
2. Upravit `permissions.yaml` a, pokud se mění operace, `x-mish-roles` / `x-mish-permission`
   v `docs/api/*.yaml`; Spectral musí zůstat zelený.
3. Přegenerovat tabulku v tomto souboru a upravit pravidla AUTH-* v
   [`docs/domain-rules.md`](../domain-rules.md), která se změnou souvisejí.
