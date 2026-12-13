# 0007 – Rozšíření v1.1

- **Stav:** přijato
- **Datum:** 2026-12-01, dodatek 2026-12-02 z [ADR 0008](0008-analytika-uceni.md), dodatek 2026-12-13 z
  [ADR 0009](0009-po-v1.md)
- **Issue:** milník v1.1 „Rozšíření nad paritu“: #63, #67, #88, #51, #42, #120, #137, #160, #135 (epic #22);
  rozhodnutí uživatele 1. 12. 2026 v plánu v1.1 (R54–R68, všechna doporučení, varianta a)
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, outbox), [0003](0003-kurzy-a-pristup.md)
  (přístup na kapitole, kurz jen seskupení), [0005](0005-obsah-v1.md) (R25 skládání v UI, R27, R28, R33, R35),
  [0006](0006-kvizy-v1.md) (R43 snímek modelu v pokusu, R44 čas, R48 průběžné ukládání), rozhodnutí M0
  [D1–D8](README.md#rozhodnutí-m0), [vývojové zásady](../development-guidelines.md) (AS-01 až AS-07, AR-03)

## Kontext

Po M3 má MISH paritu se starým systémem a kvízy. Milník v1.1 přidává to, co je malé a navazuje na hotový kód:
přehled po přihlášení, návrat do rozdělané práce, postup čtení, obrázky jako soubory, offline kvíz v rozumném
rozsahu, skupiny se zpřístupněním kapitol a ochranu výsledků při úpravě modelu. Velké části issues (#120 kurzy,
#42 verze oblastí, #160 KTX2, #135 Terraform) dostaly menší řez, protože by milník protáhly nebo závisí na hostingu
a univerzitní identitě (M4).

Rozhodnutí tvoří **kontrakt** (`docs/api/*.yaml`, matice, katalog událostí a pravidel), na kterém ve vlnách 2–4
souběžně staví položky V11-4, V11-5, V11-7, V11-9 a V11-10. Doporučení R54–R68 sestavil plánovací agent (PLAN-V11,
„Rozhodnutí ke schválení“), uživatel je 1. 12. 2026 všechna přijal (varianta a). Tento záznam je zapisuje
s variantami, volbou, důvodem a spouštěčem, kdy je otevřít znovu.

## Rozhodnutí

| R | Otázka | Volba | Implementuje |
|---|---|---|---|
| [R54](#r54--kde-bude-přehled-63) | kde bude přehled | nová stránka shellu **`/prehled`**, `/` zůstává veřejná | V11-10 |
| [R55](#r55--odkud-bere-přehled-data-63) | data přehledu | **UI z existujících výpisů** (≤ 8 volání) + `listMyAttempts`, `hasIssues` | V11-1, V11-10 |
| [R56](#r56--jak-ukládat-postup-čtení-88) | postup čtení | modul `chapters`, kolekce `chapter_reading`, `PUT`/`GET` postupu | V11-1, V11-4 |
| [R57](#r57--kam-ukládat-rozepsanou-verzi-editoru-67) | rozepsaná verze editoru | **IndexedDB** v prohlížeči, klíč s `sub`, 7 dní | V11-2 |
| [R58](#r58--kam-ukládat-obrázky-kapitol-51) | obrázky kapitol | **GridFS** v `chapters`, zmenšení v prohlížeči, ověření na serveru, migrace | V11-1, V11-5, V11-6 |
| [R59](#r59--interní-odkazy-51) | interní odkazy | **relativní odkaz** z dialogu výběru, ověří Kontrola | V11-6 |
| [R60](#r60--rozsah-kurzů-a-skupin-120) | kurzy a skupiny | **skupiny + zpřístupnění skupině + UI + kód**; kurzy po v1.1 | V11-1, V11-7, V11-8 |
| [R61](#r61--koho-smí-učitel-přidat-do-skupiny-a-čí-skupiny-vidí-120) | skupiny učitele | **jen své skupiny** (Q14 B), přidává **známé uživatele** | V11-1, V11-7 |
| [R62](#r62--kód-pro-zápis-120) | kód pro zápis | kód **skupiny**, 8 znaků, platnost, 10 neúspěchů/h | V11-1, V11-7 |
| [R63](#r63--rozsah-úpravy-používaného-modelu-42) | úprava používaného modelu | **ochrana výsledků (R64) + dialog dopadů**; verze oblastí po v1.1 | V11-1, V11-9 |
| [R64](#r64--staré-soubory-po-náhradě-modelu-42) | staré soubory modelu | **neuvolnit strom používaný kvízem** (`previousTrees`) | V11-9 |
| [R65](#r65--offline-kvíz-137) | offline kvíz | odpovědi i v **IndexedDB**, server beze změny | V11-3 |
| [R66](#r66--ktx2-a-zvýraznění-v-shaderu-160) | KTX2 a shader | **ne**, „Po v1“ se spouštěčem | – |
| [R67](#r67--terraform-135) | Terraform | **ne, počkat na M4** | – |
| [R68](#r68--zápis-a-testovací-data) | zápis a testovací data | toto ADR, pravidla v existujících prefixech, persona **`erik`** | V11-1, V11-7 |

Kromě R54–R68 tu jsou tři zápisy tvaru, které z rozhodnutí plynou a nejsou samostatnou otázkou:
[kontrakty dopředu](#kontrakty-dopředu-fail-closed), [hledání studentů jako samostatná
operace](#hledání-studentů-jako-samostatná-operace) a [smazání skupiny přes `GroupDeleted`](#smazání-skupiny-přes-groupdeleted).

### R54 – Kde bude přehled (#63)

- **Varianty:** **a)** nová stránka shellu `/prehled` (líný chunk), po přihlášení se jde sem, odkaz „Přehled“
  v hlavičce, `/` zůstává veřejná předrenderovaná úvodní stránka; b) přehled přímo na `/` pro přihlášené; c) přehled
  v remotu `chapters`.
- **Volba:** a.
- **Proč:** úvodní stránka je předrenderovaná bez JS (VO-06, `landing/prerender.tsx`); přehled na `/` by ji musel po
  obnovení relace vyměnit (záblesk, CLS, složitější prerender). Přehled skládá data z více modulů, takže patří
  shellu, ne jednomu remotu.
- **Otevřít znovu, když:** pilot ukáže, že uživatelé začínají vždy přes `/` → b.

### R55 – Odkud bere přehled data (#63)

- **Varianty:** **a)** UI skládá přehled z existujících výpisů s pevným počtem volání (≤ 8), backend přidá jen
  `listMyAttempts?state=in-progress` (`GET /attempts/mine`) a `listQuizzes?hasIssues=true`; rozbité odkazy na oblasti
  v kapitolách jen přes kvízy; b) souhrnný endpoint `/dashboard` (porušuje hranice modulů, ADR 0001); c) b + nová
  projekce kapitol s rozbitými odkazy.
- **Volba:** a. `listMyAttempts` je nová operace, ne rozšíření `getQuizAttemptState`: stav jednoho kvízu a výpis
  napříč kvízy mají jiný tvar i filtr (ASM-065). `hasIssues` počítá `issues` stejně jako `getQuiz` (QZ-047) a vrací
  jen vlastní kvízy (správce všechny) – explicitní vlastník, protože učitel vidí všechny kvízy (Q10 A).
- **Proč:** každý blok přehledu načítá zvlášť, selhání jednoho stránku neshodí; limit volání drží LCP < 2,5 s.
- **Otevřít znovu, když:** přehled potřebuje > 8 volání nebo p75 LCP `/prehled` > 2,5 s → souhrnný endpoint v jednom
  modulu (ne napříč).

### R56 – Jak ukládat postup čtení (#88)

- **Varianty:** **a)** modul `chapters`, kolekce `chapter_reading` (uživatel × kapitola: poslední podkapitola,
  přečtené id ≤ 500, poslední návštěva), `PUT /chapters/{id}/reading-progress` (sjednocení, idempotentní), `GET` téhož
  a `GET /chapters/reading-progress` (rozečtené, stránkované); přečteno = doscrollováno na konec podkapitoly; výmaz
  přes `erase(sub)`; b) jen v prohlížeči (`localStorage`, bez druhého zařízení a přehledu); c) učební události pro
  analytiku (po v1).
- **Volba:** a. Zápis je jeden podmíněný `$set`/`$addToSet` a nic dalšího nevolá; klient posílá nejvýš 1 zápis za
  10 s na kapitolu. Postup je vždy jen vlastní (žádná operace nečte cizí postup, učitel ho nevidí). Čtení postupu
  nemění přístup: kapitola, kterou student už číst nesmí, je `404` a výpis rozečtených ji vynechá (stejný filtr jako
  `listChapters`, akce `chapter.reading-progress` + `chapter.reading-progress-hidden`). Pravidla CH-030 až CH-032.
- **Proč:** postup má fungovat i na druhém zařízení a v přehledu; jde o provozní data, ne analytiku (ADR 0001, #5).
- **Otevřít znovu, když:** analytika (po v1) chce historii → outbox událost, ne druhá kolekce.

### R57 – Kam ukládat rozepsanou verzi editoru (#67)

- **Varianty:** **a)** IndexedDB v prohlížeči, klíč (uživatel, entita nebo „nová“, verze serveru), zápis každých 5 s
  při změně, nabídka „Obnovit rozepsanou verzi z …“ jen když je novější než serverová, smazání po uložení, při
  odhlášení a po 7 dnech; jen editor kapitoly a kvízu; b) `localStorage` (5 MB nestačí kapitole s obrázky); c) jen
  „Uložit jako koncept“ bez lokální verze.
- **Volba:** a. Klíč s `sub` brání tomu, aby jiný uživatel na stejném počítači dostal nabídku obnovení (S11); tokeny
  se do IndexedDB nikdy neukládají. Dialog odchodu dostane volbu „Uložit jako koncept“ (NAV-006, NAV-007).
- **Proč:** zavřený editor bez uložení dnes znamená ztrátu práce; server se nemění.
- **Otevřít znovu, když:** učitelé hlásí ztrátu práce i s lokální verzí → ukládání konceptu na server.

### R58 – Kam ukládat obrázky kapitol (#51)

- **Varianty:** **a)** GridFS v modulu `chapters` (stejné úložiště jako modely, žádná nová infrastruktura), nahrání
  ≤ 5 MB PNG/JPEG/WebP, prohlížeč zmenší na ≤ 2560 px a překóduje, server ověří a odstraní metadata, antivir clamd;
  obrázek smí číst ten, kdo smí číst některou kapitolu, která ho používá; nepoužité smaže úklid; migrace base64 →
  soubory; b) objektové úložiště S3/MinIO (nová komponenta, hosting neznámý – M4); c) base64 dál, jen komprese.
- **Volba:** a. Kontrakt: `uploadChapterImage` (synchronně: typ podle obsahu, rozměry z hlavičky ≤ 8192 × 8192 před
  dekódováním, clamd, vyříznutí metadat), `getChapterImage` (`404` bez přístupu, `ETag`, `nosniff`); blok `image`
  nese `file.imageId`, rozměry a povinný `alt`, a ukládající musí k `imageId` mít přístup (vlastní nepoužitý obrázek
  nebo obrázek z kapitoly, kterou smí číst – jinak by šlo cizí rozpracovaný obrázek zveřejnit podle uhodnutého id,
  DEVCR-V11-1 M3); limit dokumentu kapitoly 16 MiB → 2 MiB. Obrázek, který ještě žádná
  kapitola nepoužívá, čte jen ten, kdo ho nahrál (editor před uložením). Nové kódy `IMAGE_INVALID`,
  `IMAGE_TOO_LARGE` (rozměry); velikost nad 5 MB je dosavadní `FILE_TOO_LARGE`. Pravidla FILE-023 až FILE-027,
  CH-033, DATA-005.

  **Dodatek 2. 12. 2026 (#234 T4, rozhodl uživatel):** aplikace nikdy neběžela a nemá data (D8), downgrade se nikdy
  nebude dělat, proto migrace base64 → soubory (DATA-005, včetně `down()` a kroku v runbooku) i serverový převod data
  URL při uložení kapitoly (přechodná cesta do V11-6) zmizely. Blok `image` s data URL server odmítne
  (`422 CONTENT_INVALID`, `params.reason` `image-data-url`); obrázek se vždy nejdřív nahraje (`uploadChapterImage`).
  Text výše zůstává jako historie rozhodnutí.
- **Proč:** zmenšení v prohlížeči se vyhne nativní závislosti (`sharp`/libvips) v obrazu app i nálezům trivy;
  server bez dekódování ověří hlavičku a vyřízne metadata (JPEG APPn, PNG `tEXt`/`eXIf`, WebP `EXIF`/`XMP`) – uzavírá
  T-M2-R10 pro obrázky kapitol. Čtečka stahuje obrázek s tokenem a ukáže ho jako `blob:` (CSP to už dovoluje).
- **Otevřít znovu, když:** učitelé nahrávají obrázky z jiných klientů než editoru (API) → serverové zmenšení.

### R59 – Interní odkazy (#51)

- **Varianty:** **a)** běžný relativní odkaz (`/chapters/{id}` …, sanitizace ho už pouští) vložený z dialogu výběru
  cíle, Kontrola v editoru ověří, že cíl existuje, čtečka ho otevře bez načtení stránky; b) nový typ značky s id
  cíle; c) odložit.
- **Volba:** a (CH-035). Kontrakt se nemění.
- **Proč:** nejmenší změna schématu obsahu a sanitizace.
- **Otevřít znovu, když:** se mění cesty remotů (relativní odkaz se rozbije; Kontrola to ukáže) → b.

### R60 – Rozsah kurzů a skupin (#120)

- **Varianty:** **a)** skupiny + zpřístupnění kapitoly skupině + UI zpřístupnění + zápis kódem; kurzy (pořadí,
  „Další kapitola“, Moje kurzy, hromadné zpřístupnění, výsledky podle kurzu) jako nová issue; b) celé #120 (XL,
  Q10, Q12, Q13, Q15); c) jen UI zpřístupnění pro studenty a „všem“.
- **Volba:** a. Modul `courses` implementuje jen `/groups/**` (V11-7); operace kurzů a zápisů zůstávají v
  `course.yaml` s `x-mish-status: planned` „po v1.1“, matice je drží beze změny (Q10, Q13, Q15 otevřené pro kurzy,
  Q12 odložená). Zpřístupnění kapitoly skupině (`target.type: group`, dnes fail closed) platí pro aktuální členy;
  členství se čte při každém požadavku (CRS-016, S6). Pravidla CRS-014 až CRS-020.
- **Proč:** skupiny splní DoD #120 (skupina vidí, jiný student ne, kód) bez kurzů; kurz je seskupení a zkratka
  (ADR 0003 pravidlo 5), takže ho jde přidat později bez změny přístupu.
- **Otevřít znovu, když:** pilot (M4) chce navigaci v kurzu nebo výsledky podle kurzu.

### R61 – Koho smí učitel přidat do skupiny a čí skupiny vidí (#120)

- **Varianty:** **a)** učitel vidí jen své skupiny (Q14 B), správce všechny; přidává známé uživatele (aspoň jednou
  přihlášené) hledáním podle jména nebo loginu (≥ 3 znaky, max 20 výsledků, akce `user.read-students`, `users` začne
  ukládat `preferred_username`); ostatní se zapíší kódem; b) učitel vidí všechny skupiny (Q14 A); c) přidávání jen
  kódem, bez hledání.
- **Volba:** a. **Q14 uzavřená (B):** `group.read-others` pro učitele `deny` s `404` (cizí skupina neprozradí, že
  existuje, CRS-019, S4). Přidat do skupiny jde jen známého uživatele (`USER_UNKNOWN`, CRS-015). Hledání je
  [samostatná operace](#hledání-studentů-jako-samostatná-operace) `searchStudents` (AUTH-026).
- **Proč:** jména studentů už učitel vidí ve výsledcích svých kvízů; hledání je omezené a nevrací e-mail ani role (S7).
- **Otevřít znovu, když:** pověřenec pro ochranu osobních údajů (M4, #110) hledání zakáže → c.

### R62 – Kód pro zápis (#120)

- **Varianty:** **a)** kód patří skupině: 8 znaků bez zaměnitelných (≈ 40 bitů), platnost od–do, vlastník ho
  vygeneruje znovu nebo vypne; `POST /groups/join {code}` přidá přihlášeného (`manual`); limit 10 neúspěšných pokusů
  za hodinu na uživatele, pak `429`; audit `group.join`; b) kód kurzu (potřebuje kurzy); c) bez kódu.
- **Volba:** a. Server drží jen klíčovaný hash kódu (HMAC-SHA-256 s tajemstvím aplikace, unikátní index; prostý hash
  40 bitů by z výpisu databáze šel uhodnout hrubou silou), kód je v odpovědi jen při vygenerování a nikdy v logu ani
  auditu; nový kód zneplatní starý. Skupina má nejvýš 2000 členů: platný kód plné skupiny je `422 GROUP_FULL` a do
  limitu pokusů se nepočítá; název skupiny 1–200 znaků, popis do 2000 (DEVCR-V11-1 M2). Neplatný, prošlý, vypnutý i neexistující kód je stejné `422 JOIN_CODE_INVALID`; po limitu
  `429 TOO_MANY_ATTEMPTS` s `Retry-After` (CRS-017, CRS-018, S5). Kód se ověřuje v modulu po oprávnění, ne podmínkou
  matice: je v těle a skupinu teprve hledá (dřívější podmínka `join-code-valid` zanikla). Limit drží aplikace,
  nginx se nemění.
- **Proč:** 40 bitů a 10 pokusů za hodinu = hádání nereálné; kód nedává přístup sám, jen členství ve skupině, kterou
  učitel vědomě zpřístupnil.
- **Otevřít znovu, když:** kódy kolují mimo kurz → kratší výchozí platnost.

### R63 – Rozsah úpravy používaného modelu (#42)

- **Varianty:** **a)** ochrana výsledků a pokusů (R64) + dialog dopadů před uložením náhrady/CSV s výčtem dotčených
  otázek a odkazů; uložení nechá otázky „k opravě“ v Kontrole (`issues`); verze a trvalá id oblastí jako nová issue;
  b) celé #42 (`areaId` v kvízech, obsahu kapitol a pokusech, migrace tří modulů); c) jen R64.
- **Volba:** a. Kontrakt: `previewModelImpact` (`POST /models/{modelId}/impact`, tělo = navržený strom `files`
  jako v `updateModel`), odpověď vyjmenuje kvízy s čísly otázek a důvodem (`TEXTURE_REMOVED`, `AREA_REMOVED`)
  a kapitoly s počtem odkazů na oblast – bez znění otázek a bez barvy správné oblasti. Jen vlastník a správce
  (`model.preview-impact`). Pravidla MOD-019.
- **Proč:** učitel dnes rozbije kvíz náhradou modelu, aniž by to věděl; verze oblastí mění tvar tří modulů.
- **Otevřít znovu, když:** učitelé v pilotu často jen přebarvují nebo přejmenovávají oblasti → verze modelu a
  automatické přepojení.

### R64 – Staré soubory po náhradě modelu (#42)

- **Varianty:** **a)** neuvolnit strom souborů modelu, který v tu chvíli používá kvíz; přesune se do `previousTrees`
  (verze, `fileIds`) a stáhnout ho smí ten, kdo má pokus nebo výsledek se snímkem té verze (FILE-019 rozšířené);
  smaže se se smazáním modelu; b) držet 30 dní; c) držet jen po dobu běžících pokusů.
- **Volba:** a. Matice: nová podmínka `attempt-snapshot` a akce `model.read-previous-tree`, která se k
  `downloadModelFile` připojí až s V11-9 ([fail closed](#kontrakty-dopředu-fail-closed)); učitel a správce s
  přístupem k modelu stahují starší strom přes `model.read-*`. Pravidla MOD-020, MOD-021, FILE-028.
- **Proč:** bez R64 je dnes reálná ztráta: náhrada souborů modelu při běžícím pokusu → `404` souboru ve scéně.
  Strom modelu ≤ 150 MB, náhrady používaných modelů jsou vzácné.
- **Otevřít znovu, když:** velikost `previousTrees` > 10 % úložiště → úklid po smazání posledního kvízu, který verzi
  použil.

### R65 – Offline kvíz (#137)

- **Varianty:** **a)** neuložené odpovědi i v IndexedDB (klíč `sub` + `attemptId`), přežijí obnovení a zavření
  karty, odešlou se po návratu sítě; server beze změny – co přijde po `deadline + 15 s`, se nezapočítá a UI to řekne;
  smazání po odevzdání, uzavření, odhlášení, nejpozději 24 h; b) jen v paměti jako dnes + e2e; c) přijímat pozdní
  odpovědi podle času klienta (podvržitelné).
- **Volba:** a (ASM-062 až ASM-064, S9, S10). Vlastní záznam pokusu po termínu se drží (nejdéle 24 h), dokud
  přehrávač neukáže, které odpovědi se nezapočítaly (přijatá odchylka V11-3).
- **Zdokumentovaná hranice R65:** úplně offline obnovení stránky aplikaci nenačte, protože MISH nemá service worker
  (PWA není v plánu): fronta přežije jen to, co se stalo s načtenou stránkou (výpadek sítě, zavření karty) a odešle se
  po návratu sítě, nejpozději při znovuotevření pokusu s připojením. Přijímá zbytkové riziko sdíleného počítače (R48)
  jen do konce pokusu. Kontrakt se nemění.
- **Proč:** ochrana času (R44) platí beze změny, protože server nic nového nepřijímá.
- **Otevřít znovu, když:** pilot hlásí ztráty i tak.

### R66 – KTX2 a zvýraznění v shaderu (#160)

- **Varianty:** **a)** ne – přesunout do „Po v1“ se spouštěčem; b) jen zvýraznění v shaderu (M); c) celé (L–XL:
  transcoder wasm mimo rozpočet scény 250 kB, enkodér v obrazu app).
- **Volba:** a. Dodatek [ADR 0005](0005-obsah-v1.md) R28: KTX2 je po v1.
- **Proč:** první zobrazení modelu je dnes ~1 s proti cíli 5 s; problém, který KTX2 řeší, nenastal.
- **Otevřít znovu, když:** p75 prvního zobrazení modelu > 3 s nebo textury > 8k v pilotu.

### R67 – Terraform (#135)

- **Varianty:** **a)** ne, počkat na M4 (#114, #133): bez provozovatele není provider ani DNS; b) kostra bez
  providera (cloud-init + modul s proměnnými).
- **Volba:** a; issue nese „blokováno #114“.
- **Proč:** kód bez providera by se po výběru hostingu přepsal.
- **Otevřít znovu, když:** M4 vybere provozovatele.

### R68 – Zápis a testovací data

- **Varianty:** **a)** toto ADR (R54–R67), pravidla do katalogu v existujících prefixech, nová persona `erik`
  (druhý student, jen testovací realm); b) rozhodnutí jako dodatky ADR 0003/0005/0006.
- **Volba:** a. Přijatá ADR 0003, 0005 a 0006 dostala jen krátký dodatek s odkazem sem (jejich text se nemění).
  **`erik`** je student, který není v žádné skupině: e2e skupin („skupina vidí, jiný student ne, zápis kódem“)
  potřebuje druhého studenta vedle `bart`. Kontrakt testů (katalog, persony) ho zná od V11-1, realm a fixtury
  doplní V11-7; jen testovací realm (`infra/keycloak/realm-mish.json`), heslo jako ostatní persony.

### Kontrakty dopředu (fail closed)

Kontrakt v1.1 popisuje operace dřív, než je položky vlny 2–4 implementují. Aplikace ale počítá bránu rolí
i rozhodnutí z matice **za běhu** (`@mish/service-kit`), takže každá nová buňka u operace, kterou aplikace už
obsluhuje, by začala platit nad starým kódem: např. buňka `teacher allow` u `listUsers` by učitelům hned vydala
výpis učitelů s rolemi, podmíněná buňka by zastavila start aplikace (RouteCheck). Proto:

- **Nová operace** (postup čtení, obrázky, kód skupiny, `joinGroup`, `searchStudents`, `listMyAttempts`,
  `previewModelImpact`) je v kontraktu i matici celá a nese **`x-mish-status: planned`** s položkou, která ji
  implementuje. Aplikace pro ni nemá route, takže na ni nic nedosáhne (`404`). Spectral (`mish-status-known`) pouští
  jen hodnotu `planned`; testy „kontrakt = implementované operace“ (`models.test.ts`) plánované operace vynechají.
  Implementující položka značku odstraní a operaci přidá do svého seznamu.
- **Nová akce u obsluhované operace** (`quiz.list-issues` → `listQuizzes`, `model.read-previous-tree` →
  `downloadModelFile`) má do implementace `operations: []` a `contractGap` s položkou (vzor dřívějšího
  `group.join-by-code`). Připojení je aditivní změna, kterou položka pošle přes orchestrátora.
- Operace kurzů a zápisů (`course.yaml`) mají `x-mish-status: planned` „po v1.1“ (R60).

Hlídá to test `packages/service-kit/src/authz/matrix-v11.test.ts` (Q14 B, `listUsers` jen správce, akce bez operací
do připojení, každá plánovaná operace jmenuje položku).

### Hledání studentů jako samostatná operace

R61 zavádí akci `user.read-students`. Plán ji navrhoval jako další hodnotu `role=student` u `listUsers`; kontrakt ji
dává **samostatné operaci** `searchStudents` (`GET /users/students?q=`, schváleno orchestrátorem 1. 12.). Důvody:

- `listUsers` vrací jména **a role** učitelů pro výběr nového vlastníka a smí ho jen správce. Jedna operace se
  dvěma bránami by vyžadovala pravidlo v kódu modulu („učitel smí jen `role=student`“), tedy oprávnění mimo matici.
- Hledání má jiné meze (`q` povinné, ≥ 3 znaky, ≤ 20 výsledků, bez stránkování a `total`) a užší tvar
  (`StudentSummary`: id, jméno, login), což S7 vyžaduje kontraktem, ne konvencí.
- Je to nová operace, takže je fail closed bez úprav starého kódu.

### Smazání skupiny přes `GroupDeleted`

CRS-020: smazání skupiny odebere její zpřístupnění kapitol. Modul `courses` vydá ve stejné transakci událost
**`GroupDeleted`** (`groupId`, `version` = poslední + 1), modul `chapters` ji idempotentně zpracuje (podle `eventId`)
a podle pravidel katalogu událostí nechá **náhrobek** skupiny; `createChapterAccessGrant` se skupinou ho po zápisu
ověří, takže souběh „zpřístupnit ‖ smazat skupinu“ nenechá trvalé zpřístupnění smazané skupině. Synchronní volání by otočilo závislost (`chapters` už volá
`courses` kvůli členství). Přístup je bezpečný i před doběhnutím konzumenta: `chapters` čte členství synchronně
(`CoursesPublicApi.groupIdsOf`) a smazaná skupina nemá členy (AS-05 v `docs/events.md`). Událost o změně členství
se nevydává – ve v1.1 by ji nikdo nečetl.

## Zvažované varianty

U každého R výše (varianty b, c). Napříč: jedno ADR na milník (jako 0005, 0006) místo dodatků do tří přijatých ADR
(R68 b) – dodatky by roztříštily zdůvodnění a přepisovaly přijaté záznamy.

## Důsledky

- Kontrakt je hotový pro vlny 2–4; další změny jen aditivně přes orchestrátora.
- Dvě nová úložiště v prohlížeči (R57, R65) – vždy IndexedDB s klíčem `sub`, bez tokenů, smazání při odhlášení.
- Matice: 10 nových akcí, 5 podmínek, Q14 uzavřená; 11 nových operací (`x-mish-status: planned`).
- Katalog pravidel: CH-030…035, FILE-023…028, CRS-014…020, AUTH-026, ASM-062…065, QZ-047, MOD-019…021,
  NAV-005…007, DATA-005.
- Rollback obrazu přes migraci obrázků (DATA-005) není dopředu kompatibilní: starší kód `imageId` nezná, návrat jen
  se zálohou (runbook deploy, V11-5). *(2. 12. 2026, #234 T4: migrace zrušena, důsledek odpadá.)*

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá s ADR 0001 (vyčlenění služeb) a s M4 (hosting, univerzitní
identita: přidání studentů do skupiny před prvním přihlášením, skupiny z Moodlu).

## Zbývá

- [ ] V11-2: R57. V11-3: R65.
- [ ] V11-4: R56 (`chapters/reading`, čtečka). V11-5: R58 (obrázky, migrace, nginx). V11-6: R58 v editoru, R59.
- [ ] V11-7: R60–R62, `erik` v realmu, konzument `GroupDeleted`, `preferred_username`.
- [ ] V11-8: UI skupin a zpřístupnění. V11-9: R63, R64. V11-10: R54, R55.
- [ ] V11-11: acceptance-v11, threat model (obrázky, skupiny a kód, offline fronta, `previousTrees`), exit-v11.

## Odkazy

- Plán v1.1 (1. 12. 2026): §1 závazný výklad issues, „Rozhodnutí ke schválení“ R54–R68, §4 bezpečnost (S1–S12),
  §8 rozhodnutí uživatele.
- Issues: #22, #42, #51, #62, #63, #67, #88, #110, #114, #119, #120, #121, #133, #135, #137, #160.
- [Kontrakty](../api/README.md), [matice](../security/README.md), [katalog pravidel](../domain-rules.md),
  [katalog událostí](../events.md), [slovník](../glossary.md).

## Dodatek fáze 3 ([ADR 0008](0008-analytika-uceni.md))

Text výše se nemění; fáze 3 ho upřesňuje takto:

- **R56 – postup čtení zůstává provozní data:** `chapter_reading` dál drží jen poslední stav a analytika ho **nečte**
  (učitel postup jednotlivce nevidí, CH-032 platí). „Otevřít znovu, když analytika chce historii → outbox událost“ se
  naplnilo: zápis postupu navíc vydá ve stejné transakci učební událost `LearningEventRecorded` (otevření kapitoly
  nejvýš 1× za 30 min, první dočtení podkapitoly; CH-036, AN-010, AN-011), jen pro studenta a jen při zapnutém
  `analytics.collect`. Moje studium (R76) čte rozečtené a dočtené kapitoly přes veřejné API `chapters` jako vlastník
  dat, ne kolekci.

## Dodatek Po v1 ([ADR 0009](0009-po-v1.md))

Text výše se nemění; Po v1 ho upřesňuje takto:

- **R63 → R88:** „verze a trvalá id oblastí jako nová issue“ se naplnilo (#231). Textury a oblasti dostanou trvalá id
  (`textureId`, `areaId`) přidělená serverem a náhrada souborů je páruje (barva, pak jednoznačný název); otázky na
  texturu a odkazy v kapitolách odkazují na id, takže změna jen barvy nebo názvu je nerozbije. Náhled dopadů
  (`previewModelImpact`) přestane hlásit každou náhradu jako `TEXTURE_REMOVED`: vrátí přepojené, odebrané a nové
  oblasti a `updateModel` přijme ruční přiřazení (`areaMapping`). Implementuje PV-6 a PV-7.
- **R64 → R89:** starší strom souborů se neuvolní, dokud na jeho soubory odkazuje **kterýkoli** pokus nebo výsledek
  (nejen kvíz, který model právě používá, takže i kvíz smazaný před náhradou); denní úloha uvolní stromy bez odkazu
  nejdřív 24 h po odložení; tvrdý strop není, při > 20 stromech modelu nebo > 10 % `MODELS_STORAGE_BUDGET_GB` u starších
  stromů všech modelů se jen varuje (řádek logu `models.previous_trees`). Implementuje PV-2.
