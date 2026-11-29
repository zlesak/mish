# Katalog doménových pravidel

Seznam pravidel, která nový systém přebírá ze starého (`zlesak/mishappfrontend`, větev `main`, commit
`943aae4`). Je to specifikace pro Vitest testy nových služeb: **každé pravidlo se má stát jedním testem
dřív, než vznikne implementace** (epic #1, issue #7).

## Jak katalog číst

**Zdroj pravidel.** Pravidla jsou vytažená z Java testů (`src/test/java`), z doménového kódu
(`backend`, `domain`, `services`, `api`), z commitů a z otevřených issues starého repa. Každé pravidlo
odkazuje na místo, kde je jeho chování vidět. Pravidla, která ve starém systému nikdo netestuje, jsou
označená; jejich zdrojem je kód.

**Identifikátor.** `<DOMÉNA>-<číslo>`, např. `ASM-012`. Čísla se nepřečíslovávají: zrušené pravidlo
zůstane v tabulce se stavem „zrušeno“, nové dostane další volné číslo.

| Prefix | Doména |
|---|---|
| `MOD` | Model (3D modely a jejich textury) |
| `FILE` | Soubory modelů: úložiště (GridFS), stahování, CSV oblastí |
| `CH` | Kapitola (obsah, vazby na modely, import z Moodle) |
| `QZ` | Kvíz – tvorba a validace zadání |
| `ASM` | Assessment – pokus, časovač, hodnocení, výsledky |
| `SRC` | Vyhledávání, filtry, stránkování výpisů |
| `AUTH` | Přihlášení, role, oprávnění |
| `CRS` | Kurzy, skupiny, zápisy a zpřístupnění kapitol (nové ve v1, zlesak/mish#119) |
| `OPS` | Asynchronní operace a idempotence zápisů (nové ve v1, zlesak/mish#117, #123) |
| `AUD` | Auditní stopa a logování |
| `NAV` | Navigace a chybové stavy |
| `DATA` | Perzistence a převod dat |
| `I18N` | Texty a formátování |
| `DOC` | Dokumentace (nápověda) podle rolí |

**Stav.**

- `platí` – chování starého systému, pokryté testem, který je uvedený ve zdroji.
- `platí, netestováno` – chování je v kódu, ale žádný test starého systému ho nehlídá.
- `bug ve starém systému` – v tabulce je **zamýšlené** pravidlo; starý systém se chová jinak (odkaz na
  issue). Test v novém systému ověřuje zamýšlené chování.
- `změna ve v1` – nový systém se **záměrně** chová jinak než starý, protože to rozhodlo issue uvedené
  ve zdroji (např. role podle zlesak/mish#65, výsledky podle #111). V tabulce je chování nového
  systému; jak se choval starý, říká zdroj nebo poznámka „dnes …“.
- `nové ve v1` – pravidlo nemá ve starém systému obdobu (nová doména nebo funkce); zdrojem je
  rozhodnutí v issue nebo ADR.
- `neplatí (bez migrace, D8)` – pravidlo se týká jen převodu dat starého systému; nový systém startuje
  bez nich (rozhodnutí D8, [#11](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576)). Zůstává kvůli dohledání, test se nepíše.
- `nerozhodnuto` – chování starého systému je známé, ale nový systém ho má změnit a rozhodnutí chybí
  (odkaz na otázku v [`docs/security/README.md`](security/README.md)). Test se nepíše, dokud není
  rozhodnuto; do té doby modul akci zamítne.

Označení D1–D8 ve zdrojích jsou rozhodnutí M0 zapsaná v issues (D1 #111, D2 #65, D5 a D7 #119,
D6 #113, D8 #11); přehled s odkazy je v [`docs/adr/README.md`](adr/README.md#rozhodnutí-m0).

**Převod na test.** Jedno pravidlo = jeden `it()`; název testu začíná identifikátorem:

```ts
it('ASM-021: více správných odpovědí se porovnává jako množina', () => {
  const graded = grade(quiz([mc('q1', 1, [0, 1, 2])]), [mcSubmission('q1', [2, 1, 0])]);
  expect(graded.totalScore).toBe(1);
});
```

**Druhy chyb.** Starý backend hází tři druhy výjimek; nový systém je má převést na HTTP stavy tak, jak to
už dnes dělá `ModelDownloadController`:

| Starý systém | Význam | Nový systém |
|---|---|---|
| `BackendException.Validation` | vstup odmítnut, nic se neuložilo | 400 |
| `BackendException.NotFound` | odkazovaná entita neexistuje | 404 |
| `BackendException.Forbidden` | uživatel nesmí | 403 |
| `BackendException.Conflict` (od zlesak/mishappfrontend#100) | entita se mezitím změnila | 409 |

Přesný status (400 vs. 422) a strojový kód chyby (`code` + `params`, zlesak/mish#109) určuje tabulka
chyb v [`docs/api/README.md`](api/README.md); test ověřuje `code`, ne text.

České hlášky jsou v příkladech uvedené pro dohledání ve starém kódu. Test má ověřovat druh chyby
a **co** je špatně (která otázka, který soubor). Přesné znění je závazné jen tam, kde je pravidlo o znění
(např. `QZ-011`).

**Konvence v příkladech.** Indexy jsou od nuly, pokud není řečeno jinak. `alice` je učitelka (skupina
`MISH-ucitele`), `bart` student, `carol` správkyně (skupina `MISH-spravci`, bez role učitele); realm
[`infra/keycloak/realm-mish.json`](../infra/keycloak/realm-mish.json). `now` je okamžik volání.

## Pokrytí

| Doména | Pravidel | Z toho bug ve starém systému | Přečtené testové třídy starého systému |
|---|---:|---:|---|
| Model (`MOD`) | 18 | 1 | 4: `ModelBackendServiceTest`, `ModelServiceTest`, `QuickModelEntityTest`, `ModelListingDataParserTest` |
| Soubory (`FILE`) | 22 | 1 | 5: `FileStorageServiceTest`, `ModelDownloadControllerTest`, `ModelFileUrlTest`, `TextureMapHelperTest`, `ModelUploadFormKaribuTest` |
| Kapitola (`CH`) | 29 | 1 | 5: `ChapterBackendServiceTest`, `ChapterServiceTest`, `ChapterEntityTest`, `LinkTextAuditTest`, `MoodleZipParserTest` |
| Kvíz – tvorba (`QZ`) | 33 | 0 | 5: `QuizAuthoringValidatorTest`, `QuizBackendServiceTest`, `QuizEditorBackendContractTest`, `QuestionEditorsTest`, `QuizServiceTest` |
| Assessment (`ASM`) | 45 | 1 | 11: `QuizGradingServiceTest`, `QuizAttemptServiceTest`, `QuizResultBackendServiceTest`, `QuizApiClientTest`, `QuizTimerComponentTest`, `QuizPlayerComponentTest`, `QuestionRendererComponentsTest`, `QuizResultDetailCardComponentTest`, `QuizQuestionResultCardComponentTest`, `QuizScoreCardComponentTest`, `QuizViewsKaribuTest` |
| Vyhledávání (`SRC`) | 20 | 2 | 5: `FullTextSearchServiceTest`, `ListingQueriesTest`, `FilterParametersTest`, `ListingToolbarTest`, `ChapterListingViewKaribuTest` |
| Oprávnění (`AUTH`) | 25 | 0 | 3 + 4 e2e: `CurrentUserProviderTest`, `SecurityConfigTest`, `LogoutControllerWebMvcTest`; `e2e/auth-role-guard`, `student-no-teacher-routes`, `student-access`, `public-routes` |
| Kurzy a přístup (`CRS`) | 13 | 0 | 0 (nová doména, zdroj: zlesak/mish#119, ADR 0003) |
| Asynchronní operace (`OPS`) | 7 | 0 | 0 (nová doména, zdroj: zlesak/mish#117, #123) |
| Audit (`AUD`) | 9 | 1 | 0 vlastních (audit ověřuje `QuizBackendServiceTest`, započtený u `QZ`) |
| Navigace (`NAV`) | 4 | 2 | 3: `ErrorViewsTest`, `ChapterDetailViewKaribuTest`, `ModelDetailViewKaribuTest` |
| Data (`DATA`) | 4 | 2 | 0 (zdroj: issue #96, `docs/backend-migration.md`) |
| Texty (`I18N`) | 7 | 2 | 2: `CustomI18NProviderTest`, `DateFormaterTest` |
| Dokumentace (`DOC`) | 7 | 0 | 2: `DocumentationServiceTest`, `DocumentationEntryTest` |
| **Celkem** | **243** | **13** | **45 tříd ze 117 souborů v `src/test/java`** + 4 e2e specy |

Zbylé testové soubory pokrývají vykreslování Vaadin komponent (tlačítka, dialogy, rozvržení, přístupnost
prvků), testovací podporu a e2e infrastrukturu; doménové pravidlo v nich není, nebo je zachycené přes
třídy výše. Kde se UI test týká doménového pravidla (co je „zodpovězeno“, kdy se odešle, kdy se
zobrazí stránkování), je uvedený.

---

## Model (`MOD`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| MOD-001 | Kořen popisu nahrávaných souborů musí být 3D model. | kořen `t.jpg` s rolí `MAIN_TEXTURE` → Validation „Kořenový soubor musí být 3D model.“, nic se neuloží | `ModelBackendServiceTest#rejectsAnUploadWhoseRootIsNotTheModelFile` | platí |
| MOD-002 | Textury a oblasti se spočítají jednou při nahrání a uloží se s modelem: hlavní textura je první potomek s rolí `MAIN_TEXTURE` (`isPrimary=true`), ostatní textury jsou potomci `OTHER_TEXTURE`, oblasti textury jsou text jejího prvního potomka `CSV_FILE`. | strom `model.glb → [main.jpg (MAIN), other.jpg (OTHER) → areas.csv]`, CSV `#AABBCC;Lalok` → `mainTexture = {id: "tex-main", isPrimary: true}`, `otherTextures = [{id: "tex-other", csvContent: "#AABBCC;Lalok"}]` | `ModelBackendServiceTest#derivesTheViewersTexturesFromTheStoredFileHierarchy`; `docs/backend-migration.md` §3 | platí |
| MOD-003 | Model bez textur má hlavní texturu prázdnou a seznam ostatních prázdný. | strom jen `model.glb` → `mainTexture = null`, `otherTextures = []` | `ModelBackendServiceTest#leavesTheTexturesEmptyWhenTheModelHasNone` | platí |
| MOD-004 | Autorem nahraného modelu je přihlášený uživatel; `created` a `updated` jsou čas nahrání. | nahrává `alice` → `creatorId = "alice"`, `created = updated = now` | `ModelBackendServiceTest#derivesTheViewersTexturesFromTheStoredFileHierarchy`; `ModelBackendService.upload` | platí |
| MOD-005 | Typ modelu se pozná ze souborů, ne z volby uživatele: model „má textury“ (`hasTextures`) právě tehdy, když má aspoň jednu texturu (hlavní nebo ostatní). Volba „pokročilé nahrání“ (`isAdvanced`) zaniká, kontrakt ji nepřijímá. | jen `model.glb` → `hasTextures = false`; `model.obj + main.jpg` → `true`; tělo s `isAdvanced` → pole se nezapisuje | `ModelService.saveFromUpload` (`hasTextures`); zlesak/mish#46 („Nahrání bez volby typu“), glosář N7; `model.yaml` `ModelBase.hasTextures` | změna ve v1 |
| MOD-006 | Název modelu se před uložením ořízne o okrajové mezery (při vytvoření i náhradě). | `"  Femur  "` → uložený název `"Femur"` | `ModelServiceTest#saveFromUpload_shouldCreateEntityAndTrimName`, `#saveFromUpload_shouldTrimNameForUpdatePath` | platí |
| MOD-007 | Model bez názvu nebo bez souboru modelu se neuloží a uživatel dostane hlášku, které pole chybí. | název `""`, soubor `model.glb` → odmítnuto s chybou u pole název; název `"Lebka"`, bez souboru → chyba u pole soubor | zlesak/mishappfrontend#75; dnes odmítne jen UI (`ModelService.validateCreateEntity`), formulář mlčí a backend prázdný název nekontroluje | bug ve starém systému |
| MOD-008 | Náhrada souborů modelu nejdřív uloží nové soubory a přepne na ně model, teprve potom smaže starý strom souborů. | model `model-1` se souborem `old-file`, nahrán `new-file` → `model.id` souboru = `new-file`; `deleteTree(old-file)` voláno jednou, až po uložení modelu | `ModelBackendServiceTest#replacesTheFilesOnlyAfterTheNewOnesAreStored` | platí |
| MOD-009 | Náhrada zachová id modelu, autora a `created`; název se převezme z kořene nového popisu, `updated = now`. | `model-1` (autor `alice`, název „Old“), nový kořen s názvem „Lebka“ → id `model-1`, autor `alice`, název „Lebka“ | `ModelBackendService.update` | platí, netestováno |
| MOD-010 | Model používaný kapitolou nebo otázkou kvízu nejde smazat; odmítnutí vyjmenuje kapitoly i kvízy a nesmaže nic. Kontroluje se až po oprávnění (AUTH-021). | `model-1` používá kapitola „Mozek“ → `409`, `code: MODEL_IN_USE`, `params.chapters = [{id, name: "Mozek"}]`, `params.quizzes = []`; žádný soubor ani dokument se nesmaže | dnes Validation „Model nelze smazat, používají jej kapitoly: Mozek.“ a jen kapitoly (`ModelBackendServiceTest#refusesToDeleteAModelThatAChapterStillUses`; `docs/backend-migration.md` §4 #15); rozhodnutí blokovat a výčet kapitol i kvízů: zlesak/mish#82; `model.yaml` `deleteModel` | změna ve v1 |
| MOD-011 | Kapitola bez názvu se v hlášce o odmítnutém smazání uvede svým id. | kapitola `{id: "ch-1", name: null}` používá model → hláška obsahuje `ch-1` | `ModelBackendService.delete` | platí, netestováno |
| MOD-012 | Smazání nepoužívaného modelu smaže jeho dokument i celý strom souborů. | `model-1` se stromem `f` → `deleteTree(f)` a smazaný dokument `model-1` | `ModelBackendServiceTest#deletesAnUnusedModelWithItsFiles` | platí |
| MOD-013 | Čtení modelu: prázdné id je chyba vstupu, neexistující id je „nenalezeno“. | `" "` → Validation; `"nope"` → NotFound | `ModelBackendServiceTest#reportsAMissingModelRatherThanReturningNothing` | platí |
| MOD-014 | Hromadné čtení modelů vrací modely v pořadí požadovaných id a chybějící vynechá. | `["b", "a", "gone"]` → `[b, a]`; `[]` i `null` → `[]` | `ModelBackendServiceTest#returnsRequestedModelsInTheOrderTheyWereAskedForAndSkipsMissingOnes` | platí |
| MOD-015 | V seznamu všech textur modelu je hlavní textura první, za ní ostatní v uloženém pořadí. | hlavní `M`, ostatní `[A, B]` → `[M, A, B]`; obě prázdné → `[]`; jen ostatní `[A]` → `[A]` | `QuickModelEntityTest#getAllTextures_*` | platí |
| MOD-016 | Výběr modelů kapitoly odstraní duplicity podle id souboru modelu; hlavní je model pod klíčem `main`. | `{main: model-1, sub-1: model-1, sub-2: model-2}` → `[{id: model-1, mainItem: true}, {id: model-2, mainItem: false}]` | `ModelListingDataParserTest#modelForSelectDataParser_shouldDeduplicateModelsAndKeepMainFlag` | platí |
| MOD-017 | Popis modelu nese náhled a nastavení pozadí; bez pozadí, s neplatným pozadím nebo když by zakódovaný popis přesáhl 250 000 znaků, uloží se jen náhled. Starý popis, který je jen řetězec náhledu, se čte jako náhled bez pozadí. | náhled `data:image/png;base64,` + 260 000 × `A`, pozadí `{"type":"color","value":"#ff0000"}` → uloží se jen náhled; popis `"thumb"` → náhled `"thumb"`, pozadí `null` | `ModelServiceTest#encodeModelDescription_shouldReturnThumbnailWhenEncodedExceedsMaxLength`, `#encodeModelDescription_shouldReturnThumbnailWhenBackgroundIsNull`, `#parseModelDescription_shouldHandleLegacyPlainThumbnailString` | platí |
| MOD-018 | Souběžná úprava modelu se odmítne, ne tiše přepíše: nahrazení nad verzí, která se mezitím změnila, vrátí konflikt, model zůstane beze změny a nové soubory se neuloží. | okno A i B načtou `version 3`; A uloží (`version 4`); B posílá `modelMetadata.version 3` → `409`, `code: VERSION_CONFLICT`, `params.currentVersion 4`, soubory podle A | zlesak/mishappfrontend#100 (starý systém, verze = `updated`); validace F18, zlesak/mish#45; `model.yaml` `updateModel` | platí |

## Soubory modelů (`FILE`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| FILE-001 | Nahrání uloží celý strom souborů a vrátí ho s přidělenými id a rolemi. | `model.glb (MODEL) → texture.jpg (OTHER_TEXTURE) → areas.csv (CSV_FILE)` → kořen s neprázdným id, role zachované, jeden potomek s jedním potomkem | `FileStorageServiceTest#storesTheWholeHierarchyAndReportsTheAssignedIds` | platí |
| FILE-002 | Soubor odkazovaný z více větví se uloží jen jednou a větve sdílejí jeho id. | `model.glb → [shared.jpg (OTHER), shared.jpg (MAIN)]` → 2 uložené binárky celkem, oba potomci mají stejné id | `FileStorageServiceTest#uploadsAFileSharedByTwoBranchesOnlyOnce` | platí |
| FILE-003 | Popis odkazující na soubor, který nebyl nahrán, se odmítne s názvem chybějícího souboru. | popis `model.glb → missing.jpg`, nahrán jen `model.glb` → Validation obsahující „missing.jpg“ | `FileStorageServiceTest#rejectsADescriptorNamingAFileThatWasNotUploaded` | platí |
| FILE-004 | Popis, ve kterém je soubor svým vlastním předkem, se odmítne. | `model.glb` má mezi potomky sám sebe → Validation obsahující „cyklus“ | `FileStorageServiceTest#rejectsADescriptorThatReferencesItself`; `docs/backend-migration.md` §4 #10 | platí |
| FILE-005 | Strom souborů smí mít uzly nejvýš v hloubce 8 (kořen má hloubku 0). | řetěz `model.glb → f1 → … → f8 → f9` (f9 v hloubce 9) → Validation obsahující „zanořená“ | `FileStorageServiceTest#rejectsAHierarchyDeeperThanAModelEverIs` | platí |
| FILE-006 | Smazání stromu smaže všechny binárky pod kořenem včetně kořene. | `model-1 → tex-1 → csv-1` → smazané `csv-1`, `tex-1`, `model-1` | `FileStorageServiceTest#deletesEveryBinaryBelowTheRoot` | platí |
| FILE-007 | Selhání smazání jednoho souboru nezastaví mazání ostatních. | mazání `tex-1` selže → `model-1` se přesto smaže | `FileStorageServiceTest#keepsDeletingSiblingsWhenOneFileCannotBeRemoved` | platí |
| FILE-008 | Id, které není platné ObjectId, se chová jako neexistující soubor: čtení nic nenajde, kontrola existence vrátí `false`, mazání ho přeskočí bez chyby. | `exists("abc")` → `false`; `delete("abc")` → bez chyby | `BinaryFileStore` | platí, netestováno |
| FILE-009 | Nahrané části se párují s popisem podle původního názvu souboru; při dvou částech se stejným názvem platí první. | části `[a.jpg (obsah 1), a.jpg (obsah 2)]` → uloží se obsah 1 | `ModelBackendService.index` | platí, netestováno |
| FILE-010 | CSV oblastí má na každém řádku `#barva;Název` (oddělovač `;`, právě dvě části, okrajové mezery se ořežou, prázdné řádky se přeskočí, konce řádků `\n`, `\r\n` i `\r`); jiný řádek je chyba. | `"#ff0000;Head\n#00ff00;Neck"` → 2 oblasti `(#ff0000, Head)`, `(#00ff00, Neck)`; `"invalid-row"` → chyba „Invalid CSV format … invalid-row“ | `TextureMapHelperTest#csvParse_shouldThrowForInvalidRowFormat`, `#createTextureAreaForSelectRecordList_shouldParseCsvRowsForUniqueModels` | platí |
| FILE-011 | Oblasti pro výběr se berou jen z ostatních (ne hlavní) textur, každý model (podle id souboru) jednou. | model `model-1` s texturami CSV `#ff0000;Head\n#00ff00;Neck` a `#0000ff;Body`, tentýž model ještě pod jiným klíčem → 3 oblasti, první `(texture-1, #ff0000, Head)` | `TextureMapHelperTest#createTextureAreaForSelectRecordList_shouldParseCsvRowsForUniqueModels` | platí |
| FILE-012 | CSV patří k textuře se stejným základním jménem a příponou `.jpg`; hlavní textura CSV nemá. | `detail.csv` + `detail.jpg` → `detail.jpg` má oblasti; `main.csv` + hlavní `main.jpg` → hlavní textura bez oblastí | `ModelUploadFormKaribuTest#uploadListeners_shouldMapCsvContentToExistingAndLaterTextures`; `ModelUploadAssembler.toJpgName` | platí |
| FILE-013 | Nahrát lze právě jeden soubor modelu (`.glb` nebo `.obj`), textury `.jpg` a oblasti `.csv`; první textura se stane hlavní a teprve pak lze přidat další textury a CSV; soubor jiného typu se nikam nezařadí. | `organ.glb`, pak `other.obj` → zůstane jen `organ.glb`; `notes.txt` → nezařazen; bez hlavní textury jsou další textury a CSV nedostupné | `ModelUploadFormKaribuTest#aSecondModelFileIsRefusedRatherThanSilentlyReplacingTheFirst`, `#aFileThatCannotBePlacedGoesNowhere`, `#constructor_shouldDisableDependentUploadsUntilMainTextureExists`, `#everythingCanBeDroppedAtOnceAndIsSortedByExtension` | platí |
| FILE-014 | Stažení přijme jen id souboru ze znaků `A–Z a–z 0–9 _ -`; jiné id se odmítne dřív, než se sáhne do úložiště. | `GET /api/model/download/../../etc/passwd` → 400, úložiště nevolané | `ModelDownloadControllerTest#refusesAFileIdThatIsNotAPlainIdentifier` | platí |
| FILE-015 | Stažení neexistujícího souboru vrátí 404. | `GET /api/model/download/6a6b821c95b2ddc6bb4aa8d1` (nic pod ním) → 404 | `ModelDownloadController.notFound` | platí, netestováno |
| FILE-016 | Uvozovka v názvu souboru nerozbije hlavičku `Content-Disposition`. | název `eviL"; download; x="a.glb` → hlavička začíná `attachment;`, obsahuje právě 2 znaky `"` a neobsahuje `"; download` | `ModelDownloadControllerTest#doesNotLetAQuoteInTheFileNameBreakTheHeader`; commit `8ccaef6` | platí |
| FILE-017 | Název s diakritikou se pošle v parametru `filename*` kódovaném v UTF-8 (RFC 5987). | `lebka-příčná.glb` → hlavička obsahuje `filename*=UTF-8''` a `p%C5%99%C3%AD%C4%8Dn%C3%A1` | `ModelDownloadControllerTest#sendsANameWithDiacriticsInADeclaredEncoding`; commit `8ccaef6` | platí |
| FILE-018 | Soubor uložený bez názvu se stáhne s hlavičkou `Content-Disposition: attachment` bez názvu; typ obsahu je uložený typ, jinak `application/octet-stream`. | název `null` → `attachment` | `ModelDownloadControllerTest#stillWorksForAFileStoredWithoutAName`; `ModelDownloadController.download` | platí |
| FILE-019 | Stažení ověří, že soubor patří do stromu modelu, ke kterému má volající přístup; jinak je odmítnuto a zapsáno do auditu jako `denied`. | student zná ObjectId souboru, který nepatří žádnému modelu, k němuž má přístup → 404 (neprozradí existenci, rozhodnutí 7 v [kontraktech](api/README.md#rozhodnutí)) + auditní záznam `download/denied` (AUD-009) | zlesak/mishappfrontend#74 (převzato do zlesak/mish#23); dnes stáhne kdokoli přihlášený cokoli, viz `ModelDownloadController` | bug ve starém systému |
| FILE-020 | Adresa souboru pro prohlížeč je `/api/model/download/{id}`; id, které by mohlo opustit cestu, se odmítne. | `"6a6b821c95b2ddc6bb4aa8d1"` → `/api/model/download/6a6b821c95b2ddc6bb4aa8d1`; `"../../etc/passwd"`, `"id?x=1"`, `null` → chyba | `ModelFileUrlTest#buildsTheDownloadUrlForAStoredFile`, `#refusesAnIdThatCouldEscapeTheDownloadPath` | platí |
| FILE-021 | Z adresy se id souboru přečte jako úsek za `/api/model/download/` do `?` nebo `/`; adresa mimo tuto cestu nebo s prázdným id dá `null`. | `https://mish/api/model/download/file-1?v=2` → `file-1`; `/api/model/download/file-1/preview` → `file-1`; `/api/model/download/` → `null`; `https://example.org/image.png` → `null` | `ModelFileUrlTest#readsTheFileIdBackOutOfAUrl`, `#reportsNothingForUrlsThatDoNotPointAtAStoredFile` | platí |
| FILE-022 | OBJ nesmí odkazovat na soubory mimo nahrané: odkaz, který je cestou nebo adresou (`/`, `\`, `..`, `schéma:`), se odmítne s číslem řádku; prostý název knihovny materiálů (`mtllib femur.mtl`) je jen upozornění, protože prohlížeč ani server žádný odkaz nenačítají (OBJLoader `mtllib` ignoruje, MTL se nenahrává). OBJ bez `v` nebo `f` je poškozený, bez `vt` je upozornění. | `mtllib ../../etc/x.mtl` na řádku 4 → `file-check` `failed`, `FILE_TYPE_MISMATCH`, `errors[0] = {code: OBJ_EXTERNAL_REFERENCE, params.line: 4}`; `mtllib femur.mtl` → čistý soubor, upozornění `OBJ_MATERIAL_IGNORED` | zlesak/mish#44 („OBJ nesmí odkazovat na cizí soubory“), rozhodnutí main 29. 11. 2026 (M2-4); `@mish/model-files` `ObjInspector` | nové ve v1 |

## Kapitola (`CH`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| CH-001 | Kapitola musí mít neprázdný název. | název `" "` → Validation „Název kapitoly nesmí být prázdný.“ | `ChapterBackendServiceTest#rejectsAChapterThatIsMissingWhatItNeedsToRender` | platí |
| CH-002 | Obsah kapitoly nesmí být prázdný řetězec. | obsah `" "` → Validation „Obsah kapitoly nesmí být prázdný.“ | `ChapterBackendServiceTest#rejectsAChapterThatIsMissingWhatItNeedsToRender` | platí |
| CH-003 | Kapitola bez skutečného obsahu nejde uložit: dokument Editor.js musí obsahovat aspoň jeden blok s neprázdným textem. | `{"blocks":[]}` → odmítnuto; `{"blocks":[{"type":"paragraph","data":{"text":""}}]}` → odmítnuto; `{"blocks":[{"type":"paragraph","data":{"text":"Lebka"}}]}` → uloženo | zlesak/mishappfrontend#79 (převzato do zlesak/mish#25). Backend dnes `{"blocks":[]}` přijme (`ChapterBackendServiceTest#indexesAChapterForSearchWhenItIsStored` ho používá jako platný obsah), UI odmítne jen nulový počet bloků (`ChapterService.createFinalEntity`) | bug ve starém systému |
| CH-004 | Výchozí model kapitoly je povinný. | `mainModelId` chybí → `400`; `mainModelId = ""` → `400` (neplatné `Id`) | `ChapterBackendServiceTest#rejectsAChapterThatIsMissingWhatItNeedsToRender` (dnes „Kapitola musí mít alespoň jeden model.“ nad `modelIds`); `chapter.yaml` `ChapterInput.mainModelId`, ADR 0005 R25 | změna ve v1 |
| CH-005 | Každý model, na který kapitola odkazuje, musí existovat. | `modelIds = ["gone"]` → NotFound, nic se neuloží | `ChapterBackendServiceTest#refusesAChapterPointingAtAModelThatDoesNotExist` | platí |
| CH-006 | Nová kapitola dostane id od serveru (příchozí id se zahodí), autorem je přihlášený uživatel, `created` je čas vytvoření a `updated` čas uložení. | `alice` vytvoří kapitolu s `id: "x"` → nové id ≠ `"x"`, `creatorId = "alice"`, `created ≠ null` | `ChapterBackendServiceTest#indexesAChapterForSearchWhenItIsStored`; `ChapterBackendService.create` | platí |
| CH-007 | Úprava zachová původního autora a čas vytvoření bez ohledu na to, co klient pošle. | uložená: autor `alice`, `created 2020-01-01T00:00:00Z`; příchozí: `creatorId "someone-else"` → uložená má autora `alice`, `created 2020-01-01T00:00:00Z`, `updated ≠ null` | `ChapterBackendServiceTest#keepsTheOriginalAuthorAndCreationTimeOnUpdate` | platí |
| CH-008 | Úprava bez id se odmítne. | `update({id: null, …})` → Validation „Kapitolu nelze aktualizovat bez ID.“ | `ChapterBackendService.update` | platí, netestováno |
| CH-009 | Smazání kapitoly odpojí její kvízy (zruší jim `chapterId`), smaže kapitolu a její záznam ve fulltextu. | smazání `ch-1` → `detachFromChapter("ch-1")`, dokument `ch-1` smazán, fulltext `ch-1` smazán | `ChapterBackendServiceTest#dropsTheSearchEntryAndDetachesTheQuizzesWhenAChapterIsDeleted`; commit `73557da`; `docs/status.md` | platí |
| CH-010 | Smazání neexistující kapitoly je „nenalezeno“ a nic neodpojí ani nesmaže. | `delete("gone")` → NotFound; žádný kvíz neodpojen | `ChapterBackendServiceTest#refusesToDeleteAChapterThatDoesNotExist` | platí |
| CH-011 | Čtení kapitoly modely ani kvízy nedoplňuje: vrací `mainModelId`, `subchapterModels` a odvozené `modelIds`; modely si UI načte přes `listModelsByIds`, kvízy kapitoly od M3 přes `listQuizzes?chapterId`. | `ch-1` s modelem `model-1`, kvíz `quiz-1` s `chapterId ch-1` → odpověď má `modelIds = ["model-1"]`, nemá `models` ani `quizzes` | `ChapterBackendServiceTest#readingAChapterResolvesItsModelsAndQuizzes` (dnes doplňuje obojí); zlesak/mish#84, #73; ADR 0005 R25 | změna ve v1 |
| CH-012 | Čtení kapitoly: prázdné id je chyba vstupu, neexistující id je „nenalezeno“. | `""` → Validation; `"nope"` → NotFound | `ChapterBackendServiceTest#reportsAMissingChapterRatherThanReturningNothing` | platí |
| CH-013 | Kapitola ukládá jen id svých modelů, nikdy kopii modelu. Model, který mezitím zmizel nebo přestal být publikovaný, UI ukáže jako „Model teď není dostupný“ (#50); kapitola se kvůli tomu nemění. | `modelIds ["model-1", "gone"]` → `listModelsByIds` vrátí `[model-1]`, UI u `gone` ukáže „Model teď není dostupný“ | `ChapterEntityTest#keepsTheStoredModelReferencesApartFromTheResolvedModels`; `docs/backend-migration.md` §3; ADR 0005 R25 | změna ve v1 |
| CH-014 | Výpis kapitol nenese obsah ani modely; náhledy modelů si UI pro celou stránku načte jedním voláním `listModelsByIds` (nejvýš 20 id). | stránka 10 kapitol se 3 různými modely → 1 volání `listModelsByIds` se 3 id, prvky bez `content` | `ChapterBackendService.list`; ADR 0005 R25 | změna ve v1 |
| CH-015 | Model podkapitoly se ukládá jako dvojice id bloku nadpisu 1. úrovně → id dokumentu modelu (`subchapterModels`), ne jako `modelId` uvnitř bloku a ne id souboru modelu. Dvojice s blokem, který neexistuje nebo není nadpis 1. úrovně, se odmítne. | nadpis `h-1` s modelem `sub` → `subchapterModels = [{headingBlockId: "h-1", modelId: "sub"}]`, blok `h-1` žádné `modelId` nemá; `{headingBlockId: "p-3"}` (odstavec) → `422` | dnes `ChapterServiceTest#create_shouldInjectHeaderModelIdsAndStoreDistinctModels` (`data.modelId` v bloku, `modelHeaderMap`); zlesak/mish#50 | změna ve v1 |
| CH-016 | Podkapitola je určena **id bloku** nadpisu, ne jeho textem: přejmenování nebo přesun nadpisu ji zachová i s modelem. Id souboru modelu kapitola nezná (soubory řeší modul `models`), převod id při čtení se nedělá. | nadpis `h-1` „Lebka“ s modelem `femur` přejmenovaný na „Lebka zepředu“ a přesunutý → podkapitola `h-1` dál s modelem `femur` | dnes `ChapterServiceTest#getSubChaptersNames_shouldResolveHeaderModelToItsCurrentFileId` (převod na id souboru); zlesak/mish#50 | změna ve v1 |
| CH-017 | Modely kapitoly (`modelIds`) jsou výchozí model na prvním místě a za ním různé modely podkapitol v pořadí dokumentu, každý jednou. | `mainModelId M`, `subchapterModels [{h1: S}, {h2: S}, {h3: M}]` → `[M, S]` | `ChapterServiceTest#create_shouldInjectHeaderModelIdsAndStoreDistinctModels` | platí |
| CH-018 | Podkapitoly jsou nadpisy úrovně 1 v pořadí dokumentu a jejich id je id bloku z Editor.js; nadpis bez id se při uložení odmítne (`CONTENT_INVALID`), takže náhradní id (`fallback-…`) zaniká. | `[h(1,"Intro", id i), h(2,"Nested"), h(1,"Body", id h3)]` → 2 podkapitoly `i`, `h3`; nadpis bez id → `422 CONTENT_INVALID` s `pointer` na blok | dnes `ChapterServiceTest#getSubChaptersNames_shouldExtractOnlyLevelOneHeaders` (`fallback-` + 7 znaků); zlesak/mish#50; `@mish/content` (osnova) | změna ve v1 |
| CH-019 | Osnova kapitoly: nadpisy úrovně ≥ 2 patří pod nejbližší předchozí nadpis úrovně 1, nadpisy před prvním nadpisem úrovně 1 se vynechají a z textu nadpisu se odstraní HTML značky. Uzly osnovy nesou id bloků, model podkapitoly se doplní z `subchapterModels`. | `[h1 "<b>Intro</b>" (id h1), h2 "Nested A" (h2), h2 "Nested B" (h3), h1 "Body" (h4)]`, `subchapterModels [{h1: model-1}]` → `{(h1, "Intro", model-1): [h2, h3], (h4, "Body", null): []}`; dokument bez nadpisu úrovně 1 → `{}` | `ChapterServiceTest#processHeaders_shouldGroupLevelTwoHeadersUnderLevelOne`, `#processHeaders_shouldReturnEmptyForBlocksWithNoLevelOneHeaders`, `#processHeaders_shouldReturnEmptyForEmptyBlocks`; zlesak/mish#50 | změna ve v1 |
| CH-020 | Model pro zobrazení: podkapitola s položkou v `subchapterModels` ukáže svůj model, podkapitola bez položky a úvod kapitoly výchozí model (`mainModelId`). Smazání nadpisu s modelem odstraní i jeho položku a editor na to upozorní (#50). | `mainModelId M`, `subchapterModels [{h1: S}]`, podkapitoly `h1`, `h4` → `h1` ukáže `S`, `h4` ukáže `M`; smazaný nadpis `h1` → `subchapterModels = []` + upozornění „Podkapitola Intro měla model S“ | `ChapterServiceTest#getChaptersModels_shouldMapMainAndSubchapterModels`, `#getChaptersModels_shouldReturnEmptyWhenChapterHasNoModels`; zlesak/mish#50 | změna ve v1 |
| CH-021 | Název kapitoly se před uložením ořízne. | `"  Mozek "` → `"Mozek"` | `ChapterService.saveChapter` | platí, netestováno |
| CH-022 | Při uložení kapitoly se autor upozorní (uložení se nezablokuje) na odkazy s nepopisným textem: `zde, tady, sem, odkaz, odkaz zde, klikněte zde, klikni zde, klikněte sem, více, více informací, další, here, click here, link, more, read more` – bez ohledu na velikost písmen, vnořené značky a koncovou interpunkci; každý text jednou; prázdný odkaz se nehlásí. | `<a>ZDE</a>` → `["ZDE"]`; `<a>Klikněte zde!</a> a <a><b>více</b></a>` → `["Klikněte zde!", "více"]`; `<a>zde</a><a>zde</a>` → 1 nález; `<a>Atlas kostí lebky</a>` → `[]`; `<a></a>` → `[]` | `LinkTextAuditTest` (6 testů); `ChapterCreateView.warnAboutNonDescriptiveLinks` | platí |
| CH-023 | Souběžná úprava kapitoly se odmítne, ne tiše přepíše: uložení nad verzí, která se mezitím změnila, vrátí konflikt a uložená kapitola zůstane beze změny. Nový systém nese verzi v poli `version`, starý v `updated`. | okno A i B načtou `version 3`; A uloží (`version 4`); B ukládá s `version 3` → `409`, `code: VERSION_CONFLICT`, obsah zůstane podle A | zlesak/mishappfrontend#76, opraveno v zlesak/mishappfrontend#100 (podmíněný zápis podle `updated`, po commitu `943aae4`); validace F18, zlesak/mish#54 | platí |
| CH-024 | Import z Moodle ZIP vyžaduje `imsmanifest.xml`. | ZIP bez manifestu → chyba „imsmanifest.xml not found in ZIP“ | `MoodleZipParserTest#parseZip_shouldThrowWhenManifestMissing` | platí |
| CH-025 | Import: název organizace je název kapitoly, každá položka s `identifierref` je podkapitola se svým titulkem a obsahem je vnitřek `<body>` bez nadpisu `<h1>`; obrázky zdroje patří podkapitole. | manifest „Chapter A“ / položka „Subchapter A1“, HTML `<body><h1>Header</h1><p>Body text</p></body>`, obrázek `folder/image.png` → kapitola „Chapter A“, 1 podkapitola s obsahem `<p>Body text</p>` a 1 obrázkem | `MoodleZipParserTest#parseZip_shouldParseManifestSubchapterHtmlAndImages`, `#parseZip_shouldRemoveH1HeaderFromBodyContent` | platí |
| CH-026 | Import: HTML bez `<body>` se převezme celé. | `<p>No body tag here</p>` → obsah `<p>No body tag here</p>` | `MoodleZipParserTest#parseZip_shouldReturnRawHtmlWhenNoBodyTag` | platí |
| CH-027 | Import: jako obrázky se rozpoznají přípony `png, jpg, jpeg, gif, bmp, svg`. SVG se před uložením očistí whitelistem (bez `<script>`, atributů `on*`, `<foreignObject>` a externích odkazů včetně `xlink:href` mimo `#…`) a zobrazí se jen přes `<img>`, nikdy vložené do stránky. | soubory `a.jpg, b.jpeg, c.gif, d.bmp, e.svg` → 5 obrázků; `e.svg` s `<script>` a `onload` → uložený SVG je nemá, v obsahu je `<img src="data:image/svg+xml…">` | `MoodleZipParserTest#parseZip_shouldRecognizeAllImageExtensions`; zlesak/mish#115 | změna ve v1 |
| CH-028 | Import: položka bez `identifierref` ani podkapitola s chybějícím HTML se nepřevezme; pořadí podkapitol je pořadí v manifestu od 0. | položky „Present“ (HTML existuje) a „Missing“ → 1 podkapitola „Present“; „First“, „Second“ → `order` 0 a 1 | `MoodleZipParserTest#parseZip_shouldSkipSubchapterWithMissingHtmlFile`, `#parseZip_shouldSkipItemsWithoutIdentifierRef`, `#parseZip_shouldSetSubchapterOrderFromLoopIndex` | platí |
| CH-029 | Kapitola má nejvýš 20 různých modelů (výchozí model a modely podkapitol dohromady). Víc se odmítne a nic se neuloží. | `mainModelId` + 20 dalších různých modelů v `subchapterModels` → `422`, `errors[].code = CHAPTER_TOO_MANY_MODELS`, `params.max = 20`; 20 nadpisů se stejným modelem → uloženo (1 různý model navíc) | nové ve v1 (DEVCR-M2-1 MINOR 5): `listModelsByIds` vrací nejvýš 20 modelů, takže detail kapitoly je vždy jeden požadavek (ADR 0005 R25). Starý systém limit nemá; produkční data nejsou (D8), testovací kapitoly starého repa mají 1–3 modely | změna ve v1 |

## Kvíz – tvorba a validace (`QZ`)

Validace běží nad seznamem otázek a seznamem odpovědí, spárovanými podle pozice. Hlášky začínají
„Otázka č. N“ (N od 1).

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| QZ-001 | Kvíz musí mít neprázdný název. | název `" "` → Validation „Název kvízu nesmí být prázdný.“ | `QuizBackendService.validate`; `QuizViewsKaribuTest#quizCreateViewShouldRejectSaveWhenNameIsMissing` | platí |
| QZ-002 | Časový limit je v minutách; `null` nebo `0` znamená bez limitu, záporný limit se odmítne. | `timeLimit -1` → Validation „Časový limit kvízu nesmí být záporný.“; `0` → uloženo jako kvíz bez limitu | `QuizBackendService.validate`; `QuizAttemptService.start` | platí, netestováno |
| QZ-003 | Formulář kvízu navíc vyžaduje popis a vyplněný limit (≥ 0). | popis `""` → „Kvíz musí obsahovat popis.“; `timeLimit null` → „Čas kvízu nesmí být záporné číslo.“ | `QuizService.validateCreateEntity` | platí, netestováno |
| QZ-004 | Kvíz navázaný na kapitolu: kapitola musí existovat a její název se uloží ke kvízu; kvíz bez kapitoly má název kapitoly prázdný a je platný. | `chapterId "ch-1"` (název „Mozek“) → `chapterName = "Mozek"`; `chapterId "gone"` → NotFound; `chapterId null` → `chapterName = null`, uloženo | `QuizBackendService.validate`; commit `1187daf` | platí, netestováno |
| QZ-005 | Kvíz musí mít aspoň jednu otázku. | `questions []` → Validation „Kvíz musí obsahovat alespoň jednu otázku.“ | `QuizAuthoringValidatorTest#rejectsAQuizWithoutQuestions`; `QuizViewsKaribuTest#quizCreateViewShouldRejectSaveWhenThereAreNoQuestions` | platí |
| QZ-006 | Ke každé otázce musí být odpověď (stejný počet, párování podle pozice); otázka ani odpověď nesmí chybět. | 1 otázka, 0 odpovědí → „Kvíz musí obsahovat odpověď ke každé otázce.“; `[null]` → „Otázka i odpověď musí být vyplněny.“ | `QuizAuthoringValidatorTest#rejectsAQuestionWithoutAMatchingAnswer` | platí |
| QZ-007 | Každá otázka musí mít kladný počet bodů. | `points 0` → „Otázka č. 1 musí mít kladný počet bodů.“ | `QuizAuthoringValidatorTest#rejectsQuestionsWorthNoPoints` | platí |
| QZ-008 | Každá otázka musí mít znění. | `questionText " "` → „Otázka č. 1 musí mít zadané znění.“ | `QuizAuthoringValidator.validateCommon`; `QuestionEditorsTest#openTextEditorValidateReturnsFalseWhenQuestionTextEmpty` | platí |
| QZ-009 | Typ odpovědi musí odpovídat typu otázky (deklarovaný typ i skutečný druh dat). | otázka SINGLE_CHOICE, odpověď MULTIPLE_CHOICE → „Otázka č. 1 má odpověď jiného typu, než je typ otázky.“ | `QuizAuthoringValidatorTest#rejectsAnAnswerOfADifferentTypeThanItsQuestion` | platí |
| QZ-010 | Otázka neznámého typu se odmítne. | typ mimo šest známých → „Otázka č. 1 má neznámý typ otázky.“ | `QuizAuthoringValidator.validateByType` | platí, netestováno |
| QZ-011 | Odmítnutí řekne, která otázka (pořadím od 1) je špatně a proč; editor ukáže stejný důvod ještě před odesláním. | druhá otázka s přiřazením, které použije levou položku dvakrát → hláška začíná „Otázka č. 2“ a obsahuje důvod („jen jednou“ v editoru, „levého sloupce právě jednou“ na serveru); správné přiřazení → editor nehlásí nic (`null`) | commit `87e04e3`; `QuizEditorBackendContractTest#tellsTheAuthorWhichPairingRuleWasBroken`, `#saysNothingMoreWhenAMatchingQuestionIsFine` | platí |
| QZ-012 | Otázky s výběrem, řazením a přiřazením musí nabízet aspoň dvě možnosti (u přiřazení oba sloupce). | jedna správná s možnostmi `["a"]` → „Otázka č. 1 musí nabízet alespoň dvě možnosti.“ | `QuizAuthoringValidator.requireOptions`; `QuestionEditorsTest#singleChoiceEditorValidateReturnsFalseWithOneOption`, `#multipleChoiceEditorValidateReturnsFalseWithOneOption`, `#orderingEditorValidateReturnsFalseWithOneItem`, `#matchingEditorValidateReturnsFalseWithInsufficientItems` | platí |
| QZ-013 | Jedna správná odpověď: správný index je povinný a musí ukazovat na existující možnost. | možnosti `[a, b]`, `correctIndex 5` → „… odkazuje na možnost, která neexistuje.“; `null` → „… musí mít označenou správnou možnost.“ | `QuizAuthoringValidatorTest#rejectsAnAnswerPointingAtAnOptionThatDoesNotExist` | platí |
| QZ-014 | Více správných odpovědí: aspoň jedna, žádná dvakrát, všechny v rozsahu možností (indexy od 0). | možnosti `[a, b, c]`: `[1, 1]` → „… má správné možnosti uvedené vícekrát.“; `[]` → „… musí mít označenou alespoň jednu správnou možnost.“; `[2]` → přijato | `QuizAuthoringValidatorTest#rejectsAMultipleChoiceAnswerListingTheSameOptionTwice`; `QuizEditorBackendContractTest#acceptsTheLastMultipleChoiceOptionTheEditorOffers`; commit `ebeef12` | platí |
| QZ-015 | Editor čísluje možnosti pro autora od 1, ale ukládá index od 0. | autor zaškrtne 3. ze tří možností → `correctItems = [2]` | `QuizEditorBackendContractTest#gradesTheLastMultipleChoiceOptionAsCorrectWhenTheStudentPicksIt`; commit `ebeef12` | platí |
| QZ-016 | Řazení: správné pořadí obsahuje každou položku právě jednou (délka = počet položek, bez duplicit, v rozsahu). | 3 položky, `correctOrder [0, 1]` → „… musí mít v pořadí všechny položky právě jednou.“; `[0, 0, 1]` → „… má v pořadí některou položku vícekrát.“ | `QuizAuthoringValidatorTest#requiresAnOrderingAnswerToBeAFullPermutation` | platí |
| QZ-017 | Editor řazení bere pořadí, ve kterém autor položky zadal, jako správné. | položky zadané `[„kůže“, „sval“, „kost“]` → `correctOrder = [0, 1, 2]` | `OrderingQuestionEditor.getAnswerData`; `QuestionEditorsTest#orderingEditorGetAnswerDataCorrectOrderMatchesOptionCount` | platí |
| QZ-018 | Přiřazení: klíč je mapa {levý index → pravý index} a musí obsahovat každou levou položku právě jednou. | levé `[L0, L1, L2]`, pravé `[R0, R1]`, klíč `{0:1, 1:0}` → „… musí spojit každou položku levého sloupce právě jednou.“ | `QuizEditorBackendContractTest#refusesAMatchingQuestionWhoseColumnsAreOfDifferentLengths`; commit `07485bd` | platí |
| QZ-019 | Přiřazení: žádná pravá položka nesmí být přiřazená dvěma levým. | levé i pravé po 3, klíč `{0:1, 1:1, 2:0}` → „… má jednu položku pravého sloupce přiřazenou k více položkám levého.“ | `QuizAuthoringValidator`; `QuizEditorBackendContractTest#refusesAMatchingQuestionThatUsesTheSameLeftItemTwice`; commit `07485bd` | platí |
| QZ-020 | Přiřazení: klíč nesmí být prázdný a indexy musí ležet v rozsahu sloupců. | klíč `{}` → „… musí mít vyplněné správné dvojice.“; `{0:5}` → „… odkazuje na možnost, která neexistuje.“ | `QuizAuthoringValidator.validateByType` | platí, netestováno |
| QZ-021 | Editor přiřazení vybírá u každé pravé položky levou (číslovanou od 1) a ukládá klíč obráceně jako {levý → pravý}. | výběr u R0 = 3, R1 = 1, R2 = 2 → klíč `{2:0, 0:1, 1:2}` | `QuizEditorBackendContractTest#gradesAMatchingPairingThatIsNotItsOwnInverse`, `#acceptsAMatchingQuestionThatPairsEveryItemExactlyOnce`; commit `ebeef12` | platí |
| QZ-022 | Otevřená odpověď: uznávané odpovědi se uklidí (ořez, prázdné pryč, odpovědi lišící se jen velikostí písmen se sloučí na první zadanou) a velikost písmen autora se zachová; po úklidu musí zbýt aspoň jedna. | `["  Mozek ", "MOZEK", "mozeček"]` → `["Mozek", "mozeček"]`; `[" ", ""]` → „… musí mít alespoň jednu uznávanou odpověď.“ | `QuizAuthoringValidatorTest#tidiesAcceptedOpenTextAnswersWithoutLosingTheAuthorsCapitalisation`; `QuizEditorBackendContractTest#keepsTheAuthorsCapitalisationOfAnAcceptedOpenAnswer` | platí |
| QZ-023 | Nová otevřená otázka má v editoru „přesná shoda“ zapnutou a nová otázka libovolného typu má 1 bod. | nový editor otevřené otázky → `exactMatch = true`, `points = 1` | `QuestionEditorsTest#openTextEditorExactMatchDefaultIsTrue`, `#openTextEditorDefaultPointsIsOne`, `#singleChoiceEditorDefaultPointsIsOne` | platí |
| QZ-024 | Klik do textury: model i textura otázky musí existovat v úložišti souborů a odpověď musí mít vybranou oblast (barvu). | `modelId "model-1"` neexistuje → NotFound „… odkazuje na model, který neexistuje.“; textura chybí → „… odkazuje na texturu, která neexistuje.“; `hexColor ""` → „… musí mít vybranou oblast na textuře.“ | `QuizAuthoringValidatorTest#rejectsATextureClickQuestionWhoseModelIsGone`; `QuizAuthoringValidator.validateByType` | platí |
| QZ-025 | Otázka a její odpověď dostanou společné id; otázky bez id dostanou nové, navzájem různé. | 2 otázky bez id → `q[0].id = a[0].id`, `q[1].id = a[1].id`, `q[0].id ≠ q[1].id` | `QuizAuthoringValidatorTest#linksEachQuestionToItsAnswerWithASharedId` | platí |
| QZ-026 | Existující id otázky se při uložení zachová, takže pokus rozpracovaný před úpravou kvízu se dál hodnotí správně. | otázka `otazka-1` → po uložení `otazka-1` (u otázky i odpovědi); student odpověděl před úpravou správně → po úpravě plný počet bodů | `QuizAuthoringValidatorTest#keepsTheIdsOfQuestionsThatAlreadyHaveOne`; `QuizEditorBackendContractTest#keepsQuestionIdsWhenTheAuthorSavesTheQuizAgain`, `#stillGradesAnAttemptStartedBeforeTheQuizWasEdited`; commit `ebeef12` | platí |
| QZ-027 | Dvě otázky se stejným id: první si ho ponechá, druhá dostane nové. | obě `duplicitni` → první `duplicitni`, druhá jiné neprázdné id | `QuizAuthoringValidatorTest#mintsAFreshIdWhenTwoQuestionsArriveUnderTheSameOne` | platí |
| QZ-028 | Úprava kvízu zachová původního autora a čas vytvoření; úprava bez id se odmítne. | uložený autor `alice`, příchozí `creatorId "x"` → autor `alice`; `id null` → „Kvíz nelze aktualizovat bez ID.“ | `QuizBackendService.update` | platí, netestováno |
| QZ-029 | Čtení kvízu: prázdné id je chyba vstupu, neexistující id je „nenalezeno“. | `" "` → Validation; `"gone"` → NotFound | `QuizBackendServiceTest#rejectsABlankQuizId`, `#reportsAMissingQuizAsNotFound` | platí |
| QZ-030 | Smazání neexistujícího kvízu je „nenalezeno“, nic nesmaže a nezapíše audit. | `delete("gone")` → NotFound, žádné mazání, žádný auditní záznam | `QuizBackendServiceTest#deletingAQuizThatIsNotThereIsReportedRatherThanAuditedAsASuccess`; commit `2e447bf` | platí |
| QZ-031 | Odpojení od kapitoly zruší `chapterId` všem kvízům té kapitoly a vrátí jejich počet; prázdné id kapitoly nedělá nic. | 2 kvízy s `chapterId ch-1` → `2`, oba bez `chapterId`; `" "` → `0`, bez dotazu | `QuizBackendServiceTest#detachingFromAChapterClearsTheReferenceOnEveryQuizOfThatChapter`, `#detachingIgnoresABlankChapterId` | platí |
| QZ-032 | Maximální skóre kvízu je součet bodů jeho otázek; otázky bez bodů se nepočítají. | body `[2, 3, null]` → `5`; bez otázek → `0` | `QuizEntity.maxScore`; `QuizService.maxScoreOf`; `QuizServiceTest#calculatePossibleScore_shouldSumQuestionPoints` | platí |
| QZ-033 | Souběžná úprava kvízu se odmítne, ne tiše přepíše: uložení nad verzí, která se mezitím změnila, vrátí konflikt a kvíz (včetně klíče odpovědí) zůstane beze změny. | okno A i B načtou `version 3`; A uloží; B ukládá s `version 3` → `409`, `code: VERSION_CONFLICT` | zlesak/mishappfrontend#100 (starý systém, verze = `updated`); validace F18; `quiz.yaml` `updateQuiz` | platí |

## Assessment – pokus, časovač, hodnocení, výsledky (`ASM`)

### Pokus

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-001 | Otevření kvízu studentem založí pokus, který patří dvojici uživatel + kvíz; pokusy o různé kvízy se navzájem neovlivňují. | `bart` otevře `quiz-1` a pak `quiz-2` → pokusy `bart:quiz-1` a `bart:quiz-2` | `QuizAttemptServiceTest#keepsAttemptsOfDifferentQuizzesApart`; `docs/backend-migration.md` §4 #8 | platí |
| ASM-002 | Pokus o kvíz s limitem má termín = čas spuštění + limit v minutách. | spuštěno 10:00:00, limit 15 → termín 10:15:00, `hasTimeLimit = true` | `QuizAttemptServiceTest#recordsTheDeadlineForATimedQuiz` | platí |
| ASM-003 | Kvíz s limitem `0`, `null` nebo záporným je bez limitu a nemá termín. | limit 0 → `hasTimeLimit = false`, spuštění vrátí `null` | `QuizAttemptServiceTest#marksAQuizWithoutALimitAsUntimed`, `#reportsNoDeadlineForAQuizWithoutALimit` | platí |
| ASM-004 | Opětovné otevření kvízu běžící pokus nezmění (termín se neposune). | spuštěno 10:00 s limitem 15, znovu otevřeno 10:10 → termín stále 10:15 | `QuizAttemptServiceTest#leavesARunningAttemptAloneWhenTheStudentReopensTheQuiz`; commit `5a178d3` | platí |
| ASM-005 | Spuštění vrací termín pokusu, který skutečně běží. | běžící pokus s termínem `now + 5 min`, otevřeno znovu s limitem 15 → vrací `now + 5 min` | `QuizAttemptServiceTest#reportsTheDeadlineOfTheAttemptThatIsActuallyRunning`; commit `22c486c` | platí |
| ASM-006 | Student dostane zbývající čas pokusu v celých sekundách, nikdy záporný; kvíz bez limitu zbývající čas nemá. | termín `now + 5 min`, limit 20 → 300 s (tolerance 295–300); termín `now + 20 min` → 1200 s; termín `now − 3 min` → 0; bez limitu → `null` | `QuizApiClientTest` (4 testy) | platí |
| ASM-007 | Zobrazení výsledku pokus nespouští ani nemění. | otevření `/quiz-result/result-1/quiz-1` → žádné spuštění pokusu o `quiz-1` | `QuizViewsKaribuTest#quizResultViewShouldRenderResultSummaryAndDetails`; commit `73557da` | platí |
| ASM-008 | Nedokončený pokus se smaže den po spuštění. | pokus spuštěný 1. 3. 10:00 → po 2. 3. 10:00 neexistuje | `QuizAttemptDocument` (TTL index `P1D` na `startedAt`); `docs/backend-migration.md` §3 | platí, netestováno |

### Časovač a automatické odeslání

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-009 | Odpočet začíná od zbývajícího času pokusu, ne od celého limitu; bez zbývajícího času (první otevření) od celého limitu. | limit 20, zbývá 300 s → „5 min“; limit 20, zbývá `null` → „20 min“ | `QuizTimerComponentTest#countsDownWhatIsLeftOfTheAttemptRatherThanTheWholeLimit`, `#countsDownTheWholeLimitWhenTheAttemptStartsHere`; commit `22c486c` | platí |
| ASM-010 | Zbývající čas se zobrazuje v celých minutách zaokrouhlených nahoru; při 60 s a méně „méně než minuta“. | 1198 s → „20 min“; 1080 s → „18 min“; 45 s → „méně než minuta“; 0 s → „méně než minuta“ | `QuizTimerComponentTest#theCountdownIsMeasuredInMinutesNotSeconds`, `#showsNoTimeLeftForAnAttemptThatHasAlreadyRunOut`, `#timerShouldUpdateDisplayWarnAndExpire` | platí |
| ASM-011 | Minutu před koncem dostane student jednou varování; prodloužení času se nenabízí. | zbývá 60 s → jedno varování; zbývá 30 s → žádné další | `QuizTimerComponentTest#timerShouldUpdateDisplayWarnAndExpire`; `docs/status.md` (Rozhodnutí: prodloužení se nezavádí) | platí |
| ASM-012 | Kvíz bez limitu časovač nemá. | limit `null`, `0` nebo `-1` → časovač skrytý, nic se automaticky neodešle | `QuizTimerComponentTest#constructor_withNullTimeLimit_shouldHideTimerContainer`, `#constructor_withZeroTimeLimit_shouldHideTimerContainer`, `#negativeTimeLimit_shouldBehaveLikeNoTimeLimit` | platí |
| ASM-013 | Po vypršení se kvíz odešle automaticky a jen jednou, bez souhrnu nezodpovězených otázek. | čas vyprší se 2 nezodpovězenými otázkami → jedno odeslání, žádný souhrn; druhé vypršení → nic | `QuizTimerComponentTest#handleTimeExpired_whenAlreadyExpired_shouldBeIdempotent`; `QuizPlayerComponent` (`submitConfirmed = true` při vypršení) | platí |
| ASM-014 | Automatické odeslání odešle i rozepsanou odpověď: otevřená odpověď se serveru hlásí průběžně po každé pauze v psaní a pole se před odesláním opustí. | student píše „mozek“, kurzor zůstává v poli, čas vyprší → odeslaná odpověď obsahuje `"mozek"`, výsledek ji nehlásí jako nezodpovězenou | `QuizPlayerComponentTest#theAutomaticSubmissionCommitsTheFieldBeingTypedInBeforePressingSubmit`; `QuestionRendererComponentsTest#openTextRendererSendsTheAnswerWhileItIsBeingTypedAndNotOnlyOnLeaving`; commit `5db1362` | platí |
| ASM-015 | Klient odesílá při vypršení s rezervou: odpočet startuje o 1 s níž a odešle, když zbývá ≤ 1 s. | zbývá 300 s → automatické odeslání nejpozději ~2 s před termínem serveru | `QuizTimerComponent` (konstruktor `startFrom − 1`, `remainingTimeSeconds <= 1`) | platí, netestováno |

### Odevzdání

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-016 | Odevzdání musí nést id kvízu. | `{quizId: " "}` → Validation „Odevzdání kvízu neobsahuje ID kvízu.“ | `QuizResultBackendService.submit` | platí, netestováno |
| ASM-017 | Odevzdání bez spuštěného pokusu se odmítne dřív, než se kvíz načte. | `bart` odevzdá `quiz-1`, který nespustil → Validation „Kvíz nebyl řádně spuštěn, nelze jej odevzdat.“, kvíz se nečte | `QuizResultBackendServiceTest#refusesASubmissionWithNoAttemptBehindItBeforeReadingTheQuiz`; `QuizAttemptServiceTest#rejectsASubmissionForAQuizThatWasNeverStarted`, `#refusesACheckForAQuizThatWasNeverStarted` | platí |
| ASM-018 | Odevzdání po termínu se odmítne. | termín `now − 1 s` → Validation „Časový limit kvízu vypršel.“ | `QuizAttemptServiceTest#rejectsASubmissionThatArrivesAfterTheTimeLimit`, `#refusesACheckThatArrivesAfterTheTimeLimit` | platí |
| ASM-019 | Kvíz bez limitu lze odevzdat kdykoli, dokud pokus existuje. | `hasTimeLimit = false`, termín `now − 3600 s` → přijato | `QuizAttemptServiceTest#acceptsALateSubmissionWhenTheQuizHasNoTimeLimit` | platí |
| ASM-020 | Jeden pokus lze odevzdat jen jednou. | dvě odevzdání téhož pokusu → první přijato, druhé Validation | `QuizAttemptServiceTest#rejectsASecondSubmissionOfTheSameAttempt` | platí |
| ASM-021 | Pokus se spotřebuje až těsně před zápisem výsledku: když selže načtení kvízu nebo hodnocení, pokus zůstane a student může odevzdat znovu. | načtení `quiz-1` selže → NotFound, pokus `bart:quiz-1` dál existuje; pořadí úspěchu: kontrola pokusu → hodnocení → spotřebování → zápis | `QuizResultBackendServiceTest#keepsTheAttemptWhenTheQuizCannotBeReadForGrading`, `#keepsTheAttemptWhenGradingFails`, `#spendsTheAttemptOnlyOnceTheResultIsAboutToBeWritten`; commit `5a178d3` | platí |
| ASM-022 | Když odeslání selže, odpovědi zůstanou a přehrávač se znovu povolí. | server vrátí chybu → tlačítko odeslat je znovu aktivní, vyplněné odpovědi zůstaly | `QuizViewsKaribuTest#quizPlayerSubmitShouldReEnablePlayerWhenValidationFails`; `QuizPlayerComponentTest#enableShouldReEnableSubmitButtonAfterDisable` | platí |

### Co je „zodpovězeno“ a odeslání s mezerami

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-023 | Otázka je zodpovězená, jakmile student poprvé změní její vstup; zůstane zodpovězená, i když hodnotu potom smaže. Kvíz je úplný, když jsou zodpovězené všechny otázky. | 1 otázka, student napíše „Femur“ → úplný; napíše a smaže → stále úplný; nic → neúplný | `QuizPlayerComponentTest#isCompleteShouldReturnFalseWhenNoAnswers`, `#isCompleteShouldReturnTrueWhenAllQuestionsAnswered`; `QuizPlayerComponent.onAnswersChanged` | platí |
| ASM-024 | První stisk „odeslat“ s nezodpovězenými otázkami nic neodešle, vypíše čísla chybějících otázek (od 1) s odkazy a tlačítko změní na „Odeslat i tak“; druhý stisk odešle. | 1 nezodpovězená otázka → 1. stisk: nic odesláno, souhrn `[1]` s odkazem `#otazka-1`, tlačítko „Odeslat i tak“; 2. stisk: odesláno | `QuizPlayerComponentTest#withQuestionsLeftBlankTheFirstSubmitListsThemInsteadOfSending`, `#aSecondSubmitGoesAheadWithoutTrappingTheUser`; `docs/status.md` (Rozhodnutí) | platí |
| ASM-025 | Když student doplní všechny chybějící otázky, souhrn zmizí, tlačítko se vrátí na „Odeslat kvíz“ a potvrzení „odeslat i tak“ propadne; doplní-li jen některé, souhrn vypíše jen zbylé. | souhrn `[1, 2]`, student odpoví na 1 → souhrn `[2]`; pak na 2 → souhrn skrytý, tlačítko „Odeslat kvíz“, další stisk se chová jako první | `QuizPlayerComponentTest#answeringTheLastMissingQuestionTakesTheSummaryAndTheSubmitAnywayLabelAway`, `#answeringOneOfSeveralMissingQuestionsLeavesOnlyTheRestListed`, `#onceEverythingIsAnsweredTheConfirmationStartsOver`, `#choosingAnOptionForTheLastMissingQuestionAlsoTakesTheSummaryAway`; commit `1ec4c11` (zlesak/mishappfrontend#90) | platí |
| ASM-026 | Řazení: položky se studentovi ukážou v náhodném pořadí; odeslaný seznam je indexovaný původním pořadím položek a nevybraná pozice je `-1`. | 3 položky, student určí pozice jen dvěma → odesláno pole délky 3 obsahující `-1` | `QuestionRendererComponentsTest#orderingRendererShouldReturnSelectedOrderAndDefaultMissingToMinusOne`; `OrderingQuestionRendererComponent` | platí |
| ASM-027 | Přiřazení: odeslaná mapa obsahuje jen levé položky, ke kterým student něco vybral. | 3 levé, vybráno L0→1, L1→0 → `{0:1, 1:0}` | `QuestionRendererComponentsTest#matchingRendererShouldReturnOnlySelectedPairs` | platí |
| ASM-028 | Více správných: odesílají se vlastní indexy možností od 0. | zaškrtnuta 3. možnost → `selectedItems = [2]` | `QuestionRendererComponentsTest#multipleChoiceRendererShouldSubmitTheOptionsOwnZeroBasedIndices` | platí |

### Hodnocení

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-029 | Každá otázka se hodnotí vše-nebo-nic: správná dostane všechny své body, jinak 0; částečné body neexistují. | 6 otázek všech typů za 2, 3, 4, 5, 6, 7 bodů, vše správně → 27 / 27, 100.0 %, všech 6 `isCorrect = true` | `QuizGradingServiceTest#awardsPointsForEveryQuestionTypeAnsweredCorrectly` | platí |
| ASM-030 | Více správných: odpověď je správná, když se množina zaškrtnutých rovná množině správných (pořadí nehraje roli). | klíč `[0, 1, 2]`, odesláno `[2, 1, 0]` → 1 bod; klíč `[0, 2]`, odesláno `[0]` → 0 | `QuizGradingServiceTest#multipleChoiceIgnoresTheOrderOptionsWereTickedIn`; `docs/backend-migration.md` §4 #1 | platí |
| ASM-031 | Jedna správná: zvolený index se musí rovnat správnému. | klíč 1, odesláno 1 → body; odesláno `null` → 0 | `QuizGradingServiceTest#awardsPointsForEveryQuestionTypeAnsweredCorrectly` (q2) | platí |
| ASM-032 | Přiřazení: odeslaná mapa {levý → pravý} se musí celá rovnat klíči; chybějící dvojice znamená špatně. | klíč `{0:1, 1:2, 2:0}`, odesláno totéž → 5 bodů; odesláno `{0:1, 1:2}` → 0 | `QuizEditorBackendContractTest#gradesAMatchingPairingThatIsNotItsOwnInverse`; `QuizGradingServiceTest#awardsPointsForEveryQuestionTypeAnsweredCorrectly` (q3) | platí |
| ASM-033 | Řazení: odeslaný seznam se musí rovnat správnému prvek po prvku. | klíč `[2, 0, 1]`, odesláno `[2, 0, 1]` → body; odesláno `[2, 0, -1]` → 0 | `QuizGradingServiceTest#awardsPointsForEveryQuestionTypeAnsweredCorrectly` (q4) | platí |
| ASM-034 | Otevřená bez přesné shody (`exactMatch` vypnuté nebo nevyplněné): shoda s kteroukoli uznávanou odpovědí po ořezu mezer, bez ohledu na velikost písmen; diakritika rozhoduje. | uznáváno `Mozeček`, odesláno `"  mozeček  "` → body; uznáváno `mozek`, odesláno `"  Mozek "` → body; odesláno `"mozecek"` proti `Mozeček` → 0 | `QuizGradingServiceTest#openTextMatchesRegardlessOfCaseAndSurroundingSpaces`; `QuizEditorBackendContractTest#ignoresCapitalisationOfAnOpenAnswerTheAuthorDidNotMarkExact` | platí |
| ASM-035 | Otevřená s přesnou shodou: po ořezu mezer musí sedět i velikost písmen. | uznáváno `Mozek`, `exactMatch = true`: `"mozek"` → 0; `" Mozek "` → body | `QuizEditorBackendContractTest#marksAnExactOpenAnswerWrongWhenTheCapitalisationDiffers`; commit `ebeef12` | platí |
| ASM-036 | Klik do textury: barva oblasti se porovná bez ohledu na velikost písmen; otázka bez uložené barvy je vždy špatně. | klíč `#AABBCC`, odesláno `#aabbcc` → body; klíč `null` → 0 | `QuizGradingServiceTest#awardsPointsForEveryQuestionTypeAnsweredCorrectly` (q6); `QuizGradingService.isCorrect` | platí |
| ASM-037 | Odpověď jiného typu, než je otázka, je špatně. | otázka SINGLE_CHOICE, odeslána odpověď OPEN_TEXT → 0 | `QuizGradingService.isCorrect` | platí, netestováno |
| ASM-038 | Výsledek obsahuje všechny otázky kvízu v jeho pořadí; nezodpovězená je nesprávná, za 0 bodů a bez odeslané odpovědi. | otázky za 4 a 6 bodů, zodpovězena správně jen první → 2 položky, druhá `isCorrect = false`, `submission = null`; 4 / 10, 40.0 % | `QuizGradingServiceTest#reportsSkippedQuestionsAsIncorrectInsteadOfOmittingThem`; `docs/backend-migration.md` §4 #4 | platí |
| ASM-039 | Odpovědi na otázky, které v kvízu nejsou, se ignorují. | kvíz s `q1` za 5 bodů, odesláno `q1` správně a `neznama-otazka` → 1 položka, 5 bodů | `QuizGradingServiceTest#ignoresSubmissionsForQuestionsThatAreNotPartOfTheQuiz` | platí |
| ASM-040 | Procento = získané / maximální × 100 bez zaokrouhlení; maximum je součet bodů všech otázek kvízu; při maximu 0 je procento 0. | 4 z 10 → 40.0; 1 ze 3 → 33.333…; prázdný kvíz → 0 / 0, 0.0 %, žádné položky | `QuizGradingServiceTest#reportsSkippedQuestionsAsIncorrectInsteadOfOmittingThem`, `#scoresAnEmptyQuizAsZeroWithoutDividingByZero`; `docs/backend-migration.md` §4 #3 | platí |
| ASM-041 | Více odeslaných odpovědí na tutéž otázku: platí první. | `[q1: "ano", q1: "ne"]`, klíč „ano“ → body | `QuizGradingService.indexSubmissions` | platí, netestováno |

### Výsledky

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| ASM-042 | Výsledek se uloží jako samostatný snímek: student, kvíz, název kvízu, název kapitoly v okamžiku odevzdání (nebo prázdný, když kapitola není nebo nejde načíst), body, maximum, procento, rozpis po otázkách včetně odeslaných odpovědí a čas. | odevzdání `quiz-1` „Kvíz“ z kapitoly „Mozek“ → `{userId: bart, quizId: quiz-1, name: "Kvíz", chapterName: "Mozek", …, questionResults: [...]}` | `QuizResultBackendService.submit`, `chapterNameOf` | platí, netestováno |
| ASM-043 | Výsledek zůstane čitelný po smazání kvízu: rozpis se vezme z uloženého výsledku v uloženém pořadí a maximum z výsledku. | výsledek s rozpisem [A správně 3 b., B špatně 0 b.], kvíz smazaný → 2 položky rozpisu, maximum 8 z výsledku | `QuizResultDetailCardComponentTest#shouldRenderTheStoredBreakdown_whenTheQuizHasBeenDeleted`, `#shouldRender_whenBothTheQuizAndTheBreakdownAreGone`; `QuizResultView`; commit `f1935df` | platí |
| ASM-044 | Výsledek u každé otázky ukáže odpověď studenta; správné odpovědi jen tehdy, když učitel u kvízu zapnul „Po odeslání ukázat studentům správné odpovědi“ (výchozí vypnuto), a když je vypnuté, API správné odpovědi vůbec nepošle. | vypnuto: položka obsahuje odpověď studenta, neobsahuje klíč; zapnuto: obsahuje i klíč | zlesak/mishappfrontend#91 → zlesak/mish#40; dnes výsledek ukazuje jen Správně/Špatně a body, ačkoli odeslanou odpověď ukládá | bug ve starém systému |
| ASM-045 | Slovní hodnocení výsledku: ≥ 90 % „Výborně!“, ≥ 75 % „Dobrá práce!“, ≥ 60 % „Prošel/a jste!“, jinak „Bohužel, zkuste to znovu.“ | 90.0 → „Výborně!“; 80.0 → „Dobrá práce!“; 65.0 → „Prošel/a jste!“; 50.0 → „Bohužel, zkuste to znovu.“ | `QuizScoreCardComponentTest` | platí |

## Vyhledávání, filtry a výpisy (`SRC`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| SRC-001 | Fulltext najde záznamy, jejichž text obsahuje **každé** slovo dotazu jako podřetězec bez ohledu na velikost písmen (ne kterékoli slovo). | záznamy A „Kapitola o mozku a míše“, B „Kapitola o srdci“; dotaz „Kapitola o mozku“ → `[A]` | `FullTextSearchServiceTest#requiresEveryWordOfTheQueryToBePresent`; `docs/status.md`; commit `73557da` | platí |
| SRC-002 | Dotaz se bere doslova, znaky regulárních výrazů nemají zvláštní význam. | text „C++ (základy) programování“; dotaz „C++ (základy)“ → nalezeno, bez chyby | `FullTextSearchServiceTest#treatsTheQueryLiterallyRatherThanAsAPattern` | platí |
| SRC-003 | Prázdný dotaz nebo jen mezery nevrátí nic (ne všechno). | `null`, `"   "` → `[]` | `FullTextSearchServiceTest#returnsNothingForAnEmptyQueryInsteadOfEverything` | platí |
| SRC-004 | Fulltext hledá jen v záznamech požadovaného druhu (dnes jen kapitoly). | dotaz „mozek“ pro kapitoly → jen záznamy typu CHAPTER | `FullTextSearchServiceTest#scopesTheSearchToTheRequestedKindOfEntity` | platí |
| SRC-005 | Text kapitoly v indexu je název a **text bloků** (odstavce, nadpisy, položky seznamů, citace, buňky tabulek, popisky) spojené mezerou, bez klíčů JSON (`blocks`, `type`, `data`, …) a bez značek HTML, normalizovaný bez diakritiky a malými písmeny; uložení kapitoly záznam nahradí; prázdný text se neindexuje. | kapitola „Mozek“ s odstavcem `<b>Explorativní</b> přístup` → index `"mozek explorativni pristup"`; dotaz „paragraph“ ani „data“ ji nenajde, dotaz „explorativni“ ano | dnes `ChapterBackendServiceTest#indexesAChapterForSearchWhenItIsStored` (indexuje surový JSON, otevřená otázka 8); zlesak/mish#74; ADR 0005 R26; `@mish/content` `extractText` | změna ve v1 |
| SRC-006 | Smazaná kapitola z vyhledávání zmizí. | smazání `ch-1` → dotaz, který ji dřív našel, vrátí `[]` | `ChapterBackendServiceTest#dropsTheSearchEntryAndDetachesTheQuizzesWhenAChapterIsDeleted`; `docs/backend-migration.md` §4 #11 | platí |
| SRC-007 | Hledání kapitol najde kapitolu, když její název obsahuje dotaz **nebo** její text odpovídá fulltextu; filtr autora a data přitom platí dál. | kapitoly „Lebka“ (obsah zmiňuje „mozek“) a „Mozek“ od různých autorů; dotaz „mozek“ + autor `alice` → jen kapitoly `alice`, které „mozek“ mají v názvu nebo obsahu | `ChapterBackendService.list`; commit `73557da`; `docs/backend-migration.md` §4 #16 | platí, netestováno |
| SRC-008 | Vyhledávání ignoruje diakritiku (v názvech i ve fulltextu). | dotaz „explorativni“ → najde „Explorativní test kapitola“ | zlesak/mishappfrontend#88 → zlesak/mish#24; dnes `regex(…, "i")` diakritiku rozlišuje | bug ve starém systému |
| SRC-009 | Kvízy, modely a výsledky se hledají jen v názvu, jako doslovný podřetězec bez ohledu na velikost písmen. | dotaz „mozek“ → „Kvíz o Mozku“ nalezen; dotaz „a.b*c“ hledá přesně `a.b*c` | `ListingQueriesTest#matchesNamesAnywhereAndRegardlessOfCase`, `#treatsCharactersWithMeaningInPatternsAsPlainText` | platí |
| SRC-010 | Výpis modelů jde hledat podle názvu stejně jako kapitoly a kvízy. | dotaz „lebka“ ve výpisu modelů → modely s „lebka“ v názvu | zlesak/mishappfrontend#89 → zlesak/mish#24; backend to umí, UI má pole vypnuté | bug ve starém systému |
| SRC-011 | Filtr kapitol podle obsaženého modelu: název modelu (podřetězec, bez ohledu na velikost písmen) se převede na modely a vrátí se kapitoly, které některý z nich obsahují; když žádný model neodpovídá, nevrátí se žádná kapitola. | modelName „femur“ → kapitoly s modelem „Femur L“ nebo „femur P“; modelName „xyz“ → `[]`. Filtr se nabízí jen u kapitol | `ChapterBackendService.list`; `ListingQueries.modelIdsByName`; `ListingToolbarTest#theModelFilterIsOfferedOnlyWhereModelsExist`, `#aHiddenModelFilterSendsNothing` | platí |
| SRC-012 | Nevyplněné filtry (null, prázdné, jen mezery) se ignorují. | `{name: "", creatorId: "  "}` → bez omezení | `ListingQueriesTest#ignoresAFilterThatTheUserLeftEmpty` | platí |
| SRC-013 | Hledaný výraz se ořízne; vyplněný název má přednost před volným textem. | `"  mozek  "` → `"mozek"`; `"   "` → žádný výraz | `ListingQueriesTest#reportsTheFreeTextTermTheUserTyped` | platí |
| SRC-014 | Autor se filtruje podle zobrazovaného jména (podřetězec, bez ohledu na velikost písmen), ne podle id. | creatorName „novak“ → položky autora „novakj“ | `ListingQueries.baseQuery`; `ListingToolbarTest#theAuthorAndDateFiltersTravelWithTheEvent` | platí |
| SRC-015 | Rozmezí data vytvoření platí včetně obou krajních dnů v časové zóně uživatele: „od“ od půlnoci prvního dne, „do“ do konce posledního dne; vyplněná jen jedna hranice omezuje jen z té strany. | zóna Europe/Prague, od 2026-03-01 do 2026-03-31 → `created ≥ 2026-02-28T23:00:00Z` a `≤ 2026-03-31T21:59:59.999999999Z`; jen „do“ → jen horní mez | `ListingQueriesTest#narrowsByCreatorAndCreationWindow`, `#appliesOnlyTheEndOfAnOpenCreationWindow`; `ListingToolbarTest#theAuthorAndDateFiltersTravelWithTheEvent`; commit `1c66b46` | platí |
| SRC-016 | Výchozí stránkování je stránka 0, 10 položek, řazení podle názvu vzestupně; nové hledání vrátí na stránku 0 a zachová zvolenou velikost stránky. | velikost 20, stránka 4, nové hledání řazené `created DESC` → stránka 0, velikost 20, `created DESC` | `FilterParametersTest#setFilteredParameters_shouldResetPaginationAndApplyFilter`; `FilterParameters` | platí |
| SRC-017 | Přechod na jinou stránku zachová velikost stránky i řazení. | `(1, 20, name ASC)`, stránka 4 → `(4, 20, name ASC)` | `FilterParametersTest#setPageNumber_shouldKeepPageSizeAndSorting` | platí |
| SRC-018 | Řadit lze jen podle `name, created, updated, description, creatorId, creatorName, totalScore, percentage` (první písmeno může být velké); jiné pole se zahodí a výpis je neřazený. | `Name` → `name`; `password` → bez řazení | `ListingQueries.normaliseSortField`; `ListingToolbarTest#everySortTheToolbarOffersIsOneTheBackendCanActuallyApply`; commit `1c66b46` | platí |
| SRC-019 | Celkový počet položek se počítá stejným filtrem jako stránka. | 31 kapitol, filtr odpovídá 11 → `total = 11` | `ListingQueries.page`; `docs/backend-migration.md` §4 #14 | platí, netestováno |
| SRC-020 | Prázdná stránka neprázdného výpisu hlásí skutečný celkový počet a nabízí stránkování; úplně prázdný výpis stránkování nemá. | `page(elements [], total 11, page 2)` → stránkování zobrazené; `page([], 0, 0)` → bez stránkování, „Nebyly nalezeny žádné položky.“ | `ChapterListingViewKaribuTest#aPageThatCameBackEmptyStillOffersAWayBackToTheItemsThatRemain`, `#aTrulyEmptyListingHasNothingToPageThrough`, `#anEmptyResultSaysSoInBothPlaces`; commit `1c66b46` | platí |

## Přihlášení, role a oprávnění (`AUTH`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| AUTH-001 | Role se berou jen z `realm_access.roles`; platí jen `student`, `teacher` a `admin`, ostatní hodnoty (`default-roles-mish`, `offline_access`, …) se ignorují. Klientské role (`resource_access`) se nečtou. | realm `[teacher, default-roles-mish, offline_access]` → `{teacher}`; jen klient `mish: [admin]` → `{}`; bez claimu → `{}` | zlesak/mish#65; dnes i `resource_access` a převod na `ROLE_…` (`SecurityConfigTest`, 8 testů `oidcUserService_*`) | změna ve v1 |
| AUTH-002 | Role se přidělují skupinami Keycloaku: `MISH-ucitele` → `teacher`, `MISH-spravci` → `admin`; `student` je výchozí role realmu a má ji každý. Změna členství se projeví až v novém tokenu (po dalším přihlášení). | `alice` → `{student, teacher}`; `bart` → `{student}`; `carol` → `{student, admin}`; `bart` přidaný do `MISH-ucitele` → `teacher` až po novém přihlášení | zlesak/mish#65; [`infra/keycloak/realm-mish.json`](../infra/keycloak/realm-mish.json) (ověřeno proti Keycloaku 26.4.7); dnes `teacher` složená z `create_chapter`, `create_quiz`, `student_action` (`mock-realm.json`) | změna ve v1 |
| AUTH-003 | Id uživatele je claim `sub` (OIDC i bearer token); nepřihlášený nemá id a akce vyžadující přihlášení se mu odmítnou. | OIDC `sub alice-sub` → `alice-sub`; JWT `sub bart-sub` → `bart-sub`; anonym → `null`, `requireUserId` → Forbidden „Pro tuto akci je nutné být přihlášen.“ | `CurrentUserProviderTest#takesTheUserIdFromTheLoggedInOidcUser`, `#alsoAcceptsABearerTokenPrincipal`, `#treatsAnAnonymousVisitorAsNobody`, `#treatsAnEmptyContextAsNobody` | platí |
| AUTH-004 | Jméno autora pro zobrazení je `preferred_username`, jinak `name`, jinak jméno z přihlášení. | `{preferred_username: "alice", name: "Alice N."}` → `alice`; `{name: "Alice N."}` → `Alice N.` | `CurrentUserProvider.currentUserName`; commit `1187daf` | platí, netestováno |
| AUTH-005 | Uživatel má roli X, když je X mezi rolemi z AUTH-001. Role se sčítají; `admin` neobsahuje `teacher` (rozhodnutí D2): správce, který tvoří obsah, je i ve skupině `MISH-ucitele`. | role `{student, teacher}` → `teacher` ano, `admin` ne; `carol` `{student, admin}` → `teacher` ne | `CurrentUserProviderTest#recognisesTheRolesTheUserHolds`; zlesak/mish#65; D2 | změna ve v1 |
| AUTH-006 | Vlastník (`ownerId`, rozhodnutí D6) s rolí `teacher` smí upravit, publikovat a smazat svůj obsah. Vlastník bez role `teacher` (odebraný ze skupiny) svůj obsah už nemění. `creatorId` je jen historický autor a o oprávnění nerozhoduje. | `alice` (teacher, `ownerId = alice`) mění svou kapitolu → povoleno; `alice` po odebrání z `MISH-ucitele` → `403 ROLE_REQUIRED`; kapitola předaná `dave` (`creatorId = alice`, `ownerId = dave`) → `alice` 403 | matice `*.edit-own`, `*.publish-own`, `*.delete-own`; D6; dnes stačí autorství bez učitelské role (`CurrentUserProviderTest#letsAnAuthorChangeTheirOwnContent`) | změna ve v1 |
| AUTH-007 | Cizí kapitolu, model a kvíz smí měnit, publikovat, mazat a předávat jen jejich vlastník a správce; jiný učitel ne (rozhodnutí D1, #45 varianta B). Dnes smí každý učitel cokoli. | `alice` mění kapitolu `dave` → `403 NOT_PERMITTED`; `carol` (admin) totéž → povoleno | dnes `CurrentUserProviderTest#letsATeacherChangeSomebodyElsesContent`; zlesak/mish#45, #111; D1; matice `*.edit-others`, `*.publish-others`, `*.delete-others` | změna ve v1 |
| AUTH-008 | Kdo nemá roli `teacher`, obsah nevytvoří, nezmění ani nesmaže, vlastní ani cizí. | `bart` (student) mění kapitolu → `403 ROLE_REQUIRED`, `params.roles = [teacher]` | `CurrentUserProviderTest#refusesAnAuthorWhoIsNeitherTheOwnerNorATeacher`; matice | platí |
| AUTH-009 | Obsah bez vlastníka (`ownerId = null`) se řídí jako cizí obsah: měnit, publikovat a mazat ho smí jen správce, který mu může přiřadit vlastníka (#113). Nepřihlášený nikdy. Starý systém ho dovoloval komukoli s právem tvorby; data ze starého systému se nepřenášejí (D8), takový obsah vznikne jen výjimečně (např. smazaný účet vlastníka). | `ownerId null`: `alice` (teacher) mění → 403; `carol` (admin) → povoleno; anonym → 401 | dnes `CurrentUserProviderTest#letsAnyoneChangeContentThatRecordsNoAuthor`, `#refusesAnAnonymousCallerOutright`; D1, D8 | změna ve v1 |
| AUTH-010 | Pravidla vlastnictví z matice platí pro všech šest zápisů existujícího obsahu: úprava a smazání kapitoly, modelu i kvízu. | `bart` upraví / smaže kapitolu, model, kvíz `alice` → 403; `alice` totéž u svého → povoleno | matice `*.edit-*`, `*.delete-*`; dnes pravidlo autor-nebo-učitel (`ChapterBackendServiceTest#letsOnlyTheAuthorOrATeacherEditAChapter` a další, commit `2e447bf`) | změna ve v1 |
| AUTH-011 | Odmítnutý zápis nezmění nic: nesmaže se dokument, neodpojí kvízy a u modelu se ani neuloží nové soubory. | ne-učitel nahrazuje soubory cizího modelu → Forbidden, žádný soubor uložen, model neuložen; ne-učitel maže cizí kapitolu → kvízy zůstanou připojené | `ModelBackendServiceTest#letsOnlyTheAuthorOrATeacherReplaceAModelsFiles`, `#letsOnlyTheAuthorOrATeacherDeleteAModel`; `ChapterBackendServiceTest#letsOnlyTheAuthorOrATeacherDeleteAChapter` | platí |
| AUTH-012 | Tvorba kapitol, modelů a kvízů vyžaduje roli `teacher` (správce bez role učitele ne, rozhodnutí D2). Oprávnění se vynucuje na serveru, ne jen v UI. | `bart` volá vytvoření kapitoly přímo na backendu → `403 ROLE_REQUIRED`; `carol` → 403 | `x-mish-roles` v `docs/api`; zlesak/mish#65; D2; dnes role `CREATE_CHAPTER` / `CREATE_QUIZ` (`@PreAuthorize`) | změna ve v1 |
| AUTH-013 | Student dostane kvíz bez klíče odpovědí; s klíčem (`getQuizWithAnswers`) jen vlastník kvízu s rolí `teacher` a správce (D1). Jiný učitel klíč zatím nedostane (Q16). | `bart` čte `quiz-1` → bez `answers`; `alice` (vlastník) → s `answers`; `carol` → s `answers`; `dave` (teacher, ne vlastník) → 403; `bart` volá `with-answers` → 403 | `QuizBackendServiceTest#theStudentReadLeavesTheAnswerKeyOut`, `#theAuthoringReadKeepsTheAnswerKey`; dnes role `CREATE_QUIZ` pro jakýkoli kvíz; matice `quiz.read-answer-key*` | změna ve v1 |
| AUTH-014 | Každý vidí své výsledky; učitel navíc výsledky studentů zapsaných v kurzu, který vlastní (CRS-010), ne všechny. Cizí výsledek je zakázaný (`403 NOT_PERMITTED`), neexistující „nenalezen“; výpis cizí výsledky jen vynechá. | `alice` vlastní kurz „Mozek“, `bart` je v něm zapsaný: výsledek `bart` → povoleno; výsledek studenta mimo kurzy `alice` → 403; `bart` čte výsledek `alice` → 403; výpis pro `bart` → jen `userId = bart`; `"nope"` → 404 | zlesak/mish#56, #119 (nahrazuje F16 z #111, riziko v #97 zrušeno); dnes učitel vidí všechny (`QuizResultBackendService.require`, `.list`) | změna ve v1 |
| AUTH-015 | Výpis výsledků nenese rozpis po otázkách a lze ho omezit na jeden kvíz. | výpis s `quizId quiz-1` → jen výsledky `quiz-1`, bez `questionResults` | `QuizResultBackendService.list`; `QuizViewsKaribuTest#quizResultsListingShouldPropagateQuizIdIntoFilterAndRenderItems` | platí |
| AUTH-016 | Učitelské obrazovky (tvorba kapitoly, modelu, kvízu) jsou jen pro roli `teacher`; administrační centrum se ruší a stará adresa `/administration` přesměruje na výpis kapitol. Kdo roli nemá, dostane stránku 403, která vysvětlí, jak roli učitele získat. | `bart` → tvorba kvízu → stránka 403 s návodem; `/administration` → výpis kapitol | zlesak/mish#28, #64; dnes `/administration` pro ADMIN nebo TEACHER (`e2e/student-no-teacher-routes.spec.ts`, `e2e/auth-role-guard.spec.ts`) | změna ve v1 |
| AUTH-017 | Ostatní routy aplikace (`/chapters`, `/chapter/{id}`, `/models`, `/model/{id}`, `/quizes`, `/quiz/{id}`, `/playQuiz/{id}`, `/quiz-result/…`, `/quizes-results`, `/documentation`) jsou pro každého přihlášeného; úvod `/` a `/accessibility` i pro nepřihlášené. | `bart` otevře `/quizes-results` a `/documentation` → zobrazeno; anonym `/accessibility` → zobrazeno | `e2e/student-access.spec.ts`, `e2e/public-routes.spec.ts`; `@PermitAll` / `@AnonymousAllowed` ve views | platí |
| AUTH-018 | Nepřihlášený na chráněné routě je přesměrován na přihlášení. | anonym `GET /administration` → 3xx na `/oauth2/authorization/…` | `SecurityConfigTest.HttpFilterChainIntegrationTest#unauthenticatedRequestToProtectedRoute_shouldRedirectToOAuth2Login` | platí |
| AUTH-019 | Bez přihlášení jsou dostupné jen `/img/**`, `/skybox/**`, `/custom-logout` a `/actuator/health`; `/api/**` (stahování modelů) vyžaduje přihlášení. | anonym `GET /custom-logout` → ne 401/403; anonym `GET /api/model/download/x` → soubor nedostane (přesměrování na přihlášení) | `SecurityConfigTest#customLogoutShouldBeAccessible`; `SecurityConfig.securityFilterChain` | platí |
| AUTH-020 | Odhlášení (GET i POST, i opakovaně) zruší session a přesměruje na odhlášení v Keycloaku s `id_token_hint` a `post_logout_redirect_uri` v realmu z konfigurace. | `GET /custom-logout` při realmu `my-realm` → redirect na `…/realms/my-realm/protocol/openid-connect/logout?id_token_hint=…&post_logout_redirect_uri=…` | `LogoutControllerWebMvcTest` (5 testů) | platí |
| AUTH-021 | Oprávnění se kontroluje před validací: role → existence → podmínka matice → tvar a doménová pravidla → podmíněný zápis s verzí. | ne-vlastník posílá neplatnou úpravu kvízu → 403, ne 422; ne-vlastník maže používaný model → 403, ne 409; vlastník s neplatnými daty → 422 | zlesak/mish#80; `checkOrder` v `docs/security/permissions.yaml`; dnes kapitola a kvíz validují před oprávněním | změna ve v1 |
| AUTH-022 | Zamítnutí 403 říká proč: chybí role → `code: ROLE_REQUIRED` s `params.roles`; role je, ale matice pro tento objekt akci nedovolí → `NOT_PERMITTED`. Text skládá UI. | `bart` vytváří kapitolu → `ROLE_REQUIRED`, `roles [teacher]`; `bart` čte cizí výsledek → `NOT_PERMITTED` | zlesak/mish#64, #109, #117; `Problem` v `docs/api/common.yaml` | změna ve v1 |
| AUTH-023 | Vlastníka kapitoly, modelu nebo kvízu (`ownerId`, D6) smí změnit jen `admin`; `creatorId` zůstává; původní vlastník obsah dál vidí, ale neupravuje; změna jde do auditu. | `carol` převede kapitolu `alice` na `dave` → `dave` smí upravit, `alice` dostane 403; `alice` sama vlastníka změnit nesmí | zlesak/mish#113; matice `*.change-owner` (operace v kontraktu přijde s #113) | změna ve v1 |
| AUTH-024 | Koncept kapitoly a modelu vidí všichni učitelé (ADR 0005 R35, #46), koncept kvízu a kurzu jen vlastník a správce (ostatní učitelé podle Q10, do rozhodnutí ne); upravuje ho jen vlastník a správce (D1). Student koncept nenajde ve výpisu ani hledání (ani v `total`) a přímý přístup vrátí 404 (rozhodnutí D7). Koncept kvízu nejde spustit nikým. | `bart` otevře koncept `quiz-2` podle id → 404; `dana` otevře koncept kapitoly `alice` → zobrazeno, uložení → 403; `alice` spouští koncept kvízu → odmítnuto | zlesak/mish#46, #47, #58, #119; D7; ADR 0005 R35; matice `*.read-own`, `*.read-others`, `model.read-draft`, `quiz.take` | změna ve v1 |
| AUTH-025 | Odpověď studentovi nikdy nenese klíč odpovědí kvízu: žádná odpověď operace, kterou smí volat student (`x-mish-roles` prázdné nebo se `student`, veřejná operace), v žádné hloubce nedosáhne na **schéma klíče odpovědí** (`Answer`, `AnswerBase`, každé `*AnswerData`, `QuizWithAnswers`; v kontraktu označené `x-mish-answer-key: true`) ani na vlastnost pojmenovanou jako klíč (`answers`, `answerKey`, `acceptableAnswers`, `correct`, `isCorrect`, `correct…`). Vlastnost, která klíč jen připomíná, nese výslovnou výjimku `x-mish-answer-key: false` s důvodem. Volný objekt (`additionalProperties: true`, např. `ContentBlock.data`, `params`) kontrakt neprohlédne; tam pravidlo drží test služby. | do `QuickChapter` přidané `quizzes[].answers` → Spectral `mish-student-no-answer-key` selže; pole `areaHint: $ref TextureClickAnswerData` (klíč v `hexColor`) → selže podle značky; `options[].isCorrect` → selže podle jména; `QuizValidationQuestion.isCorrect` (hodnocení vlastní odpovědi, výjimka) projde; `getQuizWithAnswers` (jen `teacher`, `admin`) klíč nést smí | otevřená otázka 7 (starý `ChapterBackendService.require`); zlesak/mish#73; pravidlo `.spectral.yaml`, canary 2 a 2b v `scripts/api/spectral-canary.sh`; test služby kvízů v M3 (#26, #27) | změna ve v1 |

## Kurzy, skupiny, zápisy a zpřístupnění (`CRS`)

Nová doména (zlesak/mish#119, [ADR 0003](adr/0003-kurzy-a-pristup.md)); starý systém přístup ke
kapitolám neomezuje (AUTH-017). Oprávnění k akcím nad kurzy, skupinami a zpřístupněním je v
[`docs/security/permissions.yaml`](security/permissions.yaml).

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| CRS-001 | Kapitolu bez platného zpřístupnění vidí jen její vlastník a správce (ostatní učitelé podle Q10). Kapitola nemusí být v žádném kurzu. | kapitola `ch-1` (vlastník `alice`) bez zpřístupnění: `bart` → 404 (D7) a ve výpisu chybí; `alice`, `carol` → zobrazeno | zlesak/mish#119; matice `chapter.read-*` | nové ve v1 |
| CRS-002 | Student smí číst publikovanou kapitolu, když má platné zpřístupnění kapitoly on, skupina, jejímž je členem, nebo všichni přihlášení. Přístup je sjednocení všech zpřístupnění (přímých i zděděných z kurzů). | `ch-1` zpřístupněná skupině `G`; `bart` ∈ `G` → zobrazeno; `dana` ∉ `G` → 404; přidáno zpřístupnění „všem přihlášeným“ → `dana` zobrazeno; koncept se zpřístupněním → `bart` 404 | zlesak/mish#119; `chapter.yaml` | nové ve v1 |
| CRS-003 | Zpřístupnění s intervalem platí jen uvnitř intervalu od–do včetně mezí; chybějící mez = bez omezení; `validTo` před `validFrom` se odmítne. | `validFrom 2027-02-01T08:00Z`: 07:59 → bez přístupu, 08:00 → přístup; `validTo < validFrom` → 422 | zlesak/mish#119 („od data / do data“); uzavřený interval je návrh (ADR 0003) | nové ve v1 |
| CRS-004 | Kapitola může být ve více kurzech; kurz drží jen odkaz a pořadí, kapitola se nekopíruje. Kurz určuje pořadí a „Další kapitolu“ (#53). | `ch-1` v kurzech „Mozek“ a „Hlava“ → jedna kapitola, úprava se projeví v obou; „Další kapitola“ v „Mozek“ podle pořadí kurzu | zlesak/mish#119, #53 | nové ve v1 |
| CRS-005 | Kurz oprávnění nenese: jeho zpřístupnění se při uložení rozepíše na zděděná zpřístupnění kapitol kurzu. Přidaná kapitola je dostane, odebraná ztratí; zrušení zpřístupnění kurzu nebo smazání kurzu zruší zděděná, přímá zůstanou. Zděděné nejde zrušit u kapitoly. | kurz `K` s `ch-1`, `ch-2` zpřístupněn `G` → obě kapitoly mají zděděné zpřístupnění `G`; přidání `ch-3` → i `ch-3`; odebrání `ch-1` z `K` → `ch-1` ztratí zděděné; DELETE zděděného u `ch-2` → `409 GRANT_INHERITED` | zlesak/mish#119; cizí kapitoly v kurzu Q13 | nové ve v1 |
| CRS-006 | Student vidí kurz, když je publikovaný a smí číst aspoň jednu jeho kapitolu; nepřístupné kapitoly kurzu se mu nevrátí. | `K` = [`ch-1` přístupná, `ch-2` ne] → `bart` vidí `K` jen s `ch-1`; žádná přístupná → `K` ve výpisu chybí, detail 404 | zlesak/mish#119 | nové ve v1 |
| CRS-007 | Kvíz dědí viditelnost z kapitoly: student ho vidí a spustí, jen když je kvíz publikovaný a jeho kapitolu smí číst. Kvíz bez kapitoly podle Q11. | `quiz-1` ke `ch-1`: `bart` s přístupem ke `ch-1` → spustí; bez přístupu → 404 ve výpisu i při spuštění | zlesak/mish#119 („viditelnost se dědí“), #58 | nové ve v1 |
| CRS-008 | Skupinu se zdrojem `moodle` nejde ručně měnit ani smazat; mění ji jen synchronizace. Ručně se zakládají jen skupiny `manual`. | `alice` přidá člena do skupiny `moodle` → `409 GROUP_SYNCED`; `createGroup` → vždy `source: manual` | zlesak/mish#119, #121 | nové ve v1 |
| CRS-009 | Role Instructor z LTI (Moodle) nedává globální roli `teacher`; role se dál čtou jen z tokenu Keycloaku (AUTH-001). | uživatel s LTI rolí Instructor bez skupiny `MISH-ucitele` → `createChapter` 403 `ROLE_REQUIRED` | zlesak/mish#121, #111 (komentář) | nové ve v1 |
| CRS-010 | Učitel vidí výsledky studentů zapsaných (přímo nebo přes skupinu) v kurzu, který vlastní; zda jen u kvízů z kapitol toho kurzu, je Q12 (návrh: ano). | `alice` vlastní `K`, `bart` ∈ `G` zapsané v `K` → výsledek `bart` z kvízu v `K` povolen; student, který v žádném kurzu `alice` není → 403 | zlesak/mish#56, #119 (nahrazuje F16, #97) | nové ve v1 |
| CRS-011 | ~~Migrace dá každé publikované kapitole zpřístupnění „všem přihlášeným“.~~ Zrušeno: nový systém startuje bez dat starého systému (D8); stejný účinek pro nový obsah má CRS-013. | – | zlesak/mish#119; zrušeno rozhodnutím D8 ([#11](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576)) | zrušeno |
| CRS-012 | Zápis sám přístup nedává; odchod ze skupiny nebo zrušení zápisu ukončí přístup, který plynul jen z nich, výsledky studenta zůstanou. | `bart` odebrán z `G` → kapitoly zpřístupněné jen `G` → 404; jeho výsledky zůstanou uložené a čitelné pro něj (#110); zda je dál vidí vlastník kurzu, ze kterého odešel, rozhodne Q12 | zlesak/mish#119, #121, retence #110 | nové ve v1 |
| CRS-013 | Publikování kapitoly (`state` → `published`) samo založí přímé zpřístupnění „všem přihlášeným“ bez intervalu, pokud ho kapitola ještě nemá; zrušení publikování ho nemaže a opětovné publikování nezaloží druhé. | `alice` publikuje `ch-1` → `bart` ji vidí; zrušení publikování → `bart` 404 (koncept); nové publikování → zpřístupnění je jedno | rozhodnutí D5 ([#119](https://github.com/zlesak/mish/issues/119#issuecomment-7230036734)); ADR 0003 pravidlo 3; `chapter.yaml` `updateChapter` | nové ve v1 |

## Asynchronní operace a idempotence (`OPS`)

Nová pravidla (zlesak/mish#117, #123); starý systém dělá nahrání modelu i import synchronně v jednom
požadavku. Tvar je v [`docs/api/operations.yaml`](api/operations.yaml) a `Operation` v `common.yaml`.

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| OPS-001 | Dlouhá operace (zpracování modelu, import z Moodlu, reindex, výmaz dat) odpoví po synchronních kontrolách (oprávnění, tvar, verze) `202 Accepted` s `Location` na `/operations/{id}` a tělem operace; výsledný zdroj je v `resource` operace. Chyba kontroly přijde hned, ne v operaci. | `alice` nahraje model → `202`, `Location: /operations/op-1`, `state: queued`, `resource.type: model`; `bart` nahraje model → `403` hned, operace nevznikne | zlesak/mish#117, #123 | nové ve v1 |
| OPS-002 | Stav jde jen dopředu: `queued → running → succeeded / failed / cancelled` (nebo `queued → cancelled`); koncový stav se nemění a `progress.percent` neklesá. `failed` nese chybu ve tvaru `Problem` (`code`, `params`). | operace v `succeeded` → další změna se neuloží; antivirus najde virus → `failed`, `error.code` podle katalogu | zlesak/mish#123 | nové ve v1 |
| OPS-003 | Operaci vidí a sleduje jen ten, kdo ji spustil, a správce; ostatním je `404` a ve výpisu chybí. | `alice` čte `op-1` → zobrazeno; `bart` → 404; `carol` → zobrazeno | matice `operation.read-*` | nové ve v1 |
| OPS-004 | Zrušit jde jen operaci v `queued` nebo `running`, jejíž druh to dovoluje; zrušení uklidí, co operace stihla zapsat (žádné osiřelé soubory), opakované zrušení je idempotentní a operace v koncovém stavu vrátí `409 OPERATION_FINISHED`. | zrušení běžícího zpracování modelu → `cancelled`, soubory i model pryč; zrušení `succeeded` → 409 | zlesak/mish#123 (kompenzace) | nové ve v1 |
| OPS-005 | Průběh jde přes SSE: po připojení přijde aktuální stav, pak každá změna, po koncovém stavu se proud zavře; po výpadku klient pokračuje s `Last-Event-ID`, a když SSE nejde, dotazuje se na detail v intervalu `Retry-After`. | připojení k běžící operaci → první událost `running 40 %`; přerušení a `Last-Event-ID: 3` → události od 4 | zlesak/mish#117, #123 | nové ve v1 |
| OPS-006 | Zápis se stejným `Idempotency-Key` od stejného uživatele a se stejným tělem do 24 h (návrh) vrátí uloženou odpověď a nic znovu nezapíše; stejný klíč s jiným tělem → `422 IDEMPOTENCY_KEY_MISMATCH`. Povinný je u odevzdání kvízu, nahrání a náhrady modelu a dlouhých operací (chybí → 400), volitelný u ostatních vytvoření. | odevzdání kvízu dvakrát se stejným klíčem → podruhé stejný `201` a výsledek, jeden záznam; stejný klíč, jiné odpovědi → 422 | zlesak/mish#123 (idempotence) | nové ve v1 |
| OPS-007 | Model ve zpracování není použitelný (nejde vložit do kapitoly ani otázky) a má `processingOperationId`; při náhradě souborů platí do `succeeded` stará verze; při `failed` nově nahraného modelu se model i soubory odstraní. | nahrání → model s `processingOperationId = op-1`; vložení do kapitoly → 422; `op-1 failed` → model 404, v GridFS nic | zlesak/mish#117, #123, #86; navazuje na MOD-008 | nové ve v1 |

## Auditní stopa a logování (`AUD`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| AUD-001 | Úspěšné vytvoření, úprava a smazání kapitoly, modelu a kvízu zapíše auditní záznam s akcí, výsledkem `success`, druhem, id a názvem entity. | smazání `quiz-1` „Kvíz o mozku“ → `{event.action: delete, event.outcome: success, mish.entity.type: quiz, mish.entity.id: quiz-1, mish.entity.name: "Kvíz o mozku"}` | `QuizBackendServiceTest#deletingAQuizRecordsTheNameThatWasRemoved`; `AuditLog`; commit `1187daf` | platí |
| AUD-002 | Odevzdání kvízu zapíše záznam `submit` / `success` s druhem `quizResult`, id výsledku a názvem kvízu. | odevzdání „Kvíz“ → `{action: submit, entity.type: quizResult, entity.id: <id výsledku>, entity.name: "Kvíz"}` | `QuizResultBackendService.submit` | platí, netestováno |
| AUD-003 | Každý auditní záznam nese `event.dataset = "mish.audit"`, akci a výsledek malými písmeny, `user.id` (sub, ne jméno) a `trace.id`; zamítnutí a selhání navíc důvod (`mish.reason`). Obsah psaný uživatelem se neloguje, jen názvy entit. | zamítnuté smazání → `{event.dataset: mish.audit, event.action: delete, event.outcome: denied, user.id: bart-sub, mish.reason: "…"}`, bez obsahu kapitoly | `AuditLog`; `docs/logging.md` | platí, netestováno |
| AUD-004 | Požadavek, který nic nezměnil, se do auditu jako úspěch nezapíše. | smazání neexistujícího kvízu → žádný auditní záznam | `QuizBackendServiceTest#deletingAQuizThatIsNotThereIsReportedRatherThanAuditedAsASuccess` | platí |
| AUD-005 | Zamítnuté pokusy se zapisují s výsledkem `denied` a nepovedené zápisy s `failure` (smazání kapitoly, úprava a smazání kvízu a modelu, odevzdání kvízu, stažení souboru). | ne-autor maže cizí kapitolu → Forbidden **a** záznam `delete/denied/chapter`; odevzdání po termínu → záznam `submit/failure` | zlesak/mishappfrontend#56 → zlesak/mish#17; dnes se volá jen `success()` | bug ve starém systému |
| AUD-006 | Korelační id požadavku se převezme z hlavičky `X-Request-Id`, má-li nejvýš 64 znaků z `A–Z a–z 0–9 . _ -`; jinak se vygeneruje nové. Vrací se v odpovědi ve stejné hlavičce. | `X-Request-Id: abc-123` → `trace.id = abc-123`, odpověď `X-Request-Id: abc-123`; `X-Request-Id: a b` nebo 65 znaků → nové UUID | `LoggingContextFilter`; `docs/logging.md` | platí, netestováno |
| AUD-007 | Každý řádek logu v rámci požadavku nese `trace.id` a `user.id` přihlášeného (identifikátor, nikdy jméno). | požadavek `bart-sub` → všechny řádky mají `user.id: bart-sub` | `LoggingContextFilter`; `docs/logging.md` | platí, netestováno |
| AUD-008 | Autor se ve výpisech ukazuje jménem, nikdy svým id; obsah bez zaznamenaného jména autora autora neukazuje. | `{creatorId: "c417f207-…", creatorName: "alice"}` → „alice“; `{creatorName: null}` → autor se nezobrazí | `AbstractEntity.displayCreator`; commit `1187daf` | platí |
| AUD-009 | Stažení souboru modelu se audituje jen při neúspěchu: zamítnutí (soubor mimo strom modelu nebo model bez přístupu) jako `download` / `denied`, chyba čtení z úložiště jako `download` / `failure`. Úspěšné stažení auditní záznam nevytváří. Audit je proud ECS logu `mish.audit`, ne kolekce. | `bart` stáhne texturu publikovaného modelu → žádný auditní záznam; `bart` zkusí `fileId` cizího stromu → 404 a `{event.action: download, event.outcome: denied, mish.entity.type: model}`; GridFS vrátí chybu → 500 a `download/failure` | zlesak/mish#77; [ADR 0004](adr/0004-nastroje-platformy-v1.md) R8, R9; dnes `AuditLog.Action.DOWNLOAD` nikdo nevolá | nové ve v1 |

## Navigace a chybové stavy (`NAV`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| NAV-001 | Přihlášený uživatel na neexistující adrese dostane stránku 404 v rozvržení aplikace (s hlavičkou a navigací). | `alice` → `/neexistujici-stranka` → 404 a stránka „nenalezeno“; dnes holé 403 bez obsahu | zlesak/mishappfrontend#85 → zlesak/mish#18; `ErrorViewsTest#notFoundView_shouldReturn404AndUseExceptionMessage` | bug ve starém systému |
| NAV-002 | Neexistující záznam na existující routě (kapitola, výsledek kvízu, …) ukáže srozumitelnou hlášku, že záznam neexistuje, bez technických detailů (bez názvu výjimky a bez překladového klíče). | `/chapter/neexistuje` → „Kapitola neexistuje“ (ne `error.modelLoadFailed: java.lang.RuntimeException…`); `/quiz-result/neexistuje` → stejná hláška místo tichého přesměrování | zlesak/mishappfrontend#78 → zlesak/mish#25; dnes `ChapterDetailView` vypíše text výjimky | bug ve starém systému |
| NAV-003 | Odepřený přístup vrací 403 se stránkou „Přístup odepřen“, neočekávaná chyba 500. | `AccessDeniedException` → 403; jiná výjimka → 500 | `ErrorViewsTest#accessDeniedView_shouldReturn403`, `#errorView_shouldReturn500` | platí |
| NAV-004 | Detail bez id v adrese přesměruje na příslušný výpis. | `/chapter` → `/chapters`; `/model` → `/models`; `/quiz` → `/quizes`; `/quiz-result/{id}` bez druhého parametru → `/quizes` | `ChapterDetailViewKaribuTest#shouldForwardToListingWhenChapterIdMissing`; `ModelDetailViewKaribuTest#shouldForwardToListingWhenModelIdMissing`; `QuizViewsKaribuTest#quizDetailViewShouldForwardWithoutQuizId`, `#quizResultViewShouldForwardWithoutRequiredParams` | platí |

## Perzistence a převod dat (`DATA`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| DATA-001 | Kvíz uložený před restartem jde po restartu přečíst a upravit, aniž by služba předtím cokoli zapsala; platí pro všech šest typů otázek a odpovědí. | v DB kvíz s otázkami všech 6 typů; čerstvě spuštěná služba ho přečte → 6 otázek správných typů; vytvoření kvízu navázaného na kapitolu s takovým kvízem → uspěje | zlesak/mishappfrontend#96 → zlesak/mish#26, #27; dnes „Failed to instantiate AbstractQuestionData“ (podtřídy s `@TypeAlias` nejsou při startu registrované) | bug ve starém systému |
| DATA-002 | Totéž platí pro výsledky kvízů s odeslanými odpověďmi všech šesti typů. | v DB výsledek s odeslanými odpověďmi 6 typů; čerstvá služba ho přečte → 6 odpovědí správných typů | zlesak/mishappfrontend#96 (u výsledků „neověřeno“) | bug ve starém systému |
| DATA-003 | Druh otázky, odpovědi a odeslané odpovědi se v uložených datech pozná podle pole `_class` s krátkým názvem (`MultipleChoiceQuestionData`, `SingleChoiceAnswerData`, `OpenTextSubmissionData`, …); převod dat ho musí přeložit na diskriminátor nového systému. *Neplatí: nový systém startuje bez dat starého systému (rozhodnutí D8), převod uložených dat odpadá.* | `{_class: "OpenTextQuestionData", …}` → otevřená otázka | `AbstractQuestionData`, `AbstractAnswerData`, `AbstractSubmissionData` (`@JsonSubTypes`, `@TypeAlias`) | neplatí (bez migrace, D8) |
| DATA-004 | Kvízy uložené před sjednocením konvencí se musí převést: `correctItems` z 1-based na 0-based, `correctMatches` z {pravý → levý} na {levý → pravý}; `acceptableAnswers` uložené malými písmeny původní velikost písmen ztratily. *Neplatí: nový systém startuje bez dat starého systému (rozhodnutí D8), převod uložených dat odpadá.* | starý `correctItems [1, 3]` → `[0, 2]`; starý `correctMatches {0:2, 1:0, 2:1}` → `{2:0, 0:1, 1:2}` | `docs/backend-migration.md` §7; commit `ebeef12` | neplatí (bez migrace, D8) |

## Texty a formátování (`I18N`)

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| I18N-001 | Aplikace je jen česky; parametry se do textu doplní. | `dialog.delete.quiz.message` s „Atlas“ → `Opravdu chcete smazat kvíz "Atlas"?`; podporované jazyky → `[cs]` | `CustomI18NProviderTest#getTranslation_shouldLoadCzechResourcesAndFormatParameters`, `#getProvidedLocales_shouldExposeCzechLocale` | platí |
| I18N-002 | Každý klíč použitý v kódu má český text; uživatel nikdy nevidí název klíče. | `chapter.delete.failed`, `model.delete.failed`, `quiz.delete.failed`, `error.modelLoadFailed`, `error.editorDataRetrievalFailed`, `error.editorInitializationFailed`, `error.unexpectedChapterCreationError`, `notification.loading` → každý má text (dnes chybí; neznámý klíč se vrací jako text) | zlesak/mishappfrontend#59 → zlesak/mish#21; `docs/status.md`; `CustomI18NProviderTest#getTranslation_shouldFallbackToKeyForUnknownOrUnsupportedLocale` | bug ve starém systému |
| I18N-003 | Hlášky při neúspěšném uložení kvízu mají český text. | `quiz.create.error`, `quiz.update.error`, `quiz.validation.question.invalid` → text ≠ klíč | `CustomI18NProviderTest#everyMessageShownWhenSavingAQuizFailsIsTranslated`; commit `22c486c` | platí |
| I18N-004 | Počet bodů se skloňuje podle čísla: 1 bod, 2–4 body, 0 a 5 a více bodů. | 0 → „0 bodů“; 1 → „1 bod“; 3 → „3 body“; 5 → „5 bodů“ | zlesak/mishappfrontend#93 → zlesak/mish#21; dnes vždy „bodů“ | bug ve starém systému |
| I18N-005 | Datum a čas se zobrazují jako `dd.MM.yyyy HH:mm`. | `2024-01-02T03:04:00Z` při zóně UTC → `02.01.2024 03:04` | `DateFormaterTest#formatDate_shouldUseSystemDefaultZoneAndExpectedPattern` | platí; zóna uživatele místo zóny serveru podle I18N-006, vzor přes `Intl` pro `cs` určí #109 |
| I18N-006 | API posílá a přijímá čas jen v UTC (ISO 8601 se `Z`); UI zobrazuje datum a čas v časové zóně prohlížeče a formátuje přes `Intl` podle locale z `@mish/i18n`. Filtr podle dne převede UI na okamžiky v UTC podle zóny uživatele. | `created: 2026-03-01T23:30:00Z`, zóna `Europe/Prague` → zobrazí 2. 3. 2026 0:30; filtr „od 2. 3. 2026“ v Praze → `createdFrom=2026-03-01T23:00:00Z` | zlesak/mish#76; [ADR 0004](adr/0004-nastroje-platformy-v1.md) R11; dnes zóna JVM (otevřená otázka 11) | nové ve v1 |
| I18N-007 | Čísla a procenta přicházejí z API jako čísla a formátuje je UI přes `Intl.NumberFormat` podle locale uživatele; desetinný oddělovač nezávisí na serveru. | `percentage: 33.333…`, locale `cs` → „33,33 %“; locale `en` → „33.33%“ | zlesak/mish#76; [ADR 0004](adr/0004-nastroje-platformy-v1.md) R11; dnes `String.format` s locale JVM (otevřená otázka 10) | nové ve v1 |

## Dokumentace podle rolí (`DOC`)

Nápověda v `/documentation` je sada záznamů s volitelným seznamem rolí, které je smějí vidět.

| ID | Pravidlo | Příklad: vstup → očekávaný výstup | Zdroj | Stav |
|---|---|---|---|---|
| DOC-001 | Záznam bez id (nebo prázdný záznam) se ignoruje. | `[null, {id: null, …}, {id: "entry-1", roles: null}]` → `[entry-1]` | `DocumentationServiceTest#getEntries_shouldIgnoreEntriesWithoutIdsAndAllowEntriesWithNullRoles` | platí |
| DOC-002 | Záznam bez rolí (`null` nebo `[]`) je veřejný, i pro nepřihlášeného. | `roles []`, uživatel bez rolí → viditelný; `roles null`, student → viditelný | `DocumentationServiceTest#allowedForRoles_withEmptyRolesOnEntry_shouldBeAccessibleToUnauthenticatedUser`, `#allowedForRoles_withNullRolesOnEntry_shouldBeAccessibleToUserWithRoles`, `#getEntriesForRoles_shouldReturnOnlyPublicEntriesForEmptyRoles` | platí |
| DOC-003 | Záznam s rolemi vidí jen uživatel s některou z nich; prefix `ROLE_` se při porovnání nebere v úvahu. | záznamy ADMIN, STUDENT, veřejný: admin → ADMIN + veřejný; student → STUDENT + veřejný; záznam `["teacher"]`, uživatel `ROLE_TEACHER` → viditelný | `DocumentationServiceTest#getEntriesForRoles_shouldFilterByExplicitRoles`, `#normalizeRoles_withROLE_prefixedUserRole_shouldMatchEntryWithUnprefixedRole` | platí |
| DOC-004 | Role `ADMINISTRATOR` se považuje za `ADMIN`. | uživatel `ROLE_ADMINISTRATOR`, záznam `["ROLE_ADMIN"]` → viditelný | `DocumentationServiceTest#getEntries_shouldTreatRoleAdministratorAsRoleAdminAlias`, `#normalizeRoles_withAdministratorRole_shouldAliasToAdmin` | platí |
| DOC-005 | Když nejde zjistit přihlášeného uživatele, vrátí se jen veřejné záznamy. | rozbitý bezpečnostní kontext, jen záznam pro ADMIN → `[]` | `DocumentationServiceTest#getEntries_shouldReturnNoRestrictedEntriesWhenSecurityContextFails` | platí |
| DOC-006 | Správa dokumentace (ukládání) pracuje se všemi záznamy bez ohledu na role. | záznamy ADMIN a veřejný, čtení pro uložení → oba | `DocumentationServiceTest#getAllEntriesForSave_shouldBypassRoleFiltering`, `#getAllEntriesByTypeForSave_shouldBypassRoleRestrictionsForType` | platí |
| DOC-007 | Dotaz s prázdným typem vrátí nic; detail s prázdným, neexistujícím nebo nepovoleným id vrátí nic (ne chybu). | typ `null` → `[]`; detail `""`, `"nope"` → `null`; detail ADMIN záznamu pro studenta → `null` | `DocumentationServiceTest#getEntriesByType_shouldReturnEmptyForNullType`, `#getEntryDetail_shouldReturnNullForBlankId`, `#getEntryDetail_shouldReturnNullForNonExistentId`, `#getEntryDetailForRoles_shouldReturnNullWhenRoleNotSatisfied` | platí |

---

## Otevřené otázky

Místa, kde se testy, kód a dokumentace rozcházejí nebo kde chování nikdo neověřuje. Rozhodnout je potřeba
dřív, než se z příslušného pravidla napíše test.

1. **Smí student kvíz opakovat?** Po úspěšném odevzdání pokus zmizí a další otevření založí nový
   s plným časem (`QuizAttemptService.start` je insert-only jen pro běžící pokus). Neomezené opakování
   nikde není ani zakázané, ani otestované. Po vypršení termínu je to jinak: pozdní odevzdání odmítne
   už `requireInFlight` a pokus nechá, takže student až do promazání TTL (1 den, ASM-008) nemůže
   odevzdat ani začít znovu a vidí 0 s; potom dostane nový pokus s plným limitem. Pokus se smaže a
   výsledek ztratí jen v úzkém okně, kdy termín vyprší během hodnocení (`consume` maže před kontrolou
   termínu) — zlesak/mishappfrontend#99.
2. **Rezerva na termín.** Server odmítne vše, co dorazí po termínu (`deadline.isBefore(now)`), bez
   tolerance. Klient odesílá asi 2 s předem (ASM-015). Při pomalém spojení může automatické odeslání
   dorazit pozdě a výsledek se ztratí. Má mít server toleranci, a jakou?
3. **Párování rozpisu výsledku podle znění otázky.** `QuizResultDetailCardComponent` páruje položky
   výsledku s otázkami kvízu podle `questionText`, ne podle `questionId`, které výsledek ani neukládá. Dvě
   otázky se stejným zněním se slijí a po úpravě znění kvízu se dřívější výsledky ukážou jako „Špatně,
   0 bodů“. Nový systém by měl ukládat `questionId` do položek výsledku; pak se mění tvar dat (DATA).
4. **„Nevyplněno“ je nedosažitelné.** `QuizQuestionResultCardComponent` umí stav „Nevyplněno“ (skóre
   `-1`), ale rozpis mu nikdy `-1` nepředá: nezodpovězená otázka se ukáže jako „Špatně (0 bodů)“, i když
   výsledek má `submission = null`. Má výsledek rozlišovat nezodpovězenou a špatnou odpověď?
5. **Výchozí přesná shoda.** Editor zapíná „přesnou shodu“ ve výchozím stavu (QZ-023), hodnocení ale
   chybějící příznak bere jako vypnutý (ASM-034). Starší kvízy bez příznaku jsou tedy tolerantní k velikosti
   písmen, nové přísné. Je to záměr? `docs/backend-migration.md` §4 #2 navíc popisuje stav před commitem
   `ebeef12` („normalizuje se obojí“) a dnešnímu kódu neodpovídá.
6. **Význam pořadí u řazení.** Hodnocení porovnává seznamy doslova. Přehrávač posílá „pozici položky i“,
   editor ukládá identitu `[0..n-1]`. Pro identitu oba výklady („pozice položky“ vs. „pořadí indexů
   položek“) splývají; validátor ale přijme libovolnou permutaci a test hodnocení používá `[2, 0, 1]`.
   Nový systém by měl jeden výklad zapsat do typu.
7. ~~Kapitola vrací kvízy i s klíčem odpovědí~~ – rozhodnuto ([ADR 0005](adr/0005-obsah-v1.md) R25, zlesak/mish#73,
   #84): kapitola kvízy nevrací vůbec (CH-011), kvízy kapitoly dá v M3 modul `quizzes`; obecné pravidlo AUTH-025
   hlídá Spectral nad kontrakty.
8. ~~Fulltext indexuje surový JSON Editor.js~~ – rozhodnuto ([ADR 0005](adr/0005-obsah-v1.md) R26, zlesak/mish#74):
   indexuje se jen text bloků bez klíčů a značek (SRC-005).
9. **Validace popisu a limitu kvízu je jen v UI** – část pro modely rozhodnuta ([ADR 0005](adr/0005-obsah-v1.md), výklad
   #75 v plánu M2): název modelu (MOD-007) a CSV oblastí (FILE-010, `CSV_INVALID` s čísly řádků) kontroluje
   i server v operaci `model-processing`; pravidla kvízu (QZ-002, QZ-003) přidá na server M3 (#75).
10. ~~Formát procent~~ – rozhodnuto (zlesak/mish#76, [ADR 0004](adr/0004-nastroje-platformy-v1.md) R11): procenta formátuje UI
    přes `Intl` podle locale uživatele, API posílá číslo; pravidlo I18N-007.
11. ~~Datum v zóně serveru~~ – rozhodnuto (zlesak/mish#76, [ADR 0004](adr/0004-nastroje-platformy-v1.md) R11): API v UTC, UI
    v zóně prohlížeče a locale z `@mish/i18n`; pravidlo I18N-006.
12. ~~Akce `download` v auditu~~ – rozhodnuto (zlesak/mish#77, [ADR 0004](adr/0004-nastroje-platformy-v1.md) R8, R9): úspěšné stažení se
    nezapisuje, zamítnutí a selhání ano, do proudu `mish.audit`; pravidlo AUD-009.
13. **Filtr výsledků podle kapitoly.** `QuizResultFilter` má `chapterId`, ale `QuizResultBackendService.list`
    ho ignoruje. Mrtvé pole, nebo chybějící funkce?
14. **Kontrola existence u kliku do textury.** Validátor ověřuje `modelId` a `textureId` otázky proti
    úložišti **souborů** (GridFS id), ne proti kolekci modelů. Nový systém s oddělenými moduly bude
    potřebovat dotaz na veřejné API modulu models; pravidlo QZ-024 je zapsané podle dnešního chování.
15. ~~Pořadí kontrol při úpravě~~ – rozhodnuto (zlesak/mish#80): oprávnění první ve všech modulech,
    pravidlo AUTH-021; jedno pořadí pro všechny moduly v `@mish/service-kit` ([ADR 0004](adr/0004-nastroje-platformy-v1.md) R10).
16. ~~Souběžná úprava a cizí obsah~~ – rozhodnuto. Souběh: validace F18 (`version` a 409 pro kapitolu,
    model i kvíz; CH-023, MOD-018, QZ-033). Cizí obsah: jen vlastník a správce (D1, AUTH-007).

## Co katalog nepokrývá

- **3D scénu** (Three.js, `ModelManager`, `TextureManager`): pravidla vykreslení, výběr oblasti klikem,
  klávesové ovládání a zlesak/mishappfrontend#77 (model se po opětovném přidání občas nevykreslí). Mají
  vlastní Vitest testy ve `src/main/frontend/js/**`, které se přenášejí s balíčkem `@mish/3d-viewer`.
- **Přístupnost a vzhled** (Karibu testy komponent, axe, usability): pokrývají je přenášené e2e/axe testy.
  Výjimkou jsou části, které nesou doménové pravidlo (ASM-023 až ASM-028, SRC-020).
- **Čistě UI chyby** zlesak/mishappfrontend#84, #86, #87, #92 a body 2–3 z #93 (dvojitá dvojtečka, titulek
  stránky): nejsou to doménová pravidla, patří do akceptačních testů obrazovek.
- **Infrastruktura** (#60, #61, #63, #69, #70): mimo doménu.
