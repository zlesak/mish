# OpenAPI kontrakty MISH

Rozhraní mezi UI a službami nového systému, odvozené z balíčku `api.contracts` starého systému
([zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend), `src/main/java/cz/uhk/zlesak/threejslearningapp/api/contracts`)
a z backendových služeb, které ho implementují. Z těchto souborů se generuje `@mish/api-client`.

| Soubor | Služba | Cesty (za gateway `/api`) |
|---|---|---|
| [`model.yaml`](model.yaml) | Model | `/models/**` |
| [`chapter.yaml`](chapter.yaml) | Chapter | `/chapters/**` |
| [`quiz.yaml`](quiz.yaml) | Quiz | `/quizzes/**` |
| [`assessment.yaml`](assessment.yaml) | Assessment | `/attempts`, `/results/**` |
| [`search.yaml`](search.yaml) | Search | `/search/**` |
| [`common.yaml`](common.yaml) | – | sdílené komponenty pro `$ref` |

Všechny soubory jsou OpenAPI 3.1. Gateway (nginx) směruje podle prvního segmentu cesty.

## Konvence

**Zdroje a operace.** Cesty jsou podstatná jména v množném čísle, ID v cestě. `operationId` je
`<sloveso><Zdroj>` (např. `getModelSummary`) a je unikátní napříč všemi soubory, aby se z nich dal
vygenerovat jeden klient.

**Výpis vs. detail.** Každá doména má tvar pro výpis (`Quick*` ve starém systému, `Quick*`
v OpenAPI) a detail. Výpis je `GET /<zdroj>`, detail `GET /<zdroj>/{id}`, tvar pro výpis jednoho
záznamu (`readQuick`) `GET /<zdroj>/{id}/summary`.

**Zápis.** `POST /<zdroj>` vytváří (`201`, hlavička `Location`, tělo jako starý `create`, tj. tvar
pro výpis), `PUT /<zdroj>/{id}` nahrazuje celou entitu (`200`, detail), `DELETE` vrací `204`.
Klient zapisuje jen svá pole (`*Input`); `id`, `creatorId`, `creatorName`, `created` nastavuje server.

**ID.** Řetězec `^[A-Za-z0-9_-]+$` (pravidlo z `ModelFileUrl.of`), max. 64 znaků. Ve starém
systému Mongo ObjectId. Čas je `date-time` (ISO 8601, UTC).

**Stránkování, filtry, řazení** (z `FilterParameters`, `FilterBase` a `ListingQueries`):

| Parametr | Význam |
|---|---|
| `page` | stránka od nuly, výchozí 0 |
| `size` | 1–100, výchozí 10 (UI nabízí 10/20/50/100) |
| `sortBy` | `name`, `created`, `updated`, `description`, `creatorId`, `creatorName`; u výsledků navíc `totalScore`, `percentage` |
| `sortDir` | `asc` / `desc`; výchozí `name asc`, u výsledků `created desc` |
| `name`, `searchText` | podřetězec názvu bez ohledu na velikost písmen (doslovně, ne regex); `name` má přednost |
| `creatorId`, `creatorName` | přesné `sub` autora / podřetězec jména autora |
| `createdFrom`, `createdTo` | interval vytvoření včetně mezí |
| `modelName` | jen kapitoly: kapitola musí obsahovat model daného názvu |
| `quizId` | jen výsledky: výsledky jednoho kvízu |

Odpověď výpisu je `{ "elements": [...], "total": <počet>, "page": <číslo> }`, tedy stejný tvar
jako `PageResult`.

**Polymorfní otázky, odpovědi a odevzdání.** Diskriminátor je vlastnost `_class` s názvy typů
z Jackson `@JsonSubTypes` (`MultipleChoiceQuestionData`, `SingleChoiceAnswerData`,
`TextureClickSubmissionData`, …); schémata se jmenují stejně. Vedle `_class` zůstává i `type`
(`QuestionTypeEnum`) a obě hodnoty musí odpovídat (kontroluje `QuizAuthoringValidator`).

**Soubory modelu.** Nahrání a nahrazení je `multipart/form-data` s částmi `metadata`
(`InputFileDesc`, JSON strom souborů, kořen `MODEL`), `modelMetadata` (`description`,
`isAdvanced`, u nahrazení `updated`) a `files` (binární soubory spárované podle
`originalFileName`). Stažení je `GET /models/{modelId}/files/{fileId}` s
`Content-Disposition` podle RFC 5987.

**Chyby.** Všechny 4xx/5xx jsou `application/problem+json` podle RFC 9457 (`Problem` v
`common.yaml`): `type`, `title`, `status`, `detail` (zpráva pro uživatele česky jako dnes),
`instance`, u validace `errors[]` s JSON Pointerem do těla a u konfliktu `currentUpdated`.

| Starý systém | HTTP | `type` |
|---|---|---|
| tělo/parametr neodpovídá schématu, neplatné ID v cestě (`Validation` u ID) | 400 | `/problems/validation` |
| chybí nebo neplatný token (dnes `Forbidden` „nutné být přihlášen“) | 401 | `/problems/unauthorized` |
| `@PreAuthorize` bez role, `BackendException.Forbidden` (cizí entita) | 403 | `/problems/forbidden` |
| `BackendException.NotFound` pro entitu z cesty | 404 | `/problems/not-found` |
| zastaralá verze při úpravě (**pravidlo nového systému**, viz níže) | 409 | `/problems/stale-update` |
| model používaný kapitolami nejde smazat (dnes `Validation`) | 409 | `/problems/model-in-use` |
| `BackendException.Validation` doménového pravidla | 422 | `/problems/validation` |
| `NotFound` pro entitu odkazovanou z těla (model kapitoly, kapitola kvízu, model/textura otázky) | 422 | `/problems/validation` |
| odevzdání bez běžícího pokusu / po limitu | 422 | `/problems/attempt-not-started`, `/problems/attempt-expired` |

**Souběžné úpravy (409).** Pravidlo **nového systému** (zlesak/mish#45, zlesak/mishappfrontend#76),
starý systém ho nemá a poslední zápis tiše vyhrává. Každý `PUT` nese v těle (u modelu v části
`modelMetadata`) povinné `updated` = hodnota `updated` z naposledy načtené verze. Když se liší od
aktuální, server nic nezmění a vrátí `409` s `currentUpdated`; UI nabídne načíst novou verzi.

**Zabezpečení.** Všechny operace vyžadují bearer JWT z Keycloaku (`keycloakJwt`). Role z
`realm_access.roles` (realm: `teacher` = `create_chapter` + `create_quiz` + `student_action`,
`student` = `student_action`). Role operace nese rozšíření `x-mish-roles` (`[]` = kdokoli
přihlášený), pravidlo vlastnictví `x-mish-authorization`:
`author-or-teacher` (`CurrentUserProvider.requireAuthorOrTeacher`) a `owner-or-teacher`
(výsledky: student vidí jen své). Pravidla pro role vynucuje `.spectral.yaml`.

## Mapování `api.contracts` → operace

`IApiClient<E, Q, F>` má 6 metod, které dědí 4 rozhraní, plus 5 vlastních metod: celkem
**29 metod**. 26 z nich odpovídá právě jedné operaci; 3 metody `IQuizResultApiClient`, které stará
implementace odmítá (`UnsupportedOperationException`), záměrně nemají žádnou.

| Rozhraní | Metoda | Služba | `operationId` | HTTP | Role |
|---|---|---|---|---|---|
| `IModelApiClient` | `create(ModelEntity)` | model | `createModel` | `POST /models` (multipart) | `create_chapter` |
| | `read(id)` | model | `getModel` | `GET /models/{modelId}` | přihlášený |
| | `readQuick(id)` | model | `getModelSummary` | `GET /models/{modelId}/summary` | přihlášený |
| | `readEntities(FilterParameters<ModelFilter>)` | model | `listModels` | `GET /models` | přihlášený |
| | `update(id, ModelEntity)` | model | `updateModel` | `PUT /models/{modelId}` (multipart) | `create_chapter` + autor/teacher |
| | `delete(id)` | model | `deleteModel` | `DELETE /models/{modelId}` | `create_chapter` + autor/teacher |
| | `downloadFile(fileId)` | model | `downloadModelFile` | `GET /models/{modelId}/files/{fileId}` | přihlášený |
| `IChapterApiClient` | `create(ChapterEntity)` | chapter | `createChapter` | `POST /chapters` | `create_chapter` |
| | `read(id)` | chapter | `getChapter` | `GET /chapters/{chapterId}` | přihlášený |
| | `readQuick(id)` | chapter | `getChapterSummary` | `GET /chapters/{chapterId}/summary` | přihlášený |
| | `readEntities(FilterParameters<ChapterFilter>)` | chapter | `listChapters` | `GET /chapters` | přihlášený |
| | `update(id, ChapterEntity)` | chapter | `updateChapter` | `PUT /chapters/{chapterId}` | `create_chapter` + autor/teacher |
| | `delete(id)` | chapter | `deleteChapter` | `DELETE /chapters/{chapterId}` | `create_chapter` + autor/teacher |
| | `search(keyword)` | search | `searchChapters` | `GET /search/chapters?q=` | přihlášený |
| `IQuizApiClient` | `create(QuizEntity)` | quiz | `createQuiz` | `POST /quizzes` | `create_quiz` |
| | `read(id)` | quiz | `getQuiz` | `GET /quizzes/{quizId}` | přihlášený |
| | `readQuick(id)` | quiz | `getQuizSummary` | `GET /quizzes/{quizId}/summary` | přihlášený |
| | `readEntities(FilterParameters<QuizFilter>)` | quiz | `listQuizzes` | `GET /quizzes` | přihlášený |
| | `update(id, QuizEntity)` | quiz | `updateQuiz` | `PUT /quizzes/{quizId}` | `create_quiz` + autor/teacher |
| | `delete(id)` | quiz | `deleteQuiz` | `DELETE /quizzes/{quizId}` | `create_quiz` + autor/teacher |
| | `readAll(quizId)` | quiz | `getQuizWithAnswers` | `GET /quizzes/{quizId}/with-answers` | `create_quiz` |
| | `readQuizStudent(quizId)` | assessment | `startQuizAttempt` | `POST /attempts` | přihlášený |
| `IQuizResultApiClient` | `validateAnswers(QuizSubmissionRequest)` | assessment | `submitQuizAttempt` | `POST /results` | přihlášený |
| | `read(id)` | assessment | `getQuizResult` | `GET /results/{resultId}` | vlastník/teacher |
| | `readQuick(id)` | assessment | `getQuizResultSummary` | `GET /results/{resultId}/summary` | vlastník/teacher |
| | `readEntities(FilterParameters<QuizResultFilter>)` | assessment | `listQuizResults` | `GET /results` | vlastní / teacher vše |
| | `create(QuizValidationResult)` | – | – | nevystaveno (výsledek vzniká jen odevzdáním) | – |
| | `update(id, QuizValidationResult)` | – | – | nevystaveno (výsledek nelze upravit) | – |
| | `delete(id)` | – | – | nevystaveno (výsledek nelze smazat) | – |

Operace podle služeb: model 7, chapter 6, quiz 7, assessment 5, search 1 = **26**.

### Schémata

| Java | OpenAPI |
|---|---|
| `AbstractEntity` | `common.yaml#/EntityBase` |
| `PageResult<T>` | `PageInfo` + `elements` (`Quick*Page`) |
| `QuickModelEntity` / `ModelEntity` | `QuickModel` / `Model` |
| `ModelFileEntity`, `QuickTextureEntity`, `InputFileDesc`, `ModelMetadata`, `UpdateModelMetadata` | `ModelFile`, `QuickTexture`, `InputFileDesc`, `ModelMetadata`, `UpdateModelMetadata` |
| `QuickChapterEntity` / `ChapterEntity` | `QuickChapter` / `Chapter` (zápis `ChapterInput`, `ChapterUpdate`) |
| `QuickQuizEntity` / `QuizEntity` | `QuickQuiz` / `Quiz` (bez odpovědí), `QuizWithAnswers`, `StudentQuiz` (s `remainingSeconds`); zápis `QuizInput`, `QuizUpdate` |
| `AbstractQuestionData`, `AbstractAnswerData`, `AbstractSubmissionData` + podtypy | `Question`, `Answer`, `Submission` (`oneOf` + `discriminator: _class`) |
| `QuickQuizResult` / `QuizValidationResult`, `QuizValidationQuestion`, `QuizSubmissionRequest` | stejné názvy |

## Rozhodnutí

1. **Jedna operace na metodu, i když tvar dat splývá.** `readQuick` dostal vlastní cestu
   `/{id}/summary`. U modelu je `Model` stejný jako `QuickModel` (`ModelEntity` přidává jen
   přechodná pole formuláře), oddělené schéma nechává prostor detail později rozšířit.
2. **`readQuizStudent` patří službě assessment** jako `POST /attempts`, protože hlavně zakládá
   pokus (`QuizAttemptService.start`) a vrací jeho zbývající čas. `POST`, protože mění stav;
   idempotentní pro dvojici (uživatel, kvíz), vždy `200`. Odpověď `StudentQuiz` je
   `Quiz` + `remainingSeconds`, tedy stejný tvar jako dnešní `QuizEntity`.
3. **`validateAnswers` je `POST /results`** (`201`): odevzdání vytváří výsledek.
4. **`readAll` je `GET /quizzes/{id}/with-answers`** místo parametru dotazu, aby šla role
   `create_quiz` vynutit na cestě a klíč odpovědí nikdy nebyl ve stejné operaci jako studentské čtení.
5. **Nepodporované metody výsledků nemají operaci** místo endpointu, který vrací `405`.
6. **`IChapterApiClient.search` je ve službě search** (`GET /search/chapters`), jak určuje epic.
   Vrací pole bez stránkování, jako dnešní `List<QuickChapterEntity>`.
7. **Stažení souboru je pod modelem** (`/models/{modelId}/files/{fileId}`), ne `/api/model/download/{fileId}`.
   Služba tak může ověřit, že soubor patří do stromu modelu (zlesak/mishappfrontend#74, pravidlo
   z epicu). Soubor mimo strom je `404`, ne `403`, aby odpověď neprozradila, že soubor existuje.
8. **Řazení je whitelist v `enum`.** Starý systém neznámé pole tiše zahodil a přijímal i
   `Name` s velkým písmenem; nový vrátí `400` a bere jen malá písmena. Výsledky nemají
   `creatorId`/`creatorName` (server je u výsledků nenastavuje), mají ale `totalScore`, `percentage`.
9. **400 vs. 422.** `400` je chyba tvaru požadavku (schéma, neplatné ID, parametr), `422` porušení
   doménového pravidla (`BackendException.Validation`). `NotFound` pro entitu odkazovanou z těla
   (model kapitoly, kapitola kvízu, model/textura otázky) je `422`, protože zdroj z cesty
   existuje; `404` je jen pro zdroj z cesty.
10. **Model v kapitole nejde smazat: `409 model-in-use`** místo dnešní `Validation`, protože jde
    o stav zdroje, ne o vstup.
11. **Odevzdání bez běžícího pokusu nebo po limitu: `422`** se samostatnými `type`, aby UI
    rozlišilo „limit vypršel“ od „kvíz nebyl spuštěn“.
12. **Chyba validace kvízu ukazuje na otázku** přes `errors[].pointer` (`/questions/{index}`);
    dnes je číslo otázky jen v textu zprávy („Otázka č. 3 …“).
13. **Role jsou v rozšíření `x-mish-roles`, ne v poli požadavku na zabezpečení.** OpenAPI 3.1
    role u `http` schématu povoluje, ale pravidlo `oas3-operation-security-defined` ve Spectralu
    je bere jako neznámé OAuth scopes. Rozšíření je navíc strojově kontrolované (`.spectral.yaml`).
    Používají se role z `@PreAuthorize` (`create_chapter`, `create_quiz`), ne z anotací view
    (`@RolesAllowed("TEACHER")`), protože ty vynucuje server.
14. **Pole jen pro UI nejsou v kontraktu:** `ChapterEntity.modelHeaderMap`,
    `QuickChapterEntity.subChapters` (backend je nikdy nenaplní), přechodná souborová pole
    `ModelEntity`/`TextureEntity`.
15. **`description` modelu zůstává řetězec** s dnešním obsahem (data URL náhledu nebo JSON
    `{thumbnailDataUrl, background}`), aby migrace nemusela data převádět.
16. **Rekurzivní `$ref` na `ModelFile`** míří přes název souboru (`./model.yaml#/...`); s lokálním
    odkazem Spectral při řetězeném `$ref` (search → chapter → model) hledal schéma ve špatném souboru.

## Otevřené otázky

1. **Načítání modelu v Three.js s JWT.** Dnes prohlížeč stahuje soubory přes session cookie. Nový
   prohlížeč musí poslat `Authorization` (Three.js `FileLoader.setRequestHeader`), nebo je potřeba
   krátkodobá podepsaná URL. Rozhodnout v řezu Models.
2. **Smazání modelu použitého v kapitole.** Starý systém ho odmítne (zde `409`); epic chce, aby
   „smazání modelu nerozbilo kapitolu“ a kapitola reagovala na `ModelDeleted`. Platí blokace, nebo
   se model smaže a kapitola ho vynechá?
3. **Oprávnění k cizím modelům** (zlesak/mish#45): dnes `author-or-teacher`, tedy každý učitel
   upraví cokoli. Návrh v #45 je „jen autor a správce“; po rozhodnutí upravit `x-mish-authorization`.
4. **Role `admin`.** `AdministrationView` počítá s `ADMIN`, realm ji nemá a žádná operace ji nevyžaduje.
5. **`QuizResultFilter.chapterId`** existuje, ale `QuizResultBackendService.list` ho ignoruje.
   Kontrakt ho proto nevystavuje; doplnit, pokud ho UI potřebuje.
6. **Fulltext ve výpisu kapitol.** `listChapters` s `searchText` hledá i v obsahu přes fulltextový
   index. V novém systému index drží search; buď chapter služba volá search, nebo si drží vlastní
   projekci. Kontrakt chování popisuje, ale neříká, kde se počítá.
7. **Modely v kapitole a kvízy v detailu kapitoly** (`models`, `quizzes`) jsou spojení přes služby.
   Předpoklad: chapter služba si drží read-model z `mish.domain.*`. Alternativa je, aby si je UI
   načetlo samo a kontrakt je vynechal.
8. **Verze u `DELETE`.** 409 je teď jen u `PUT`. Má smazání také ověřovat `updated`?
9. **`csvContent` ve výpisu modelů** zvětšuje každou stránku výpisu o obsah CSV všech textur.
   Zachováno kvůli kompatibilitě; zvážit jeho přesun jen do detailu.
10. **Stav pokusu bez čtení kvízu.** Dnes jediný způsob, jak zjistit zbývající čas, je znovu
    zavolat `startQuizAttempt`. Pokud bude potřeba stav pokusu bez kvízu (`GET /attempts/{quizId}`),
    je to nová operace mimo `api.contracts`.

## Lint

```sh
npx @stoplight/spectral-cli lint docs/api/*.yaml
```

Ruleset [`.spectral.yaml`](../../.spectral.yaml) rozšiřuje `spectral:oas` a přidává pravidla MISH:
každá operace má `x-mish-roles` jen se známými rolemi, `x-mish-authorization` jen se známými
hodnotami, všechny chybové odpovědi jsou `application/problem+json` a každá operace popisuje `401`.
`common.yaml` má vypnuté `oas3-unused-component`, protože komponenty používají jen ostatní soubory.
V CI běží [`api-lint.yml`](../../.github/workflows/api-lint.yml) u PR, které mění `docs/api`.
