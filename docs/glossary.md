# Slovník pojmů

> **Stav: schváleno** uživatelem 28. 11. 2026 (#123).

Jeden pojem = jedno české slovo v UI a katalogu a jedno anglické slovo v kódu a kontraktech
(zásada AR-01 ve [vývojových zásadách](development-guidelines.md), #123). Když se pojmy rozejdou,
každý překlad mezi nimi je místo pro chybu: „odpověď“ dnes v UI znamená tři různé věci a
kód je musí rozlišovat.

**Jak slovník používat**

- Nový doménový pojem se nejdřív zapíše sem, teprve pak do kódu, kontraktu nebo katalogu textů.
- Sloupec **en** je závazný pro názvy v kódu (typy, moduly, kolekce, události) a v kontraktech
  (`docs/api/*.yaml`). Sloupec **cs** je závazný pro katalog pravidel (`docs/domain-rules.md`),
  Gherkin scénáře (TS-02) a texty v UI (#109).
- Kde se starý systém, kontrakty, katalog a UI rozcházejí, je to ve sloupci **Nesoulad** a souhrnně
  v sekci [Nesoulady](#nesoulady). Pokud není řečeno jinak, platí sloupce cs a en; staré tvary
  se v novém kódu nepoužívají.

Zdroje: katalog `docs/domain-rules.md`, kontrakty `docs/api/*.yaml`,
[ADR 0003](adr/0003-kurzy-a-pristup.md), matice oprávnění `docs/security/`, texty starého UI
(`src/main/resources/texts/*_cs.json` ve zlesak/mishappfrontend).

## Moduly a remoty

Jedna sada názvů pro moduly backendu, prefixy kolekcí, cesty API a remoty. Konvence: **množné
číslo jako cesta API** (`/models` → modul `models`); `assessment` a `search` jsou nepočitatelné,
`docs` je zavedený název.

| Modul (backend, kolekce s prefixem) | Cesta API | Remote (frontend) | Poznámka |
|---|---|---|---|
| `models` | `/models` | `models` | |
| `chapters` | `/chapters` (vč. `/access-grants`, `/search/chapters` přes `search`) | `chapters` | zpřístupnění kapitol drží `chapters` (ADR 0003) |
| `quizzes` | `/quizzes` | `quizzes` | jeden remote pro tvorbu, vyplňování i výsledky ([ADR 0006](adr/0006-kvizy-v1.md) R51); remote `quiz-authoring` z #5 nevzniká |
| `assessment` | `/attempts`, `/results` | — (UI v remotu `quizzes`) | pokusy a výsledky; samostatný remote `assessment` nevzniká (ADR 0006 R51) |
| `search` | `/search` | — (UI ve výpisech) | |
| `docs` | — | ve shellu | dokumentace podle rolí |
| `courses` | `/courses`, `/groups`, `/enrollments` | `courses` (#381) | kurzy, skupiny, zápisy (ADR 0003); výpis, stránka a editor kurzů jsou remote `courses` pod `/courses` (#381), stránky skupin a zápis kódem jsou od #457 také v remotu `courses` (`/courses/groups`, a `/courses/join`: výpis kurzů s otevřeným oknem *Zapsat se kódem*, #863; do #457 v remotu `chapters`, [ADR 0007](adr/0007-rozsireni-v11.md) R60); kontext kurzu ve čtečce kapitol (`?course=`) sdílí oba remoty přes `@mish/course-context` |
| `operations` | `/operations` | — (UI ve shellu) | společný zdroj pro dlouhé operace (stav, SSE); frontu úloh pod ním dává `@mish/service-kit` |
| `users` | `/users` | — (UI ve shellu, #113) | známí uživatelé pro výběr vlastníka ([ADR 0005](adr/0005-obsah-v1.md) R32) |
| `analytics` | `/analytics`, `/learning-events` | — (UI v remotech `quizzes`, `chapters`, `models` a ve shellu) | analytika učení, kolekce `analytics_statements`, `analytics_preferences`, `analytics_rollups` ([ADR 0008](adr/0008-analytika-uceni.md) R70, R75); samostatný remote nevzniká |

## Obecné

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| obsah | content | souhrnně kapitoly, modely a kvízy (to, co učitel vytváří) | — |
| vlastník | owner (`ownerId`, u kurzu `ownerIds`) | uživatel, který smí obsah upravit, publikovat a smazat; u nového obsahu `ownerId = creatorId`, změnit ho smí jen správce (#113); kapitola má jednoho vlastníka i se spolupracovníky ([ADR 0010](adr/0010-spoluprace-na-kapitolach.md) R99, R107) | **N1** (rozhodnuto [D6](adr/README.md#rozhodnutí-m0)): kontrakty kapitoly, modelu a kvízu zatím mají jen `creatorId`; `ownerId` doplní #117. UI starého systému říká „Autor“ |
| autor | creator (`creatorId`, `creatorName`) | kdo obsah vytvořil; neměnný, jen pro zobrazení a audit, **nenese oprávnění** ([D6](adr/README.md#rozhodnutí-m0)) | N1 |
| koncept / publikováno | draft / published | stav publikace (`PublicationState`); koncept kapitoly, modelu, kvízu i kurzu vidí všichni učitelé a správce ([ADR 0005](adr/0005-obsah-v1.md) R35, QZ-039, CRS-025; kvíz bez klíče); pro studenta je `404` (nevyzradí existenci, [D7](adr/README.md#rozhodnutí-m0)) | — |
| verze | version | číslo verze entity pro optimistické zamykání; `PUT` posílá očekávanou verzi | starý systém zamykal podle `updated` (F18) |
| konflikt verzí | version conflict | zápis nad zastaralou verzí, `409 VERSION_CONFLICT` | — |
| výpis / detail / souhrn | list / detail / summary | stránkovaný seznam, plná entita, tvar jednoho záznamu pro výpis | **N2**: kontrakty a starý kód používají prefix `Quick*` (`QuickModel`, `QuickChapter`) pro tvar ve výpisu |
| filtr | filter | omezení výpisu (název, autor, datum vytvoření) | — |
| hledání | search | fulltext nad kapitolami | starý kód „fulltext“ |
| katalog textů | text catalog | texty UI podle klíče a kódy chyb (#109) | — |
| chyba (kód, parametry) | problem (`code`, `params`) | strojový popis chyby; text skládá UI | — |
| dokumentace | documentation (`docs`) | nápověda podle rolí (DOC) | UI starého systému „Dokumentace“, katalog „nápověda“ místy |

## Uživatelé a role

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| uživatel | user | přihlášená osoba; identita = claim `sub` (`userId`) | — |
| student | student | role `student`, výchozí pro každého | — |
| učitel | teacher | role `teacher` (skupina Keycloaku `MISH-ucitele`) | **N3**: UI starého systému „vyučující“ („Role: vyučující“), katalog „učitel“ |
| správce | admin | role `admin` (`MISH-spravci`), jen správa | administrační centrum se ruší (#28); `admin` **neobsahuje** `teacher` (rozhodnuto [D2](adr/README.md#rozhodnutí-m0), #65): správce, který tvoří obsah, je i ve skupině `MISH-ucitele` |
| role | role | `student`, `teacher`, `admin` z `realm_access.roles` | — |
| oprávnění | permission | akce nad objektem podle matice (`x-mish-permission`) | — |
| známý uživatel | known user (`KnownUser`) | uživatel, který se aspoň jednou přihlásil; modul `users` o něm ví `sub`, jméno, role a `lastSeen` ([ADR 0005](adr/0005-obsah-v1.md) R32) | — |

## Model

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| model | model | 3D model (OBJ / GLB) s texturami a anotacemi | — |
| soubor modelu | model file | soubor v GridFS (`ModelFile`) | — |
| role souboru | file role | co soubor v modelu znamená: model, hlavní textura, další textura, CSV, pozadí | **N4**: kontrakt `FileSenseType` / `senseType` (převzato ze starého kódu), hodnoty velkými písmeny (`MAIN_TEXTURE`) na rozdíl od ostatních výčtů (`draft`, `manual`) |
| hlavní textura | main texture | první textura modelu (`MAIN_TEXTURE`, `isPrimary`) | — |
| další textura | other texture | ostatní textury (`OTHER_TEXTURE`, `otherTextures`) | **N5**: UI „Další textury“, katalog „ostatní textury“; platí „další“ |
| oblast | area | pojmenovaná část textury určená barvou | **N6** (Po v1 vyřešeno): kontrakt má `TextureArea` (`areaId`, `color`, `name`, [ADR 0009](adr/0009-po-v1.md) R88) |
| trvalé id textury / oblasti | persistent texture id / area id (`textureId`, `areaId`) | id přidělené serverem, které náhrada souborů zachová u spárované textury a oblasti (oblast: stejná barva, jinak jednoznačně stejný název); odkazuje na něj otázka na texturu a odkaz v kapitole (R88) | dříve id textury = id souboru, oblast jen barvou |
| přepojení | relink (`relinked`, `areaMapping`) | po náhradě souborů modelu zůstane otázka i odkaz na oblast platný: automaticky (stejné `areaId`, jiná barva nebo název) nebo ručním přiřazením odebrané oblasti k nové (R88) | — |
| orientace modelu | model orientation (`orientation { front, up }`) | která osa modelu míří anatomicky dopředu a nahoru; podle ní kostka pohledů pojmenuje strany (R94, #296) | — |
| anotace oblastí (CSV) | area annotation | CSV „barva → název oblasti“ k textuře | UI „Popis oblastí (CSV)“ |
| ~~pokročilý model~~ → model s texturami | has textures (`hasTextures`) | model s aspoň jednou texturou (MOD-005); typ se pozná ze souborů (#46) | **N7** rozhodnuto: `isAdvanced` z kontraktu zmizel ([ADR 0005](adr/0005-obsah-v1.md)), v UI pojem „pokročilý model“ ani „pokročilé nahrání“ není |
| náhled | thumbnail | obrázek modelu pro výpis | — |
| pozadí | background | obrázek / nastavení pozadí scény | — |
| scéna | scene | vykreslení modelu v prohlížeči (Three.js, `@mish/3d-viewer`) | — |
| zpracování modelu | model processing | operace po vytvoření nebo náhradě souborů modelu: CSV oblastí, výpočet textur a oblastí, převod | `OperationKind` `model-processing` |
| kontrola souboru | file check | operace nad jedním nahraným souborem: velikost, typ podle obsahu, antivirus ([ADR 0005](adr/0005-obsah-v1.md) R30, R31) | `OperationKind` `file-check` |
| odkládací oblast | upload staging (`uploadId`) | místo, kde nahrané soubory čekají na kontrolu a použití v modelu; nepoužité uklidí úklid osiřelých souborů | — |
| použití modelu | model usage | kapitoly (a kvízy), které model používají; projekce v modulu `models` (R27) | — |

## Kapitola

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| kapitola | chapter | výukový text (bloky ve tvaru Editor.js, upravuje se v Tiptapu) s odkazy na modely | — |
| obsah kapitoly | content | dokument bloků ve tvaru Editor.js (`packages/content/src/types.ts`) | — |
| blok | block | jeden blok (tvar Editor.js; odstavec, nadpis, …) | — |
| podkapitola | subchapter | nadpis úrovně 1 uvnitř kapitoly se svým modelem (CH-018) | starý kód `SubChapterForSelect` / `HeadingForSelect` |
| nadpis | heading | blok nadpisu; nese model podkapitoly | — |
| hlavní model kapitoly | main model | první model kapitoly (klíč `main`) | — |
| postup čtení | reading progress | poslední podkapitola a přečtené podkapitoly uživatele v kapitole; přečteno = doscrollováno na konec ([ADR 0007](adr/0007-rozsireni-v11.md) R56) | — |
| obrázek kapitoly | chapter image (`imageId`) | obrázek v obsahu kapitoly uložený jako soubor (R58); dříve data URL | — |
| rozepsaná verze | local draft | neuložená verze editoru kapitoly nebo kvízu v prohlížeči (IndexedDB, R57); není to koncept (`draft` na serveru) | **N13**: „koncept“ = stav entity na serveru, „rozepsaná verze“ = jen v prohlížeči; v kódu `localDraft`, nikdy jen `draft` |
| import z Moodlu | Moodle import | převod zálohy / exportu z Moodlu (ZIP) na kapitolu; po v1 i do existující kapitoly („Nahradit“ / „Přidat na konec“, `mode` `replace` / `append`, R93) | `OperationKind` `chapter-import-moodle` |
| historie verzí | version history (`listChapterVersions`) | posledních 20 uložení kapitoly (nejdéle 180 dní) a nejvýš 10 pojmenovaných verzí, s náhledem a obnovou; obnova = nové uložení staré verze (R92); jen vlastník a správce | „verze“ = celé číslo `version` (F18), ne rozepsaná verze |

## Kvíz

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| kvíz | quiz | sada otázek, volitelně ke kapitole | **N8**: routy starého systému `/quizes`, `/quizes-results` (překlep); kontrakt `/quizzes` |
| otázka | question | jedna otázka kvízu (`questionText`, `points`, `type`) | — |
| typ otázky | question type | viz tabulka níže | — |
| možnost | option | volba u otázky s výběrem (`QuizItem` s `itemId`) | — |
| položka | item | prvek u přiřazování a seřazování (`QuizItem` s `itemId`, ADR 0006 R41) | — |
| správná odpověď | answer key of a question | autorovo řešení otázky (vlastnost `key`, `…AnswerKey`) | **N9** |
| klíč odpovědí | answer key | správné odpovědi celého kvízu (`key` všech otázek); student ho nedostane, jen podle R47 jako `correctAnswer` výsledku | N9 |
| koncept / publikovaný kvíz | draft / published | stav kvízu (`state`, #58); koncept student nevidí ani nespustí | — |
| přijatelná odpověď | accepted answer | jedna z uznávaných odpovědí u otevřené otázky | N9 |
| body | points | body za otázku | — |
| časový limit | time limit | minuty na pokus (`timeLimit`, 0–600); 0 = bez limitu | — |
| počet pokusů | max attempts (`maxAttempts`) | kolikrát smí student kvíz vyplnit; `null` = bez omezení (R44) | — |
| validace kvízu | quiz validation | kontrola zadání před uložením (`@mish/quiz-core`, `422` s `pointer`) | — |
| Kontrola | check panel | panel editoru s nálezy validace a `issues` (R43) | — |

Typy otázek (`QuestionType`):

| cs (UI) | en (kód) | Nesoulad |
|---|---|---|
| jedna správná odpověď | `SINGLE_CHOICE` | N4 (velká písmena) |
| více správných odpovědí | `MULTIPLE_CHOICE` | N4 |
| otevřená odpověď | `OPEN_TEXT` | N4, N9 |
| přiřazování | `MATCHING` | N4 |
| seřazování | `ORDERING` | N4 |
| označení na modelu | `TEXTURE_CLICK` | N4 |

## Assessment (pokus a výsledky)

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| pokus | attempt (`attemptId`) | jedno vyplňování kvízu studentem; stavy `in-progress`, `submitted`, `closed` (ASM-001, ASM-046) | — |
| termín | deadline | čas spuštění podle serveru + časový limit; zápis a odevzdání se přijímají ještě 15 s (tolerance, R44) | — |
| zbývající čas | remaining time (`remainingSeconds`) | celé sekundy do termínu podle serveru (`serverNow`) | — |
| odpověď studenta | student answer (`StudentAnswer`) | co student na otázku odpověděl; ukládá se průběžně s `clientSeq` (R48) | **N9** |
| písmeno oblasti | area letter | náhradní označení oblasti textury v pokusu místo jejího názvu (R50) | — |
| odevzdání | quiz attempt submission (`submitQuizAttempt`) | odeslání celého pokusu | **N10**: UI „Odeslat kvíz“, katalog „odevzdání“, kód `submission` jak pro jednu odpověď, tak pro celé odevzdání |
| automatické odeslání | auto-submit | odeslání při vypršení času (ASM-013) | — |
| hodnocení | grading | výpočet bodů | UI „Procentuální hodnocení“ = procento |
| výsledek | result | uložené skóre pokusu (`QuickQuizResult`, `ResultId`); nemění se | **N2** (`Quick*`) |
| výsledek otázky | outcome | `correct` / `incorrect` / `unanswered` („Nezodpovězeno“, R45) | — |
| skóre / získané body | total score (`totalScore`) | součet bodů | — |
| maximum bodů | max score (`maxScore`) | — | — |
| úspěšnost | percentage | `totalScore / maxScore * 100` | — |
| snímek zadání | quiz snapshot | kopie zadání ve výsledku, aby byl čitelný i po smazání kvízu | — |

## Kurzy a přístup

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| kurz | course | seskupení a pořadí kapitol s jedním nebo více vlastníky, bez vlastního oprávnění; zpřístupnění kurzu se rozepíše na zděděná zpřístupnění kapitol, které jeho zakladatel vlastní nebo které s ním vlastník sdílí, zpřístupnění od správce na všechny ([ADR 0010](adr/0010-spoluprace-na-kapitolach.md) R100, upřesňuje Q13 z [ADR 0009](adr/0009-po-v1.md) R86); „Moje kurzy“ = publikované kurzy, ve kterých student smí číst aspoň jednu kapitolu (R85) | nový pojem (#119) |
| hledání učitelů | teacher search (`searchTeachers`) | omezené hledání učitelů podle jména nebo loginu pro přidání spoluvlastníka kurzu (Q15, R86) a spolupracovníka kapitoly (ADR 0010 R103) | — |
| spolupracovník kapitoly | chapter collaborator (`collaborators`) | učitel, se kterým vlastník kapitolu sdílí; má právo ke kapitole (`CollaboratorRight`), vlastníkem se nestává; spravuje je vlastník a správce v panelu „Spolupracovníci“ ([ADR 0010](adr/0010-spoluprace-na-kapitolach.md) R99, R103) | nový pojem (#393) |
| sdílet (smí použít v kurzech) | share (`right: share`) | právo spolupracovníka dát kapitolu do svých kurzů; jeho zpřístupnění kurzu pak na kapitolu dosáhne, odebráním práva to hned skončí (R100–R102); `myRight` kapitoly říká, jaké právo k ní má přihlášený učitel | nový pojem (#393); „spoluautor“ (`edit`) přinese #394 |
| skupina | group | seznam studentů | **N11**: „skupina“ znamená i skupinu Keycloaku (`MISH-ucitele`), která přiděluje roli; v kódu ta druhá je vždy `keycloakGroup` / „skupina Keycloaku“ |
| zdroj skupiny | group source | `manual` (ručně) nebo `moodle` (synchronizace) | — |
| člen | member (`memberIds`) | student ve skupině | — |
| vlastník skupiny | group owner (`ownerId`) | učitel, který skupinu založil; spravuje ji on a správce, jiný učitel ji nevidí (Q14 B, [ADR 0007](adr/0007-rozsireni-v11.md) R61) | — |
| kód pro zápis | join code (`joinCode`, `joinGroup`) | 8znakový kód skupiny s platností od–do, kterým se přihlášený sám zapíše do skupiny (R62); kód kurzu není | issue #120 „kód kurzu“ = ve v1.1 kód skupiny |
| hledání studentů | student search (`searchStudents`) | omezené hledání známých studentů podle jména nebo loginu pro přidání do skupiny (R61) | — |
| zápis | enrollment | student nebo skupina ↔ kurz; sám přístup nedává | — |
| zpřístupnění | access grant | kapitola nebo kurz → komu (`target`), volitelně od–do; samo publikování kapitoly nikomu nic nezpřístupní (CRS-013), zpřístupnění volí učitel; kapitola nebo kurz bez platného zpřístupnění je pro studenta `404` ([D7](adr/README.md#rozhodnutí-m0)) | — |
| cíl zpřístupnění | access target | `user`, `group` nebo `all-authenticated` | — |
| všichni přihlášení | all authenticated | cíl zpřístupnění bez id | — |
| přímé / zděděné zpřístupnění | direct / inherited (původ `course`) | zpřístupnění kapitoly zadané u ní, nebo rozepsané z kurzu | **N12**: kontrakt hodnoty původu `direct` / `course`, ADR a katalog „zděděné“; v kódu `inherited` jen v textu, hodnota zůstává `course` |
| platnost od / do | valid from / valid to | uzavřený interval; chybějící mez = bez omezení | — |

## Frontend

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| mikrofrontend | micro-frontend | samostatně sestavitelná část UI pro jeden řez | — |
| shell | shell (host) | hostitelská aplikace: layout, navigace, routing, přihlášení; načítá remoty | epic a #5 píší „shell (host)“; v kódu `shell` |
| remote | remote | mikrofrontend jednoho řezu načítaný shellem (Module Federation); ve v1 se vydává se shellem v jedné verzi | v textech nepřekládat („vzdálený modul“ nepoužívat) |
| řez | slice | vertikální část systému: modul backendu + remote + data (models, chapters, quizzes + assessment, courses) | rozhodnuto ADR 0006 R51: řezy Quiz Authoring a Assessment jsou moduly `quizzes` a `assessment` s jedním remotem `quizzes`; #381: kurzy jsou modul `courses` s vlastním remotem `courses` |
| sdílený singleton | shared singleton | balíček, který se v prohlížeči načte jednou pro shell i všechny remoty (`react`, `@mish/ui`, `@mish/3d-viewer`, …) | — |
| kontrakt remotu | remote contract | typované rozhraní, které remote vystavuje shellu (routy, stránka, metadata) | odlišit od kontraktu API (`docs/api`) |
| vydání | release | jedna verze shellu, remotů a app nasazená najednou | — |
| RUM | real user monitoring | měření výkonu a chyb u skutečných uživatelů (web-vitals), bez osobních údajů | — |

## Provoz a asynchronní zpracování

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| operace | operation | dlouhá operace se stavem (`Operation`, `/operations/{id}`) | — |
| druh operace | operation kind | `file-check`, `model-processing`, `chapter-import-moodle`, `search-reindex`, `personal-data-erasure`, `analytics-export` (fáze 3) | — |
| stav operace | operation state | `queued`, `running`, `succeeded`, `failed`, `cancelled` | — |
| krok | step | kód aktuálního kroku operace (`VIRUS_SCAN`, `TEXTURES`, `INDEXING`) | — |
| úloha | job | položka fronty úloh v Mongu, která operaci vykonává | — |
| událost | domain event | záznam v outboxu (`ModelDeleted`, `ChapterDeleted`, …); katalog v [`events.md`](events.md) | — |
| outbox | outbox | kolekce událostí zapisovaná v transakci s daty | — |
| korelační ID | correlation ID | ID požadavku napříč logy a událostmi | — |
| auditní stopa | audit trail | záznam změn a neúspěchů (AUD) | — |
| reindex | reindex | přepočet indexu hledání z primárních dat | — |
| příznak funkce | feature flag | přepínač nehotové nebo postupně zapínané funkce přes systém příznaků (OpenFeature, [D4](adr/README.md#rozhodnutí-m0), #101) | — |

## Analytika učení

[ADR 0008](adr/0008-analytika-uceni.md), [`analytics.md`](analytics.md).

| cs | en | Význam | Nesoulad |
|---|---|---|---|
| učební událost (záznam) | learning event, learning statement (`LearningEventRecorded`, `LearningStatement`) | jedna věc, kterou student udělal (otevřel kapitolu, dočetl podkapitolu, dokončil pokus, četl, prohlížel model), ve tvaru podmnožiny xAPI se slovesem ADL; ukládá se v `analytics_statements` | #30 „xAPI statement“ |
| pseudonym studenta | learner key (`learnerKey`, v záznamu `k`) | prvních 16 bajtů HMAC-SHA-256 ze `sub` s tajným klíčem `ANALYTICS_LEARNER_KEY` v base64url (128 bitů); jediná identita studenta v analytice (R73) | — |
| vrstva T0 / T1 / T2 | tier T0 / T1 / T2 | T0 = přehled z existujících výsledků (nic se nesbírá), T1 = události ze serveru, T2 = události z prohlížeče (R71) | — |
| námitka | objection (`objection`) | student nesouhlasí se sběrem (čl. 21 GDPR): T2 se přestane posílat i přijímat a student se vynechá z agregací analytiky učení a z exportu; výsledků kvízů se námitka netýká (R74, AN-052) | — |
| práh pěti studentů | five-student threshold | souhrny z čtení a prohlížení a „studium a výsledek“ se ukážou až od 5 studentů; souhrny z výsledků kvízů (přehled kvízu, úspěšnost otázek, problémové oblasti modelu) na práh nečekají (R75, R77) | — |
| dosah kapitoly | chapter reach | kolik studentů otevřelo a dočetlo podkapitoly, jen při ≥ 5 studentech (R75) | — |
| slabé místo | weak spot | kvíz, jehož poslední výsledek studenta je pod 60 % (R76) | — |
| rozlišovací schopnost | discrimination | rozdíl úspěšnosti otázky u horních a dolních 27 % studentů (R75) | — |
| matice záměn oblastí | area confusion | kolikrát studenti u otázky na texturu vybrali kterou oblast (R75); po v1 podle `areaId` | — |
| heatmapa výběrů | selection heatmap (`getModelSelectionHeatmap`) | kam studenti na textuře klikali, po buňkách mřížky 32 × 32, buňka jen při ≥ 5 studentech; 2D nad obrázkem textury, jen vlastník modelu a správce ([ADR 0009](adr/0009-po-v1.md) R90) | ADR 0008 R81 „heatmapa kliků“ |

## Nesoulady

Rozpory mezi starým systémem, kontrakty, katalogem a UI. U každého je navržené řešení; ty, které
mění kontrakt nebo katalog, patří do PR, který daný soubor mění (kontrakty a katalog vlastní #117 /
#7), ne do tohoto slovníku.

| ID | Pojem | Rozpor | Návrh |
|---|---|---|---|
| N1 | vlastník / autor | `creatorId` u kapitoly, modelu, kvízu nesl oprávnění, změna vlastníka (AUTH-023, #113) by přepsala autora; kurz má `ownerIds` | **Rozhodnuto [D6](adr/README.md#rozhodnutí-m0):** samostatné `ownerId`; `creatorId` zůstává historický autor (zobrazení, audit), oprávnění podle `ownerId`; nový obsah `ownerId = creatorId`. Doplnit do kontraktů a katalogu (#117) |
| N2 | výpis | prefix `Quick*` ze starého kódu v kontraktech | nové typy v kódu pojmenovat `…Summary` / `…ListItem`; kontrakty zatím beze změny (generovaný klient), k rozhodnutí v #117 |
| N3 | učitel / vyučující | UI „vyučující“, katalog a role „učitel“ / `teacher` | v UI i katalogu **učitel** (kratší, sedí s rolí); k potvrzení — „vyučující“ je formálnější a v UI fakulty běžné |
| N4 | výčty | `FileSenseType` a `QuestionType` velkými písmeny, ostatní výčty malými s pomlčkou | dnes ponechány, protože jsou tak v kontraktech a generovaném klientu (`@mish/api-client`) a změna by sáhla do všech tří vrstev najednou. Sjednocení velikosti písmen **rozhodne uživatel** (do první implementace řezu Models je to levné); nové výčty malými písmeny |
| N5 | další / ostatní textury | UI „Další“, katalog „ostatní“ | **další** |
| N6 | oblast | v kontraktu bez anglického názvu | **Vyřešeno (Po v1):** `model.yaml` má `TextureArea` a `areaId`; v kódu **area** |
| N7 | pokročilý model | tři různé významy (MOD-005, popis v `model.yaml`, „pokročilé nahrání“ v UI) | **Rozhodnuto (M2-1):** `model.yaml` má `hasTextures` podle MOD-005, `isAdvanced` zaniká (#46) |
| N8 | kvíz v URL | staré routy `/quizes`, `/quizes-results` | nové routy `/quizzes`, `/results`; staré přesměrovat (F12) |
| N9 | odpověď | UI „odpověď“ pro správnou odpověď autora, odpověď studenta i typ otázky „Otevřená odpověď“ | v kódu striktně **answer** (správná, autor) vs. **submission** (studentova); v UI „správná odpověď“ vs. „vaše odpověď“ / „odpověď studenta“ |
| N10 | odevzdání | `submission` jak pro jednu odpověď, tak pro celé odevzdání | odevzdání celého pokusu v kódu **quiz attempt submission** podle kontraktu (`submitQuizAttempt`), jedna odpověď **submission** |
| N11 | skupina | skupina studentů (#119) vs. skupina Keycloaku pro role | v kódu `group` jen pro skupinu studentů, pro Keycloak `keycloakGroup` |
| N12 | zděděné zpřístupnění | hodnota původu `course` vs. pojem „zděděné“ | ponechat hodnotu `course` (říká odkud), v UI „zděděné z kurzu {název}“ |
| N13 | koncept / rozepsaná verze | stav `draft` na serveru vs. neuložená verze v prohlížeči (v1.1, R57) | v kódu `draft` jen stav entity, verze v prohlížeči `localDraft`; v UI „koncept“ a „rozepsaná verze“ |
