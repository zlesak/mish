# Katalog doménových událostí

Události, které si moduly monolitu posílají přes **outbox** (ADR 0001, [ADR 0004](adr/0004-nastroje-platformy-v1.md) R17,
`@mish/service-kit` `DomainEventPublisher`). Katalog je kontrakt mezi moduly stejně jako `docs/api/*.yaml` mezi
frontendem a backendem: modul, který událost vydává, nesmí změnit její tvar bez nové verze, a modul, který ji čte,
se smí spolehnout jen na to, co je tady. Rozhodnutí, která katalog zapisuje, jsou v
[ADR 0005](adr/0005-obsah-v1.md) (R25–R27).

## Proč události a ne volání

Moduly se smí volat synchronně přes veřejné API (`index.ts`, AR-03). Událost se používá tam, kde by synchronní volání
otočilo závislost nebo svázalo dvě transakce:

- **Index hledání** (`search`, R26) potřebuje vědět o každé změně kapitoly. Kdyby `chapters` při uložení volal
  `search`, závisela by kapitola na hledání a výpadek indexu by zablokoval ukládání.
- **Použití modelu** (`models`, R27) potřebuje vědět, které kapitoly model používají, aby smazání šlo zablokovat
  atomicky (MOD-010, `409 MODEL_IN_USE`). Dotaz do `chapters` při mazání by nebyl atomický se zápisem a vedl by
  k obrácené závislosti `models → chapters` (`chapters` už `models` volá kvůli publikování).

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
| `aggregate` | `{ type, id }` agregátu, kterého se událost týká (`chapter`, `model`). |
| `data` | Data události podle tabulek níže. |

**Data nesou id a názvy entit, nikdy obsah psaný uživatelem** (text kapitoly, popisy, CSV; T-B3-06, AUD-003).
Outbox je mimo dosah výmazu osobních dat (#110) i retence dokumentů a po v1 se má dát přesměrovat do Kafky (#16),
kde by obsah zůstal kopírovaný. Konzument, který obsah potřebuje (index hledání), si ho přečte přes veřejné API
vlastníka dat, a tak vždy vidí aktuální stav, ne stav v okamžiku události.

### Pořadí není zaručené, ani v rámci agregátu

Relay outboxu (W7, [`packages/service-kit/README.md`](../packages/service-kit/README.md)) bere události podle
`availableAt` a `createdAt`. Událost, která po selhání konzumenta čeká na nový pokus (backoff), **předběhnou pozdější
události, i stejného agregátu**. Konzument proto na pořadí nespoléhá a řídí se dvěma pravidly:

1. **Verze agregátu.** Každá událost agregátu nese v `data` jeho `version` po zápisu. Projekce si ke každému záznamu
   pamatuje poslední zpracovanou `version` a událost s nižší nebo stejnou verzí zahodí (zápis „jen když je
   `version` vyšší“, jedním podmíněným zápisem).
2. **Náhrobek po smazání.** Smazání má také verzi: `ChapterDeleted` a `ModelDeleted` nesou `version` = poslední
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
| `ModelChanged` | model vznikl po `model-processing` `succeeded`, změnila se metadata, soubory (po přepnutí) nebo vlastník | `modelId`, `name`, `state`, `version`, `ownerId` | ve v1 žádný |
| `ModelPublished` | `publishModel` (koncept → publikováno) | `modelId`, `name`, `version` | ve v1 žádný |
| `ModelUnpublished` | `unpublishModel` (publikováno → koncept) | `modelId`, `name`, `version` | ve v1 žádný; kapitola na zrušení publikování nereaguje, student uvidí „Model teď není dostupný“ (#50, R25) |
| `ModelDeleted` | `deleteModel` po úspěšném podmíněném smazání | `modelId`, `name`, `version` (poslední + 1, náhrobek) | ve v1 žádný; kapitola na smazání nereaguje (#82: smazání používaného modelu se blokuje) |

### Kapitoly (modul `chapters`)

| Událost | Kdy | `data` | Konzumenti |
|---|---|---|---|
| `ChapterCreated` | `createChapter`, import z Moodlu (nová kapitola) | `chapterId`, `name`, `state`, `version` | `search` (index) |
| `ChapterUpdated` | `updateChapter`, `changeChapterOwner`, `publishChapter`, `unpublishChapter` | `chapterId`, `name`, `state`, `version` | `search` (index) |
| `ChapterDeleted` | `deleteChapter` | `chapterId`, `modelIds` (poslední stav), `version` (poslední + 1, náhrobek) | `search` (vyřadí z indexu), `models` (projekce použití), od M3 `quizzes` (odpojí kvízy, CH-009) |
| `ChapterModelsChanged` | změnily se modely kapitoly (`mainModelId`, `subchapterModels`), její název nebo stav; vždy i při vytvoření | `chapterId`, `name`, `state`, `modelIds` (úplný seznam, CH-017), `version` | `models` (projekce použití) |
| `ChapterPublished` | `publishChapter` (koncept → publikováno; spolu s `ChapterUpdated`) | `chapterId`, `name`, `version` | ve v1 žádný; zpřístupnění „všem přihlášeným“ (D5) zakládá `chapters` ve stejné transakci, ne konzument |

`ChapterModelsChanged` nese **úplný** seznam `modelIds`, ne rozdíl: konzument pak nemusí znát předchozí stav a
opakované nebo přeskočené doručení se srovná další událostí. Nese i `name` a `state`, protože „Kde se model
používá“ a `MODEL_IN_USE` kapitoly vyjmenovávají (MOD-010, MOD-011) a nemají se kvůli tomu ptát modulu `chapters`.

### Plánované (M3)

| Událost | Modul | Účel |
|---|---|---|
| `QuizModelsChanged` | `quizzes` | modely v otázkách kvízu pro projekci použití (R27, MOD-010 „otázka kvízu“) |

## Projekce a co UI ukáže, než doběhnou (AS-05)

| Projekce | Modul | Plní ji | Před doběhnutím konzumenta | Primární data |
|---|---|---|---|---|
| Index hledání (R26) | `search` | `ChapterCreated`, `ChapterUpdated`, `ChapterDeleted`; přestavba `reindexSearch` z primárních dat | Kapitola uložená před chvílí se podle **obsahu** ještě nenajde, podle **názvu** ano (název filtruje `chapters` sám). Smazaná kapitola se nikdy neukáže: index vrací jen id a `chapters` je filtruje proti svým datům a přístupu. | detail a výpis čte `chapters` |
| Použití modelu (R27) | `models` | `ChapterModelsChanged`, `ChapterDeleted` (od M3 `QuizModelsChanged`) | „Kde se model používá“ může chvíli ukazovat předchozí stav. Smazání se rozhoduje proti stejné projekci **při zápisu** (W7-B), takže okno souběhu (ms) skončí buď `409 MODEL_IN_USE`, nebo smazaným modelem, který kapitola, uložená ve stejném okamžiku, ukáže jako „Model teď není dostupný“, nikdy chybou. | model v `models` |
| Známí uživatelé (R32) | `users` | zápis při přihlášeném požadavku (ne událost) | Učitel, který se ještě nepřihlásil, ve výběru vlastníka není; UI to řekne. Změna role se projeví při dalším přihlášení. | Keycloak |

## Jak přidat událost

1. Zapsat ji sem (kdy, `data`, konzumenti) a, pokud zakládá projekci, přidat řádek do tabulky AS-05.
2. Vydávat ji ve stejné transakci jako zápis dat (`DomainEventPublisher` se session transakce); test, že rollback
   nenechá událost v outboxu.
3. Konzument: idempotentní podle `eventId`; ignoruje starší `version` a pamatuje si náhrobek smazání (viz Pořadí).
   Testy: opakované doručení, přeházené doručení dvou změn a **smazání předběhne opožděnou změnu**
   (`ChapterModelsChanged` v5 selže a čeká, `ChapterDeleted` v6 se zpracuje, opožděná v5 pak nesmí záznam
   vrátit).
4. Nekompatibilní změna tvaru = nová `version`, obě verze po přechodnou dobu.
