# OpenAPI kontrakty MISH

Rozhraní mezi frontendem (shell a remoty, Module Federation) a moduly backendu nového systému
(modulární monolit v NestJS, [ADR 0001](../adr/0001-stack-v1.md)), odvozené z balíčku `api.contracts` starého systému
([zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend), `src/main/java/cz/uhk/zlesak/threejslearningapp/api/contracts`)
a z backendových služeb starého systému, které ho implementují. Z těchto souborů se generuje `@mish/api-client`.

| Soubor | Modul backendu | Cesty (za `/api`) |
|---|---|---|
| [`model.yaml`](model.yaml) | `models` | `/models/**` |
| [`chapter.yaml`](chapter.yaml) | `chapters` | `/chapters/**`, `/public-sample/**` |
| [`quiz.yaml`](quiz.yaml) | `quizzes` | `/quizzes/**` |
| [`assessment.yaml`](assessment.yaml) | `assessment` | `/attempts`, `/results/**` |
| [`search.yaml`](search.yaml) | `search` | `/search/**` |
| [`course.yaml`](course.yaml) | `courses` (nový modul, #119) | `/courses/**`, `/groups/**`, `/enrollments` |
| [`operations.yaml`](operations.yaml) | `operations` (společný zdroj pro všechny moduly) | `/operations/**`, zástupně `/personal-data/**` |
| [`rum.yaml`](rum.yaml) | `rum` (veřejné, R23) | `/rum` |
| [`flags.yaml`](flags.yaml) | `flags` (veřejné, R22) | `/flags` |
| [`users.yaml`](users.yaml) | `users` (nový v M2, [ADR 0005](../adr/0005-obsah-v1.md) R32) | `/users`, `/users/students` (v1.1) |
| [`docs.yaml`](docs.yaml) | `docs` (návody dokumentace pro role, jen česky, M2-14a) | `/docs/**` |
| [`analytics.yaml`](analytics.yaml) | `analytics` (fáze 3, [ADR 0008](../adr/0008-analytika-uceni.md)) | `/learning-events`, `/analytics/**` |
| [`common.yaml`](common.yaml) | – | sdílené komponenty pro `$ref` |

Označení D1–D8 v textu jsou rozhodnutí M0 zapsaná v issues, přehled v
[`docs/adr/README.md`](../adr/README.md#rozhodnutí-m0).

Všechny soubory jsou OpenAPI 3.1. Názvy modulů jsou podle README repa a ADR 0001 (`models`,
`chapters`, `quizzes`, `assessment`, `search`, `docs`, `courses`, `operations`, `analytics`, `users`, …): množné číslo jako
cesta API (glosář, „Moduly a remoty“). Soubory kontraktů mají historicky jednotná jména
(`model.yaml` → modul `models`, `course.yaml` → modul `courses`). nginx předává celé `/api/**` jedné aplikaci; dělení souborů podle modulů
drží hranice, ne směrování.

## Konvence

**Zdroje a operace.** Cesty jsou podstatná jména v množném čísle, ID v cestě. `operationId` je
`<sloveso><Zdroj>` (např. `getModelSummary`) a je unikátní napříč všemi soubory, aby se z nich dal
vygenerovat jeden klient.

**Výpis vs. detail.** Každá doména má tvar pro výpis (`Quick*` ve starém systému, `Quick*`
v OpenAPI) a detail. Výpis je `GET /<zdroj>`, detail `GET /<zdroj>/{id}`, tvar pro výpis jednoho
záznamu (`readQuick`) `GET /<zdroj>/{id}/summary`.

**Zápis.** `POST /<zdroj>` vytváří (`201`, hlavička `Location`, tělo jako starý `create`, tj. tvar
pro výpis), `PUT /<zdroj>/{id}` nahrazuje celou entitu (`200`, detail), `DELETE` vrací `204`.
Klient zapisuje jen svá pole (`*Input`); `id`, `creatorId`, `creatorName`, `created`, `updated` a
`version` nastavuje server.

**Asynchronní operace.** Dlouhé operace (kontrola nahraného souboru, zpracování a náhrada souborů
modelu, import z Moodlu, reindex, výmaz dat) odpoví po synchronních kontrolách `202 Accepted`, hlavičkou `Location` na
`/operations/{operationId}` a tělem `Operation` (`common.yaml`): `kind`, `state`
(`queued`/`running`/`succeeded`/`failed`/`cancelled`), `progress` (`percent`, `step` jako kód; `succeeded` má `percent` 100 bez `step`),
`resource` (zdroj, kterého se týká) a u `failed` `error` ve tvaru `Problem`. Průběh se sleduje přes
SSE `/operations/{operationId}/events` čtené přes `fetch` se streamem a hlavičkou `Authorization`
(ne `EventSource`, rozhodnutí 23), záložně dotazováním na detail s `Retry-After`; zrušení
`POST /operations/{operationId}/cancel` (zlesak/mish#117, #123, pravidla OPS-*). Operace mají vlastní
soubor, protože jsou společné všem modulům: UI má jednoho klienta a jeden proud událostí a modul jen
založí úlohu ve frontě.

**Idempotence.** Zápisy berou hlavičku `Idempotency-Key` (#123). (Proč u `createModel` povinná a u
`createChapter` volitelná: opakované nahrání nebo zpracování modelu znamená stovky MB a druhou operaci,
opakované vytvoření kapitoly jen druhý koncept, který učitel smaže.) Povinná je u odevzdání kvízu,
nahrání a náhrady modelu a všech dlouhých operací, kde by opakování škodilo; volitelná u ostatních
vytvoření. Stejný klíč + stejné tělo do 24 h (návrh) = uložená odpověď (`Idempotent-Replay: true`),
jiné tělo = `422 IDEMPOTENCY_KEY_MISMATCH` (OPS-006). Operace s přirozeným klíčem (`startQuizAttempt`
pro dvojici uživatel + kvíz, `createEnrollment`, `addGroupMembers`) jsou idempotentní samy.

**Zástupné operace.** `x-mish-placeholder: '#N'` označuje operaci, jejíž tvar je pevný jen v tom,
co už je rozhodnuté (zde asynchronnost), a obsah doplní uvedené issue: výmaz osobních dat (#110).
Import kapitoly z Moodlu už zástupný není (do nové kapitoly ve v1, [ADR 0005](../adr/0005-obsah-v1.md) R33;
do existující kapitoly od PV-12, [ADR 0009](../adr/0009-po-v1.md) R93). Generovaný klient je smí vystavit, implementace ne dřív než issue.

**Kontrakty dopředu (`x-mish-status: planned`, v1.1).** Operace, parametr nebo vlastnost, kterou kontrakt popisuje
dřív, než ji aplikace implementuje, nese `x-mish-status: planned` a popis jmenuje položku, která ji implementuje
(např. „**v1.1, implementuje V11-4**“, ve fázi 3 „**Fáze 3, implementuje AN-7**“, po v1 „**Po v1, implementuje
PV-3**“), nebo „po Po v1“ (zápisy do kurzů, [ADR 0009](../adr/0009-po-v1.md) R85). Aplikace pro plánovanou operaci nemá route (`404`),
generovaný klient ji vystavit smí. Nová akce matice u operace, kterou aplikace už obsluhuje, má do implementace
`operations: []` a `contractGap` (matice by jinak platila nad starým kódem). Implementující položka značku odstraní.
Jediná povolená hodnota hlídá Spectral (`mish-status-known`); důvod v [ADR 0007](../adr/0007-rozsireni-v11.md)
„Kontrakty dopředu“. Dnes jsou plánované jen zápisy do kurzů (`listEnrollments`, `createEnrollment`,
`deleteEnrollment`, `listMyEnrollments`) a u `getModelSelectionHeatmap` parametry `context` (hodnota `quiz`) a
`quizId`.

**ID.** Řetězec `^[A-Za-z0-9_-]+$` (pravidlo z `ModelFileUrl.of`), max. 64 znaků. Ve starém
systému Mongo ObjectId. Čas je `date-time` (ISO 8601, UTC).

**Stránkování, filtry, řazení** (z `FilterParameters`, `FilterBase` a `ListingQueries`):

| Parametr | Význam |
|---|---|
| `page` | stránka od nuly, výchozí 0 |
| `size` | 1–100, výchozí 10 (UI nabízí 10/20/50/100) |
| `sortBy` | `name`, `created`, `updated`, `description`, `creatorId`, `creatorName`; u výsledků navíc `totalScore`, `percentage` |
| `sortDir` | `asc` / `desc`; výchozí `name asc`, u výsledků `created desc` |
| `name`, `searchText` | podřetězec názvu bez ohledu na velikost písmen, diakritiku a neviditelné znaky (doslovně, ne regex); `name` má přednost |
| `creatorId`, `creatorName` | přesné `sub` autora / podřetězec jména autora |
| `createdFrom`, `createdTo` | interval vytvoření včetně mezí, okamžiky v UTC (UI posílá UTC hranice lokálního dne, R11) |
| `updatedFrom`, `updatedTo` | interval poslední změny včetně mezí, UTC (filtr „Upraveno od–do“, #91) |
| `state` | modely, kapitoly a kvízy: Koncept / Publikováno (filtr Stav; student vidí jen publikované) |
| `ownerId` | modely, kapitoly a kvízy: vlastník (`sub`); „Moje“ = `ownerId` přihlášeného, „Moje koncepty“ navíc `state=draft` |
| `inUse` | jen modely: filtr Použití z projekce použití (R27, AS-05); jen učitel a správce, studentovi se ignoruje |
| `modelId` | jen kapitoly: kapitola obsahuje model s tímto id (filtr „Obsahuje model“) |
| `modelName` | jen kapitoly: kapitola musí obsahovat model daného názvu |
| `chapterId` | kvízy a výsledky: jen kvízy kapitoly / výsledky kvízů kapitoly podle snímku (ADR 0006 R46) |
| `quizId` | jen výsledky: výsledky jednoho kvízu |
| `userId`, `latestPerQuiz` | jen výsledky: výsledky jednoho uživatele / jen vlastní poslední výsledek každého kvízu (R46) |

Odpověď výpisu je `{ "elements": [...], "total": <počet>, "page": <číslo> }`, tedy stejný tvar
jako `PageResult`.

**Polymorfní otázky, klíče a odpovědi** ([ADR 0006](../adr/0006-kvizy-v1.md)). Diskriminátor je vlastnost `type`
(`QuestionType`: `SINGLE_CHOICE` … `TEXTURE_CLICK`); `_class` starého systému odpadá (D8). Otázka bez klíče je
`*Question` (`getQuiz`), s klíčem `*QuestionWithKey` (vlastnost `key` se schématem `*AnswerKey`, editor a zápis),
ve studentském tvaru v pokusu a snímku výsledku `*AttemptQuestion` (zamíchané položky, písmena oblastí), odpověď
studenta `StudentAnswer` (`itemId`, `itemIds`, `order`, `matches`, `text`, `letter`). Možnosti a položky mají
stabilní `itemId` přidělené serverem (R41, QZ-037); na ně, ne na pozice, odkazuje klíč i odpověď.

**Soubory modelu** ([ADR 0005](../adr/0005-obsah-v1.md) R30, R31). Soubory se nahrávají **po jednom**:
`POST /models/uploads` (`multipart/form-data` s částí `file`) vrátí `202` s operací `file-check` (velikost,
typ podle obsahu, antivirus); čistý soubor má v `result` operace `uploadId`. Model se pak vytvoří
(`createModel`) nebo jeho soubory nahradí (`updateModel` s `files`) z JSON stromu `InputFileDesc`, jehož uzly
odkazují na `uploadId` (kořen `MODEL`); to spustí operaci `model-processing`. Nepoužité soubory uklidí úklid
osiřelých souborů po `expiresAt`. Typ modelu se pozná ze souborů (`hasTextures`, MOD-005), volba
`isAdvanced` zanikla. Stažení je `GET /models/{modelId}/files/{fileId}` s
`Content-Disposition` podle RFC 5987, hlavičkou `Authorization` jako každá jiná operace a s cache
podle neměnné adresy: `fileId` označuje jeden obsah, `ETag` nese hash obsahu a
`Cache-Control: private, max-age=31536000, immutable` (rozhodnutí 23).

**Chyby.** Všechny 4xx/5xx jsou `application/problem+json` podle RFC 9457 (`Problem` v
`common.yaml`) s rozšířením podle zlesak/mish#109 (validace F06):

- `code` (**povinné**) – strojový kód chyby (`ProblemCode`). Podle něj a podle `params` skládá UI
  text pro uživatele z katalogu textů; moduly text pro uživatele nevrací.
- `params` (volitelné) – data pro text (ICU MessageFormat), ne hotové věty.
- `detail` – **jen pro vývojáře a logy**, UI ho nezobrazuje. Dřív tu byla česká zpráva pro
  uživatele (`BackendException.getMessage()`); to končí.
- `type`, `title`, `status`, `instance` (korelační ID, UI ho ukáže u 500 pro hlášení správci, #64),
  u validace `errors[]` s JSON Pointerem do těla a vlastním `code` a `params` pravidla.

| Starý systém | HTTP | `type` | `code` | `params` |
|---|---|---|---|---|
| tělo/parametr neodpovídá schématu, neplatné ID v cestě (`Validation` u ID) | 400 | `/problems/validation` | `REQUEST_INVALID` | – |
| chybí nebo neplatný token (dnes `Forbidden` „nutné být přihlášen“) | 401 | `/problems/unauthorized` | `UNAUTHENTICATED` | – |
| (nové, #368) metoda, kterou kontrakt na známé cestě nemá; hlavička `Allow` vyjmenuje metody cesty (u `GET` i `HEAD`). Nepřihlášený dostane dřív `401`, neznámá cesta je `404` | 405 | `about:blank` | `REQUEST_INVALID` | – |
| (nové, #368) operace s JSON tělem dostala tělo jiného typu než `application/json` (formulář, `multipart/form-data`, `text/plain`, bez `Content-Type`) nebo nepodporovanou znakovou sadu či kódování; až po `401`, před `403`. Nahrávání a import (`multipart/form-data`) beze změny | 415 | `about:blank` | `REQUEST_INVALID` | – |
| `@PreAuthorize` bez role | 403 | `/problems/forbidden` | `ROLE_REQUIRED` | `roles` (např. `[teacher]`; UI vysvětlí, jak roli získat) |
| `BackendException.Forbidden` (cizí entita, cizí výsledek) | 403 | `/problems/forbidden` | `NOT_PERMITTED` | `permission` (akce matice) |
| `BackendException.NotFound` pro entitu z cesty; koncept nebo nezpřístupněný obsah pro studenta (rozhodnutí D7) | 404 | `/problems/not-found` | `NOT_FOUND` | `resource` |
| zastaralá verze při úpravě (`BackendException.Conflict` od zlesak/mishappfrontend#100) | 409 | `/problems/stale-update` | `VERSION_CONFLICT` | `currentVersion` |
| model používaný kapitolami nebo kvízy nejde smazat (dnes `Validation`) | 409 | `/problems/model-in-use` | `MODEL_IN_USE` | `chapters`, `quizzes` (`{ id, name }`) |
| (nové) ruční změna skupiny se zdrojem `moodle` | 409 | `/problems/group-synced` | `GROUP_SYNCED` | – |
| (nové) zrušení zděděného zpřístupnění u kapitoly | 409 | `/problems/grant-inherited` | `GRANT_INHERITED` | `courseId` |
| (nové, #248) publikování jen pro vybrané u kapitoly, která už má přímé zpřístupnění „všem přihlášeným“ (CRS-023) | 409 | `/problems/access-all-exists` | `ACCESS_ALL_EXISTS` | – |
| (nové, #248) volba „jen vybraným“ u už publikované kapitoly bez přímého zpřístupnění „všem přihlášeným“ (CRS-023; s ním `ACCESS_ALL_EXISTS`) | 409 | `/problems/already-published` | `ALREADY_PUBLISHED` | – |
| (nové, v1.1 R62) zápis do skupiny neplatným, prošlým, vypnutým nebo neexistujícím kódem | 422 | `/problems/join-code-invalid` | `JOIN_CODE_INVALID` | – |
| (nové, v1.1 R61, R62) skupina by měla víc než 2000 členů (`addGroupMembers`, `joinGroup`) | 422 | `/problems/group-full` | `GROUP_FULL` | `maxMembers` |
| (nové, v1.1 R62) víc než 10 neúspěšných pokusů o zápis kódem za hodinu (hlavička `Retry-After`) | 429 | `/problems/too-many-attempts` | `TOO_MANY_ATTEMPTS` | `retryAfterSeconds` |
| (nové) zrušení operace v koncovém stavu | 409 | `/problems/operation-finished` | `OPERATION_FINISHED` | – |
| (nové, #522) operace skončila, protože poslední pokus překročil časový limit; jen chyba operace (`Operation.error`), ne HTTP odpověď | 500 | `/problems/operation-timed-out` | `OPERATION_TIMED_OUT` | – |
| (nové) stejný `Idempotency-Key` s jiným tělem | 422 | `/problems/idempotency-key-mismatch` | `IDEMPOTENCY_KEY_MISMATCH` | – |
| (nové, #737) opakování se stejným `Idempotency-Key`, když se první požadavek zapsal, ale jeho odpověď se při výpadku databáze neuložila; nic se nezapíše; web si položku přečte podle `id` a pokračuje | 409 | `/problems/request-already-done` | `REQUEST_ALREADY_DONE` | `id` |
| (nové, R31) nahraný soubor obsahuje malware; soubor je smazaný (chyba operace `file-check` nebo importu) | 422 | `/problems/malware-detected` | `MALWARE_DETECTED` | `fileName` |
| (nové) soubor nad limit 150 MB (synchronně při nahrání, nebo chyba operace) | 413 | `/problems/file-too-large` | `FILE_TOO_LARGE` | `fileName`, `maxMegabytes` |
| (nové, #44) obsah souboru není podporovaný typ (GLB, OBJ, JPEG, PNG, CSV) | 422 | `/problems/file-type-mismatch` | `FILE_TYPE_MISMATCH` | `fileName` |
| (nové, #605) GLB s kompresí Draco, s povinnými texturami KTX2 nebo s KTX2 texturou bez záložního obrázku, které 3D prohlížeč neumí; soubor je smazaný (chyba operace `file-check`) | 422 | `/problems/model-compression-unsupported` | `MODEL_COMPRESSION_UNSUPPORTED` | `fileName`, `compression` (`DRACO`, `KTX2`, `DRACO_AND_KTX2`) |
| (nové, #721) GLB bez čehokoli k vykreslení nebo CSV, které není v UTF-8; soubor je smazaný (chyba operace `file-check`, důvod v `errors[].code`: `GLB_NO_GEOMETRY`, `CSV_ENCODING`) | 422 | `/problems/file-type-mismatch` | `FILE_TYPE_MISMATCH` | `fileName` |
| (nové, #721) textura nebo pozadí JPEG či PNG je useknuté nebo poškozené; soubor je smazaný (chyba operace `file-check`, `errors[].code` `IMAGE_BROKEN`) | 422 | `/problems/image-invalid` | `IMAGE_INVALID` | `fileName` |
| (nové, R31) soubor ze stromu `files` ještě nemá dokončenou kontrolu (`createModel`, `updateModel`) | 409 | `/problems/file-scan-pending` | `FILE_SCAN_PENDING` | `fileNames` |
| (nové, R30) publikování modelu, jehož zpracování (`model-processing`) ještě běží | 409 | `/problems/model-processing` | `MODEL_PROCESSING` | – |
| (nové, FILE-010 na serveru) chybné řádky CSV oblastí (chyba operace `model-processing`) | 422 | `/problems/csv-invalid` | `CSV_INVALID` | `fileName`, `lines` (čísla řádků od 1) |
| (nové, FILE-010 na serveru) víc oblastí jednoho nově nahraného CSV má stejnou barvu (chyba operace `model-processing`; `previewModelImpact` synchronně) | 422 | `/problems/csv-color-duplicate` | `CSV_COLOR_DUPLICATE` | `fileName`, `areas` (barvy a názvy, `#rrggbb (A; B), …`) |
| (nové, #46) publikování kapitoly nebo kvízu s modelem v konceptu | 422 | `/problems/model-not-published` | `MODEL_NOT_PUBLISHED` | `models` (`{ id, name }`) |
| (nové, R33) obsah kapitoly neodpovídá schématu bloků v1 | 422 | `/problems/content-invalid` | `CONTENT_INVALID` | v `errors[]` (`pointer` na blok) |
| (nové, v1.1 R58) obrázek kapitoly není podle obsahu PNG, JPEG ani WebP, nebo má poškozenou hlavičku | 422 | `/problems/image-invalid` | `IMAGE_INVALID` | – |
| (nové, v1.1 R58) obrázek kapitoly má podle hlavičky rozměry nad 8192 × 8192 (velikost nad 5 MB je `FILE_TOO_LARGE`) | 422 | `/problems/image-too-large` | `IMAGE_TOO_LARGE` | `maxWidth`, `maxHeight` |
| (nové, #234) nahrání obrázku kapitoly (`uploadChapterImage`), když nahrávající už má 200 nepoužitých obrázků (FILE-029) | 422 | `/problems/image-quota-exceeded` | `IMAGE_QUOTA_EXCEEDED` | `maxImages` |
| (nové, #234) vytvoření skupiny, když vlastník už má 200 skupin (CRS-021) | 422 | `/problems/group-limit-reached` | `GROUP_LIMIT_REACHED` | `maxGroups` |
| (nové, Po v1, PV-3) vytvoření kurzu, když vlastník už má 200 kurzů (CRS-031) | 422 | `/problems/course-limit-reached` | `COURSE_LIMIT_REACHED` | `maxCourses` |
| (nové, #234) požadavek uložení kapitoly (`createChapter`, `updateChapter`) nad 2 MiB; odpoví nginx i aplikace | 413 | `/problems/chapter-too-large` | `CHAPTER_TOO_LARGE` | `maxMegabytes` |
| (nové, #115) archiv z Moodlu odmítnutý (bomba, cesta mimo archiv, šifrovaný, není export Moodlu) | 422 | `/problems/archive-rejected` | `ARCHIVE_REJECTED` | `reason` (`notMoodleExport`, `tooLarge`, `tooManyFiles`, `unsafePath`, `encrypted`, `invalidArchive`, `noContent`, `tooComplex`, `empty`), `fileName`; u `empty` i `errors[].code` `FILE_EMPTY` |
| (nové, R28/R29, M2-12) převod souboru modelu se nepovedl; **upozornění**, ne chyba: v `ModelProcessingResult.warnings` a `Model.conversionWarning`, operace `succeeded`, model se zobrazí z originálu | 422 | `/problems/model-conversion-failed` | `MODEL_CONVERSION_FAILED` | `reason` (`TIMEOUT`, `RESOURCE_LIMIT`, `INVALID_FILE`, `ERROR`), `fileName` |
| `BackendException.Validation` doménového pravidla | 422 | `/problems/validation` | `VALIDATION_FAILED` | v `errors[]` |
| `NotFound` pro entitu odkazovanou z těla (model kapitoly, kapitola kvízu, model/textura otázky) | 422 | `/problems/validation` | `VALIDATION_FAILED` | v `errors[]` |
| (nové, R44) zápis odpovědi do uzavřeného pokusu (po `deadline` + 15 s nebo po odevzdání); odevzdání uzavřeného pokusu chybou není (`200` s výsledkem) | 409 | `/problems/attempt-closed` | `ATTEMPT_CLOSED` | `resultId` |
| (nové, R44) nový pokus nad `maxAttempts` kvízu | 422 | `/problems/attempt-limit-reached` | `ATTEMPT_LIMIT_REACHED` | `maxAttempts` |
| (nové, R43) spuštění kvízu, jehož otázka už neodpovídá modelu (model nepublikovaný, oblast zmizela) | 422 | `/problems/quiz-needs-repair` | `QUIZ_NEEDS_REPAIR` | – |
| (nové, #1058) nový pokus po termínu kvízu, který se termínem uzavírá (QZ-093) | 422 | `/problems/quiz-past-due` | `QUIZ_PAST_DUE` | `dueAt` |
| (nové, R42, R48) odpověď studenta neodpovídá snímku pokusu (neznámá otázka, jiný typ, `itemId` mimo otázku, neznámé písmeno, text nad 1000 znaků); hláška klíč neprozradí | 422 | `/problems/answer-invalid` | `ANSWER_INVALID` | v `errors[]` (`pointer` nebo `parameter`) |
| (nové, R43) barva oblasti otázky na texturu není oblastí textury (uložení i publikování kvízu); po v1 (PV-6) `areaId` neexistuje v aktuální verzi modelu | 422 | `/problems/area-not-found` | `AREA_NOT_FOUND` | v `errors[]` (`pointer` `/questions/{i}/key/areaColor`, po v1 `/questions/{i}/key/areaId`) |
| neočekávaná chyba | 500 | `about:blank` | `INTERNAL_ERROR` | – |
| (nové) výpadek závislosti, např. nedostupné klíče Keycloaku (hlavička `Retry-After`); UI nabídne zkusit to znovu, neodhlašuje | 503 | `about:blank` | `SERVICE_UNAVAILABLE` | – |

Kódy pravidel validace v `errors[].code` (např. `QUESTION_TOO_FEW_OPTIONS` pro QZ-012) vznikají
s katalogem textů (#109) a generovaným typem v `@mish/api-client`; kontrakt předepisuje jen tvar
`^[A-Z][A-Z0-9_]*$`.

**Souběžné úpravy (409).** Rozhodnuto v epicu (validace F18): jeden mechanismus pro kapitolu, model
i kvíz. Každá entita má celočíselné `version` (nová = `1`, každý zápis +1). Každý `PUT` nese v těle
(u modelu v části `modelMetadata`) povinné `version` z naposledy načtené verze. Když se liší od
aktuální, server nic nezmění a vrátí `409 VERSION_CONFLICT` s `params.currentVersion`; UI nabídne
načíst novou verzi. Kontrola je atomická se zápisem. Starý systém má od zlesak/mishappfrontend#100
totéž chování, ale jako verzi používá časové razítko `updated`; nový systém má samostatné pole,
protože razítko má jen milisekundovou přesnost a slouží i k zobrazení. Migrace dat není (rozhodnutí
D8), nový obsah začíná `version = 1`.

**Zabezpečení.** Všechny operace vyžadují bearer JWT z Keycloaku (`keycloakJwt`; realm
[`infra/keycloak/realm-mish.json`](../../infra/keycloak/realm-mish.json), klient `mish-spa` s PKCE,
publikum `mish-api`). Role se čtou jen z `realm_access.roles` (zlesak/mish#65): `student` (výchozí
role realmu, má ji každý), `teacher` (skupina `MISH-ucitele`), `admin` (skupina `MISH-spravci`).
Kdo smí co, určuje matice [`docs/security/permissions.yaml`](../security/README.md). Každá operace
nese `x-mish-roles` (hrubá brána: role, které mají v matici pro operaci buňku povolenou nebo
nerozhodnutou; `[]` = kdokoli přihlášený) a `x-mish-permission` (akce matice, podle kterých modul
rozhoduje o konkrétním objektu). Oprávnění se kontroluje před validací (#80, AUTH-021). Tvar obou rozšíření
vynucuje `.spectral.yaml`. Prohlížeč drží access i refresh token **jen v paměti** (`@mish/auth`) a
posílá ho vždy v hlavičce `Authorization: Bearer`, i u stažení souboru modelu a proudu SSE; token
nikdy není v URL, cookie ani `localStorage` (rozhodnutí 23, [ADR 0004](../adr/0004-nastroje-platformy-v1.md#r16--tokeny-v-prohlížeči-soubory-modelu-a-sse-81)).

## Mapování `api.contracts` → operace

`IApiClient<E, Q, F>` má 6 metod, které dědí 4 rozhraní, plus 5 vlastních metod: celkem
**29 metod**. 26 z nich odpovídá právě jedné operaci; 3 metody `IQuizResultApiClient`, které stará
implementace odmítá (`UnsupportedOperationException`), záměrně nemají žádnou.

| Rozhraní | Metoda | Modul | `operationId` | HTTP | Role |
|---|---|---|---|---|---|
| `IModelApiClient` | `create(ModelEntity)` | model | `createModel` | `POST /models` (JSON se stromem `uploadId`, `202` + operace; soubory předem `uploadModelFile`) | `teacher` |
| | `read(id)` | model | `getModel` | `GET /models/{modelId}` | přihlášený |
| | `readQuick(id)` | model | `getModelSummary` | `GET /models/{modelId}/summary` | přihlášený |
| | `readEntities(FilterParameters<ModelFilter>)` | model | `listModels` | `GET /models` | přihlášený |
| | `update(id, ModelEntity)` | model | `updateModel` | `PUT /models/{modelId}` (JSON, vždy `202` + operace; jen metadata = operace hned `succeeded`) | `teacher`, `admin` + matice (`model.edit-*`) |
| | `delete(id)` | model | `deleteModel` | `DELETE /models/{modelId}` | `teacher`, `admin` + matice (`model.delete-*`) |
| | `downloadFile(fileId)` | model | `downloadModelFile` | `GET /models/{modelId}/files/{fileId}` | přihlášený |
| `IChapterApiClient` | `create(ChapterEntity)` | chapter | `createChapter` | `POST /chapters` | `teacher` |
| | `read(id)` | chapter | `getChapter` | `GET /chapters/{chapterId}` | přihlášený |
| | `readQuick(id)` | chapter | `getChapterSummary` | `GET /chapters/{chapterId}/summary` | přihlášený |
| | `readEntities(FilterParameters<ChapterFilter>)` | chapter | `listChapters` | `GET /chapters` | přihlášený |
| | `update(id, ChapterEntity)` | chapter | `updateChapter` | `PUT /chapters/{chapterId}` | `teacher`, `admin` + matice (`chapter.edit-*`) |
| | `delete(id)` | chapter | `deleteChapter` | `DELETE /chapters/{chapterId}` | `teacher`, `admin` + matice (`chapter.delete-*`) |
| | `search(keyword)` | search | `searchChapters` | `GET /search/chapters?q=` | přihlášený |
| `IQuizApiClient` | `create(QuizEntity)` | quiz | `createQuiz` | `POST /quizzes` | `teacher` |
| | `read(id)` | quiz | `getQuiz` | `GET /quizzes/{quizId}` | `teacher`, `admin` (otázky bez klíče, R41) |
| | `readQuick(id)` | quiz | `getQuizSummary` | `GET /quizzes/{quizId}/summary` | přihlášený |
| | `readEntities(FilterParameters<QuizFilter>)` | quiz | `listQuizzes` | `GET /quizzes` | přihlášený |
| | `update(id, QuizEntity)` | quiz | `updateQuiz` | `PUT /quizzes/{quizId}` | `teacher`, `admin` + matice (`quiz.edit-*`) |
| | `delete(id)` | quiz | `deleteQuiz` | `DELETE /quizzes/{quizId}?version=` | `teacher`, `admin` + matice (`quiz.delete-*`) |
| | `readAll(quizId)` | quiz | `getQuizWithAnswers` | `GET /quizzes/{quizId}/with-answers` | `teacher`, `admin` + matice (`quiz.read-answer-key`) |
| | `readQuizStudent(quizId)` | assessment | `startQuizAttempt` | `POST /attempts` | přihlášený + matice (`quiz.take`) |
| `IQuizResultApiClient` | `validateAnswers(QuizSubmissionRequest)` | assessment | `submitQuizAttempt` | `POST /attempts/{attemptId}/submit` | přihlášený + matice (vlastní pokus, `attempt.take`) |
| | `read(id)` | assessment | `getQuizResult` | `GET /results/{resultId}` | přihlášený + matice (vlastní / vlastník kvízu / správce, `result.read-*`) |
| | `readQuick(id)` | assessment | `getQuizResultSummary` | `GET /results/{resultId}/summary` | přihlášený + matice (vlastní / vlastník kvízu / správce, `result.read-*`) |
| | `readEntities(FilterParameters<QuizResultFilter>)` | assessment | `listQuizResults` | `GET /results` | přihlášený; filtr: vlastní + kvízů, které vlastním; správce vše (R49) |
| | `create(QuizValidationResult)` | – | – | nevystaveno (výsledek vzniká jen odevzdáním) | – |
| | `update(id, QuizValidationResult)` | – | – | nevystaveno (výsledek nelze upravit) | – |
| | `delete(id)` | – | – | nevystaveno (výsledek nelze smazat) | – |

Operace podle služeb: model 7, chapter 6, quiz 7, assessment 5, search 1 = **26** z `api.contracts`;
nové ve v1: chapter 3 (zpřístupnění) + 1 (import z Moodlu), course 19 (kurzy, skupiny,
zápisy), search 1 (reindex), operations 4 + 1 zástupná (výmaz dat) = **55**; v M2 ([ADR 0005](../adr/0005-obsah-v1.md))
model 6 (`uploadModelFile`, `listModelsByIds`, `publishModel`, `unpublishModel`, `changeModelOwner`,
`getModelUsage`), chapter 3 (`publishChapter`, `unpublishChapter`, `changeChapterOwner`), users 1 (`listUsers`)
= **65**; docs 3 (M2-14a) = **68**; v M3 ([ADR 0006](../adr/0006-kvizy-v1.md)) quiz 3 (`publishQuiz`, `unpublishQuiz`,
`changeQuizOwner`), assessment 4 (`getQuizAttemptState`, `getQuizAttempt`, `saveAttemptAnswer`,
`getQuizResultsOverview`) = **75** celkem, plus veřejné `ingestRumEvents` a `getWebFlags`
(a od #1056 čtyři veřejná čtení ukázkové kapitoly v `chapter.yaml`). Ve fázi 3 přibylo v
`analytics.yaml` 9 operací (všechny už obsluhované: `ingestLearningEvents`, `getMyLearningSummary`, `getMyLearningData`,
`updateMyLearningPreferences`, `getChapterReach`, `getModelProblemAreas`, `getQuizStudyImpact`, `startLearningExport`,
`downloadLearningExport`; [ADR 0008](../adr/0008-analytika-uceni.md)). Po v1 ([ADR 0009](../adr/0009-po-v1.md), PV-1)
přidal 5 operací napřed jako plánované: users 1 (`searchTeachers`), chapter 3 (`listChapterVersions`, `getChapterVersion`,
`restoreChapterVersion`), analytics 1 (`getModelSelectionHeatmap`). PV-3 obsluhuje kurzy (8 operací) a `searchTeachers`,
PV-13 historii verzí kapitoly; zápisy (4) zůstávají `planned` s odkazem na R85. [ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) (#393) přidává 3 obsluhované operace chapter
(`listChapterCollaborators`, `putChapterCollaborator`, `deleteChapterCollaborator`). #1025 přidává obsluhovanou operaci
course `changeGroupOwner`.

### Schémata

| Java | OpenAPI |
|---|---|
| `AbstractEntity` | `common.yaml#/EntityBase` |
| `PageResult<T>` | `PageInfo` + `elements` (`Quick*Page`) |
| `QuickModelEntity` / `ModelEntity` | `QuickModel` / `Model` (společné `ModelBase`) |
| `ModelFileEntity`, `QuickTextureEntity`, `InputFileDesc`, `ModelMetadata`, `UpdateModelMetadata` | `ModelFile`, `QuickTexture` (výpis) / `Texture` (detail s `csvContent`), `InputFileDesc` (s `uploadId`), `ModelInput`, `ModelUpdate` |
| `QuickChapterEntity` / `ChapterEntity` | `QuickChapter` / `Chapter` (zápis `ChapterInput`, `ChapterUpdate`; obsah `ChapterContent`, modely podkapitol `SubchapterModel`) |
| `QuickQuizEntity` / `QuizEntity` | `QuickQuiz` / `Quiz` (otázky bez klíče, jen učitel), `QuizWithAnswers`; zápis `QuizInput`, `QuizUpdate` (ADR 0006) |
| `AbstractQuestionData`, `AbstractAnswerData`, `AbstractSubmissionData` + podtypy | `Question` / `QuestionWithKey` (klíč `AnswerKey` ve vlastnosti `key`), `AttemptQuestion`, `StudentAnswer` (`oneOf` + `discriminator: type`) |
| `QuizAttemptDocument` (pokus) | `Attempt`, `AttemptSummary`, `QuizAttemptState` (nově s `attemptId`, R44) |
| `QuickQuizResult` / `QuizValidationResult`, `QuizValidationQuestion`, `QuizSubmissionRequest` | `QuickQuizResult` / `QuizResult`, `QuizResultItem` (`outcome`, R45), `AttemptSubmit`; přehled `QuizResultsOverview` |

## Rozhodnutí

1. **Jedna operace na metodu, i když tvar dat splývá.** `readQuick` dostal vlastní cestu
   `/{id}/summary`. U modelu je `Model` stejný jako `QuickModel` (`ModelEntity` přidává jen
   přechodná pole formuláře), oddělené schéma nechává prostor detail později rozšířit.
2. **`readQuizStudent` patří modulu assessment** jako `POST /attempts`, protože hlavně zakládá
   pokus (`QuizAttemptService.start`) a vrací jeho zbývající čas. `POST`, protože mění stav;
   idempotentní pro běžící pokus (`200` běžící, `201` nový, ADR 0006 R44). Odpověď `Attempt` nese otázky jen ve
   studentském tvaru (R41).
3. **Odevzdání je `POST /attempts/{attemptId}/submit`** (`201` výsledek, `200` u už uzavřeného pokusu; ADR 0006
   R44): odevzdává se pokus, ne kvíz, a pokus má od M3 vlastní id. Dřívější `POST /results` zanikl.
4. **`readAll` je `GET /quizzes/{id}/with-answers`** místo parametru dotazu, aby šla role
   `teacher` vynutit na cestě a klíč odpovědí nikdy nebyl ve stejné operaci jako studentské čtení.
5. **Nepodporované metody výsledků nemají operaci** místo endpointu, který vrací `405`.
6. **`IChapterApiClient.search` je v modulu search** (`GET /search/chapters`), jak určuje epic.
   Vrací pole bez stránkování, jako dnešní `List<QuickChapterEntity>`.
7. **Stažení souboru je pod modelem** (`/models/{modelId}/files/{fileId}`), ne `/api/model/download/{fileId}`.
   Modul tak může ověřit, že soubor patří do stromu modelu (zlesak/mishappfrontend#74, pravidlo
   z epicu). Soubor mimo strom je `404`, ne `403`, aby odpověď neprozradila, že soubor existuje.
8. **Řazení je whitelist v `enum`.** Starý systém neznámé pole tiše zahodil a přijímal i
   `Name` s velkým písmenem; nový vrátí `400` a bere jen malá písmena. Výsledky nemají
   `creatorId`/`creatorName` (server je u výsledků nenastavuje), mají ale `totalScore`, `percentage`.
9. **400 vs. 422.** `400` je chyba tvaru požadavku (schéma, neplatné ID, parametr), `422` porušení
   doménového pravidla (`BackendException.Validation`). `NotFound` pro entitu odkazovanou z těla
   (model kapitoly, kapitola kvízu, model/textura otázky) je `422`, protože zdroj z cesty
   existuje; `404` je jen pro zdroj z cesty.
10. **Používaný model nejde smazat: `409 model-in-use`** místo dnešní `Validation`, protože jde
    o stav zdroje, ne o vstup. Potvrzeno v zlesak/mish#82 (blokovat, kapitola na `ModelDeleted`
    nereaguje); výčet obsahuje kapitoly i kvízy.
11. ~~Odevzdání bez běžícího pokusu nebo po limitu: `422`~~ – nahrazeno ADR 0006 R44: pokus je v cestě (cizí nebo
    neexistující `404`), po termínu + toleranci ho server uzavře z uložených odpovědí; zápis do uzavřeného pokusu je
    `409 ATTEMPT_CLOSED`, odevzdání uzavřeného pokusu vrátí jeho výsledek.
12. **Chyba validace kvízu ukazuje na otázku** přes `errors[].pointer` (`/questions/{index}/…`) a `params` s číslem
    otázky od 1 (QZ-011); dnes je číslo otázky jen v textu zprávy („Otázka č. 3 …“).
13. **Role jsou v rozšíření `x-mish-roles`, ne v poli požadavku na zabezpečení.** OpenAPI 3.1
    role u `http` schématu povoluje, ale pravidlo `oas3-operation-security-defined` ve Spectralu
    je bere jako neznámé OAuth scopes. Rozšíření je navíc strojově kontrolované (`.spectral.yaml`).
    Používají se realmové role `student`, `teacher`, `admin` (zlesak/mish#65); jemné role starého
    systému z `@PreAuthorize` (`create_chapter`, `create_quiz`, `student_action`) končí.
14. **Pole jen pro UI nejsou v kontraktu:** `QuickChapterEntity.subChapters` (backend je nikdy
    nenaplní), přechodná souborová pole `ModelEntity`/`TextureEntity`. `ChapterEntity.modelHeaderMap`
    nahradilo `subchapterModels` (id bloku nadpisu → model, #50, ADR 0005).
15. **`description` modelu zůstává řetězec** s dnešním obsahem (data URL náhledu nebo JSON
    `{thumbnailDataUrl, background}`), původně kvůli migraci; migrace není (D8), formát zůstává kvůli UI.
16. **Rekurzivní `$ref` na `ModelFile`** míří přes název souboru (`./model.yaml#/...`); s lokálním
    odkazem Spectral při řetězeném `$ref` (search → chapter → model) hledal schéma ve špatném souboru.
17. **Pravidlo vlastnictví je v matici, ne v kontraktu.** Dřívější `x-mish-authorization`
    (`author-or-teacher`, `owner-or-teacher`) nahradilo `x-mish-permission` s odkazem na akce
    matice. Pravidla se změnila (#111, #119, rozhodnutí D1: cizí obsah jen vlastník a správce); kdyby byla
    zapsaná i v kontraktu, rozcházela by se dvě místa.
18. **`detail` chyby není pro uživatele.** Text skládá UI z katalogu podle `code` a `params`
    (#109), aby šly chyby překládat a měnit bez nasazení backendu.
19. **Zamykání přes `version`, ne `updated`** (validace F18, viz Souběžné úpravy).
20. **Kurzy, skupiny a zápisy jsou nový modul `courses` (`course.yaml`), zpřístupnění kapitol je
    v `chapter.yaml`** (modul `chapters`) (zlesak/mish#119, ADR [0003](../adr/0003-kurzy-a-pristup.md)). Oprávnění se váže
    ke kapitole a kapitola vlastní své kolekce: kontrola přístupu i filtr výpisu musí běžet nad daty
    modulu `chapters`, bez dotazu do cizí kolekce (pravidla modulárního monolitu, ADR 0001). Kurz je
    samostatný agregát s vlastníky, stavem a pořadím kapitol a skupiny se budou synchronizovat
    z Moodlu (#121) – to do modulu `chapters` nepatří. Zpřístupnění kurzu je v `course.yaml` a modul
    `courses` ho rozepíše na zděděná zpřístupnění kapitol přes outbox. Členství ve skupinách čte
    modul `chapters` přes veřejné API modulu `courses`.
21. **Výpisy filtrují, detail vrací `404`.** Kapitola, kurz nebo kvíz bez přístupu se ve výpisu
    vynechá a detail vrátí `404` (rozhodnutí D7), aby odpověď neprozradila existenci.
22. **Model se nahrává asynchronně** (`202` + operace) místo dnešního `201` s modelem, protože
    antivirus (#86), kontroly souborů (#44) a výpočet textur trvají déle, než je rozumné držet
    požadavek; výsledný model je v `resource` operace. Od M2 po souborech (rozhodnutí 24).
23. **Token v hlavičce i pro soubory a SSE, cache podle obsahu** (zlesak/mish#81,
    [ADR 0004](../adr/0004-nastroje-platformy-v1.md#r16--tokeny-v-prohlížeči-soubory-modelu-a-sse-81) R16). Přihlášení
    Authorization Code + PKCE (`S256`), tokeny jen v paměti `@mish/auth`. `downloadModelFile` i
    `/operations/{operationId}/events` vyžadují `Authorization: Bearer` stejně jako ostatní operace:
    `@mish/3d-viewer` stahuje soubory přes `fetch` z `@mish/auth` (Three.js parsuje stažená data,
    `FileLoader.setRequestHeader` jen kde loader jinou cestu nemá) a proud SSE čte klient přes `fetch`
    se streamem, po přerušení se připojí znovu s aktuálním tokenem a `Last-Event-ID`. Podepsaná URL
    ani token v dotazu se nepoužívají: skončily by v logu nginx, historii a `Referer` a jejich
    platnost by musela pokrýt načtení největšího modelu. Ztrátu cache, kterou dřív dávala session
    cookie, nahrazuje neměnná adresa souboru: náhrada souborů modelu vytvoří nové `fileId`, odpověď
    má `ETag` (SHA-256 obsahu) a `Cache-Control: private, max-age=31536000, immutable`; sdílená cache
    (nginx) soubory neukládá.

24. **Nahrávání po souborech** (ADR 0005 R30, R31): každý soubor má vlastní operaci `file-check`, takže
    UI ukáže stav kontroly u souboru a „Zkusit znovu“ u jednoho souboru; model vzniká z `uploadId`
    zkontrolovaných souborů. Infikovaný soubor se hned smaže (`MALWARE_DETECTED`), karanténa není.
25. **Kapitola nenese modely ani kvízy** (ADR 0005 R25, #84, #73): jen `mainModelId`, `subchapterModels`
    a odvozené `modelIds`; modely načte UI přes `listModelsByIds`. Kvízy kapitoly vrátí v M3 modul `quizzes`.
    Klíč odpovědí v žádné odpovědi pro studenta hlídá Spectral (`mish-student-no-answer-key`, AUTH-025).
26. **Publikování je samostatná operace** (`publishModel`/`unpublishModel`, `publishChapter`/`unpublishChapter`)
    s očekávanou verzí, ne pole `state` v `PUT`: u modelu je `PUT` asynchronní náhrada souborů, u kapitoly
    publikování ověřuje modely a obsah a vrací upozornění (#49). Nový obsah je vždy koncept.
27. **`DELETE` ověřuje verzi** (ADR 0005 R36, Q8): `?version=` je povinný, při neshodě `409 VERSION_CONFLICT`.
28. **Obsah kapitoly je objekt** (`ChapterContent` s bloky a stabilním `id` bloku), ne JSON v řetězci:
    chyba validace pak ukazuje JSON Pointerem přímo na blok (`/content/blocks/3`, `CONTENT_INVALID`) a
    podkapitolu určuje id bloku, ne text nadpisu (#50). Schéma bloků v1 drží `@mish/content` (R33).

29. **Klíč odpovědí je vlastnost otázky, ne paralelní pole** (ADR 0006): `QuestionWithKey.key`, otázka bez klíče má
    vlastní schéma, takže `getQuiz` klíč nést nemůže; `createQuiz` vrací kvíz s klíčem a id od serveru (QZ-037).
    Jediné místo, kde student klíč dostat smí, je `QuizResultItem.correctAnswer` za podmínek R47, v jeho pojmech
    (`CorrectAnswer`, textura jako písmeno; `x-mish-answer-key-reveal`, seznam `answerKeyAllowList.js`).
    `getQuiz` vrací položky řazení a pravý sloupec přiřazení seřazené podle `itemId`, ne v autorském pořadí (QZ-045).
30. **Čas pokusu určuje server** (R44): odpovědi pokusu nesou `deadline`, `serverNow` a `remainingSeconds`; klient
    odpočítává od `remainingSeconds`, ne od svých hodin, a zápisy se přijímají ještě 15 s po termínu.
31. **Hledání studentů je samostatná operace** (`searchStudents`, v1.1 R61), ne `listUsers?role=student`: jiná brána
    rolí (učitel), jiné meze (`q` ≥ 3 znaky, ≤ 20 výsledků bez `total`) a užší tvar (`StudentSummary`), takže pravidlo
    zůstává celé v matici a `listUsers` (učitelé s rolemi) dál jen pro správce ([ADR 0007](../adr/0007-rozsireni-v11.md)).
32. **Vlastní běžící pokusy mají vlastní operaci** (`listMyAttempts`, `GET /attempts/mine`, v1.1 R55), ne rozšíření
    `getQuizAttemptState`: stav jednoho kvízu a výpis napříč kvízy mají jiný tvar.
33. **Kód pro zápis se vrací jen jednou** (`createGroupJoinCode`, v1.1 R62): server drží hash, detail skupiny nese jen
    stav kódu (`JoinCodeState`), aby kód nebyl v dalších odpovědích, logu ani cache.
34. **Obrázky kapitol jako soubory pod kapitolami** (`/chapters/images`, v1.1 R58): stažení s tokenem jako soubory
    modelu (rozhodnutí 23), přístup přes kapitolu, která obrázek používá; blok `image` nese `file.imageId`.
35. **Učební události z prohlížeče s tokenem, ne veřejně** (`ingestLearningEvents`, `POST /learning-events`, fáze 3
    [ADR 0008](../adr/0008-analytika-uceni.md) R78): na rozdíl od RUM (R23, `sendBeacon` bez tokenu) jsou to osobní
    údaje, proto `fetch` s `keepalive` a `Authorization`; identitu klient neposílá, server ji vezme z tokenu a zapíše
    jen pseudonym. Vypnutý sběr je `404` jako každá route za příznakem, `413`/`429` jako u RUM s kódem
    `REQUEST_INVALID`: nový `ProblemCode` analytika nepotřebuje.
36. **Analytika studenta bez id uživatele** (`/analytics/me/*`, R76, R77): student vidí jen sebe a žádná operace
    analytiky nebere id ani pseudonym uživatele, takže cizí data nejde ani adresovat. Agregace pro učitele jsou pod
    objektem, ke kterému patří (`/analytics/chapters/{id}`, `/models/{id}`, `/quizzes/{id}`), a oprávnění k nim má akce
    toho objektu (`chapter.read-reach`, `model.read-problem-areas`, `quiz.read-study-impact`).
37. **Export jako asynchronní operace se souborem jen pro iniciátora** (`startLearningExport` → `analytics-export`,
    `downloadLearningExport`, R80): soubor má vlastní adresu pod analytikou, protože jde o NDJSON ke stažení s tokenem
    a 24h platností; `Operation.resource` (`learning-export`) na něj míří, `Operation.result` nese jen počet a platnost.
38. **Po v1 s jediným novým kódem** ([ADR 0009](../adr/0009-po-v1.md) „Chyby a příznaky“): `COURSE_LIMIT_REACHED`
    (`422`, `params.maxCourses`, CRS-031) jako `GROUP_LIMIT_REACHED`; jinak poslední
    vlastník kurzu je `400 REQUEST_INVALID` ze schématu (`ownerIds` `minItems: 1`), vlastník bez role učitele `422`
    `OWNER_NOT_TEACHER`; cíl importu `404`/`403`/`409 VERSION_CONFLICT`, neúplná pole `400` `IMPORT_TARGET_INCOMPLETE`;
    nekolmá orientace `422` `ORIENTATION_NOT_PERPENDICULAR`; chybné ruční přiřazení oblasti `422`
    `AREA_MAPPING_INVALID`; neplatné `replacesUploadId` `422` `REPLACES_UPLOAD_INVALID` (`params.reason`, MOD-029).
    Tyto kódy jsou v `errors[].code`, ne v `ProblemCode`.
39. **Náhrada tvaru obsluhovaných operací vedle starého pole** (PV-1): `areaId` u klíče otázky na texturu, matice záměn
    a problémových oblastí a `data-area-id` v odkazu kapitoly jsou `planned` vedle `areaColor`/`chosenColor`/`color`/
    `data-color`; PV-6 staré pole odebere (D8). Generovaný klient tak mezi PV-1 a PV-6 nerozbije aplikace, které ho
    používají. Historie verzí kapitoly má v cestě `{versionNumber}`, aby dotaz `?version=` u obnovy znamenal očekávanou
    aktuální verzi jako u `DELETE` (ADR 0005 R36).
40. **Spolupracovníci kapitoly jako podzdroj s `PUT` / `DELETE` jednoho uživatele** ([ADR 0010](../adr/0010-spoluprace-na-kapitolach.md),
    #393): `/chapters/{chapterId}/collaborators/{userId}` je idempotentní (stejné právo znovu nic nezmění ani
    nezaudituje, `DELETE` nespolupracovníka `204`), verzi kapitoly nemění, takže nepotřebuje `version` ani nevydává
    `ChapterUpdated`. Odmítnutí jsou `422 VALIDATION_FAILED` s `errors[].code` na `userId` (`COLLABORATOR_NOT_TEACHER`,
    `COLLABORATOR_IS_OWNER`, `COLLABORATOR_LIMIT_REACHED` s `params.maxCollaborators`), u kurzu `CHAPTER_NOT_SHARED`
    na `/chapterIds/{i}` (u kvízu na `/chapterId`, QZ-091); nový `ProblemCode` nepřibyl. `CollaboratorRight` je v kroku 1 jen `share`, `myRight` už zná
    `edit`, takže krok 2 (#394) kontrakt nerozbije. `CourseChapter.ownedByCourseOwner` nahradilo `grantingOwnerIds`
    bez přechodu (D8).

## Otevřené otázky

1. ~~Načítání modelu v Three.js s JWT~~ – rozhodnuto v zlesak/mish#81 ([ADR 0004](../adr/0004-nastroje-platformy-v1.md#r16--tokeny-v-prohlížeči-soubory-modelu-a-sse-81) R16):
   hlavička `Authorization` přes `fetch` z `@mish/auth`, žádná podepsaná URL; cache podle neměnné
   adresy souboru (rozhodnutí 23).
2. ~~Smazání modelu použitého v kapitole~~ – rozhodnuto v zlesak/mish#82: blokovat (`409 model-in-use`).
3. ~~Oprávnění k cizím modelům~~ – rozhodnuto (D1, #45 varianta B): cizí kapitolu, model i kvíz
   upravuje, publikuje, maže a předává jen vlastník a správce.
4. ~~Role `admin`~~ – rozhodnuto v zlesak/mish#65 / #83: realmová role přes skupinu `MISH-spravci`,
   oprávnění v matici.
5. ~~`QuizResultFilter.chapterId`~~ – rozhodnuto (ADR 0006 R46): `listQuizResults?chapterId=` podle snímku ve výsledku.
6. ~~Fulltext ve výpisu kapitol~~ – rozhodnuto ([ADR 0005](../adr/0005-obsah-v1.md) R26, #74): index drží
   modul `search` jako projekci, `chapters` si od něj synchronně vezme id a filtruje přístup sám.
7. ~~Modely a kvízy v detailu kapitoly~~ – rozhodnuto (ADR 0005 R25, #84): kapitola je nenese, UI je načte
   přes API modulů (rozhodnutí 25).
8. ~~Verze u `DELETE`~~ – rozhodnuto (ADR 0005 R36, Q8): ano (rozhodnutí 27).
9. ~~`csvContent` ve výpisu modelů~~ – rozhodnuto (ADR 0005 R38, #85): jen v detailu (`Texture`).
10. ~~Stav pokusu bez čtení kvízu~~ – rozhodnuto (ADR 0006 R44, R48): `GET /attempts/{attemptId}` a
    `GET /attempts?quizId=` (`getQuizAttemptState`).
11. ~~Token u SSE~~ – rozhodnuto s zlesak/mish#81 ([ADR 0004](../adr/0004-nastroje-platformy-v1.md#r16--tokeny-v-prohlížeči-soubory-modelu-a-sse-81) R16): klient čte proud přes
    `fetch` se streamem a hlavičkou `Authorization`, ne `EventSource` ani token v URL (rozhodnutí 23).

## Lint

```sh
npx @stoplight/spectral-cli@6.17.1 lint docs/api/*.yaml --fail-severity=warn
```

Ruleset [`.spectral.yaml`](../../.spectral.yaml) rozšiřuje `spectral:oas` a přidává pravidla MISH:
každá operace má `x-mish-roles` jen s realmovými rolemi (`student`, `teacher`, `admin`) a
`x-mish-permission` s akcemi ve tvaru `<objekt>.<akce>`, všechny chybové odpovědi jsou
`application/problem+json`, každá operace popisuje `401` a odpověď operace dostupné studentovi
neobsahuje klíč odpovědí (schéma označené `x-mish-answer-key: true` – `AnswerKey`, `*AnswerKey`,
`QuizWithAnswers` – nebo vlastnost pojmenovaná jako klíč; výjimky `x-mish-answer-key: false` a odhalení
`x-mish-answer-key-reveal` jen ze seznamu `scripts/api/spectral-functions/answerKeyAllowList.js`; vlastní funkce
[`scripts/api/spectral-functions/mishNoAnswerKey.js`](../../scripts/api/spectral-functions/mishNoAnswerKey.js), #73,
AUTH-025) a `x-mish-status` má jen hodnotu `planned` (`mish-status-known`, ADR 0007). Že pravidla umí selhat,
ukazuje `scripts/api/spectral-canary.sh` (mutanty).
`common.yaml` má vypnuté `oas3-unused-component`, protože komponenty používají jen ostatní soubory.
V CI běží [`api-lint.yml`](../../.github/workflows/api-lint.yml) u PR, které mění `docs/api`.
