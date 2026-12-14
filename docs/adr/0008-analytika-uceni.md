# 0008 – Analytika učení

- **Stav:** přijato
- **Datum:** 2026-12-02, dodatek 2026-12-13 (Po v1, R90 a R91, [ADR 0009](0009-po-v1.md)), dodatek 2026-12-14 (R77,
  #229)
- **Issue:** milník „Analytika učení“ (fáze 3): #29 (epic), #4, #30, #31, #32, #33, #105; #16 jen spouštěče (R82).
  Rozhodnutí uživatele 2. 12. 2026 v plánu fáze 3 (R69–R84, „Schválit vše“, všude varianta a)
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, outbox, bod 4 výměna adaptéru za Kafku; řádek
  „Analytika učení“ a přijaté riziko F04 **nahrazuje** toto ADR), [0004](0004-nastroje-platformy-v1.md) (R22 příznaky,
  R23 RUM), [0006](0006-kvizy-v1.md) (R43 barvy oblastí, R47 správné odpovědi, R49 výsledky vidí vlastník kvízu),
  [0007](0007-rozsireni-v11.md) (R56 postup čtení – dodatek níže, kontrakty dopředu), rozhodnutí M0
  [D1–D8](README.md#rozhodnutí-m0), [vývojové zásady](../development-guidelines.md) (AS-01 až AS-07, AR-02, AR-03)

## Kontext

ADR 0001 rozhodlo, že se ve v1 učební události **nesbírají** (F04) a že „data z pilotu a prvního semestru se pro
analytiku nezachytí“ (přijaté riziko). Aplikace ale nikdy neběžela a nemá data (D8) a uživatel chce analytiku hotovou
**před** prvním použitím ve výuce, aby data vznikala od prvního dne pilotu. Issues fáze 3 (#4, #30, #31, #16) jsou
psané pro cílovou architekturu s Kafkou, Schema Registry, Kafka Streams a ClickHouse; ta by na jednom VM (ADR 0002,
4 vCPU / 8 GB, provozovatel ještě nevybraný, #114) zdvojnásobila RAM a přidala Javu.

Rozhodnutí tvoří **kontrakt** (`docs/api/analytics.yaml`, rozšíření `assessment.yaml`, matice, katalog událostí
a pravidel, `docs/analytics.md`), na kterém ve vlnách 1–4 souběžně staví položky AN-2…AN-10. Doporučení R69–R84
sestavil plánovací agent (PLAN-AN, „Rozhodnutí ke schválení“), uživatel je 2. 12. 2026 všechna přijal (varianta a).
Tento záznam je zapisuje s variantami, volbou, důvodem a spouštěčem, kdy je otevřít znovu.

**Sběr u skutečných studentů smí běžet až s právním titulem a textem pro studenty schváleným pověřencem**
(#110, #33, #136 – M4). Proto je vše za dvěma příznaky vypnutými v produkci (R74): „od prvního dne“ = od prvního dne
pilotu, kdy pověřenec schválí, ne dřív.

## Rozhodnutí

| R | Otázka | Volba | Implementuje |
|---|---|---|---|
| [R69](#r69--otevřít-rozhodnutí-m0-o-analytice) | otevřít F04 z ADR 0001 | **ano, tímto ADR**; ADR 0001 dostane stav „analytiku nahrazuje 0008“ | AN-1 |
| [R70](#r70--architektura) | architektura | **štíhlá:** modul `analytics` v monolitu, outbox, Mongo, 0 nových komponent | AN-2 |
| [R71](#r71--události-a-slovník) | události a slovník | **podmnožina xAPI**, slovesa ADL, vrstvy T0/T1/T2 | AN-1, AN-3, AN-7 |
| [R72](#r72--cesta-událostí-do-analytics) | cesta do `analytics` | **outbox** `LearningEventRecorded` v1 s pseudonymem, 1 záznam na pokus | AN-2, AN-3 |
| [R73](#r73--pseudonymizace-retence-a-výmaz) | pseudonym, retence, výmaz | **HMAC 128 bitů**, 13 měsíců (TTL), souhrny k ≥ 5, `erase` i v outboxu | AN-2 |
| [R74](#r74--právní-titul-souhlas-a-transparentnost) | titul a transparentnost | titul určí pověřenec; **2 příznaky** vypnuté v produkci, **námitka** | AN-1, AN-7, AN-8 |
| [R75](#r75--co-uvidí-učitel) | učitel | přehled kvízu (T0), problémové oblasti, dosah, studium a výsledek; vše i tabulkou | AN-4, AN-5 |
| [R76](#r76--co-uvidí-student) | student | „Moje studium“: slabá místa, doporučení podle pravidel, průměr kvízu ≥ 5 | AN-6 |
| [R77](#r77--přístupová-práva) | přístupová práva | učitel jen vlastní obsah a agregace k ≥ 5, student jen sebe, export správce | AN-1, AN-4…AN-6 |
| [R78](#r78--rozpočet-klienta-pro-sběr-t2) | klient T2 | `@mish/learning` ≤ 3 kB, jen v chuncích remotů, `fetch keepalive` s tokenem | AN-7 |
| [R79](#r79--offline-a-vzorkování) | offline, vzorkování | T1 na serveru, T2 jen v paměti, bez vzorkování, limity | AN-3, AN-7 |
| [R80](#r80--export) | export | operace `analytics-export`, NDJSON xAPI 1.0.3, **překlíčované** pseudonymy | AN-9 |
| [R81](#r81--heatmapa-kliků) | heatmapa kliků | **sbírat UV od prvního dne, zobrazit později** | AN-7 |
| [R82](#r82--kdy-kafka-a-clickhouse) | Kafka a ClickHouse | **spouštěče** a cesta přechodu, nic se nenasazuje | – |
| [R83](#r83--zpětná-vazba-v-aplikaci-105) | #105 v aplikaci | **ne teď**; metriky úspěchu v `docs/analytics.md` | AN-1 |
| [R84](#r84--zápis-a-pravidla) | zápis | toto ADR, dodatek ADR 0007 R56, prefix `AN`, `docs/analytics.md`, příznaky | AN-1 |

Kromě R69–R84 tu jsou tři zápisy tvaru, které z rozhodnutí plynou a nejsou samostatnou otázkou:
[tvar učebního záznamu](#tvar-učebního-záznamu), [kontrakty dopředu](#kontrakty-dopředu) a
[chyby a příznaky bez nových kódů](#chyby-a-příznaky-bez-nových-kódů).

### R69 – Otevřít rozhodnutí M0 o analytice

- **Varianty:** **a)** ano, novým ADR 0008; ADR 0001 dostane v indexu stav „analytiku nahrazuje 0008“, přijaté riziko
  „data z pilotu se nezachytí“ se ruší a spouštěč Kafky „začne se sbírat analytika“ nahrazují spouštěče R82;
  b) ne, analytika až po pilotu (data z pilotu a prvního semestru se ztratí – původní riziko); c) jen T0 (přehled
  z výsledků), sběr až po pilotu.
- **Volba:** a. Text ADR 0001 se nepřepisuje (pravidla [README](README.md#pravidla)); dostal jen datovanou poznámku
  s odkazem sem.
- **Proč:** bez R69 by AN-2…AN-9 porušily přijaté ADR 0001. Data z pilotu jsou pro analytiku nejcennější a aplikace
  žádná data zatím nemá, takže změna teď nic nemigruje (D8).
- **Otevřít znovu, když:** pověřenec analytiku zamítne → příznaky zůstanou vypnuté, T0 (přehled z výsledků) zůstává,
  protože nesbírá nic nového.

### R70 – Architektura

- **Varianty:** **a)** štíhlá: modul `analytics` v monolitu (`apps/api/src/modules/analytics`), události přes
  **stávající outbox** a vlastní příjem z prohlížeče, uložení v Mongu (`analytics_statements` s TTL, výpočet na čtení
  + měsíční souhrn `analytics_rollups`), tvar xAPI, export NDJSON; **0 nových komponent**; b) plný cíl hned (Kafka
  KRaft + Schema Registry + Kafka Streams + ClickHouse, +4 komponenty, ~+3–5,5 GB RAM, VM 16 GB, Java v TS repu, nové
  zálohy a provoz u provozovatele); c) štíhlá + jen ClickHouse (+1 komponenta, ~+1–2 GB, vlastní zálohy).
- **Volba:** a.
- **Proč:** objem (desítky událostí za sekundu ve špičce zkoušky, ≤ 2 M záznamů ročně) je o 2–3 řády pod tím, kde
  Kafka nebo ClickHouse začnou šetřit. Štíhlá cesta drží tvar dat (xAPI, `learnerKey`, `statementId`, verze schématu)
  i hranici (`LearningEventPublisher`, modul `analytics`), takže přechod po spouštěči R82 je přesun dat a adaptér, ne
  přepis. Rozbor (RAM je **odhad** z doporučení výrobců a praxe malých instalací, neměřeno na stacku):

| Kritérium | a) štíhlá v monolitu | b) plný cíl | c) monolit + ClickHouse |
|---|---|---|---|
| Nové kontejnery | 0 | Kafka (KRaft, 1 broker), Schema Registry, Kafka Streams (JVM), ClickHouse = **4** | ClickHouse = 1 |
| RAM navíc (odhad) | ~0,1–0,3 GB (větší pracovní sada WiredTiger) | ~3–5,5 GB → VM **16 GB** | ~1–2 GB (pohodlně 4) → VM 12–16 GB |
| CPU | zápisy ~5/s ve špičce zkoušky, agregace na čtení | stálá režie JVM a brokeru i v klidu | merge na pozadí |
| Disk / rok (odhad) | ~1–2 M záznamů × ~0,5 kB vč. indexů ≈ **≤ 1 GB** | topic + ClickHouse ≈ 0,5–1 GB + logy JVM | ≈ 0,3–0,5 GB |
| Zálohy | beze změny: `mongodump` sady replik (#93, #128) `analytics_*` obsahuje | `clickhouse-backup`, Kafka se běžně nezálohuje | `clickhouse-backup` navíc |
| Provoz | nic nového | 4 služby (CVE JVM/Kafky), lag, retence topiců; znalost Kafky, kterou provozovatel nemá | 1 služba, SQL |
| Bezpečnost | žádná nová síťová hranice | 3 nové hranice, ACL a TLS mezi kontejnery (dnes R-24 bez TLS) | 1 hranice |
| Stack | TS/Node (ADR 0004) | Kafka Streams je jen Java | SQL |
| Lokální vývoj a CI | beze změny (Testcontainers Mongo) | +Testcontainers Kafka/CH, e2e stack o ~3 GB těžší | +1 kontejner |
| Riziko pro pilot | nízké | vysoké: posouvá M4 (VM, #114) | střední |

- **Otevřít znovu, když:** nastane spouštěč R82.

### R71 – Události a slovník

- **Varianty:** **a)** podmnožina xAPI se slovesy ADL `experienced`, `completed`, `attempted`, `answered`,
  `interacted` ve třech vrstvách: **T0** (žádný sběr: výpočet z výsledků), **T1** (server: otevření kapitoly
  ≤ 1×/30 min, první dočtení podkapitoly, start pokusu, dokončení pokusu s výsledky otázek a časem poslední
  odpovědi), **T2** (prohlížeč: doba čtení podkapitoly, zobrazení modelu s agregovanou rotací, zoomem a přepnutím
  textury, výběr oblasti v detailu modelu a v kvízu se souřadnicí UV); b) jen T0 + T1; c) všechny události z #4
  surově (každá rotace, každé uložení odpovědi).
- **Volba:** a. Slovník:

| Vrstva | Kdo vydává | Sloveso | Objekt (`o.t`) | Výsledek (`r`) | Kategorie (`LearningDataCategory`) |
|---|---|---|---|---|---|
| T1 | `chapters` (`updateChapterReadingProgress`) | `experienced` | `chapter` | – | `chapter-opened` |
| T1 | `chapters` | `completed` | `subchapter` (`p` = kapitola) | – | `subchapter-completed` |
| T1 | `assessment` (`startQuizAttempt`, nový pokus) | `attempted` | `quiz` | – (`c.attempt` = pořadí) | `quiz-attempted` |
| T1 | `assessment` (zápis výsledku) | `completed` | `quiz` | `completion`, `score`, `durationMs`, `q[]` | `quiz-completed` |
| T2 | prohlížeč `subchapter-dwell` | `experienced` | `subchapter` | `durationMs` | `subchapter-dwell` |
| T2 | prohlížeč `model-view` | `interacted` | `model` | `durationMs`, `rot`, `zoom`, `tex` | `model-view` |
| T2 | prohlížeč `area-select` | `interacted` | `model-area` (`id` = textura, `p` = model) | `uv` | `area-select` |

  `answered` vzniká jen v exportu rozepsáním `completed` kvízu po otázkách (R80); v kolekci je dokončení **jeden
  záznam na pokus** (R72).
- **Proč:** T1 nepotřebuje žádný kód v prohlížeči, takže historie čtení a pokusů vzniká i při vypnutém T2. Surové
  proudy (c) by znásobily objem a do přehledů nic nepřidaly. Otevření kapitoly se deduplikuje na 1× za 30 min na
  studenta a kapitolu, dočtení jen při prvním přidání do množiny (`$addToSet` dokument změnil).
- **Otevřít znovu, když:** učitelé chtějí „kdo se vracel“ → zvýšit frekvenci otevření; LRS univerzity chce plné
  xAPI proudy → R80 c.

### R72 – Cesta událostí do `analytics`

- **Varianty:** **a)** outbox s novým typem `LearningEventRecorded` v1: `data` = pseudonym `learnerKey`, sloveso,
  objekt (id), výsledek v uzavřeném formátu, kontext (id); žádné `sub`, jméno ani volný text; mění pravidlo
  `docs/events.md` / T-B3-06 **jen pro tento typ**: pseudonym smí do outboxu, výmaz analytiky smaže i čekající a
  zveřejněné záznamy outboxu s tím pseudonymem; dokončení pokusu = 1 záznam na pokus (otázky uvnitř); b) ukazatelové
  události (`ResultCreated { resultId }`) a `analytics` si data přečte přes veřejné API `assessment` (pro postup
  čtení nejde – nemá historii); c) synchronní volání `analytics` po commitu (porušuje ADR 0001 bod 3).
- **Volba:** a. Vydává se ve stejné transakci jako zápis dat (ASM-066, CH-036); vypnutý sběr (`analytics.collect`)
  = nic se nevydá (AN-007). Typ se do logu nevypisuje celý (jen `type`, `eventId`).
- **Proč:** pseudonym v outboxu je pořád osobní údaj (pseudonymizovaný, GDPR čl. 4(5)); proto výmaz sahá i do
  outboxu (`outbox.purge`). Jeden záznam na pokus drží špičku zkoušky na ~5 zápisech/s navíc (300 startů za 2 min +
  300 odevzdání za 1 min) místo ~500/s.
- **Otevřít znovu, když:** pověřenec nepovolí pseudonym v outboxu → b (ukazatelové události pro pokusy, pro čtení
  přímý zápis přes frontu `chapters` → port `analytics`; nové ADR); k6 `exam.js` s producenty T1 překročí p95 300 ms
  → dokončení pokusu přes pull (b).

### R73 – Pseudonymizace, retence a výmaz

- **Varianty:** **a)** `learnerKey` = prvních 16 bajtů HMAC-SHA-256(`sub`, `ANALYTICS_LEARNER_KEY`) v base64url
  (22 znaků, 128 bitů; plán uváděl 22 znaků z celého base64url, tj. 132 bitů – upřesněno s AN-2), tajný klíč povinný v produkci (≥ 32 znaků, jako `GROUP_CODE_KEY`); surové záznamy **13 měsíců** (TTL
  index, `ANALYTICS_RAW_RETENTION_DAYS=395`), měsíční souhrny **bez pseudonymu a jen pro skupiny ≥ 5 studentů** bez
  limitu (do rozhodnutí #110); `erase(sub)` smaže záznamy, preference a outbox; rotace klíče = nová řada (staré záznamy
  doběhnou retencí, runbook); zálohy drží data nejvýš svou retencí (12 měsíců, #128); b) retence 6 měsíců;
  c) jméno místo pseudonymu.
- **Volba:** a.
- **Proč:** deterministický HMAC dovolí výmaz bez tabulky pseudonymů a pohled studenta na sebe. Souhrny s k ≥ 5 se
  při výmazu nemění (nejsou osobní).
- **Co pseudonym nechrání (DEVCR-AN-1 M4):** je to **pseudonymizace, ne anonymizace** (GDPR platí celé). Kdo má
  databázi, spojí `k` se `sub` i **bez klíče**: záznam T1 `attempted`/`completed` nese `quizId`, čas a skóre, které
  vznikají ve stejné transakci jako pokus a výsledek s `userId` v `assessment`; tím se odhalí i záznamy T2 téhož `k`.
  Vynechání `attemptId` brání jen triviálnímu spojení, ne spojení přes čas a kvíz. Pseudonym chrání export
  (překlíčovaný), logy, outbox a konzumenty, ne přístup k DB; ochrana DB je stejná jako u výsledků dnes.
  13 měsíců pokryje dva semestry a srovnání se stejným semestrem loni.
- **Otevřít znovu, když:** rozhodnutí #110 o retenci → změna proměnné a TTL indexu (migrace: drop + create indexu, ne `collMod` – uživatel app má jen `readWrite`); únik klíče →
  rotace (nová řada).

### R74 – Právní titul, souhlas a transparentnost

- **Varianty:** **a)** titul určí pověřenec (#110, #33, M4); technicky: **T0 + T1** pod stejným účelem jako výsledky
  (výuka; předpoklad čl. 6(1)(e) – **k potvrzení**), **T2** až po schválení; dva příznaky `analytics.collect` (T1
  a příjem) a `analytics.client` (T2), **v produkci výchozí vypnuto**, na stagingu a v e2e zapnuto; student v profilu
  vidí kategorie a počty svých záznamů a může podat **námitku** (čl. 21): T2 se přestane posílat i přijímat a jeho
  záznamy se vynechají z agregací i z exportu pro výzkum (R80, AN-052); odstavec na stránce Informace se zástupnými místy; b) souhlas (opt-in) pro T1 i T2,
  výchozí vypnuto; c) bez námitky, jen informace.
- **Volba:** a. Námitka vylučuje z agregací **celého studenta** (i starší záznamy), ne jen nové (AN-052): jednodušší
  a srozumitelnější. Je uložená v `analytics_preferences` podle pseudonymu (ne v `users`) a server ji ověří při každém
  příjmu a agregaci (klient ji jen respektuje, S11).
- **Proč:** příznaky dovolí mít kód hotový a zapnout ho bez vydání; souhlas (b) by dal málo a zkreslená data.
- **Otevřít znovu, když:** pověřenec rozhodne pro souhlas → b (přepínač v profilu se obrátí na „Souhlasím“, výchozí
  vypnuto; AN-8 malá změna).

### R75 – Co uvidí učitel

- **Varianty:** **a)** (1) **přehled kvízu** rozšířený o rozlišovací schopnost (horních vs. dolních 27 %, od
  10 studentů), „došel čas“ (podíl `expired`, kde otázka zůstala bez odpovědi), nejčastější špatné odpovědi (výběr: id
  možnosti; otevřená: normalizovaný text jen když ho dali ≥ 2 studenti, nejvýš 5) a **matici záměn oblastí** u
  textury – vše z prvního výsledku každého studenta (T0); (2) **problémové oblasti modelu** napříč vlastními kvízy
  (jen vlastník modelu); (3) **dosah kapitoly** (otevření, dočtení, medián doby čtení) jen při ≥ 5 studentech;
  (4) **studium a výsledek**: průměr těch, kdo před prvním pokusem dočetli kapitolu kvízu ≥ 80 %, proti ostatním,
  ≥ 5 v každé skupině (průměry v pásmech po 5 bodech, viz R77); vše jako graf + tabulka; b) jen (1); c) (1)–(4) + aktivita jednotlivých studentů.
- **Upřesnění (rozhodnutí orchestrátora 2. 12. při AN-4):** při méně než 5 prvních pokusech kvízu jsou špatné
  odpovědi a matice záměn prázdné (`[]`), rozlišovací schopnost až od 10, volný text jen když ho dali ≥ 2 studenti;
  „došel čas“ je podíl z prvních výsledků s otázkou. Problémové oblasti modelu a analýza T0 nemají práh k ≥ 5
  (výjimka R77: výsledky, které vlastník vidí jednotlivě). „Studium a výsledek“ vrací průměry skupin jen v pásmech po
  5 bodech: práh ≥ 5 v obou skupinách sám nestačí, protože vlastník zná jednotlivé první pokusy (R49) a z přesného
  průměru by dopočítal, kdo četl (DEVCR-AN-1 R2-M1, podrobně u R77).
- **Volba:** a. Žádný nový remote: přehled kvízu v remotu `quizzes`, panel „Dosah“ v detailu kapitoly (`chapters`),
  problémové oblasti v detailu modelu (`models`).
- **Proč:** rozlišovací schopnost pod 10 výsledků je šum („Zatím málo dat“). Matice záměn je klíčovaná barvou oblasti
  (R43); po změně modelu se může rozejít s aktuálními názvy → „oblast už v modelu není“ (`areaName: null`, #231).
  Aktivita jednotlivce (c) odporuje #4 („doba na stránce není učil se“).
- **Otevřít znovu, když:** analytiky bude víc než 3 obrazovky nebo přeteče vstupní chunk remotu `quizzes` (100 kB) →
  samostatný remote.

### R76 – Co uvidí student

- **Varianty:** **a)** „Moje studium“ (profil) a blok na `/prehled`: rozečtené a dočtené kapitoly (z postupu čtení),
  **slabá místa** = kvízy pod 60 % z posledních pokusů, **doporučení** „Zopakuj kapitolu X“ (kapitola kvízu) a u
  textury „oblast Y v modelu Z“ **jen když výsledek dovoluje zobrazit správné odpovědi** (R47); porovnání jen jako
  „průměr kvízu“ při ≥ 5 studentech, **bez pořadí a percentilu**; b) jen vlastní data bez průměru; c) i percentil.
- **Volba:** a.
- **Proč:** doporučení oblasti u kvízu bez zobrazení správných odpovědí by prozradilo klíč (S8). Pořadí ve skupině
  by z nástroje pro učení udělalo žebříček. Doporučení jsou pravidla, ne model (žádné ML).
- **Otevřít znovu, když:** studenti v pilotu hlásí nesmyslná doporučení.

### R77 – Přístupová práva

- **Varianty:** **a)** učitel: analytika jen **vlastních kvízů** (`quiz-owner`, R49), **vlastních kapitol**
  (`owner`) a **vlastních modelů** (`owner`); nikdy data jednotlivce z T1/T2, jen agregace s **k ≥ 5** (kromě toho,
  co už vidí ve výsledcích svých kvízů); správce: všechny agregace + export; student: jen sám sebe (`learnerKey` ze
  svého tokenu, žádná routa nebere id uživatele); filtr podle skupiny až s #229; b) učitel vidí agregace i cizích
  kvízů; c) učitel vidí aktivitu jednotlivých studentů svých skupin.
- **Volba:** a. Matice (ADR 0008 v hlavičce `permissions.yaml`): `chapter.read-reach`, `model.read-problem-areas`
  (teacher `owner`, admin), `quiz.read-study-impact` (teacher `quiz-owner`, admin), `analytics.read-own`,
  `analytics.preferences-own` (všechny role, `self` jako filtr), `learning-event.ingest` (všechny role, bez
  podmínky – identita z tokenu), `analytics.export` (jen admin), `analytics.export-download` (admin `initiator`;
  jiný správce `403`). Jiný učitel dostane u analytiky cizího obsahu `403` (cizí kapitolu, kvíz i model vidí, R35,
  R49 Q10 A, `model.read-draft`, takže `404` by nic neskrylo), student `403 ROLE_REQUIRED`; `getQuizResultsOverview`
  beze změny buněk.
- **Odchylka od textu plánu (rozhodnutí orchestrátora 2. 12., DEVCR-AN-1 M5, k dávkovému schválení):** plán psal
  „cizí kvíz/kapitola `404` jako dnes“ (R77, S2, DETAIL AN-5) a „cizí iniciátor `404`“ (AN-9). Dnes ale cizí přehled
  kvízu vrací učiteli `403` (`result.read-overview`, ASM-060) a `404` matice dává jen tam, kde volající objekt nevidí
  (D7). Výklad „jako dnes“ = **`403`**, i u cizího exportu (správce cizí operaci vidí přes `operation.read-others`).
- **Zmírnění rozdílových a homogenitních rizik (M4):** samotné k ≥ 5 nestačí, protože učitel vidí první pokusy
  jednotlivě (R49). Proto „studium a výsledek“ jen když mají **obě** skupiny ≥ 5 studentů (jinak obě `null`,
  AN-029) a dosah podkapitoly bez počtu, když je na kterékoli straně (otevřeli/neotevřeli, dočetli/nedočetli) méně
  než 5 studentů (AN-026). Problémové oblasti a analýza otázek T0 práh nemají: jde jen o výsledky, které vlastník
  vidí jednotlivě už dnes.
- **Pásma průměrů (rozhodnutí orchestrátora 2. 12., DEVCR-AN-1 R2-M1):** ≥ 5 v každé skupině samo **nestačí** –
  učitel zná první pokusy všech studentů jednotlivě (R49) a z přesného `readers.count` a `readers.average` zná
  součet skóre čtenářů, takže může hledat podmnožinu se stejným součtem (simulace DEVCR: 10 studentů / 5 čtenářů,
  skóre po 1 %: celá množina čtenářů jednoznačná ve 22 % případů). Proto se průměry podskupin vracejí jen v pásmech
  po 5 bodech (dolní mez; simulace: 0 % jednoznačných); totéž platí pro průměr kvízu, který student vidí vedle svého
  výsledku (AN-033). Zbytkové riziko dosahu (rozdíl `opened − completed` mezi 1 a 4, dotazy v různém čase) je
  v `docs/analytics.md`.
- **Proč:** k ≥ 5 s potlačením výše omezuje odvození jednotlivce z agregace v malé skupině (S3); zbytkové riziko
  (např. přesné `learnerCount` pod 5, rozdíl dvou dotazů v čase) je v `docs/analytics.md`. Učitel ve výsledcích svého kvízu vidí
  jednotlivce už dnes (R49) – to se nemění a analytika k tomu nepřidává aktivitu.
- **Otevřít znovu, když:** #229 (výsledky podle skupiny) → filtr skupiny v agregacích.
- **Dodatek 14. 12. 2026 (#229, PV-5, [ADR 0009](0009-po-v1.md) R87 dodatek):** znovu otevřeno a uzavřeno **bez
  filtru**. Filtr skupiny u „studia a výsledku“ by učiteli dovolil diferencování: dvě vlastní skupiny lišící se jedním
  studentem, obě nad prahem, a rozdíl `readers.count` prozradí čtení toho studenta (sonda DEVCR P1). Dopad studia je
  proto vždy za celý kvíz; filtr mají jen výsledky a přehled kvízu (vlastník je vidí jednotlivě, R49). Dosah kapitoly
  a problémové oblasti filtr nemají ani nedostaly.

### R78 – Rozpočet klienta pro sběr (T2)

- **Varianty:** **a)** sběrač `@mish/learning` (nový balíček) **≤ 3 kB gzip**, jen ve vlastních chuncích remotů
  `chapters`, `models`, `quizzes` (ne shell, ne sdílený singleton MF), načtený líně až při zapnutém příznaku a bez
  námitky; dávka ≤ 20 záznamů / ≤ 8 kB, odeslání nejvýš 1× za 30 s a při `visibilitychange: hidden` přes `fetch`
  s `keepalive` a tokenem; práce v `requestIdleCallback`; rotace a zoom jen jako počty a součet ms za zobrazení;
  b) odesílat okamžitě; c) sběrač ve shellu (sdílený JS nad 270 kB na `/chapters/novy`).
- **Volba:** a. Učební události jdou **s tokenem** (`learning-event.ingest`), nejsou veřejné jako RUM (R23):
  RUM je anonymní, učební události osobní; RUM a analytika se nemíchají (FE-07 platí dál).
- **Proč:** `fetch keepalive` je jediná cesta, jak poslat token při zavření karty (`sendBeacon` hlavičky neumí); kdyby
  WebKit keepalive s hlavičkou nedoručil (neověřeno), ztratí se poslední dávka – přijatelné, T2 je orientační.
- **Otevřít znovu, když:** rozpočty MF (`remoteEntry` 16 kB, vstupní chunk 100 kB) přetečou, nebo e2e WebKit ukáže,
  že keepalive s hlavičkou nedoručuje a ztráta je velká.

### R79 – Offline a vzorkování

- **Varianty:** **a)** T1 je na serveru, offline kvíz se tedy započítá správně při dokončení (čas poslední odpovědi =
  čas přijetí serverem, `off: true`, když odpověď přišla dávkou po výpadku; do „došel čas“ se takové nepočítají);
  T2 **jen v paměti**, žádná nová IndexedDB (sdílené PC, T-B10), při výpadku sítě se dávka zahodí po 3 neúspěších;
  **bez vzorkování** (~1–2 M záznamů ročně); ochrana: strop 6 000 záznamů/min na proces a 120/min na uživatele
  (`429`), `limit_req zone=learning` v nginx; b) T2 i do IndexedDB; c) vzorkování T2 10 %.
- **Volba:** a.
- **Proč:** nová lokální databáze by na sdíleném počítači držela osobní data; T2 je orientační.
- **Otevřít znovu, když:** objem T2 přesáhne odhad 10× (vzorkování), nebo pilot ukáže velkou ztrátu T2 offline.

### R80 – Export

- **Varianty:** **a)** správce spustí operaci `analytics-export` (`202`, AS-01): NDJSON xAPI 1.0.3 za období (nejvýš
  13 měsíců) a volitelně kvíz nebo kapitolu, **pseudonymy překlíčované klíčem jednoho exportu**
  (`HMAC(learnerKey, exportKey)`, náhodný klíč jen v paměti úlohy), bez jmen, auditováno (`analytics.export`);
  soubor ke stažení 24 h jen pro iniciátora (jiný správce `403`, viz R77); LRS/LMS později; b) export se stejnými pseudonymy jako DB (spojitelné
  exporty); c) rozhraní kompatibilní s LRS (`GET /xapi/statements`) hned.
- **Volba:** a. Dokončení kvízu se v exportu rozepíše na `completed` + `answered` po otázkách. Id statementů jsou
  UUID v5 se jmenným prostorem odvozeným z klíče exportu (např. `HMAC(exportKey, 'statements')`) a ze `statementId`
  (+ `questionId`): uvnitř exportu deterministická (vazba `completed` ↔ `answered`), mezi exporty různá – stejné id ve
  dvou exportech by bylo spojovacím klíčem a překlíčování pseudonymů by nic neschovalo (DEVCR-AN-1 M1; plán psal
  „deterministické UUID v5 ze `statementId` + `questionId`“). Bez UI ve fázi 3 (správce volá API podle runbooku).
  **Hrubost (rozhodnutí uživatele k DEVCR-AN-9 MAJOR-1 a MAJOR-2):** `timestamp` jen jako hodina UTC (zaokrouhleno
  dolů), doby v celých sekundách, pořadí pokusu (`c.attempt`) se neexportuje vůbec, klíč kvízu
  (`correctResponsesPattern`) taky ne – správnost odpovědi nese `result.success`. Přesný čas a pořadí pokusu by
  dovolily spojit řádek přes výsledky kvízu s osobou bez klíče (stejné obejití jako `attemptId`, R73) a dva exporty
  mezi sebou. Čas poslední odpovědi na otázku (`lastMs`) se taky neexportuje: s dobou pokusu by ho otiskoval
  (DEVCR-AN-9 R2). Doby se zaokrouhlují jednou konstantou (`DURATION_STEP_MS`, teď 1 s; minuty na přání).
  Záznamy studentů s námitkou export vynechá celé (AN-052; seznam se čte na začátku běhu, při chybě běh selže bez
  souboru). **Zbytkové riziko (nezmenšovat):** kdo čte `assessment_attempts`/`assessment_results` (provozovatel, záloha),
  přiřadí podle hodiny, skóre a doby v sekundách řádek `completed` k pokusu téměř jednoznačně v jakkoli velké
  skupině – a přes pseudonym exportu všechny řádky téhož studenta; překrývající se exporty jdou spárovat. Export
  chrání jen proti příjemci bez přístupu k DB a je pseudonymní osobní údaj
  ([`docs/analytics.md`](../analytics.md#pseudonymizace)).
- **Proč:** spojitelné exporty (b) by z výzkumných dat udělaly profil studenta napříč semestry.
- **Otevřít znovu, když:** univerzita nabídne LRS nebo přijde #122 (Moodle) → c / push do LRS.

### R81 – Heatmapa kliků

- **Varianty:** **a)** sbírat od prvního dne, zobrazit později: T2 v přehrávači kvízu a v detailu modelu pošle
  u výběru oblasti `(u, v)` zaokrouhlené na 1/256 textury; vizualizace je follow-up; b) nesbírat, jen matice záměn;
  c) sbírat i zobrazit teď (+ M–L, scéna 250 kB).
- **Volba:** a.
- **Proč:** odpověď na texturu je písmeno (R50) a souřadnici server dnes nedostane; bez sběru od začátku by heatmapa
  neměla data z pilotu.
- **Otevřít znovu, když:** viewer dostane rozpočet na vrstvu heatmapy → follow-up „Heatmapa výběrů oblastí“.

### R82 – Kdy Kafka a ClickHouse

- **Varianty:** **a)** spouštěče: **> 20 M záznamů** v `analytics_statements` nebo p95 dotazu přehledu > 1 s při
  indexech v pořádku, **druhá fakulta nebo škola**, potřeba **přepočítávat historii** nebo napojit **datový sklad / LMS
  proudově**, nebo provozovatel nabídne VM ≥ 16 GB a sám provozuje Kafku; cesta: adaptér outboxu → topic
  `mish.learning.events` (klíč `learnerKey`), přehrání `analytics_statements` do topicu, ClickHouse s **materializovanými
  pohledy místo Kafka Streams**; b) spouštěč jen „další škola“.
- **Volba:** a. Nahrazuje spouštěč Kafky z ADR 0001 („začne se sbírat analytika učení“). Kafka Streams se
  nedoporučuje ani později (Java runtime v TS repu, ADR 0004).
- **Proč:** odhad ~1–2 M záznamů ročně (1 000 studentů × ~20 pokusů × 2 + ~600 čtecích událostí + T2 ~1 000) – 20 M je
  ~10 let při dnešní kapacitě (nfr) nebo ~3 školy.
- **Otevřít znovu, když:** samo je spouštěčem; #16 a #31 se přepíší novým issue.

### R83 – Zpětná vazba v aplikaci (#105)

- **Varianty:** **a)** ne teď: metriky úspěchu v `docs/analytics.md` (aktivní studenti za týden, dosah kapitol,
  průměr a trend výsledků, podíl kvízů s kvalitními otázkami) z agregací této fáze; dotazník po semestru
  univerzitním formulářem mimo MISH; hodnocení návodů jako nové issue; b) dotazník v aplikaci.
- **Volba:** a.
- **Proč:** dotazník v aplikaci = nová osobní data a další text pro pověřence.
- **Otevřít znovu, když:** univerzitní nástroj nestačí → nové issue z #105.

### R84 – Zápis a pravidla

- **Varianty:** **a)** toto ADR (R69–R83) + dodatek ADR 0007 (R56: postup čtení zůstává provozní, analytika ho
  **nečte**; dočtení podkapitoly vydá navíc učební událost); nový prefix pravidel **`AN`** v `docs/domain-rules.md`,
  ostatní v existujících prefixech (ASM-066, CH-036, AUD-010); nový `docs/analytics.md`; příznaky v
  `docs/feature-flags.md`; b) dodatky do ADR 0001.
- **Volba:** a. ADR 0001 dostalo jen datovanou poznámku s odkazem sem, ADR 0007 krátký dodatek k R56.

### Tvar učebního záznamu

Kompaktní záznam ve tvaru xAPI v `analytics_statements` je závazný pro AN-2, AN-3, AN-7 a AN-9; je zapsaný v
[katalogu událostí](../events.md#události-fáze-3) (`LearningEventRecorded`). Hlavní zásady: `_id` = `statementId`
(idempotence), `k` = pseudonym, jen **uzavřené formáty** ve výsledku (id možností, pořadí id, páry id, barva oblasti),
**žádné** `sub`, jméno, e-mail, IP, `User-Agent`, `attemptId` ani `resultId` (`attemptId` by dovolil spojit záznam
s `assessment_attempts.userId` triviálně – proto jen pořadí pokusu `c.attempt`; spojení přes kvíz a čas tím ale
nezmizí, viz R73), otevřená odpověď se do záznamu nedává
(volný text, T-B3-06). Čas `ts` je vždy čas serveru.

### Kontrakty dopředu

Jako v1.1 ([ADR 0007](0007-rozsireni-v11.md#kontrakty-dopředu-fail-closed)): všech 9 operací `analytics.yaml` nese
`x-mish-status: planned` a jmenuje položku AN-5…AN-9, aplikace pro ně nemá route a matice je fail closed. Žádná nová
akce nepřibyla k operaci, kterou aplikace už obsluhuje (proto nikde `operations: []` + `contractGap`); rozšíření
`getQuizResultsOverview` jsou nová **volitelná** pole s `x-mish-status: planned` (AN-4 je naplní, buňky se nemění).
Hlídají to `packages/service-kit/src/authz/matrix-an.test.ts` (rozhodnutí R77, R78, R80 a fail closed),
`packages/api-client/src/an-contract.test.ts` (tvar) a pin `apps/api/src/app.test.ts` „no route serves a planned
operation“; piny pokrytí buněk v `chapters` a `quizzes` čtou plánované operace ze všech souborů kontraktu, protože
`chapter.read-reach` a `quiz.read-study-impact` patří k operacím z `analytics.yaml`.

### Chyby a příznaky bez nových kódů

- Vypnutý sběr: `ingestLearningEvents` odpoví `404 NOT_FOUND` jako každá route za `@RequireFlag` (RUM, import
  z Moodlu); samostatný kód `LEARNING_COLLECTION_OFF` není potřeba – klient vypnutý sběr pozná z `getMyLearningData`
  (`collection`) a sběrač se při vypnutém `analytics.client` ani nenačte.
- `413` a `429` příjmu mají jako RUM kód `REQUEST_INVALID` s titulkem (`Payload too large`, `Too many requests`);
  uživatel je nikdy nevidí. `TOO_MANY_ATTEMPTS` patří k zápisu kódem do skupiny a jeho text by tu klamal.
- Neplatné období exportu je `422 VALIDATION_FAILED`.
- Proto se `ProblemCode` ani `errors.json` nemění. Nový je jen druh operace `analytics-export` (`OperationKind`),
  typ zdroje `learning-export` a výsledek `LearningExportResult`.

## Zvažované varianty

U každého R výše (varianty b, c). Napříč: plná cílová architektura z #16/#31 (R70 b) a dodatky do ADR 0001 místo
nového ADR (R84 b) – dodatky by přepisovaly přijatý záznam a roztříštily zdůvodnění.

## Důsledky

- Kontrakt je hotový pro vlny 1–4; další změny jen aditivně přes orchestrátora.
- Matice: 8 nových akcí (2 nové objekty `learning-event` a `analytics`, akce u `chapter`, `model`, `quiz`), žádná nová
  podmínka (`self` a `quiz-owner` mají rozšířený popis); 9 nových operací (`x-mish-status: planned`).
- Katalog pravidel: AN-001…AN-007, AN-010…AN-014, AN-020…AN-033, AN-040…AN-046, AN-050…AN-052, AN-060…AN-063,
  ASM-066, CH-036, AUD-010.
- Katalog událostí: první událost s pseudonymem (`LearningEventRecorded`); `assessment` od fáze 3 vydává učební
  (ne doménové) události; výmaz analytiky sahá do outboxu.
- Nový příznak pro web `analytics.client` (sdílený JS `@mish/flags/web` má po něm 8 945 B z 9 000); `analytics.collect`
  přidává AN-2.
- Sběr u studentů blokuje jen schválení pověřencem (#110, #33, #136, M4); vše ostatní je hotové kódem.
- Přijaté riziko ADR 0001 „data z pilotu se nezachytí“ se ruší. Nové přijaté riziko: učební záznamy jsou
  pseudonymizované, ne anonymní – kdo má DB, re-identifikuje je spojením s pokusy a výsledky (i bez klíče); agregace
  mají zbytková rozdílová rizika (`docs/analytics.md`).

## Dodatek Po v1

Text výše se nemění; milník „Po v1“ (plán PLAN-PV1, rozhodnutí uživatele 13. 12. 2026) ho upřesňuje takto:

- **R81 → R90:** follow-up „Heatmapa výběrů oblastí“ (#326) se implementuje jako **2D mapa** nad obrázkem textury
  v detailu modelu (`getModelSelectionHeatmap`, PV-9), ne vrstva ve vieweru: mřížka 32 × 32 nad UV, jen aktuální verze
  textury, buňka jen při ≥ 5 různých studentech bez námitky, jen vlastník modelu a správce. Sběr (`area-select`, R81)
  se nemění; 3D vrstva ve vieweru zůstává follow-up (s #160).
- **R91 (dosah pod 5 čtenáři):** dosah kapitoly pod 5 různými studenty bez námitky nevrací ani přesný počet –
  `learnerCount` je `null` i při nule, protože 0 proti 1–4 by v malé kapitole spolu s jinými kanály prozradilo, že už
  někdo čte (AN-026, [kontrakt](../api/analytics.yaml) `ChapterReach`).

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá se spouštěčem R82 (Kafka a ClickHouse) a s rozhodnutím
pověřence (#110), pokud zvolí jiný titul než předpokládaný.

## Zbývá

- [ ] AN-2: modul `analytics`, `LearningEventPublisher`, `learnerKey`, `outbox.purge`, `erase`, `ANALYTICS_LEARNER_KEY`,
  souhrny, příznak `analytics.collect`.
- [ ] AN-3: producenti T1 (`chapters`, `assessment`), k6 `exam.js`. AN-4: analýza otázek (T0).
- [ ] AN-5: UI učitele a BE dosahu, oblastí a studia. AN-6: Moje studium. AN-7: sběrač `@mish/learning` a příjem.
- [ ] AN-8: transparentnost a námitka. AN-9: export. AN-10: k6 příjmu, acceptance-an, threat model B11, runbook, exit-an.
- [ ] M4: schválení `docs/analytics.md` pověřencem (#110, #33), text na stránce Informace (#136).

## Odkazy

- Plán fáze 3 (2. 12. 2026): §1 závazný výklad issues, „Rozhodnutí ke schválení“ R69–R84, §4 bezpečnost (S1–S11).
- Issues: #1, #4, #16, #29, #30, #31, #32, #33, #105, #110, #114, #122, #128, #136, #229, #231.
- [Kontrakt analytiky](../api/analytics.yaml), [matice](../security/README.md), [katalog pravidel](../domain-rules.md),
  [katalog událostí](../events.md), [analytika pro pověřence](../analytics.md), [příznaky](../feature-flags.md),
  [slovník](../glossary.md).
