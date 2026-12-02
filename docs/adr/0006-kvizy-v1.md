# 0006 – Kvízy v1

- **Stav:** přijato
- **Datum:** 2026-11-30, dodatek 2026-12-01 z [ADR 0007](0007-rozsireni-v11.md)
- **Issue:** #26, #27 (milník M3 „Kvízy“), rozhodnutí uživatele 30. 11. 2026 v plánu M3 (R40–R53, všechna doporučení,
  varianta a); dotčená issues #22, #24, #40, #41, #42, #46, #48, #56, #58, #69, #70, #71, #72, #73, #75, #78, #79,
  #84, #87, #89, #90, #91, #113, #130, #137
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, outbox, remoty), [0004](0004-nastroje-platformy-v1.md)
  (R17 fronta s `runAt`, R24 mutanty), [0005](0005-obsah-v1.md) (R25 skládání v UI, R27 projekce použití, R32 známí
  uživatelé, R35, R36), rozhodnutí M0 [D1–D8](README.md#rozhodnutí-m0), [vývojové zásady](../development-guidelines.md)
  (AS-01 až AS-07, AR-05, TS-03, TS-04)

## Kontext

M3 staví dva řezy: tvorbu kvízů (#26, modul `quizzes`) a vyplňování s výsledky (#27, modul `assessment`). Kvíz je
jediné místo v1, kde má student motivaci systém obejít: chce znát klíč odpovědí, posunout si čas nebo vidět cizí
výsledek. Starý systém posílal klíč odvoditelný z pořadí položek (QZ-017), páruje výsledek s otázkou podle znění,
pokus po termínu ztratí i s odpověďmi (mishappfrontend#99) a nerozlišuje nezodpovězenou otázku od špatné (katalog,
otevřené otázky 1–6, 13, 14). Návrhová zátěž je „celý ročník píše kvíz“ (`nfr.md` Kapacita: 300 souběžně, 300
odevzdání za minutu).

Všechny odpovědi tvoří **kontrakt** (`quiz.yaml`, `assessment.yaml`, matice, katalog událostí a pravidel), na kterém
ve vlně 2 souběžně staví moduly `quizzes` (M3-4) a `assessment` (M3-5); pozdní změna by rozbila rozdělanou práci.
Produkční data starého systému nejsou (D8), takže tvar dat (`_class`, oddělené pole `answers`, indexy) jde zahodit.

Doporučení R40–R53 sestavil plánovací agent M3 (plán M3, §7), uživatel je 30. 11. 2026 všechna přijal (varianta a).
Tento záznam je zapisuje s variantami, volbou, důvodem a spouštěčem, kdy je otevřít znovu.

## Rozhodnutí

| R | Otázka | Volba | Blokuje |
|---|---|---|---|
| [R40](#r40--přesná-shoda-u-otevřené-odpovědi-71) | přesná shoda u otevřené odpovědi | `exactMatch` **povinné**, editor předvyplní vypnuto | M3-1, M3-2 |
| [R41](#r41--význam-pořadí-a-ochrana-klíče-72) | pořadí a ochrana klíče | stabilní **`itemId`**, míchání na serveru pro pokus, otázky jen učitel a v pokusu | M3-1, M3-2, M3-4, M3-5 |
| [R42](#r42--limity-a-tvar-textů-75) | limity a texty | server vynucuje limity (`422` s `pointer`), **popis povinný**, prostý text | M3-1, M3-2 |
| [R43](#r43--otázka-na-texturu-a-změna-modelu-79-42) | otázka na texturu, změna modelu | ověření přes **`ModelsPublicApi`**, `QuizModelsChanged`, `getModelForQuiz`, snímek v pokusu | M3-1, M3-4 |
| [R44](#r44--pokus-opakování-stavy-termín-a-čas-69) | pokus | stavy, **`maxAttempts`**, tolerance 15 s, uzavření z uložených odpovědí, nikdy nemazat | M3-1, M3-2, M3-5 |
| [R45](#r45--rozpis-výsledku-70) | rozpis výsledku | `questionId`, **`outcome`** včetně `unanswered`, snímek otázky | M3-1, M3-2, M3-5 |
| [R46](#r46--filtr-podle-kapitoly-78-48) | filtr podle kapitoly | **implementovat** (`chapterId`, `latestPerQuiz`) | M3-1, M3-5, M3-10 |
| [R47](#r47--zobrazení-správných-odpovědí-40) | správné odpovědi | `showCorrectAnswers`, klíč ze snímku, **pole chybí**, když se nesmí ukázat | M3-1, M3-5, M3-9 |
| [R48](#r48--průběžné-ukládání-a-offline-87-137) | průběžné ukládání | `PUT` po otázce s **`clientSeq`**, opakování v paměti, offline v1.1 | M3-1, M3-5, M3-9 |
| [R49](#r49--viditelnost-výsledků-a-kvízů-56) | viditelnost výsledků a kvízů | výsledky **vlastník kvízu** (projekce), správce s auditem; Q10 A, Q11 A, Q16 ne | M3-1, M3-4, M3-5 |
| [R50](#r50--písmena-místo-názvů-oblastí-41) | písmena místo názvů | **písmena náhodně pro pokus**, ve scéně v1.1, zbytkové riziko přijato | M3-1, M3-2, M3-6, M3-9 |
| [R51](#r51--rozdělení-řezů-a-viewer) | rozdělení řezů | **dva moduly, jeden remote `quizzes`**, viewer jen u textury | M3-1, M3-7 |
| [R52](#r52--limity-zápisů-a-podvrhy) | limity zápisů | nginx zóna **`attempt-write` podle tokenu**, strop v app | M3-5, M3-11 |
| [R53](#r53--nástroje-pro-testy-jader) | nástroje pro testy jader | **fast-check a Stryker** v `@mish/quiz-core`, Stryker jen lokálně | M3-2 |

Každé rozhodnutí níže má varianty, volbu, proč a spouštěč znovuotevření. Projekce mají navíc větu **AS-05: co UI
ukáže, než projekce doběhne**; souhrn je v [`docs/events.md`](../events.md#projekce-a-co-ui-ukáže-než-doběhnou-as-05).

K rozhodnutím patří tři zápisy tvaru, které plynou z D8 a R41 a nejsou samostatnou otázkou:

- **Diskriminátor `type`.** Otázky, klíče i odpovědi studenta se rozlišují vlastností `type` (`SINGLE_CHOICE` …
  `TEXTURE_CLICK`); `_class` z Jacksonu odpadá. Dvě vlastnosti, které musí souhlasit (dnes kontroluje
  `QuizAuthoringValidator`), byly jen zdroj chyb a generovaný klient (orval, zod) pracuje s jedním diskriminátorem.
- **Klíč je vlastnost `key` otázky** (`*AnswerKey`, `x-mish-answer-key: true`), ne oddělené pole `answers` párované
  podle pozice (QZ-006 zrušeno). Otázka bez klíče (`Question`) a s klíčem (`QuestionWithKey`) jsou dvě schémata, aby
  `getQuiz` klíč ani mít nemohl.
- **`createQuiz` vrací kvíz s klíčem** (`QuizWithAnswers`), ne tvar pro výpis: editor potřebuje id, která server
  přidělil (`questionId`, `itemId`, QZ-037).

### R40 – Přesná shoda u otevřené odpovědi (#71)

- **Varianty:**
  - **a)** `exactMatch` **povinné** `boolean` v kontraktu (chybějící = `400`, žádný implicitní význam); editor
    předvyplní **vypnuto**; diakritika rozhoduje vždy;
  - b) povinné, editor předvyplní zapnuto (parita s dnešním QZ-023);
  - c) chybějící = vypnuto (dnešní ASM-034).
- **Volba:** a. QZ-023 přepsané, ASM-034/035 bez implicitní hodnoty; úklid uznávaných odpovědí slučuje duplicity
  lišící se velikostí písmen jen bez přesné shody (QZ-022, rozhodnutí M3-2).
- **Proč:** velikost písmen v anatomických termínech význam nenese, takže zapnutá přesná shoda by studentům brala
  body za „femur“ místo „Femur“. Povinné pole odstraní rozpor editoru a hodnocení (otevřená otázka 5); starých kvízů
  bez příznaku není (D8).
- **Otevřít znovu, když:** pilot ukáže, že učitelé přesnou shodu zapínají ve víc než 30 % otázek (pak přepnout
  výchozí hodnotu editoru).

### R41 – Význam pořadí a ochrana klíče (#72)

- **Varianty:**
  - **a)** položky řazení, sloupce přiřazení i možnosti výběru mají **stabilní `itemId`**; klíč řazení = `itemId` ve
    správném pořadí, odpověď = `itemId` v pořadí studenta, hodnocení prvek po prvku; přiřazení
    `{ levé itemId → pravé itemId }`; student dostane položky řazení a pravý sloupec **zamíchané serverem pro každý
    pokus** (uloženo v pokusu, stabilní po obnovení); `getQuiz` s otázkami jen učitel a správce, student jen souhrn a
    otázky přes pokus; možnosti výběru se nemíchají (autoři používají „a) … d) všechny“);
  - b) indexy jako dnes, výklad „pořadí indexů“, míchání jen na klientu (klíč řazení zůstane odvoditelný z `getQuiz`);
  - c) výklad „pozice položky i“ (dnešní přehrávač).
- **Volba:** a. `itemId` přiděluje server (QZ-037): při uložení zůstane jen id, které položka téže otázky už má
  v uložené verzi; jiné (nové nebo dočasné id klienta, i neplatné) nahradí náhodným a přemapuje odkazy v klíči
  (rozhodnutí M3-2, PLAN M3 §8). Id od klienta se tak nikdy nedostane ke studentovi: naivní editor by položky
  číslovaly v autorském pořadí, a to je u řazení klíč. Míchání: semínko z kryptograficky náhodného zdroje,
  Fisher–Yates; pro n = 2 je „zamíchané“ s pravděpodobností 1/2 stejné jako klíč – přijato. Ani učitelský pohled bez
  klíče (`getQuiz`, který vidí i jiní učitelé, Q10 A) nesmí nést autorské pořadí: položky řazení a pravý sloupec
  přiřazení vrací seřazené podle `itemId`, autorské pořadí je jen v klíči (QZ-045, DEVCR M3-1 MAJOR-1). Nová pravidla
  QZ-038 (otázky jen učitel a pokus), QZ-045, ASM-050, ASM-056; QZ-013 až QZ-021, ASM-026 až ASM-033 přepsané na
  `itemId`.
- **Proč:** autorské pořadí je u řazení přímo klíč (QZ-017) a u přiřazení pořadí párů; jakákoli odpověď studentovi
  v tomto pořadí klíč prozradí, ať ji UI zobrazí jakkoli. Indexy navíc rozbijí rozepsaný pokus po úpravě kvízu,
  `itemId` ne (hodnotí se proti snímku).
- **Otevřít znovu, když:** učitelé chtějí míchat i možnosti výběru (pak přepínač u otázky, v1.1).

### R42 – Limity a tvar textů (#75)

- **Varianty:**
  - **a)** server vynucuje (`422 VALIDATION_FAILED` s `pointer` a `params.max`): název 1–200, **popis povinný**
    1–2000, limit povinný 0–600 min (0 = bez limitu), `maxAttempts` `null`/1–20, otázek 1–100, znění 1–2000, body
    1–100, možností a položek 2–20 (přiřazení na sloupec), text možnosti 1–500, uznávaných odpovědí 1–20 po 1–200,
    odpověď studenta ≤ 1000 znaků; tělo kvízu ≤ 1 MiB, zápis odpovědi ≤ 16 KiB; **texty jsou prostý text**;
  - b) stejné, popis volitelný;
  - c) limity jen v UI (dnes).
- **Volba:** a. Jeden zdroj limitů pro editor i server: `QUIZ_LIMITS` v `@mish/quiz-core`; kontrakt je opakuje jako
  `maxLength`/`maxItems`/`maximum`. Nový kód chyby nevzniká; nálezů v jedné odpovědi nejvýš 200 (M3-2). QZ-002,
  QZ-003 přepsané, nová QZ-035 (limity) a QZ-036 (prostý text).
- **Proč:** hodnoty jsou zdvojnásobené proti největšímu kvízu, který zná starý systém; bez limitů na serveru je
  tělo kvízu a odpověď studenta neomezený vstup (lekce M2-11/M2-12: meze navrhnout dopředu). Prostý text zavírá XSS
  přes texty otázek (S12) bez sanitizéru; formátování lze přidat později přes renderer `@mish/content`.
- **Otevřít znovu, když:** pilot narazí na limit, nebo učitelé chtějí v otázkách odkazy a formátování (v1.1).

### R43 – Otázka na texturu a změna modelu (#79, #42)

- **Varianty:**
  - **a)** otázka odkazuje `(modelId, textureId = Texture.id, areaColor)`; uložení i publikování ověří **synchronně
    přes `ModelsPublicApi`** (`getPublishedModels`, `getAreas`); publikování vyžaduje publikovaný model a existující
    oblast; použití modelu jde do projekce R27 událostmi **`QuizModelsChanged` / `QuizDeleted`**; student dostane
    model přes nové `getModelForQuiz` (soubory a verze, **bez CSV a názvů**); **#42 minimum v1:** pokus drží snímek
    (klíč, oblasti, verze modelu), kvíz s rozbitou otázkou nejde spustit (`422 QUIZ_NEEDS_REPAIR`), učitel to vidí
    v Kontrole a v detailu (`issues`), detail modelu varuje „používají kvízy“;
  - b) read-model modelů v `quizzes` z událostí `Model*` (kopie dat, další projekce);
  - c) kontrola proti id souborů GridFS (dnešní QZ-024).
- **Volba:** a. Chyby: chybějící model nebo textura `422 VALIDATION_FAILED` (odkaz z těla, rozhodnutí 9 v
  `docs/api/README.md`), oblast mimo CSV `422 AREA_NOT_FOUND`, nepublikovaný model při publikování
  `422 MODEL_NOT_PUBLISHED` (jako u kapitol). `getModelForQuiz(modelId)` je metoda `ModelsPublicApi` (interní, žádná
  HTTP operace): id entity modelu, `fileId` (`viewerFileId` přednostně), textury s `textureFileId`, verze; přehrávač
  stahuje přes `downloadModelFile` (FILE-019). QZ-024 přepsané, nová QZ-034 a QZ-043.
- **Rozšíření R27 (ADR 0005):** projekci použití modelu v `models` plní vedle `ChapterModelsChanged` a `ChapterDeleted`
  i `QuizModelsChanged` (úplný seznam `modelIds`, název, stav, verze) a `QuizDeleted` (verze poslední + 1, náhrobek);
  `MODEL_IN_USE.params.quizzes` a `getModelUsage.quizzes` vyjmenují kvízy. Učitel vidí všechny kvízy (R49 Q10 A),
  takže `hiddenQuizzes` je ve v1 vždy 0; pole zůstává kvůli tvaru.
- **AS-05:** „Kde se model používá“ může chvíli ukazovat předchozí stav kvízů; smazání modelu se rozhoduje proti
  projekci při zápisu, takže okno souběhu skončí buď `409 MODEL_IN_USE`, nebo smazaným modelem, který kvíz uložený ve
  stejném okamžiku ukáže učiteli v `issues` a student dostane `422 QUIZ_NEEDS_REPAIR`, nikdy chybou serveru.
- **Proč:** synchronní dotaz na veřejné API dá při uložení a publikování aktuální stav bez další projekce (b);
  `models` je vlastník dat a pravidla publikovanosti zná sám. Pro „používá se“ je ale potřeba atomické rozhodnutí při
  mazání modelu, a to dá jen projekce v `models` (R27). Snímek v pokusu znamená, že změna modelu nerozbije běžící pokus
  ani výsledek; víc (dialog dopadů, přepojení oblastí) je #42 v1.1.
- **Otevřít znovu, když:** #42 v1.1 přinese id oblastí (pak odkaz `areaId` místo barvy), nebo kontrola projekce proti
  primárním datům (M3-4) najde rozdíl.

### R44 – Pokus: opakování, stavy, termín a čas (#69)

- **Varianty:**
  - **a)** stavy `in-progress` → `submitted` / `closed` (uzavřeno po termínu z **uložených** odpovědí, ohodnotí se a
    vznikne výsledek); **nastavení učitele `maxAttempts`** (výchozí bez omezení), nový pokus až po uzavření
    předchozího a vždy s plným limitem; pokus se **nikdy nemaže**; čas jen ze serveru (port `Clock`), odpověď nese
    `deadline`, `serverNow`, `remainingSeconds`; **tolerance 15 s** pro zápis i odevzdání; uzavírací úloha ve frontě
    `runAt = deadline + tolerance` + líné uzavření při čtení; pozdní odevzdání po uzavření → `200` s existujícím
    výsledkem; `GET /attempts/{attemptId}` a `GET /attempts?quizId=`; pokus bez limitu se neuzavírá sám; zrušení
    publikování a smazání kvízu nechá běžící pokusy dopsat ze snímku;
  - b) jeden pokus na kvíz (nastavitelné jen „ano/ne“);
  - c) po termínu 0 bodů bez uložených odpovědí.
- **Volba:** a. Pokus má vlastní `attemptId` (dřív klíč uživatel + kvíz), takže operace nad pokusem mají id v cestě:
  `saveAttemptAnswer`, `submitQuizAttempt` (`POST /attempts/{attemptId}/submit`, nahrazuje `POST /results`). R44
  „`params.closed`“ u pozdního odevzdání nese výsledek polem `completion: expired`, protože úspěšná odpověď `params`
  nemá. Kódy `ATTEMPT_NOT_STARTED` a `ATTEMPT_EXPIRED` zanikly, nové `ATTEMPT_CLOSED` (409, zápis po uzavření,
  `params.resultId`) a `ATTEMPT_LIMIT_REACHED` (422). ASM-001…008, 016…021 přepsané (ASM-008 a ASM-016 zrušené),
  nová ASM-046…049 a ASM-058. Aby šel pokus po zrušení
  publikování dopsat, vrací `getQuizAttemptState` vlastní běžící pokus bez ohledu na dnešní viditelnost kvízu (start
  pak dává `404`); líné uzavření běží při každém přístupu k pokusu, i při zápisu a odevzdání (DEVCR M3-1 MAJOR-3,
  NIT 2).
- **Proč 15 s:** pomalé mobilní spojení a TLS handshake + 1–2 s náskok klienta (ASM-015); delší tolerance by dovolila
  „přidat“ odpověď po termínu. Úloha uzavření je idempotentní (podmíněný přechod stavu), líné uzavření při čtení kryje
  výpadek fronty. Nikdy nemazat: ztracený výsledek u zkoušky (mishappfrontend#99) je horší než nevyužitý dokument.
- **Otevřít znovu, když:** k6 nebo RUM ukáže odevzdání v toleranci u víc než 1 % pokusů, nebo učitelé chtějí kvíz
  jako zkoušku s pevným oknem (pak „otevřeno od–do“).

### R45 – Rozpis výsledku (#70)

- **Varianty:** **a)** položka nese `questionId`, `outcome` (`correct` / `incorrect` / `unanswered`), body, snímek
  znění a zobrazovacích dat otázky (položky, písmena) a odpověď studenta; pořadí = pořadí otázek v pokusu; UI páruje
  podle `questionId`; b) jen `questionId`, `isCorrect` ponechat, nezodpovězené = `submission: null`; c) párovat podle
  znění (dnes).
- **Volba:** a. Snímek otázky je přesně studentský tvar z pokusu (`AttemptQuestion`), takže výsledek ukáže, co
  student viděl. `outcome` a `points` nesou výjimku `x-mish-answer-key: false` (hodnocení vlastní odpovědi, ne klíč)
  ze seznamu `scripts/api/spectral-functions/answerKeyAllowList.js`; dřívější výjimka `isCorrect` zanikla. ASM-038
  přepsané, nová ASM-052.
- **Proč:** párování podle znění slije dvě otázky se stejným zněním a po úpravě kvízu ukáže staré výsledky jako
  „Špatně“ (otevřená otázka 3); „Nezodpovězeno“ bylo nedosažitelné (otázka 4).
- **Otevřít znovu, když:** přijdou částečné body (pak `outcome` `partial`).
- **Doplněk 2. 12. 2026 (rozhodnutí uživatele, zlesak/mish#250):** smazaná (prázdná) odpověď je `unanswered`, ne
  `incorrect`: student, který zaškrtnutí zase odebral, se musí dozvědět, že mu odpověď chybí. Prázdnou odpověď
  definuje jediná funkce `isEmptyAnswer` v `@mish/quiz-core` (přehrávač i hodnocení); server ji uloží se svým
  `clientSeq` (nesmaže, aby starší zápis z offline fronty nevrátil smazanou odpověď), `answeredCount` ji nepočítá.
  Body se nemění (0 jako dřív), mění se jen `outcome` a podíl nezodpovězených v přehledu. Řazení se stává
  zodpovězeným při opuštění otevřené otázky (zobrazené pořadí), tlačítko „Potvrdit toto pořadí“ zaniklo. ASM-023,
  ASM-026 a ASM-052 přepsané.

### R46 – Filtr podle kapitoly (#78, #48)

- **Varianty:** **a)** implementovat: výsledek ukládá snímek `chapterId` i `chapterName`; `listQuizResults?chapterId=`,
  `listQuizzes?chapterId=`; navíc `listQuizResults?latestPerQuiz=true` (jen vlastní) pro sekci „Ověřte si znalosti“ a
  detail kvízu; b) zapsat, že filtr neexistuje; c) filtr jen v UI nad stránkou.
- **Volba:** a. Nové ASM-059, QZ-042; otevřená otázka 13 uzavřená.
- **Proč:** sekce „Ověřte si znalosti“ (#48) potřebuje kvízy kapitoly s posledním výsledkem studenta jedním dotazem
  na každý modul, ne N+1; filtr nad stránkou (c) by lhal o `total`.
- **Otevřít znovu, když:** přibude filtr podle kurzu (#119, v1.1).

### R47 – Zobrazení správných odpovědí (#40)

- **Varianty:** **a)** nastavení `showCorrectAnswers` (výchozí vypnuto); rozhoduje hodnota **při zobrazení**, pro
  smazaný kvíz snímek z pokusu; správná odpověď ze **snímku klíče v pokusu**; pole `correctAnswer` je **jen**, když je
  pokus uzavřený a (nastavení zapnuté, nebo čte vlastník kvízu či správce); studentovi s vypnutým nastavením chybí
  úplně; b) ukazovat až po uzávěrce kvízu (nastavení „od data“) – v1.1; c) ukazovat vždy (dnešní bug ASM-044).
- **Volba:** a. V kontraktu je `correctAnswer` jediné místo, kde student smí dostat klíč, a to v jeho pojmech
  (`CorrectAnswer`: tvary odpovědi studenta, textura jako písmeno pokusu, otevřená otázka uznávané odpovědi; výstup
  `resultView` z `@mish/quiz-core`); autorský klíč (`*AnswerKey`) zůstává jen editoru. Vlastnost nese
  `x-mish-answer-key-reveal: R47`, Spectral do ní nevidí a značku dovolí jen na místě ze seznamu
  `answerKeyAllowList.js` a jen jako odkaz na `CorrectAnswer`; podmínku hlídá test služby (kanárkový test M3-5) a serializer s whitelistem polí. Výsledek
  má `showsCorrectAnswers`, aby UI vysvětlilo, proč odpovědi chybí. Matice `result.read-correct-answers`. ASM-044
  implementováno, nové ASM-053.
- **Riziko přijaté:** student, který odevzdal, může odpovědi předat spolužákům; editor u přepínače upozorní.
- **Otevřít znovu, když:** učitelé chtějí ukazovat odpovědi až po uzávěrce (b).

### R48 – Průběžné ukládání a offline (#87, #137)

- **Varianty:** **a)** `PUT /attempts/{attemptId}/answers/{questionId}` po každé změně (otevřená odpověď po pauze
  v psaní), tělo nese `clientSeq` a server bere jen vyšší; `GET` stavu vrací uložené odpovědi a zbývající čas; dialog
  „Pokračovat v kvízu? 4 z 8 otázek“; neodeslané zápisy se opakují **v paměti** s backoffem, při ztrátě spojení banner;
  nic do `localStorage`; offline fronta v1.1 (#137); rozepsané odpovědi nevidí učitel; b) `localStorage` už ve v1;
  c) bez průběžného ukládání.
- **Volba:** a. Zápis je idempotentní podle přirozeného klíče (pokus, otázka, `clientSeq`, AS-04), nevolá hodnocení
  (jeden podmíněný `$set`). Číslování nezávisí na paměti klienta: klient pokračuje od `savedSeq`, které mu server
  vrátil u každé otázky (start, `getQuizAttempt`, odpověď na zápis), takže obnovení stránky nic nezahodí; vyšší
  `savedSeq`, než poslal, znamená zastaralou kartu (DEVCR M3-1 MAJOR-2). Odevzdání nese jen ještě neuložené odpovědi
  a jako konečný krok je uloží bez ohledu na `clientSeq`. Rozepsané odpovědi nevidí učitel ani správce
  (matice `attempt.access-others`, cizí pokus `404`). Nová ASM-054, ASM-057, přepsané ASM-041.
- **Proč:** zavření okna nebo výpadek Wi-Fi za zkoušky nesmí ztratit odpovědi; v paměti stačí na krátké výpadky
  a `localStorage` na sdíleném počítači v učebně by nechal odpovědi dalšímu studentovi.
- **Otevřít znovu, když:** k6 ukáže p95 zápisu nad 100 ms, nebo pilot hlásí ztráty při delších výpadcích (#137).

### R49 – Viditelnost výsledků a kvízů (#56)

- **Varianty:** **a)** výsledky: student jen své; **učitel výsledky kvízů, které právě vlastní** (`assessment` drží
  projekci `quizId → ownerId` z událostí kvízu, s náhrobkem po smazání: po změně vlastníka #113 vidí nový vlastník,
  po smazání poslední); Q12 (kurz) → v1.1; **Q4: správce čte všechny výsledky jen ke čtení, každé čtení cizího
  výsledku se audituje**; jméno studenta z `users.displayNames` (R32); žádný export; retence #110 (M4) přes port
  `erase(sub)`. Kvízy: **Q10 A** (učitel vidí i cizí kvízy a koncepty bez klíče, jako R35), **Q16 ne** (klíč jen
  vlastník a správce), **Q11 A** (publikovaný kvíz bez kapitoly vidí všichni přihlášení, jako D5);
  b) učitel vidí jen výsledky bez jmen (pseudonymy); c) správce výsledky nevidí (Q4 b), Q11 B.
- **Volba:** a. Matice: nová podmínka `quiz-owner` u `result.read-others`, `result.read-correct-answers`,
  `result.read-overview` (dřív `course-teacher`, ta ve v1 zůstává bez buňky); `quiz.read-others` pro učitele
  `allow`; `quiz.read-answer-key-others` `deny`; Q11 A v podmínce `chapter-access`; audit čtení správcem
  `result.read-others` s `actor` a `resultId`, bez obsahu (AUD-003). AUTH-013, AUTH-014 přepsané, nová ASM-055,
  ASM-060, QZ-039, QZ-040, QZ-044.
- **AS-05 (projekce vlastníka kvízu v `assessment`):** po změně vlastníka vidí výsledky nový vlastník až po doběhnutí
  konzumenta `QuizChanged` (obvykle do sekundy), do té doby předchozí; výsledek kvízu, jehož `QuizChanged` ještě
  nedoběhl, vidí jen student a správce. Po smazání kvízu zůstane náhrobek s posledním vlastníkem (`QuizDeleted` nese
  `ownerId`), takže výsledky neosiří.
- **Q16 a pokus učitele o cizí kvíz (doplněno v M3-12):** učitel, který cizí publikovaný kvíz sám vyplní, je v tu
  chvíli student jako každý jiný: pokus dostane bez klíče, a po odevzdání vidí správné odpovědi svého výsledku jen
  podle R47 (nastavení kvízu), stejně jako student. Klíč tím „nezíská“ víc než kterýkoli student, který kvíz
  odevzdal; Q16 („klíč jen vlastník a správce“) se týká čtení kvízu, ne vlastního výsledku (ověřeno v M3-5, dana).
- **Proč:** kurzy jsou až ve v1.1, takže „studenti mého kurzu“ ve v1 nejde vyhodnotit; vlastník kvízu je jediná
  vazba učitel ↔ výsledek, kterou v1 má. Projekce místo dotazu do `quizzes`: po smazání kvízu by se vlastník neměl kde
  zjistit a čtení výsledků by záviselo na modulu kvízů (T-B3-02 izolace výsledků).
- **Otevřít znovu, když:** přijdou kurzy (#120): pak podmínka `course-teacher` (Q12) vedle `quiz-owner`.
- **Doplněk (30. 11., DEVCR M3-4 MAJOR-1, rozhodnutí main):** smazání kapitoly kvízy nejen odpojí (QZ-031), ale
  publikovaný kvíz té kapitoly zároveň vrátí do konceptu (QZ-046). Důvod: Q11 A dělá z publikovaného kvízu bez kapitoly
  kvíz pro všechny přihlášené, takže samotné odpojení by kvíz kapitoly v konceptu nebo nezpřístupněné kapitoly tiše
  zpřístupnilo, bez akce jeho vlastníka (fail closed). Konzument `ChapterDeleted` v `quizzes` vydá ve stejné
  transakci `QuizChanged`, `QuizUnpublished` a `QuizModelsChanged`; běžící pokusy se dopíšou ze snímku (R44, ASM-058).

### R50 – Písmena místo názvů oblastí (#41)

- **Varianty:** **a)** písmena A, B, … **náhodně pro každý pokus**, mapování písmeno → barva v pokusu; data pokusu
  nenesou názvy oblastí ani CSV; odpověď = písmeno, server ho přeloží přes mapování; v modelu výběr zvýrazní oblast,
  písmeno je v seznamu přepínačů, v titulku „Vybraná oblast: C“ a v oznámení; **písmena ve 3D scéně v1.1**;
  b) písmena i ve scéně už ve v1; c) skrýt názvy oblastí v detailu modelu, dokud ho používá publikovaný kvíz.
- **Volba:** a. Po Z následují AA, AB, … (rozhodnutí M3-2, kontrakt připouští až tři písmena). Pole `letters` je
  seřazené podle písmene, náhodné je přiřazení písmen k barvám. Odpověď i správná odpověď ve výsledku jsou písmeno;
  jedna možnost ani textura bez výběru nemají hodnotu `null`, otázka je pak nezodpovězená. ASM-036 přepsané, nová
  ASM-051.
- **Zbytkové riziko přijaté:** publikovaný model si student může otevřít v detailu modelu i s názvy oblastí (model je
  studijní materiál). M3-12 ho zapíše do threat modelu s odkazem na b/c, kdyby učitelé chtěli kvíz jako zkoušku.
- **Proč:** písmena ve scéně potřebují výpočet těžiště oblasti z masky → UV → 3D, nový kód vieweru a rozpočet scény
  250 kB; klávesová alternativa (#41) stačí seznamem.
- **Otevřít znovu, když:** učitelé chtějí kvíz s texturou jako hodnocenou zkoušku (pak c), nebo přístupnost potřebuje
  písmena přímo v modelu (b).

### R51 – Rozdělení řezů a viewer

- **Varianty:** **a)** **dva moduly** backendu `quizzes` a `assessment` a **jeden remote `quizzes`** (`/quizzes`:
  výpis, detail, editor, pokus `/:quizId/pokus`, výsledky `/vysledky`, přehled) s línými chunky po oblastech;
  `@mish/3d-viewer` se stáhne jen u otázky na texturu (líný import v přehrávači a editoru), jako MF singleton;
  rozpočty beze změny; b) dva remoty `quiz-authoring` + `assessment` podle slovníku; c) jeden modul + jeden remote.
- **Volba:** a. **Oprava ADR 0001 a slovníku:** remoty v1 jsou `models`, `chapters` a `quizzes`; remoty
  `quiz-authoring` a `assessment` z ADR 0001 („Mikrofrontendy ve v1“) a [slovníku](../glossary.md#moduly-a-remoty)
  nevznikají. Moduly backendu zůstávají dva, protože kontrakty jsou už oddělené a izolace výsledků od tvorby (T-B3-02)
  se lépe hlídá hranicí modulu.
- **Proč:** druhý `remoteEntry` na cestě studenta a sdílené zobrazení otázek mezi editorem a přehrávačem by potřebovaly
  nový balíček; jeden tým, jedno vydání (ADR 0001) dělení nepotřebuje.
- **Otevřít znovu, když:** remote `quizzes` přeroste vstupní chunk 100 kB, nebo vznikne druhý tým (pak dělit podle
  slovníku).

### R52 – Limity zápisů a podvrhy

- **Varianty:** **a)** nová nginx zóna `attempt-write` klíčovaná **hashem hlavičky `Authorization`** pro
  `PUT /api/attempts/*/answers/*` (5 r/s, burst 20; třída za NAT se nesčítá); zóna `submit` (IP, 20 r/s, burst 300)
  zůstává pro start a odevzdání; v app strop 2 000 zápisů a 1 aktivní pokus na (uživatel, kvíz); všechny hodnoty
  „k potvrzení k6“ (M3-11); b) jen IP zóny; c) limitování v app počítadlem v Mongu.
- **Volba:** a. `map $http_authorization $attempt_key` (prázdný bez tokenu → bez limitu, app vrátí 401); token se
  v nginx neloguje (ověřit `log_format`). Implementuje M3-5 (šablona nginx, statický test, mutant); čísla potvrdí M3-11.
- **Proč:** celý ročník za jedním NAT by s IP limitem na zápisy dostal 429; token odliší studenty bez stavu v app.
- **Otevřít znovu, když:** k6 ukáže, že třída 300 za NAT dostane 429, nebo smyčka zápisů projde.

### R53 – Nástroje pro testy jader

- **Varianty:** **a)** **fast-check** (devDependency `@mish/quiz-core`, TS-03) a **Stryker**
  (`@stryker-mutator/vitest-runner`, TS-04, ADR 0004 R24) jen pro `@mish/quiz-core` a čisté funkce `assessment`,
  spouštěný DEVCR lokálně, práh **80 %** zapsaný v reportu; do gate až po úpravě gate uživatelem; b) jen ručně
  zaznamenané mutanty jako v M2; c) Stryker v CI s prahem 70 % hned.
- **Volba:** a (uživatel výslovně schválil novou závislost i lokální Stryker, PLAN M3 §8): cíl ≥ 80 % na `grading` a
  `attempt`.
- **Proč:** hodnocení je jediná logika v1, jejíž chyba přímo mění známky; generované testy najdou okraje (prázdné
  odpovědi, permutace), které ruční příklady vynechají. Gate mění jen uživatel, proto lokálně.
- **Otevřít znovu, když:** uživatel upraví gate (pak Stryker do CI), nebo skóre klesne pod 80 % bez vysvětlení.

## Zvažované varianty

Varianty jsou u každého rozhodnutí výše. Společně se nezvolil přístup „klient je chytrý“ (R41 b, R42 c, R47 c): méně
práce na serveru, ale kvíz by nic neměřil, protože klíč, čas i hodnocení by byly v rukou toho, koho kvíz hodnotí.

## Důsledky

- **Kontrakty** (M3-1): `quiz.yaml` (stav, publikování, změna vlastníka, `?version=` u smazání, `type` místo
  `_class`, klíč v otázce, `itemId`, limity, `issues`, `getQuiz` jen učitel a správce), `assessment.yaml` (pokus
  s `attemptId`, stav, uložení odpovědi, odevzdání na pokusu, výsledek s `outcome` a podmíněným `correctAnswer`,
  přehled po kvízu, filtry výsledků), `common.yaml` (nové `ProblemCode`, zaniklé `ATTEMPT_NOT_STARTED`,
  `ATTEMPT_EXPIRED`), `model.yaml` (popis použití kvízy). Generovaný `@mish/api-client` přegenerovaný.
- **Matice:** Q4, Q11, Q16 rozhodnuté, Q10 pro kvízy, Q12 odložená; nové akce `quiz.read-questions`,
  `attempt.take`, `attempt.access-others`, `result.read-overview`; podmínka `quiz-owner`.
- **Spectral:** pravidlo AUTH-025 zná `*AnswerKey`, vlastnost `key` a `areaColor`; výjimky (`outcome`, `points`) a
  jediné povolené odhalení klíče (`correctAnswer`, R47) jsou v `answerKeyAllowList.js`; canary 5–9.
- **Katalog:** QZ 33 → 44, ASM 45 → 61; přepsaná pravidla odkazují na R; otevřené otázky 1–6, 9, 13, 14 uzavřené.
- **Události:** `QuizChanged`, `QuizPublished`, `QuizUnpublished`, `QuizDeleted`, `QuizModelsChanged`; `assessment`
  ve v1 události nevydává (osobní údaje v outboxu mimo výmaz).
- **Přijímáme:** dvě nové projekce s konečnou konzistencí (vlastník kvízu v `assessment`, použití modelu kvízy),
  zbytkové riziko R50, riziko předávání odpovědí po odevzdání (R47), v1 bez offline fronty (R48).

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá s ADR 0001 (vyčlenění služeb, Kafka): R43 a R49 předpokládají
moduly v jednom procesu a outbox v Mongu.

## Zbývá

- [ ] M3-2: R40–R42, R45, R50, R53 v `@mish/quiz-core` (validace, `itemId`, míchání, písmena, hodnocení, `resultView`).
- [ ] M3-4: R41–R43, R49 v modulu `quizzes` a rozšíření R27 v `models` (`getModelForQuiz`, projekce použití kvízy).
- [ ] M3-5: R44–R49, R52 v modulu `assessment` (pokus, tolerance, uzavírání, výsledky, projekce vlastníka, nginx zóna).
- [ ] M3-6: R50 v `@mish/3d-viewer`. M3-7: R51 (remote `quizzes`, shell, rozpočty). M3-9: R47, R48, R50 v přehrávači.
- [ ] M3-11: čísla R52 a tolerance R44 v k6. M3-12: zbytkové riziko R50 v threat modelu, kanárkový test přes síť.

## Odkazy

- Plán M3 (30. 11. 2026): §1 závazný výklad issues, §4 bezpečnost (S1–S13), §7 rozhodnutí R40–R53, §8 rozhodnutí
  uživatele a M3-2.
- Issues: #22, #24, #26, #27, #40, #41, #42, #46, #48, #56, #58, #69, #70, #71, #72, #73, #75, #78, #79, #84, #87,
  #89, #90, #91, #110, #113, #119, #120, #130, #137; mishappfrontend#99.
- [Kontrakty](../api/README.md), [matice](../security/README.md), [katalog pravidel](../domain-rules.md),
  [katalog událostí](../events.md), [vývojové zásady](../development-guidelines.md) AS-01 až AS-07.

## Dodatek v1.1 ([ADR 0007](0007-rozsireni-v11.md))

Text výše se nemění; v1.1 ho upřesňuje takto:

- **R48 – offline fronta (R65):** neuložené odpovědi se drží i v IndexedDB (klíč `sub` + `attemptId`) a odešlou se po
  návratu sítě nebo při znovuotevření pokusu; pravidla serveru (`clientSeq`, tolerance 15 s) se nemění, odpověď po
  toleranci se nezapočítá a přehrávač to řekne. Úklid po odevzdání, uzavření, odhlášení, nejpozději 24 h.
- **R43 – starší stromy modelu (R64):** strom souborů modelu, který při náhradě používá kvíz, se neuvolní
  (`previousTrees`); soubor z něj stáhne ten, jehož pokus nebo výsledek ho má ve snímku. Snímek pokusu tak scénu
  neztratí ani po náhradě modelu. Před náhradou ukáže formulář modelu dialog dopadů (R63).
