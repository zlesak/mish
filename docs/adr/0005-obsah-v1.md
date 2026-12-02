# 0005 – Obsah v1

- **Stav:** přijato
- **Datum:** 2026-11-29, dodatek 2026-12-01 z [ADR 0007](0007-rozsireni-v11.md)
- **Issue:** #22 (milník M2 „Obsah“), rozhodnutí uživatele 28. 11. 2026 v plánu M2 (R25–R39, všechna doporučení);
  dotčená issues #23, #24, #25, #43, #44, #46, #47, #48, #50, #60, #73, #74, #84, #85, #86, #113, #140
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, outbox, asynchronní operace s antivirem),
  [0003](0003-kurzy-a-pristup.md) (přístup na kapitole), [0004](0004-nastroje-platformy-v1.md) (R16 tokeny a soubory,
  R17 fronta), rozhodnutí M0 [D1–D8](README.md#rozhodnutí-m0), [vývojové zásady](../development-guidelines.md)
  (AS-01 až AS-07)

## Kontext

M2 staví tři řezy, na kterých stojí výuka: modely (#23), hledání (#24) a kapitoly (#25). Issues řezů vznikly před
ADR 0001 a D1–D8 a nechávají otevřené otázky, které by jinak každý vývojář rozhodl ve svém PR jinak: kdo skládá
detail kapitoly z modelů a kvízů (#84), kde se počítá fulltext (#74), kdo ví, kde se model používá (#82, MOD-010),
jak se nahrávají a kontrolují soubory (#44, #86), jaké nástroje editoru jdou do v1 (#25) a kdo co vidí (Q8, Q10
matice). Všechny tyto odpovědi tvoří **kontrakt** (`docs/api/*.yaml`, matice, katalog událostí), na kterém v M2
souběžně pracují tři až čtyři položky; pozdní změna kontraktu by rozbila rozdělanou práci (riziko „kontrakt jako úzké
hrdlo“ v plánu M2).

Omezení jsou stejná jako v ADR 0001 a 0004: jeden vývojář (bus factor, #97), šest komponent v1 bez nové běžící
služby, jedno vydání, hlídá stroj, ne review. Navíc platí, že **produkční data starého systému nejsou** (D8), takže
tvar dat jde měnit bez migrace.

Doporučení R25–R39 sestavil plánovací agent M2 (plán M2, §2), uživatel je 28. 11. 2026 všechna přijal (varianta a).
Tento záznam je zapisuje s variantami a se spouštěči, kdy je otevřít znovu.

## Rozhodnutí

| R | Otázka | Volba | Blokuje |
|---|---|---|---|
| [R25](#r25--modely-a-kvízy-v-detailu-kapitoly-84) | modely a kvízy v detailu kapitoly | kapitola nese jen id, **UI skládá** přes API modulů | M2-1, M2-5, M2-8 |
| [R26](#r26--kde-se-počítá-fulltext-74) | kde se počítá fulltext | modul **`search` s vlastní projekcí** z outboxu, filtr přístupu v `chapters` | M2-1, M2-5, M2-9 |
| [R27](#r27--kdo-ví-kde-se-model-používá) | kdo ví, kde se model používá | **projekce použití v `models`** z `ChapterModelsChanged`, smazání podmíněným zápisem | M2-1, M2-4, M2-5 |
| [R28](#r28--rozsah-převodu-formátů-140) | převod formátů | **OBJ → GLB + Meshopt**, textury beze změny, KTX2 v1.1, bez Draco | M2-6, M2-12 |
| [R29](#r29--kde-běží-převod) | kde běží převod | krok `CONVERT` ve frontě, **`worker_threads` v app** | M2-12 |
| [R30](#r30--tvar-nahrávání-44-86) | tvar nahrávání | **po souborech** do odkládací oblasti, operace `file-check`, model z id souborů | M2-1, M2-4, M2-7 |
| [R31](#r31--karanténa-a-výpadek-clamd-86) | karanténa, výpadek clamd | **fail-closed bez karantény**, výpadek = opakování | M2-1, M2-4 |
| [R32](#r32--výběr-nového-vlastníka-113) | výběr nového vlastníka | **známí uživatelé** v modulu `users` | M2-1, M2-9, M2-13 |
| [R33](#r33--nástroje-editorjs-ve-v1-25) | nástroje Editor.js | **12 nástrojů v1**, bez linkTool, textStyle, MD importu | M2-2, M2-10, M2-11 |
| [R34](#r34--zobrazení-kapitoly-studentovi) | zobrazení kapitoly | **vlastní React renderer** v `@mish/content` | M2-2, M2-8, M2-13 |
| [R35](#r35--vidí-učitel-cizí-koncept-kapitoly-q10) | cizí koncept kapitoly (Q10) | **každý učitel vidí všechny kapitoly**, upravuje vlastník a správce | M2-1, M2-5 |
| [R36](#r36--ověřuje-i-delete-verzi-q8) | `DELETE` s verzí (Q8) | **ano**, `?version=` a `409 VERSION_CONFLICT` | M2-1 |
| [R37](#r37--kde-žije-dokumentace-60) | dokumentace | **líná routa shellu**, statický JSON bloků v repu; návody pro role přes API (dodatek 30. 11.) | M2-13, M2-14a |
| [R38](#r38--csvcontent-ve-výpisu-85) | `csvContent` ve výpisu | **jen v detailu** | M2-1, M2-4 |
| [R39](#r39--další-kapitola-bez-pořadí-48) | „Další kapitola“ | **v M2 vynechat**, pořadí přijde s kurzem | M2-8 |

Každé rozhodnutí níže má varianty, volbu, proč a spouštěč znovuotevření. Projekce (odvozená data, která se
dorovnávají asynchronně) mají navíc větu **AS-05: co UI ukáže, než projekce doběhne**; souhrn projekcí je
v [`docs/events.md`](../events.md#projekce-a-co-ui-ukáže-než-doběhnou-as-05).

### R25 – Modely a kvízy v detailu kapitoly (#84)

- **Varianty:**
  - **a)** kapitola nese jen `mainModelId`, `subchapterModels` a odvozené `modelIds`; UI si modely načte přes API
    `models` hromadně podle id (`listModelsByIds`, MOD-014), kvízy v M3 přes `quizzes` (`listQuizzes?chapterId`);
  - b) read-model v `chapters` plněný událostmi `Model*` (kopie dat modelů v kapitole);
  - c) `chapters` při čtení volá veřejné API `models` a skládá odpověď na serveru (dnešní `ChapterBackendService`).
- **Volba:** a. Z `chapter.yaml` zmizela pole `models` a `quizzes` (CH-011, CH-013 přepsané). Model, který neexistuje
  nebo ho čtenář nesmí vidět (koncept pro studenta, D7), `listModelsByIds` vynechá a UI u něj ukáže „Model teď není
  dostupný“ (#50). Kapitola má nejvýš 20 různých modelů (CH-029), stejně jako limit `listModelsByIds`, takže detail
  kapitoly potřebuje vždy jen jeden požadavek na modely.
- **Proč:**
  - Kopie (b) je další projekce s přestavbou, verzováním a oknem nekonzistence, a to kvůli datům, která má modul
    `models` po ruce; přidává práci bez přínosu pro uživatele.
  - Skládání na serveru (c) znamená, že `chapters` musí znát pravidla viditelnosti modelů a kvízů (koncept, D7,
    klíč odpovědí). Starý systém přesně tady posílal studentovi klíč odpovědí (katalog, otevřená otázka 7, #73).
    Když kapitola kvízy nevrací vůbec, nemůže je vrátit špatně.
  - UI modely stejně potřebuje samostatně (scéna, přepínání podkapitol), takže druhý požadavek nic nepřidává;
    `listModelsByIds` je jeden požadavek na celou kapitolu i na stránku výpisu.
- **AS-05:** projekce tu není: detail kapitoly i modely se čtou z primárních dat.
- **Otevřít znovu, když:** perf test routy kapitoly (M2-14) ukáže, že vodopád kapitola → modely sám překročí rozpočet
  LCP, nebo když složenou odpověď potřebuje jiný klient než web (LTI #121, export).

### R26 – Kde se počítá fulltext (#74)

- **Varianty:**
  - **a)** modul `search` s vlastní projekcí z outboxu: normalizovaný text bloků (bez klíčů JSON a značek, bez
    diakritiky, malá písmena), dotaz = konjunkce slov; `listChapters?searchText` si od `search` synchronně vezme id
    a filtr přístupu i ostatní filtry dělá `chapters`;
  - b) normalizované textové pole přímo v dokumentu kapitoly (jedna transakce, silná konzistence); `search` by
    zůstal jen pro `/search/chapters` a reindex;
  - c) Mongo `$text` (zamítá #24: stemming a stop-slova nedávají „všechna slova jako podřetězec“, SRC-001).
- **Volba:** a. Index jen kapitol; modely se hledají podle názvu ve `listModels` (mishappfrontend#89), kvízy v M3
  v modulu `quizzes`. Přestavba (`reindexSearch`) prochází kapitoly přes veřejné API `chapters`, ne přehráním
  událostí (outbox zpracované záznamy maže). Index text kapitoly nečte z události (události nenesou obsah, T-B3-06),
  ale přes veřejné API `chapters`.
- **Proč:** ADR 0001 počítá se `search` jako s modulem, který se po v1 může vyčlenit (hledání napříč obsahem s
  úryvky, #53). Varianta b by logiku hledání rozdělila na dvě místa a pravidla normalizace (SRC-005) by žila v
  `chapters`. Konečná konzistence je tu levná: název kapitoly filtruje `chapters` sám, zpozdit se může jen hledání
  v obsahu, a index nikdy nerozhoduje o přístupu, takže zpoždění nemůže nic prozradit.
- **AS-05:** kapitola uložená před chvílí se podle **obsahu** najde až po doběhnutí konzumenta (obvykle do sekundy),
  podle **názvu** hned; smazaná nebo nepřístupná kapitola se neukáže nikdy, protože `chapters` id z indexu filtruje
  proti svým datům.
- **Otevřít znovu, když:** zpoždění indexu p95 > 5 s nebo uživatel nahlásí „uložená kapitola se nenajde“ opakovaně
  (pak b), nebo když přijde řazení podle relevance a úryvky (#53, pak samostatný vyhledávací engine).

### R27 – Kdo ví, kde se model používá

MOD-010 („Kde se model používá“, `409 MODEL_IN_USE` s výčtem), dopady zrušení publikování (#46).

- **Varianty:**
  - **a)** projekce použití v `models` plněná událostí `ChapterModelsChanged` (a `ChapterDeleted`; v M3
    `QuizModelsChanged`); smazání je podmíněný zápis „`not-in-use` při zápisu“ (rozhodnutí W7-B);
  - b) port v `models`, který implementuje `chapters` (a `quizzes`): synchronní dotaz při mazání, bez projekce, ale
    neatomický a s obrácenou závislostí přes DI;
  - c) kapitola reaguje na `ModelDeleted` (odebere model) – zamítnuto v #82 (smazání používaného modelu se blokuje).
- **Volba:** a. `ChapterModelsChanged` nese úplný seznam `modelIds`, název, stav a verzi kapitoly (`docs/events.md`),
  operace `getModelUsage` z projekce čte. Outbox pořadí nezaručuje ani v rámci agregátu (W7), proto projekce bere jen
  vyšší `version` a po `ChapterDeleted` (verze poslední + 1) nechá náhrobek, který opožděné změny zahodí; jinak by
  smazaná kapitola mohla model zablokovat navždy.
- **Proč:** jen projekce ve stejném modulu jako model dovolí rozhodnout smazání atomicky (podmínka v jednom zápisu),
  takže souběžné uložení kapitoly a smazání modelu nikdy neskončí kapitolou s modelem, o kterém `models` neví.
  Synchronní dotaz (b) mezi dotazem a smazáním okno nechává a `models` by záviselo na `chapters`, které už závisí
  na `models` (publikování kontroluje stav modelů).
- **AS-05:** „Kde se model používá“ může chvíli (do doběhnutí konzumenta) ukazovat předchozí stav; smazání se
  rozhoduje proti projekci při zápisu, takže zbylé okno souběhu (ms) skončí buď `409`, nebo smazaným modelem, který
  kapitola ukáže jako „Model teď není dostupný“, nikdy chybou.
- **Otevřít znovu, když:** kontrola projekce proti primárním datům (úloha nebo test v M2-14) najde rozdíl, nebo když se
  `chapters` a `models` vyčlení do samostatných služeb (pak projekce zůstane, ale přes Kafku, #16).

### R28 – Rozsah převodu formátů (#140)

- **Varianty:**
  - **a)** OBJ → GLB s kompresí **Meshopt** (dekodér ~10 kB v `@mish/3d-viewer`); textury zůstávají bezeztrátově, jak
    byly nahrané (JPG/PNG); KTX2 až v1.1 spolu s přepisem zvýraznění oblastí do shaderu; Draco ne; originál se
    uchová ke stažení;
  - b) KTX2 hned: zvýraznění do shaderu (maska zůstane PNG), transcoder Basis ve workeru s vlastním rozpočtem mimo
    250 kB;
  - c) v M2 bez převodu (OBJ i GLB se servírují, jak jsou).
- **Volba:** a.
- **Proč:** zvýraznění oblastí dnes čte pixely hlavní textury a masky na CPU (`TextureManager` → `getImageData`,
  `textureMask.worker`); GPU komprimovaná textura (KTX2) to neumožní a transcoder Basis by přetáhl rozpočet scény
  250 kB (dnes 219,5 kB). Draco má dekodér ~300 kB wasm, Meshopt stačí. Cíl „první zobrazení < 5 s“ prototyp splnil
  i s OBJ + JPG 12,9 MB (3,2 s), takže převod je zlepšení, ne podmínka zobrazení.
- **Otevřít znovu, když:** referenční model (nfr.md, ~20 MB) po převodu načítá déle než 5 s na „běžné síti“, nebo
  paměť GPU na mobilu nestačí (pak KTX2 s přepisem zvýraznění do shaderu).

### R29 – Kde běží převod

- **Varianty:**
  - **a)** krok `CONVERT` operace `model-processing` ve frontě (ADR 0004 R17), výpočet ve `worker_threads` uvnitř app
    (souběh 1, `resourceLimits`, timeout); jen JS/wasm nástroje (`@gltf-transform/*`, `meshoptimizer`, převod OBJ),
    žádné nativní binárky v image;
  - b) samostatný kontejner `worker` ze stejného image (sedmá komponenta; zásady ji dovolují jen s důkazem z k6);
  - c) v hlavním vlákně app.
- **Volba:** a.
- **Proč:** jedno vlákno navíc s limitem paměti oddělí převod od obsluhy požadavků (bulkhead AS-02) bez nové komponenty
  (ADR 0001). Hlavní vlákno (c) by blokovalo event loop pro všechny. Nativní binárky by rozšířily image a plochu
  pro zranitelnosti (trivy).
- **Otevřít znovu, když:** p95 odezvy API během převodu přesáhne dvojnásobek klidového stavu **a zároveň 100 ms**
  (upřesnění uživatele 29. 11. 2026: samotný poměr u jednotek milisekund nic neříká); pak b. Změřeno v M2-12
  (150MB OBJ, `GET /api/health/live` během převodu): p95 9 ms proti 2 ms v klidu, nejhůř 12 ms, tedy hluboko pod
  spouštěčem.

### R30 – Tvar nahrávání (#44, #86)

Závazné desky MAntivir a MStavy2 ukazují stav kontroly u každého souboru a „Zkusit znovu“ u jednoho souboru.

- **Varianty:**
  - **a)** nahrání **po souborech** do odkládací oblasti: `POST /models/uploads` (každý soubor `202` + krátká operace
    `file-check`: velikost, typ podle obsahu, `VIRUS_SCAN`); model se pak vytvoří nebo upraví z id čistých souborů
    (`202` `model-processing`: CSV, textury, oblasti, převod); osiřelé soubory uklidí `CleanupRegistry` (AS-06);
  - b) kontrakt M0: jeden multipart `createModel`/`updateModel` s `202`; stavy souborů jen z průběhu operace; kontrola
    až po „Uložit“, infikovaný soubor = nahrát vše znovu (odchylka od desek);
  - c) obnovitelné nahrávání (tus).
- **Volba:** a. Kontrakt: `uploadModelFile` (`multipart` s jedním souborem, povinný `Idempotency-Key`, `413
  FILE_TOO_LARGE`), výsledek `FileCheckResult` (`uploadId`, `fileType` podle obsahu, `expiresAt`) v `result`
  operace; `createModel` a `updateModel` berou JSON se stromem `uploadId`; soubor, jehož kontrola běží, je
  `409 FILE_SCAN_PENDING`. Matice: akce `model.upload-file` (učitel, správce).
- **Proč:** jen a splní desky (stav a opakování po souborech) a učitel se o infikovaném nebo chybném souboru dozví
  hned, ne až po nahrání 150 MB všeho najednou. Cena: o dvě operace víc v kontraktu a zhruba M práce v M2-4. tus (c)
  přidává protokol a server navíc a obnovu přerušeného nahrávání plán odkládá do v1.1 (komentář F22).
- **AS-05:** stav souboru je stav jeho operace `file-check` (SSE); model vytvořený z čistých souborů je do konce
  `model-processing` koncept „zpracovává se“ (`processingState: processing`) a nejde publikovat (`MODEL_PROCESSING`).
- **Otevřít znovu, když:** učitelé nahlásí přerušená nahrávání velkých souborů (pak c ve v1.1), nebo limit `upload`
  v nginx (přepočítaný pro po-souborové nahrávání v M2-4) začne odmítat běžné modely.

### R31 – Karanténa a výpadek clamd (#86)

- **Varianty:**
  - **a)** fail-closed bez karantény: infikovaný soubor se hned smaže, operace `failed` s `MALWARE_DETECTED`
    (`params.fileName`), audit `mish.audit` se sha256 a signaturou (učitel signaturu nevidí); nad limit
    `FILE_TOO_LARGE`; výpadek clamd = opakování s backoffem (AS-07), model zůstane konceptem „kontroluje se“ a nejde
    publikovat (`FILE_SCAN_PENDING`);
  - b) karanténní kolekce na N dní pro správce (malware na disku, obrazovka pro správce chybí).
- **Volba:** a, upřesněná kontraktem R30: stav „kontroluje se“ má **soubor** (operace `file-check`), ne model. Model
  vzniká až ze zkontrolovaných souborů, takže při výpadku clamd model vůbec nevznikne: `createModel` (i `updateModel`
  s `files`) se souborem, jehož kontrola neskončila, vrátí `409 FILE_SCAN_PENDING`. Test M2-4 „zastavený clamd →
  model zůstává koncept a `publish` vrátí `FILE_SCAN_PENDING`“ tím nahrazuje: zastavený clamd → `file-check` zůstane
  `running` (opakuje se) a `createModel` s jeho `uploadId` vrátí `409 FILE_SCAN_PENDING`. Publikování modelu, jehož
  `model-processing` (CSV, textury, převod) ještě běží, vrací samostatný kód `409 MODEL_PROCESSING`, aby UI neříkalo,
  že čeká kontrola souborů.
- **Proč:** karanténa drží škodlivý soubor na serveru a potřebuje obrazovku i proces pro správce, které ve v1 nejsou;
  pro rozhodnutí o falešném nálezu stačí audit se sha256 a signaturou. Fail-closed je podmínka D3: nezkontrolovaný
  soubor se nepoužije.
- **Otevřít znovu, když:** clamd odmítne legitimní model víc než jednou za měsíc (falešný nález, `AlertExceedsMax`,
  `MaxScanTime`), a správce tak potřebuje soubor prozkoumat (pak b).

### R32 – Výběr nového vlastníka (#113)

- **Varianty:**
  - **a)** známí uživatelé: modul `users` zapisuje při přihlášeném požadavku (nejvýš jednou za 15 minut) `sub`,
    jméno, role a `lastSeen`; správce vybírá z učitelů, kteří se aspoň jednou přihlásili; stejná data dají jména
    autorů ve výpisech; výmaz s #110;
  - b) servisní účet Keycloaku s jemnými oprávněními (seznam členů `MISH-ucitele`); tajemství v app, Admin API v
    analýze hrozeb;
  - c) správce zadá login nebo e-mail a server ho ověří v Keycloaku (potřebuje b).
- **Volba:** a. Kontrakt `users.yaml` (`listUsers?role=teacher&q=`, jen `admin`, akce `user.read-teachers`),
  `changeModelOwner` a `changeChapterOwner` (`OwnerChange`, nový vlastník musí být známý učitel, jinak `422`
  `OWNER_NOT_TEACHER`). Realm dostal druhou učitelku `dana`, aby šlo D1 testovat učitel proti učiteli.
- **Proč:** app nedrží žádné tajemství pro Admin API Keycloaku a nemá oprávnění číst cizí účty (menší plocha útoku,
  threat model); data, která modul drží, by app stejně měla v tokenech. Omezení „učitel se musel aspoň jednou
  přihlásit“ je pro předání obsahu přijatelné: předává se obsah učiteli, který s MISH pracuje.
- **AS-05:** učitel, který se ještě nepřihlásil, ve výběru není a UI řekne proč; změna role se projeví při jeho dalším
  přihlášení (do té doby seznam ukazuje roli z posledního tokenu; server roli při změně vlastníka ověří znovu ze
  záznamu).
- **Otevřít znovu, když:** správce potřebuje předat obsah učiteli, který se ještě nepřihlásil, častěji než jednou za
  semestr, nebo přijde synchronizace uživatelů z Moodlu (#121); pak b.

### R33 – Nástroje Editor.js ve v1 (#25)

Starý `editorjs-init.ts` zapojuje 15 nástrojů; čtyři balíčky z `package.json` nepoužívá.

- **Varianty:**
  - **a)** v1: `paragraph`, `header`, `list`, `quote`, `table`, `code`, `underline`, `strikethrough`, `hyperlink`
    (vlastní inline nástroj s kontrolou URL), `textureColorLinkTool` (odkaz na oblast, TS), `image` (base64 s limitem
    a **povinným popisem** pro odečítač, #49; soubory #51 ve v1.1), `undo`; vypustit linkTool (náhled stahuje server →
    SSRF), textStyle (barva a velikost písma porušují kontrast), import Markdownu (později), nepoužité `attaches`,
    `checklist`, `text-color`, `@coolbytes/editorjs-link`;
  - b) přenést všech ~15;
  - c) minimum (paragraph, header, list, odkaz na oblast), zbytek později.
- **Volba:** a. Schéma bloků v1 drží `@mish/content` (M2-2); kontrakt kapitoly nese obsah jako objekt
  `ChapterContent` s bloky a stabilním `id` bloku, neznámý blok je `422 CONTENT_INVALID`. Import z Moodlu převádí
  do stejných bloků (M2-11); do **nové** kapitoly ve v1 (F14), do existující po v1 (#52).
- **Proč:** každý nástroj je schéma, sanitizace, renderer a test; nástroje, které otevírají SSRF nebo porušují
  přístupnost, by se musely zabezpečit, ne jen převzít. Minimum (c) by ztratilo tabulky a citace, které kapitoly
  starého systému používají.
- **Otevřít znovu, když:** učitelé po spuštění v1 požádají o vypuštěný nástroj (issue), nebo přijde #51 (obrázky
  jako soubory).

### R34 – Zobrazení kapitoly studentovi

- **Varianty:**
  - **a)** vlastní React renderer bloků ze sdíleného `@mish/content` (bez Editor.js u studenta, bez
    `dangerouslySetInnerHTML`, inline HTML přes whitelist); Editor.js jen v editoru (líně načtený);
  - b) Editor.js v režimu `readOnly`.
- **Volba:** a.
- **Proč:** Editor.js u studenta by stahoval kód editoru na každé routě kapitoly (rozpočet 350 kB) a jeho vykreslení
  vkládá HTML přímo do DOM; vlastní renderer dovolí lint `react/no-danger` bez výjimky a jeden whitelist pro server
  (při uložení a importu) i klienta (riziko XSS přes obsah kapitoly, plán M2 §5).
- **Otevřít znovu, když:** renderer a editor se rozejdou ve vzhledu nebo chování u víc než dvou nástrojů (chyby
  „v editoru vypadá jinak“), nebo nový nástroj bude dražší dopsat do rendereru než převzít readOnly.

### R35 – Vidí učitel cizí koncept kapitoly? (Q10)

- **Varianty:**
  - **a)** každý učitel vidí všechny kapitoly včetně konceptů; upravuje jen vlastník a správce (D1);
  - b) jen vlastník a správce; ostatní učitelé jako studenti přes zpřístupnění (ADR 0003 pravidlo 4).
- **Volba:** a. Matice: `chapter.read-others` pro `teacher` `allow` (dřív `undecided`); otázka Q10 zůstává otevřená
  pro kurzy (v1.1) a kvízy (M3).
- **Proč:** sedí s `model.read-draft` (učitel vidí koncepty modelů), s filtrem Autor/Stav na desce Filtry a s #47
  („koncept vidí učitelé“). Učitelé jednoho pracoviště si obsah navzájem přebírají; b by vyžadovala zpřístupnění
  i mezi kolegy, na které ve v1 nejsou obrazovky (#120 v1.1).
- **Otevřít znovu, když:** učitel požádá, aby jeho rozpracované kapitoly kolegové neviděli (soukromé koncepty), nebo
  MISH začne používat víc pracovišť v jedné instanci.

### R36 – Ověřuje i `DELETE` verzi? (Q8)

- **Varianty:** **a)** ano: `?version=` u `deleteModel` a `deleteChapter`, při neshodě `409 VERSION_CONFLICT`
  (stejný mechanismus jako F18); b) ne.
- **Volba:** a. Parametr `DeleteVersion` je povinný; matice Q8 je uzavřená.
- **Proč:** smazání je nevratné; uživatel nemá smazat kapitolu, kterou mezitím někdo upravil, aniž by změnu viděl.
  Mechanismus už existuje (F18), cena je jeden parametr.
- **Otevřít znovu, když:** přijde hromadné mazání z výpisu, kde UI verzi každé položky nemá (pak verze ve výpisu, nebo
  výjimka zapsaná zde).

### R37 – Kde žije dokumentace (#60)

- **Varianty:** **a)** líně načítaná routa **shellu** (mimo 80 kB vstupu shellu), obsah jako statický JSON bloků v repu
  převedený skriptem z `documentation_cs.json` (obrázky jako soubory), vykreslený rendererem z R34; b) nový remote
  `docs`; c) Markdown a renderer Markdownu.
- **Volba:** a.
- **Proč:** úprava návodů v aplikaci je po v1 (komentář F15), takže modul a databáze nejsou potřeba; remote (b) by
  přidal build a `remoteEntry` kvůli statickému obsahu. Jeden formát bloků a jeden renderer pro kapitoly i návody
  znamená jednu sanitizaci. Starý `documentation_cs.json` má 25 MB kvůli base64 obrázkům, proto se obrázky vyjmou
  do souborů.
- **Otevřít znovu, když:** přijde úprava návodů v aplikaci (po v1), nebo návody přerostou 2 MB JSON bez obrázků.
- **Dodatek 30. 11. 2026 (rozhodnutí uživatele, M2-14a):** statický soubor si stáhne každý, kdo zná adresu, a filtr
  rolí v prohlížeči jen skrývá. Proto statické soubory shellu zůstávají jen **veřejným** návodům (bez rolí, DOC-002).
  **Návody pro role** (DOC-003) a jejich obrázky leží v úložišti app (`apps/api/guides/`, součást obrazu app) a vydává
  je malý modul `docs` po kontrole matice (`documentation.read` / `documentation.read-other-roles`,
  [`docs/api/docs.yaml`](../api/docs.yaml)): návod jiné role je 404 jako neexistující, bez tokenu 401 (AUTH-017).
  Databáze ani úprava v aplikaci nepřibývá; formát bloků, renderer a líná routa zůstávají, shell spojí veřejný manifest
  s výpisem z API. Věta „modul a databáze nejsou potřeba“ tím platí jen pro veřejné návody.

### R38 – `csvContent` ve výpisu (#85)

- **Varianty:** **a)** jen v detailu (`getModel`, `listModelsByIds`); b) ponechat i ve výpisu.
- **Volba:** a. `QuickTexture` je bez `csvContent`, detail má `Texture` s ním.
- **Proč:** výpis CSV nezobrazuje (deska Výpis modelů) a s CSV by každá stránka nesla anotace všech textur.
- **Otevřít znovu, když:** výpis potřebuje údaj z CSV (např. počet oblastí); pak se přidá odvozené pole, ne celé CSV.

### R39 – „Další kapitola“ bez pořadí (#48)

- **Varianty:** **a)** v M2 vynechat (dole jen Předchozí/Další podkapitola a „Zpět na výpis“), pořadí přijde s kurzem
  (#119, #120 v1.1); b) dočasně podle názvu; c) globální pořadí kapitol hned (deska 7).
- **Volba:** a.
- **Proč:** pořadí patří kurzu (ADR 0003); dočasné pořadí podle názvu (b) by si studenti osvojili a kurz by ho pak
  změnil, globální pořadí (c) by po kurzech zůstalo jako druhý zdroj pravdy.
- **Otevřít znovu, když:** kurzy (#120) se posunou za v1.1, nebo pilotní učitelé nahlásí navigaci mezi kapitolami
  jako blokující.

## Zvažované varianty

Varianty jsou u každého rozhodnutí výše. Společně se nezvolil přístup „server skládá vše“ (R25 c, R27 b, R32 b/c):
méně požadavků z prohlížeče, ale moduly by o sobě věděly víc, než dovoluje ADR 0001, a app by potřebovala tajemství
pro Admin API Keycloaku.

## Důsledky

- **Kontrakty** (M2-1): `model.yaml` (stav, publikování, nahrávání po souborech, `listModelsByIds`, `getModelUsage`,
  `changeModelOwner`, `?version=`, bez `isAdvanced` a bez `csvContent` ve výpisu), `chapter.yaml` (bez `models` a
  `quizzes`, `mainModelId` + `subchapterModels`, obsah jako objekt bloků, `publishChapter`/`unpublishChapter`,
  `changeChapterOwner`, `?version=`, import z Moodlu se souhrnem), `search.yaml` (popis R26), nový `users.yaml`,
  `common.yaml` (`file-check`, nové `ProblemCode`, `result` operace). Generovaný `@mish/api-client` má nový vstup
  `@mish/api-client/users`.
- **Matice:** Q8 a Q10 (pro kapitoly) uzavřené, nové akce `model.upload-file`, `model.read-usage`,
  `user.read-teachers`; `*.publish-*` a `*.change-owner` mají operace.
- **Katalog:** CH-004, CH-011, CH-013 až CH-020, CH-027, MOD-005, SRC-005, AUTH-024 přepsané, nové AUTH-025;
  otevřené otázky 7 a 8 uzavřené, 9 pro modely; nové CH-029 (nejvýš 20 modelů). Pravidlo AUTH-025 hlídá Spectral
  (`mish-student-no-answer-key`) podle značky `x-mish-answer-key` i podle jména.
- **Události:** katalog [`docs/events.md`](../events.md) s obálkou AS-03 a tabulkou AS-05.
- **Rozpočty:** R28 a R34 drží scénu pod 250 kB a routu kapitoly bez Editor.js; R37 drží vstup shellu pod 80 kB.
- **Přijímáme:** dvě projekce s konečnou konzistencí (index hledání, použití modelu) a jednu poloprojekci (známí
  uživatelé); dva požadavky na detail kapitoly; omezení výběru vlastníka na přihlášené učitele.

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá s ADR 0001 (vyčlenění služeb, Kafka): R25–R27 předpokládají
moduly v jednom procesu a outbox v Mongu.

## Zbývá

- [ ] M2-2: R33, R34 (`@mish/content`: schéma bloků, sanitizace, `extractText`, renderer).
- [ ] M2-4: R27 (projekce použití, podmíněné smazání), R30, R31, R38 v modulu `models`; nginx pro nahrávání.
- [ ] M2-5: R25, R35, R36 v modulu `chapters`; události podle `docs/events.md`.
- [ ] M2-6, M2-12: R28, R29. M2-9: R26, R32. M2-8: R39. M2-13: R37.
- [ ] M2-14: kontrola projekce použití proti primárním datům (spouštěč R27) a perf routy kapitoly (spouštěč R25).

## Odkazy

- Plán M2 (28. 11. 2026): §1 závazný výklad issues, §2 doporučení R25–R39, §7 rozhodnutí uživatele.
- Issues: #22, #23, #24, #25, #43, #44, #46, #47, #48, #50, #52, #60, #73, #74, #82, #84, #85, #86, #91, #113,
  #115, #119, #120, #140.
- [Kontrakty](../api/README.md), [matice](../security/README.md), [katalog pravidel](../domain-rules.md),
  [katalog událostí](../events.md), [vývojové zásady](../development-guidelines.md) AS-01 až AS-07.

## Dodatek v1.1 ([ADR 0007](0007-rozsireni-v11.md))

Text výše se nemění; v1.1 ho upřesňuje takto:

- **R33 – obrázky jako soubory (R58):** blok `image` nese od v1.1 `file.imageId` (GridFS v modulu `chapters`) místo
  data URL; nahrání s ověřením typu, rozměrů a antivirem, přístup přes kapitolu, migrace uložených data URL, limit
  dokumentu kapitoly 2 MiB. *(2. 12. 2026, #234 T4: migrace ani převod data URL při uložení nejsou, data URL se odmítne, viz ADR 0007 R58.)*
- **R28 – KTX2 je po v1 (R66):** převod textur do KTX2 a zvýraznění oblastí v shaderu se ve v1.1 nedělá; spouštěč
  p75 prvního zobrazení modelu > 3 s nebo textury > 8k v pilotu.
