# Katalog doménových událostí

Události, které si moduly monolitu posílají přes **outbox** (ADR 0001, [ADR 0004](adr/0004-nastroje-platformy-v1.md) R17,
`@mish/service-kit` `DomainEventPublisher`). Katalog je kontrakt mezi moduly stejně jako `docs/api/*.yaml` mezi
frontendem a backendem: modul, který událost vydává, nesmí změnit její tvar bez nové verze, a modul, který ji čte,
se smí spolehnout jen na to, co je tady. Rozhodnutí, která katalog zapisuje, jsou v
[ADR 0005](adr/0005-obsah-v1.md) (R25–R27), [ADR 0006](adr/0006-kvizy-v1.md) (R27 pro kvízy, R49) a
[ADR 0007](adr/0007-rozsireni-v11.md) (smazání skupiny, CRS-020) a [ADR 0008](adr/0008-analytika-uceni.md) (učební
události, R71–R73).

## Proč události a ne volání

Moduly se smí volat synchronně přes veřejné API (`index.ts`, AR-03). Událost se používá tam, kde by synchronní volání
otočilo závislost nebo svázalo dvě transakce:

- **Index hledání** (`search`, R26) potřebuje vědět o každé změně kapitoly. Kdyby `chapters` při uložení volal
  `search`, závisela by kapitola na hledání a výpadek indexu by zablokoval ukládání.
- **Použití modelu** (`models`, R27) potřebuje vědět, které kapitoly model používají, aby smazání šlo zablokovat
  atomicky (MOD-010, `409 MODEL_IN_USE`). Dotaz do `chapters` při mazání by nebyl atomický se zápisem a vedl by
  k obrácené závislosti `models → chapters` (`chapters` už `models` volá kvůli publikování). Totéž platí pro kvízy
  (`quizzes` volá `models` kvůli otázkám na texturu, ADR 0006 R43).
- **Vlastník kvízu ve výsledcích** (`assessment`, ADR 0006 R49) rozhoduje, který učitel vidí výsledky kvízu. Dotaz do
  `quizzes` při každém čtení výsledku by svázal dostupnost výsledků s modulem kvízů a po smazání kvízu by vlastníka
  nebylo kde zjistit; projekce si pamatuje i posledního vlastníka smazaného kvízu.

Proto: **zápis dat a událost v jedné transakci** (outbox), konzument v procesu, který zpracuje každou událost aspoň
jednou a deduplikuje podle `eventId` (AS-04). Za konzistenci se platí zpožděním: každá projekce níže má větu, co UI
ukáže, než konzument doběhne (AS-05).

## Obálka (AS-03)

Každá událost má stejnou obálku (`EventEnvelope` v `packages/service-kit/src/events/events.ts`):

| Pole | Význam |
|---|---|
| `eventId` | UUID; podle něj konzument pozná opakované doručení (AS-04). |
| `type` | Název události, PascalCase v minulém čase (`ChapterModelsChanged`). |
| `version` | Verze **schématu události** (ne agregátu). Zpětně kompatibilní změna (nové volitelné pole) verzi nemění; nekompatibilní změna = nová verze a producent po přechodnou dobu vydává obě. |
| `occurredAt` | Čas zápisu (UTC). |
| `correlationId` | `X-Request-Id` požadavku nebo id úlohy, která událost způsobila (AUD-006); spojí log požadavku s logem konzumenta. |
| `aggregate` | `{ type, id }` agregátu, kterého se událost týká (`chapter`, `model`, `quiz`). |
| `data` | Data události podle tabulek níže. |

**Data nesou id a názvy entit, nikdy obsah psaný uživatelem** (text kapitoly, popisy, CSV, znění otázek, klíč
odpovědí, odpovědi studentů; T-B3-06, AUD-003).
Outbox je mimo dosah výmazu osobních dat (#110) i retence dokumentů a po v1 se má dát přesměrovat do Kafky (#16),
kde by obsah zůstal kopírovaný. Konzument, který obsah potřebuje (index hledání), si ho přečte přes veřejné API
vlastníka dat, a tak vždy vidí aktuální stav, ne stav v okamžiku události.

**Jediná výjimka je `LearningEventRecorded`** (fáze 3, [ADR 0008](adr/0008-analytika-uceni.md) R72, níže): nese
pseudonym studenta `k` a výsledky otázek v uzavřeném formátu. Pseudonym je pořád osobní údaj, proto ho výmaz
analytiky maže i z outboxu (čekající, zveřejněné i `dead` záznamy), a obsah psaný uživatelem (text otevřené odpovědi)
ani u ní do outboxu nesmí.

### Registr a typy

Tvar `data` každé události je zod schéma v registru `apps/api/src/shared/events.ts` (KD-03); tabulky níže ho popisují
slovy. Registr typuje `publish` (rozšíření rozhraní `EventCatalog` z `@mish/service-kit`), takže producent s jiným
typem události, verzí nebo tvarem dat se nezkompiluje. Konzument čte obálku jen přes `readEvent`, které ověří typ,
`version` a `data` proti témuž registru. Pole, které schéma nezná, se ignoruje (nové pole nemění verzi); záznam
učení je uzavřený a neznámé pole odmítne. Id jsou `[A-Za-z0-9_-]{1,64}`, `sub` uživatele 1 až 255 znaků.

### Vadná událost

Událost, která registru neodpovídá, žádný další pokus neopraví. `readEvent` proto hodí `MalformedEventError` a relay
ji **hned** (bez opakování) označí jako `dead` v outboxu a zapíše řádek `error` s `event.action: dead-letter`,
`mish.event.id`, `mish.event.type` a v `error.message` cesty chybných polí (`data.version`, `version`), **nikdy
hodnoty**: data mohou nést osobní údaje. Totéž shrnutí je v `lastError`. Události za ní se doručují dál. Konzument nic
nezahazuje mlčky: co vynechá (starší `version`, náhrobek, smazaná kapitola, vymazaný student), je platná událost,
u které není co dělat.

Mrtvý záznam: `db.kit_outbox.find({ status: 'dead' })`; po `OUTBOX_DEAD_RETENTION_DAYS` (výchozí 365 dní) od
`deadAt` ho smaže TTL. Po opravě příčiny se dá doručit znovu nastavením `status: 'pending'` a `attempts: 0`, **ale až
po kontrole, že jeho objekt ještě existuje**. Mrtvý záznam totiž přežije to, co si konzumenti pamatují:

- **30 dní** drží záznam o zpracování (`kit_consumed`, `name` + `eventId`): konzumenti, kteří událost už zpracovali, ji
  přeskočí. Později ji zpracují znovu.
- **7 dní** drží náhrobek smazaného kurzu, skupiny, použití modelu (kapitola, kvíz) a indexu hledání. Po jeho zmizení
  projekce začíná od prázdna: `CourseAccessGranted` doručený po smazání kurzu by přístup **vrátil** a opožděná
  `ChapterModelsChanged` nebo `QuizModelsChanged` by vrátila smazanou kapitolu nebo kvíz do použití modelu
  (`409 MODEL_IN_USE`).

Než záznam doručíte znovu, ověřte:

1. **Události, které jen odebírají** (`…Deleted`, `CourseAccessRevoked`), se smí doručit v jakémkoli stáří: opakování
   nic nevrací.
2. **Ostatní** jen, když agregát ve zdrojovém modulu stále existuje (u `CourseAccessGranted` i samo zpřístupnění
   v kurzu). Pak na stáří nezáleží: starší verzi konzument vynechá a bez doručení by projekce zůstala zastaralá, u
   zpřístupnění by studenti přístup nedostali. Když už neexistuje, záznam se **smaže** (`db.kit_outbox.deleteOne`),
   nedoručuje se.
3. `LearningEventRecorded` má vlastní postup ([runbook analytiky](runbooks/analytics.md)): záznamy jsou nezávislé a
   `_id` = `eventId`, náhrobky se ho netýkají.

### Pořadí není zaručené, ani v rámci agregátu

Relay outboxu (W7, [`packages/service-kit/README.md`](../packages/service-kit/README.md)) bere události podle
`availableAt` a `createdAt`. Událost, která po selhání konzumenta čeká na nový pokus (backoff), **předběhnou pozdější
události, i stejného agregátu**. Konzument proto na pořadí nespoléhá a řídí se dvěma pravidly:

1. **Verze agregátu.** Každá událost agregátu nese v `data` jeho `version` po zápisu. Projekce si ke každému záznamu
   pamatuje poslední zpracovanou `version` a událost s nižší nebo stejnou verzí zahodí (zápis „jen když je
   `version` vyšší“, jedním podmíněným zápisem).
2. **Náhrobek po smazání.** Smazání má také verzi: `ChapterDeleted`, `ModelDeleted` a `QuizDeleted` nesou `version` = poslední
   verze + 1. Konzument záznam projekce nesmaže beze stopy, ale nechá **náhrobek** (`id`, `deletedAtVersion`); každá
   pozdější změnová událost s `version` < `deletedAtVersion` se zahodí. Bez náhrobku by opožděná
   `ChapterModelsChanged` po `ChapterDeleted` vrátila použití smazané kapitoly a model by navždy hlásil
   `409 MODEL_IN_USE` s kapitolou, která neexistuje (MOD-010). Náhrobky mohou po čase zmizet (TTL delší než
   nejdelší backoff a `maxAttempts` outboxu, např. 7 dní jako TTL zveřejněných událostí).

Konzument, který čte aktuální stav přes veřejné API vlastníka (index hledání), je na pořadí nezávislý sám: chybějící
kapitola = vyřadit z indexu; i on ale verzi a náhrobek použije, aby zbytečně nečetl.

## Události M2

Všechny mají `version: 1`. Sloupec „Konzumenti“ říká, kdo událost ve v1 čte; události bez konzumenta se zapisují,
protože outbox je místo, kde se po v1 napojí další služby (#16), a dodatečné doplnění vydávání do všech zápisových
cest je dražší než zápis dnes.

### Modely (modul `models`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `ModelChanged` | model vznikl po `model-processing` `succeeded`, změnila se metadata, soubory (po přepnutí) nebo vlastník | `modelId`, `name`, `state`, `version`, `ownerId` | ve v1 žádný; po v1 `quizzes` (`quizzes.model-changed`) a `chapters` (`chapters.chapter-issues`): přepočet uložené projekce problémů `issueCount` přes `ModelsPublicApi.getAreas`, idempotentně podle `eventId`, pořadí podle `version` modelu (PV-8, [ADR 0009](adr/0009-po-v1.md) R88, QZ-049, CH-039) |
| `ModelPublished` | `publishModel` (koncept → publikováno) | `modelId`, `name`, `version` | ve v1 žádný; po v1 `quizzes` (`quizzes.model-changed`: nález `MODEL_NOT_PUBLISHED` patří do `issues` kvízu, R43, QZ-049) |
| `ModelUnpublished` | `unpublishModel` (publikováno → koncept) | `modelId`, `name`, `version` | ve v1 žádný; kapitola na zrušení publikování nereaguje, student uvidí „Model teď není dostupný“ (#50, R25); po v1 `quizzes` (`quizzes.model-changed`, QZ-049) |
| `ModelDeleted` | `deleteModel` po úspěšném podmíněném smazání | `modelId`, `name`, `version` (poslední + 1, náhrobek) | ve v1 žádný; kapitola na smazání nereaguje (#82: smazání používaného modelu se blokuje); po v1 `quizzes` a `chapters` (projekce problémů, PV-8) |

### Kapitoly (modul `chapters`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `ChapterCreated` | `createChapter`, import z Moodlu (nová kapitola) | `chapterId`, `name`, `state`, `version` | `search` (index) |
| `ChapterUpdated` | `updateChapter`, `changeChapterOwner`, `publishChapter`, `unpublishChapter`; po v1 i `restoreChapterVersion` a import do existující kapitoly | `chapterId`, `name`, `state`, `version`; po v1 i `ownerId` (PV-3, nové pole, zpětně kompatibilní) | `search` (index); po v1 `chapters` sám po změně vlastníka přepočítá zděděná zpřístupnění z kurzů (CRS-029, port `CoursesPublicApi.coursesOf`). Změna spolupracovníků (`putChapterCollaborator`, `deleteChapterCollaborator`, ADR 0010) událost nevydává: verze kapitoly se nemění a zděděná zpřístupnění přepočítá `chapters` ve stejné transakci (CRS-037) |
| `ChapterDeleted` | `deleteChapter` | `chapterId`, `modelIds` (poslední stav), `version` (poslední + 1, náhrobek) | `search` (vyřadí z indexu), `models` (projekce použití), `quizzes` (odpojí kvízy, CH-009, QZ-031; idempotentně podle `eventId`, každý odpojený kvíz vydá `QuizChanged`) |
| `ChapterModelsChanged` | změnily se modely kapitoly (`mainModelId`, `subchapterModels`), její název nebo stav; vždy i při vytvoření | `chapterId`, `name`, `state`, `modelIds` (úplný seznam, CH-017), `version` | `models` (projekce použití) |
| `ChapterPublished` | `publishChapter` (koncept → publikováno; spolu s `ChapterUpdated`) | `chapterId`, `name`, `version` | ve v1 žádný; zpřístupnění zvolená při publikování (CRS-023) zakládá `chapters` ve stejné transakci, ne konzument |

`ChapterModelsChanged` nese **úplný** seznam `modelIds`, ne rozdíl: konzument pak nemusí znát předchozí stav a
opakované nebo přeskočené doručení se srovná další událostí. Nese i `name` a `state`, protože „Kde se model
používá“ a `MODEL_IN_USE` kapitoly vyjmenovávají (MOD-010, MOD-011) a nemají se kvůli tomu ptát modulu `chapters`.

## Události M3

Všechny mají `version: 1` ([ADR 0006](adr/0006-kvizy-v1.md)). Agregát `quiz`; `version` v `data` je verze kvízu po
zápisu.

### Kvízy (modul `quizzes`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `QuizChanged` | `createQuiz`, `updateQuiz`, `publishQuiz`, `unpublishQuiz`, `changeQuizOwner`, odpojení od smazané kapitoly | `quizId`, `name`, `state`, `ownerId`, `chapterId`, `version` | `assessment` (projekce vlastníka kvízu, R49) |
| `QuizPublished` | `publishQuiz` (koncept → publikováno; spolu s `QuizChanged`) | `quizId`, `name`, `version` | ve v1 žádný |
| `QuizUnpublished` | `unpublishQuiz` (publikováno → koncept; spolu s `QuizChanged`) | `quizId`, `name`, `version` | ve v1 žádný; běžící pokusy se dopíšou ze snímku (R44), `assessment` na zrušení publikování nereaguje |
| `QuizDeleted` | `deleteQuiz` po úspěšném podmíněném smazání | `quizId`, `name`, `ownerId` (poslední), `modelIds` (poslední stav), `version` (poslední + 1, náhrobek) | `models` (projekce použití), `assessment` (náhrobek s posledním vlastníkem, R49) |
| `QuizModelsChanged` | změnily se modely otázek na texturu, název nebo stav kvízu; vždy i při vytvoření | `quizId`, `name`, `state`, `modelIds` (úplný seznam), `version` | `models` (projekce použití, R27) |

`QuizModelsChanged` je obdoba `ChapterModelsChanged`: úplný seznam `modelIds`, název a stav, aby „Kde se model
používá“ a `MODEL_IN_USE` kvízy vyjmenovaly bez dotazu do `quizzes` (MOD-010, ADR 0006 rozšíření R27). `QuizDeleted`
nese `ownerId`, aby projekce v `assessment` znala posledního vlastníka, i když smazání předběhne opožděnou
`QuizChanged`.

### Pokusy a výsledky (modul `assessment`)

`assessment` **žádné doménové události nevydává**. Data pokusu a výsledku jsou osobní údaje studenta (kdo, kdy, s jakým
skóre) a obecný outbox je mimo dosah výmazu (#110). Přehled po kvízu (#56) se počítá z výsledků v `assessment`, ne
z událostí. **Od fáze 3 vydává učební události podle R72** ([ADR 0008](adr/0008-analytika-uceni.md), sekce
[Události fáze 3](#události-fáze-3)): `LearningEventRecorded` s pseudonymem, kterou výmaz analytiky z outboxu maže.
Dřívější „události pro analytiku se ve v1 nesbírají“ (ADR 0001, F04) nahradilo ADR 0008.

## Události v1.1

`version: 1` ([ADR 0007](adr/0007-rozsireni-v11.md)). Postup čtení (R56) a obrázky kapitol (R58) žijí v modulu
`chapters` a události nepotřebují: postup i vazby obrázků na kapitoly se při smazání kapitoly mažou ve stejném modulu.
Pokusy ve v1.1 nic nevydávaly (offline fronta R65 je jen v prohlížeči). **Od fáze 3** vydávají zápis postupu čtení
i pokusy učební události `LearningEventRecorded` (CH-036, ASM-066), viz [Události fáze 3](#události-fáze-3); postup
čtení sám zůstává provozní a analytika ho nečte.

### Skupiny (modul `courses`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `GroupDeleted` | `deleteGroup` po úspěšném smazání (implementuje V11-7) | `groupId`, `version` (poslední + 1, náhrobek) | `chapters`: odebere zpřístupnění kapitol s cílem `group` = `groupId` a zapíše náhrobek skupiny (`groupId`, `deletedAtVersion`, CRS-020); idempotentně podle `eventId`, odebrání je samo idempotentní. `quizzes`: odebere výjimky času navíc s cílem `groupId` (QZ-095) |

**Proč událost a ne volání:** `chapters` už volá `courses` synchronně (členství přihlášeného pro přístup,
`CoursesPublicApi.groupIdsOf`, a vlastnictví skupiny při zakládání zpřístupnění); volání `courses → chapters` při
mazání by závislost otočilo. **S náhrobkem (bod 3 níže):** žádná pozdější
událost skupinu nevrací, ale `createChapterAccessGrant` ověří skupinu v `courses` a zapíše zpřístupnění až potom; když
mezitím skupina zmizí a konzument doběhne dřív než zápis, zůstalo by zpřístupnění, které už nikdo neodebere. Proto
konzument nechá náhrobek a `createChapterAccessGrant` se skupinou po zápisu (ve stejné transakci) náhrobek ověří: při
nálezu zápis zruší a vrátí `422 GROUP_NOT_FOUND`. Takové zpřístupnění by přístup stejně nedalo (smazaná skupina nemá
členy); náhrobek jen brání trvalému záznamu „Smazaná skupina“ v panelu. **Členství se událostmi neposílá:** přístup ke kapitole ho čte při
každém požadavku (ADR 0003, CRS-016, S6), takže odchod ze skupiny platí hned; událost o změně členství by ve v1.1
nikdo nečetl (pro budoucí kurzy ji přidá jejich issue).

## Události Po v1

[ADR 0009](adr/0009-po-v1.md) (R85, R86, R88). `version: 1`. Události kurzů implementuje PV-3, konzumenty
`ModelChanged`/`ModelDeleted` PV-8 (výše u modelů), `ownerId` v `ChapterUpdated` PV-3 (výše u kapitol).

### Kurzy (modul `courses`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `CourseAccessGranted` | `createCourseAccessGrant` | `courseId`, `grantId`, `target` (`AccessTarget`), `validFrom`, `validTo`, `chapterIds` (úplný seznam kurzu), `ownerIds`, `createdByAdmin`, `creatorId` (kdo zpřístupnil; zděděné zpřístupnění ho ukazuje jako `creatorId`), `version` | `chapters`: zapíše zpřístupnění do své projekce zpřístupnění kurzů (`courseId`, `grantId`, `target`, platnost, `createdByAdmin`) a založí zděděná zpřístupnění (`origin.type: course`, `courseId`, `courseGrantId`) jen na kapitoly, na které zakladatel (`creatorId`) dosáhne: vlastní je, nebo s ním je vlastník sdílí (ADR 0010 R100, CRS-035), při `createdByAdmin` na všechny; `ownerIds` dosah nerozhoduje |
| `CourseAccessRevoked` | `deleteCourseAccessGrant` | `courseId`, `grantId`, `version` | `chapters`: odebere zpřístupnění z projekce a zděděná zpřístupnění s `courseGrantId` = `grantId` (CRS-028) |
| `CourseChaptersChanged` | `createCourse`, `updateCourse` se změnou kapitol nebo vlastníků | `courseId`, `chapterIds` (úplný seznam v pořadí), `ownerIds`, `version` | `chapters`: srovná zděděná zpřístupnění všech zpřístupnění kurzu **ze své projekce** (plněné `CourseAccessGranted`/`CourseAccessRevoked`, bez synchronního volání `courses`) s novým seznamem kapitol a vlastníků (přidaná kapitola dostane, odebraná ztratí, CRS-027) |
| `CourseDeleted` | `deleteCourse` | `courseId`, `version` (poslední + 1, náhrobek) | `chapters`: odebere všechna zděděná zpřístupnění kurzu i jeho zpřístupnění z projekce a zapíše náhrobek (`courseId`, `deletedAtVersion`, CRS-028) |

**Proč události:** `chapters` volá `courses` synchronně (členství skupin pro přístup); volání `courses → chapters`
by závislost otočilo (stejně jako `GroupDeleted`). Zpřístupnění kurzu drží `chapters` ve vlastní projekci (ADR 0009,
PV-3): `CourseChaptersChanged` nese jen kapitoly a vlastníky, a projekce zpracovaná ve stejném pořadí podle `version`
kurzu je konzistentní s nimi – synchronní čtení `CoursesPublicApi` uprostřed konzumenta by mohlo vidět novější stav
kurzu než zpracovávaná událost. Konzument je idempotentní podle `eventId`, ignoruje starší
`version` kurzu a drží náhrobek, takže `CourseAccessGranted` doručené po `CourseDeleted` nic nezaloží. Zděděné
zpřístupnění se nesmaže u kapitoly (`409 GRANT_INHERITED`), jen v kurzu. Nese úplné seznamy (`chapterIds`,
`ownerIds`), ne rozdíl, jako `ChapterModelsChanged`. `version` událostí kurzu je pořadí změn kurzu (`revision`:
založení 1, +1 při změně kapitol nebo vlastníků, zpřístupnění a jeho zrušení), ne `version` optimistického zámku
`updateCourse` – zpřístupnění kurzu tak nekoliduje s otevřeným editorem kurzu (PV-3).

## Události fáze 3

[ADR 0008](adr/0008-analytika-uceni.md) (R71–R73, R79). `version: 1`. Implementují AN-2 (`LearningEventPublisher`
v `@mish/service-kit`, konzument, `outbox.purge`) a AN-3 (producenti).

### Učební události (moduly `chapters`, `assessment` → `analytics`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `LearningEventRecorded` | při zapnutém `analytics.collect` a jen pro přihlášeného s rolí `student` bez `teacher`/`admin` (AN-012): `chapters` – otevření kapitoly nejvýš 1× za 30 min na studenta a kapitolu (AN-010) a první dočtení podkapitoly (AN-011) v `updateChapterReadingProgress`; `assessment` – založení pokusu (`startQuizAttempt`, `201`) a právě jeden záznam na dokončený pokus (odevzdání, líné i úlohou uzavřené, AN-013); vždy ve stejné transakci jako zápis dat (AN-014, ASM-066, CH-036) | `LearningStatement` bez `_id` a `stored` (tvar níže) | `analytics`: zapíše záznam do `analytics_statements` s `_id` = `eventId` (duplicita = už zpracováno, AN-005); neplatný záznam hned do dead-letter bez logu obsahu |

**Agregát** `{ type: 'learner', id: k }`. **Idempotence:** `eventId` = `statementId` = `_id` záznamu. **Pořadí nevadí:**
záznamy jsou nezávislá fakta (nic se nepřepisuje ani nemaže podle pozdější události), takže verze agregátu ani
náhrobek nejsou potřeba. **Výmaz** (`AnalyticsPublicApi.erase(sub)`, AN-004): z `sub` spočítá `k` a smaže záznamy,
preference i záznamy outboxu `type = 'LearningEventRecorded'` a `data.k = k` ve všech stavech (`outbox.purge`).
**Log:** jen `type` a `eventId`, nikdy `data`. Události z prohlížeče (T2) outbox nepoužívají: příjem
`ingestLearningEvents` je v modulu `analytics` a zapisuje rovnou (AN-7).

### Tvar záznamu `LearningStatement`

Kompaktní záznam ve tvaru xAPI (pole zkrácená kvůli velikosti; export ho rozepíše na xAPI 1.0.3, AN-9). Závazný pro
AN-2, AN-3, AN-7 a AN-9; zod schéma `learningStatementSchema` v `@mish/service-kit` (AN-2) neznámé pole odmítne.

```ts
interface LearningStatement {
  _id: string;                 // statementId = eventId outboxu (T1) nebo UUID od serveru (T2); idempotence
  k: string;                   // learnerKey = base64url(prvních 16 bajtů HMAC-SHA-256(sub, ANALYTICS_LEARNER_KEY)), 22 znaků (128 bitů)
  v: 'experienced' | 'completed' | 'attempted' | 'answered' | 'interacted';
  o: { t: 'chapter' | 'subchapter' | 'quiz' | 'model' | 'model-area'; id: string; p?: string }; // p = rodič (chapterId, modelId)
  r?: {
    completion?: 'submitted' | 'expired';
    score?: number;            // 0–1 (percentage / 100)
    durationMs?: number;       // T2: ≤ 30 min, T1 dokončení: endedAt − startedAt
    q?: { id: string; o: 'correct' | 'incorrect' | 'unanswered'; resp?: string[]; key?: string[]; lastMs?: number; off?: true }[];
    rot?: number; zoom?: number; tex?: number;   // T2 model: počty gest, ne proud
    uv?: [number, number];     // T2 výběr oblasti: zaokrouhleno na 1/256
  };
  c: { quizId?: string; chapterId?: string; modelId?: string; modelVersion?: number; attempt?: number; src: 'server' | 'client'; rel: string };
  ts: Date;                    // kdy se stalo (čas serveru; T2 čas přijetí, ne čas klienta)
  stored: Date;
}
```

- `resp`/`key` jsou **jen uzavřené formáty**: id možností (`itemId`, R41), pořadí id, páry id, barva oblasti
  (`#rrggbb`) u textury. **Otevřená odpověď se do záznamu nedává** (volný text studenta, T-B3-06) – špatné otevřené
  odpovědi počítá AN-4 z výsledků (AN-002).
- **Žádné `attemptId`, `resultId`, `sub`, jméno, e-mail, IP, `User-Agent`** (AN-001, AN-002). `attemptId` by dovolil
  spojit záznam s `assessment_attempts.userId` triviálně – proto jen pořadí pokusu `c.attempt`. Spojení přes `quizId`
  a čas tím nezmizí: záznamy jsou pseudonymizované, ne anonymní (ADR 0008 R73).
- `lastMs` = `answers[q].savedAt − startedAt`; `off: true`, když odpověď přišla dávkou po výpadku (R79) – do „došel
  čas“ se nepočítá. Server o offline frontě prohlížeče (R65) nic neví, vidí jen, kdy a jak odpověď přišla: `off` má
  odpověď, která přišla **v těle odevzdání** (klient tam posílá právě odpovědi, které nestihl uložit, tedy svou frontu),
  nebo byla uložena **po `deadline`** v toleranci 15 s; její `lastMs` je čas přijetí serverem (AN-3).
- `c.rel` = verze vydání (server: verze app, klient: `release` z dávky).
- Slovník sloves a objektů po vrstvách je v ADR 0008 R71; slovesa → IRI ADL `http://adlnet.gov/expapi/verbs/<verb>`,
  objekty → `https://<origin>/xapi/activities/<t>/<id>`, s rodičem `…/<t>/<p>/<id>` (id podkapitoly a oblasti je
  jedinečné jen v kapitole či modelu), otázka `…/question/<quizId>/<questionId>` (id otázky je jedinečné jen
  v kvízu, QZ-025); origin z `ANALYTICS_EXPORT_ORIGIN` (staging: výchozí `EXTERNAL_BASE_URL`), bez něj origin
  `OIDC_ISSUER` (AN-9). Export (R80): actor jen `account` s `homePage` = origin a jménem překlíčeným klíčem
  exportu; typy aktivit ADL (`module`, `lesson`, `assessment`, `cmi.interaction`, `media`, `interaction`); rodič
  (`o.p`) a kvíz u otázky v `context.contextActivities.parent`, kapitola kvízu v `grouping`; `answered` vzniká jen pro
  zodpovězenou otázku (vynechaná otázka žádný nemá, ve skóre `completed` je započtená) a odkazuje na svůj `completed`
  přes `context.statement`; `c.src`, `c.rel`, `c.modelVersion` a pole `r` bez
  protějšku v xAPI (`completion`, gesta, `uv`, `o`, `off`) jako rozšíření `https://<origin>/xapi/extensions/<název>`.
  **Hrubost (R80, rozhodnutí uživatele k DEVCR-AN-9 MAJOR-1 a MAJOR-2):** `timestamp` = hodina `ts` v UTC
  (zaokrouhleno dolů), `result.duration` v celých sekundách (`DURATION_STEP_MS`); `c.attempt`, `lastMs` a
  `key` (správná odpověď) se **neexportují** – správnost nese `result.success`. Id statementů vznikají jen ze
  `statementId` (náhodné UUID v4 z outboxu, bez času) a `questionId`, takže čas nenesou.
  Záznamy studentů s námitkou (`analytics_preferences`) export vynechá celé (AN-052).

## Projekce a co UI ukáže, než doběhnou (AS-05)

| Projekce | Modul | Plní ji | Před doběhnutím konzumenta | Primární data |
|---|---|---|---|---|
| Index hledání (R26) | `search` | `ChapterCreated`, `ChapterUpdated`, `ChapterDeleted`; přestavba `reindexSearch` z primárních dat | Kapitola uložená před chvílí se podle **obsahu** ještě nenajde, podle **názvu** ano (název filtruje `chapters` sám). Smazaná kapitola se nikdy neukáže: index vrací jen id a `chapters` je filtruje proti svým datům a přístupu. | detail a výpis čte `chapters` |
| Použití modelu (R27) | `models` | `ChapterModelsChanged`, `ChapterDeleted`, `QuizModelsChanged`, `QuizDeleted` (ADR 0006) | „Kde se model používá“ může chvíli ukazovat předchozí stav. Smazání se rozhoduje proti stejné projekci **při zápisu** (W7-B), takže okno souběhu (ms) skončí buď `409 MODEL_IN_USE`, nebo smazaným modelem, který kapitola, uložená ve stejném okamžiku, ukáže jako „Model teď není dostupný“, nikdy chybou; kvíz uložený ve stejném okamžiku ukáže učiteli nález v `issues` a student dostane `422 QUIZ_NEEDS_REPAIR` (ADR 0006 R43). | model v `models` |
| Vlastník kvízu (ADR 0006 R49) | `assessment` | `QuizChanged`, `QuizDeleted` (náhrobek s posledním vlastníkem) | Po změně vlastníka (`changeQuizOwner`) vidí výsledky kvízu nový vlastník až po doběhnutí konzumenta (obvykle do sekundy) a do té doby je vidí předchozí; UI na to neupozorňuje: okno je kratší než cesta na stránku výsledků. Výsledek kvízu, jehož `QuizChanged` ještě nedoběhl, vidí jen student a správce. Smazaný kvíz: výsledky vidí poslední vlastník. | vlastník v `quizzes` (`ownerId`) |
| Zpřístupnění smazané skupiny (ADR 0007, CRS-020) | `chapters` | `GroupDeleted` | Panel zpřístupnění kapitoly může chvíli ukazovat zpřístupnění skupině s `groupName: null` („Smazaná skupina“). **Přístup nedává nikomu**: členství se čte synchronně z `courses` a smazaná skupina nemá členy. | skupina v `courses` |
| Učební záznamy (ADR 0008 R72) | `analytics` | `LearningEventRecorded` (T1); příjem z prohlížeče zapisuje přímo (T2) | Přehledy analytiky (dosah, problémové oblasti, Moje studium) mohou chvíli nezahrnovat právě dokončený pokus nebo dočtenou podkapitolu; UI to neoznačuje, jde o trend, ne o výsledek (výsledek pokusu je hned v `assessment`). | výsledky v `assessment`, postup čtení v `chapters` |
| Zděděná zpřístupnění z kurzu (ADR 0009 R85, CRS-005) | `chapters` | `CourseAccessGranted`, `CourseAccessRevoked`, `CourseChaptersChanged`, `CourseDeleted`; po `changeChapterOwner` přepočet v `chapters` | Kapitola přidaná do zpřístupněného kurzu je pro studenta přístupná až po doběhnutí konzumenta (obvykle do sekundy); po zrušení zpřístupnění nebo smazání kurzu může přístup chvíli trvat. Stránka kurzu ukazuje jen kapitoly, které student právě smí číst (CRS-006), takže nikdy neukáže kapitolu, kterou by neotevřel. | kurz v `courses` |
| Problémy kvízů a kapitol (ADR 0009 R88, QZ-049, CH-039) | `quizzes`, `chapters` | vlastní zápis kvízu a kapitoly (ve stejné transakci; nejdřív zapíše strážní dokument každého svého modelu, `quizzes_issue_models` / `chapters_issue_models`, na kterém se srazí se souběžným konzumentem téhož modelu, takže jeden z nich zopakuje transakci a počet nezůstane zastaralý); `ModelChanged`, `ModelDeleted`, u kvízů i `ModelPublished`, `ModelUnpublished` | Po náhradě souborů modelu může blok „Vyžaduje pozornost“ chvíli ukazovat předchozí počet; Kontrola v editoru kvízu a kapitoly čte oblasti synchronně, takže při otevření ukáže aktuální stav. | oblasti v `models` |
| Známí uživatelé (R32) | `users` | zápis při přihlášeném požadavku (ne událost) | Učitel, který se ještě nepřihlásil, ve výběru vlastníka není; UI to řekne. Změna role se projeví při dalším přihlášení. | Keycloak |

## Jak přidat událost

1. Zapsat ji sem (kdy, `data`, konzumenti) a, pokud zakládá projekci, přidat řádek do tabulky AS-05.
2. Přidat její schéma do registru (`apps/api/src/shared/events.ts`) a vydávat ji ve stejné transakci jako zápis dat (`DomainEventPublisher` se session transakce); test, že rollback
   nenechá událost v outboxu.
3. Konzument: čte ji přes `readEvent`; idempotentní podle `eventId`; ignoruje starší `version` a pamatuje si náhrobek smazání (viz Pořadí).
   Testy: opakované doručení, přeházené doručení dvou změn a **smazání předběhne opožděnou změnu**
   (`ChapterModelsChanged` v5 selže a čeká, `ChapterDeleted` v6 se zpracuje, opožděná v5 pak nesmí záznam
   vrátit).
4. Nekompatibilní změna tvaru = nová `version` v registru, obě verze po přechodnou dobu.
