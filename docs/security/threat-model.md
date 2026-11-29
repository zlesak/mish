# Analýza hrozeb v1 (STRIDE)

- **Stav:** první verze, 2026-11-28 (#94, M1). Aktualizuje se s každou změnou hranic důvěry
  (nová komponenta, nový externí systém, nový druh vstupu) a před penetračním testem (M5).
- **Rozsah:** podoba v1 podle [ADR 0001](../adr/0001-stack-v1.md) a [0002](../adr/0002-hosting.md):
  šest komponent v docker compose na jednom VM. Kafka, služby a k8s z původního textu #94 ve v1
  nejsou a analýza je nepokrývá (plán M1, §1).
- **Navazuje na:** [ADR 0004](../adr/0004-nastroje-platformy-v1.md) (R9 audit, R16 tokeny,
  R17 fronta, R23 RUM), [matice oprávnění](permissions.yaml), [registr rizik](../risks.md),
  [ASVS L2 checklist](asvs-l2.md), [vývojové zásady](../development-guidelines.md).

## Proč a jak

Systém drží výsledky studentů (osobní údaje, R-03) a přijímá soubory od uživatelů (R-07). Jeden
vývojář nemá bezpečnostní tým, takže hrozby musí být sepsané předem a každá musí mít **issue, které
ji ošetří**, jinak se na ni zapomene. Analýza jde po hranicích důvěry (místo, kde data přecházejí
mezi částmi s různou mírou důvěry) a u každé prochází STRIDE:

| Písmeno | Hrozba | Porušená vlastnost |
|---|---|---|
| **S** | Spoofing – vydávání se za někoho jiného | autenticita |
| **T** | Tampering – neoprávněná změna dat nebo kódu | integrita |
| **R** | Repudiation – popření provedené akce | nepopiratelnost |
| **I** | Information disclosure – únik informací | důvěrnost |
| **D** | Denial of service – odepření služby | dostupnost |
| **E** | Elevation of privilege – získání vyšších oprávnění | autorizace |

**Stav** hrozby: `hotovo` (ošetření je v repu a ověřené), `rozhodnuto` (ošetření je rozhodnuté
v ADR / kontraktu / matici, implementace v uvedeném issue), `v řešení` (implementace právě vzniká
v rozpracované položce M1), `otevřené` (ošetření není rozhodnuté),
`přijaté` (zbytkové riziko vědomě přijaté, s důvodem). **Vlastník** je issue, ve kterém ošetření
vznikne a otestuje se; řádek bez issue není dovolený.

## Systém a hranice důvěry

```mermaid
flowchart LR
  U[Prohlížeč<br/>shell + remoty]
  subgraph VM[VM, docker compose]
    N[nginx<br/>TLS, statický frontend, /api]
    A[app<br/>NestJS monolit + fronta + outbox]
    M[(MongoDB<br/>replica set, GridFS)]
    C[clamd]
    K[Keycloak]
    P[(PostgreSQL<br/>Keycloaku)]
  end
  U -- "B1 HTTPS" --> N
  N -- "B2 HTTP /api" --> A
  A -- "B3 driver" --> M
  A -- "B4 INSTREAM" --> C
  U -- "B5 OIDC (PKCE)" --> K
  A -- "B5 JWKS" --> K
  K --> P
  N -- "B6 remoteEntry, chunky" --> U
```

| Hranice | Co přes ni jde | Kdo je na straně „méně důvěryhodné“ |
|---|---|---|
| **B1** prohlížeč ↔ nginx | statický frontend, `/api/**` s bearer tokenem, SSE, nahrávání (multipart až 150 MB), RUM | kdokoli na internetu, i přihlášený student |
| **B2** nginx ↔ app | požadavky `/api` po ukončení TLS, hlavičky `X-Forwarded-*`, `X-Request-Id` | nginx (konfigurace) a vše, co propustí z B1 |
| **B3** app ↔ Mongo (vč. outboxu a fronty) | dokumenty modulů, GridFS, outbox, úlohy fronty, dead-letter | data zapsaná podle vstupu uživatele |
| **B4** nahrávání + clamd | soubory modelu, textury, CSV; volání clamd v kroku `VIRUS_SCAN` | obsah souboru od učitele (i kompromitovaného účtu) |
| **B5** app / prohlížeč ↔ Keycloak | přihlášení (Authorization Code + PKCE), tokeny, JWKS, odhlášení | prohlížeč, útočník s ukradeným tokenem nebo heslem |
| **B6** načítání remotů (MF) | `remoteEntry.js`, chunky remotů a sdílené singletony z adresáře vydání | kdokoli, kdo může změnit soubory vydání nebo jejich doručení |
| **B7** obsah kapitoly (M2) | dokument Editor.js s inline HTML, odkazy, odkazy na oblasti a obrázky (data URL), který napíše nebo importuje učitel a čtou všichni studenti | autor obsahu: učitel (i kompromitovaný účet), soubor z Moodlu, klient, který obejde editor a volá API přímo |

Mimo hranice v1 (pokryje se, až vzniknou): Moodle / LTI (#121, #52, po v1), univerzitní IdP (#100,
M4), monitoring mimo VM (#96), úložiště záloh (#93, M4).

## Hrozby

### B1 – prohlížeč ↔ nginx

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B1-01 | I, T | Odposlech nebo změna provozu (síť kampusu, Wi-Fi), downgrade na HTTP. | Jen HTTPS, HTTP → 301 na HTTPS; TLS 1.2+ (1.3 preferováno), moderní sady; HSTS `max-age ≥ 1 rok`. V M1 lokální CA, veřejný certifikát s doménou v M4 ([R19/R20](../adr/0004-nastroje-platformy-v1.md#r19-a-r20--staging-a-doména-v-m1-jen-lokálně)). | #14 (W2), #100 | rozhodnuto |
| T-B1-02 | T, E | XSS: skript v obsahu kapitoly (Editor.js, import z Moodlu), v názvu entity nebo v chybové hlášce ukradne token z paměti nebo jedná za uživatele. | Obsah kapitol se vykresluje z bloků jako komponenty, nikdy `dangerouslySetInnerHTML` (VO-04, ESLint `@eslint-react/dom-no-dangerously-set-innerhtml`); přísné CSP bez `unsafe-inline` a `unsafe-eval`, `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`; `style-src` povoluje navíc jen dva přesné `<style>` z React Aria podle hashe (spočítané z balíčku v `tools/guards`, #18); `connect-src` navíc `blob:` (W14): prohlížeč scény (`GLTFLoader`) načítá texturu vloženou v GLB přes `fetch()` z `blob:` URL, kterou si stránka vytvořila sama ze svých dat, takže nejde k jinému originu; bez toho se model vykreslí bez textury. Sweep e2e (`e2e/specs/sweep.spec.ts`) hlídá nula porušení CSP na každé routě včetně scén a že textura scény opravdu dorazila; tokeny jen v paměti `@mish/auth` (R16), ne v `localStorage`. | #14 (CSP v nginx), #18 (shell), #25, #115 | rozhodnuto |
| T-B1-03 | T | Clickjacking: stránka MISH v rámu cizího webu (odevzdání kvízu, smazání). | `frame-ancestors 'none'` v CSP + `X-Frame-Options: DENY` (hlavičku doplňuje W2, kolo 2). Jediná výjimka je návratová stránka přihlášení `/auth-callback.html` (+ její skript) s `frame-ancestors 'self'` a `SAMEORIGIN`: rámuje ji jen aplikace sama při obnově relace (W10), nemá žádné ovládací prvky a e2e hlídá, že `/` má dál `'none'`. | #14, #21 (W10) | v řešení |
| T-B1-04 | I | Únik přes hlavičky a cache: `Referer` s ID, citlivé odpovědi API v cache prohlížeče nebo proxy. | `Referrer-Policy: strict-origin-when-cross-origin` (nebo `no-referrer`); odpovědi `/api` s JSON `Cache-Control: no-store`; výjimka jen soubory modelu `private, immutable` (R16, nejsou osobní údaje); `X-Content-Type-Options: nosniff`. | #14, #17 | rozhodnuto |
| T-B1-05 | D | Zahlcení: hromadné požadavky, pomalé nahrávání (slowloris), mnoho otevřených SSE proudů. | `limit_req` v nginx po IP a zvlášť přísnější pro nahrávání, odevzdání kvízu a RUM; `client_max_body_size` jen pro cestu nahrávání (150 MB + rezerva), jinde malý; timeouty čtení těla; limit souběžných SSE na uživatele v app. Přihlášení limituje Keycloak (T-B5-03). `limit_req` doplňuje W2 (kolo 2); W15 zóně přihlášení přidal varianty cesty (velikost písmen, koncové lomítko). | #14 (nginx), #17 (SSE), #95 | v řešení (nginx), rozhodnuto (SSE) |
| T-B1-06 | S, D | RUM endpoint bez tokenu (`sendBeacon` neumí `Authorization`, R23): podvržené metriky, zahlcení logů, vkládání textu do logu. | Přísné zod schéma (jen známá pole, enum názvů metrik, šablona routy), max. velikost těla (8 kB), `limit_req zone=rum` (W11: 20 r/s, burst 100 na adresu – dimenzováno jako ostatní zóny na třídu 300 studentů za jednou NAT adresou; 1 r/s by RUM oslepilo právě při výuce; objem hlídá globální strop událostí v app, W12; zóna platí pro `/api/rum` v jakékoli velikosti písmen i s lomítkem na konci, app směruje striktně), odmítnutí s `400` bez zápisu; data jsou orientační, ne podklad pro rozhodnutí o uživateli. | #96 (W12) | rozhodnuto |
| T-B1-07 | I | Prozrazení verzí a vnitřků: `Server` hlavička, výpis adresáře, `.git`, source mapy, stack trace v chybě. | `server_tokens off`, bez `autoindex`; source mapy remotů se nenasazují veřejně (nahrávají se do monitoringu nebo jsou za přihlášením); `Problem.detail` bez stack trace v produkci (KD-02). | #14, #18, #17 | rozhodnuto |

### B2 – nginx ↔ app

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B2-01 | S | Přímý přístup k app mimo nginx (obejde TLS, limity a hlavičky). | Port app není publikovaný z compose; app poslouchá jen ve vnitřní síti compose; nginx jediný vstup. Vnitřní síť bez TLS a autentizace je přijatá odchylka [R-24](../risks.md#přijatá-rizika). | #14 | rozhodnuto |
| T-B2-02 | S, R | Podvržené `X-Forwarded-For` / `X-Request-Id`: falešná IP v logu a audit s cizím korelačním ID. | nginx hlavičky `X-Forwarded-*` přepisuje (ne připojuje); app důvěřuje právě jednomu skoku proxy (`trust proxy` = 1, W11: `req.ip` = adresa, kterou viděl nginx, ne hodnota od klienta; test a mutant v `apps/api`); `X-Request-Id` se přijme jen ve tvaru podle AUD-006, jinak nové. | #14, #17 | rozhodnuto |
| T-B2-03 | E | App věří hlavičce s identitou, kterou nastavil někdo jiný (např. `X-User`). | Identita jen z ověřeného JWT v `Authorization` (podpis, `iss`, `aud = mish-api`, `exp`); žádná hlavička s identitou z proxy. | #17 | rozhodnuto |
| T-B2-04 | D | Buffering nginx u SSE a velkých odpovědí drží paměť, nebo SSE spadne na timeout proxy. | Pro `/api/operations/*/events` `proxy_buffering off`, `proxy_read_timeout 60s` (> 2× heartbeat 15 s) a bez gzip (W11, ověřuje `smoke.sh` se skutečnou šablonou nginx); pro stažení souborů streamování z GridFS bez načtení do paměti; nginx bez `proxy_cache` pro `/api` (R16). | #14, #17 | rozhodnuto |
| T-B2-05 | T | Request smuggling / nesoulad parsování mezi nginx a Node. | Aktuální nginx a Node (R2), HTTP/1.1 s keep-alive k upstreamu, odmítnutí nejednoznačných `Content-Length` / `Transfer-Encoding` (výchozí chování obou); aktualizace podle skenování (T-X-03). | #14, #13 | rozhodnuto |

### B3 – app ↔ MongoDB (včetně outboxu a fronty)

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B3-01 | T, I | NoSQL injection: operátory (`$ne`, `$where`, `$regex`) z JSON těla nebo dotazu se dostanou do filtru. | Každý vstup ověřený zod schématem na hranici (KD-03), filtry stavěné z typovaných hodnot, `name`/`searchText` jako doslovný řetězec (escapovaný regex, SRC); `$where` a JS na serveru Monga zakázané (`--noscripting`). | #17, #14 | rozhodnuto |
| T-B3-02 | E, I | Modul čte nebo mění cizí kolekci (obejití kontroly přístupu jiného modulu, např. výsledky z `assessment` mimo matici). | Kolekce s prefixem modulu, přístup jen přes repozitář modulu; lint hranic (R3) a test v integračních testech (AR-02). Jeden uživatel Monga pro app (plán M1, §1, #94); izolaci mezi moduly hlídá lint, ne databáze. | #13, #17 | rozhodnuto |
| T-B3-03 | S, I | Přístup k Mongu z jiného kontejneru nebo zvenku; výchozí účet bez hesla. | Mongo bez publikovaného portu, autentizace zapnutá (SCRAM), uživatel app jen s rolí `readWrite` na databázi MISH, správcovský účet jen pro migrace a zálohy; hesla jako tajemství (T-X-01). | #14, #93 | rozhodnuto |
| T-B3-04 | T, R | Ztráta nebo dvojí zpracování události z outboxu nebo úlohy z fronty (pád mezi zápisem a odesláním, opakování). | Zápis dat, outboxu a úlohy v jedné transakci (replica set); konzument deduplikuje podle `eventId`, úloha je idempotentní (AS-03, AS-04); dead-letter s alertem (AS-02, #96). | #17 (W7) | rozhodnuto |
| T-B3-05 | D | Jedna těžká nebo „otrávená“ úloha (poškozený model) blokuje frontu nebo opakuje se donekonečna. | Limit pokusů a backoff, dead-letter, limit souběhu podle druhu, oddělený pool (bulkhead, AS-02, R17); timeout úlohy. | #17 (W7), #95 | rozhodnuto |
| T-B3-06 | I | Osobní údaje v datech outboxu, fronty nebo dead-letter zůstanou déle, než dovolí retence, nebo se dostanou do logu. | Událost nese ID, ne obsah psaný uživatelem (AS-03, AUD-003); zpracované záznamy outboxu se mažou (TTL index); retence dead-letter a výmaz osobních dat podle #110. | #17, #110 | rozhodnuto (retence otevřená v #110) |
| T-B3-07 | I | Únik databáze přes zálohu (nešifrovaná, na stejném VM). | `infra/backup/backup.sh` (W15) šifruje každou část (dump Monga, dump Postgresu Keycloaku, export realmu) nástrojem **age** už při streamování z kontejneru, takže nešifrovaný dump se nedotkne disku hostitele; na VM leží jen veřejné klíče, soukromý klíč jen u správců mimo VM (runbook [záloh a obnovy](../runbooks/backup-restore.md)); obnova nejdřív ověří kontrolní součty a klíč. Test v CI (`backup-restore.yml`) ověřuje hlavičku age u každé části a že cizí klíč zálohu neotevře. Zálohy mimo VM, 3-2-1 (#93) v M4. | #93, W15 | rozhodnuto (šifrování W15, mimo VM v M4) |
| T-B3-08 | T | Souběžný zápis přepíše cizí změnu (lost update). | `version` a podmíněný zápis, `409 VERSION_CONFLICT` (validace F18, AUTH-021 krok zápis). | #17, řezy | rozhodnuto |

### B4 – nahrávání souborů + clamd

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B4-01 | T, E | Malware v souboru modelu nebo textury se dostane ke studentům. | Nahrání vrací `202`, úloha volá clamd **přímo** jako krok `VIRUS_SCAN`; soubor, který kontrolou neprošel nebo ještě neprošel, se nikde nepoužije a nejde stáhnout (D3, OPS-007). **M2-4:** nahrání po souborech do odkládací oblasti (R30), operace `file-check`: velikost, `VIRUS_SCAN` jako **první** krok (každý soubor bez ohledu na typ), pak typ podle obsahu; infikovaný soubor se hned smaže (R31, bez karantény), operace `failed` `MALWARE_DETECTED`, audit `virus-scan`/`failure` se `file.hash.sha256` a `mish.malware.signature` (učitel signaturu nevidí). Model vzniká jen ze souborů ve stavu `clean` (jinak `409 FILE_SCAN_PENDING` / `422 UPLOAD_UNKNOWN`). Test se skutečným clamd (EICAR). | #86, #17 | rozhodnuto |
| T-B4-02 | D | clamd nedostupný nebo pomalý → buď se soubor použije bez kontroly (fail-open), nebo se zastaví všechna nahrávání. | **Fail-closed:** bez výsledku clamd operace čeká na opakování nebo selže, soubor se nepoužije (AS-07); timeout a circuit breaker; alert na opakovaná selhání (#96). **M2-4:** nedostupný clamd = `VirusScanUnavailableError` → fronta opakuje (10 pokusů, backoff od 5 s), soubor zůstává `checking` a nejde použít; test se zastaveným clamd i mutant „chyba → čistý“. | #86, #95 | rozhodnuto |
| T-B4-03 | D, E | Soubor větší než `StreamMaxLength` clamd projde jako „OK“ nebo chyba velikosti se vyloží jako čistý soubor. | `StreamMaxLength ≥ 150 MB` (+ rezerva), `MaxFileSize`/`MaxScanSize` odpovídající; odpověď clamd jiná než `OK` (včetně `INSTREAM size limit exceeded`) = neprošlo. Test se souborem nad limitem a s EICAR. **M2-4:** soubor 150 MiB (limit) projde clamd (StreamMaxLength 160M) za ~15 s; nad limit app odmítne už při čtení proudu (`413 FILE_TOO_LARGE`), nginx nad 151 MiB odpoví `413` jako problem+json. | #14 (W2), #86 | rozhodnuto |
| T-B4-04 | D | ZIP bomba, hluboký strom souborů, obří počet textur; vyčerpání disku GridFS. | Limit 150 MB na soubor, limit počtu souborů a hloubky stromu (8 úrovní, `InputFileDesc`), archivy rozbalovat s limitem velikosti a poměru komprese (#115); kvóta úložiště na uživatele (k rozhodnutí). **M2-4:** tělo nahrání se čte jako proud do GridFS (nikdy celé v paměti; 150 MiB = růst RSS 25 MB, test < 64 MB), nginx tělo nebufferuje (`proxy_request_buffering off`), CSV oblastí nejvýš 1 MiB; zóna `upload` 30 r/m na adresu (burst 40 = jeden celý model); nepoužité soubory po `expiresAt` (24 h) a sirotky po pádu maže úklid AS-06. **Přerušené nahrání** (zavřená karta, výpadek sítě; za nginx s `proxy_request_buffering off` stejně): app proud souboru ukončí chybou, takže rozpracovaný soubor GridFS se hned smaže (test „aborted upload leaves no chunks“); co by přesto zůstalo (pád procesu), smaže úklid i jako kousky (`chunks`) bez záznamu souboru starší 6 h. Nahrání trvající déle než `MODEL_UPLOAD_MAX_DURATION_S` (1 h) app ukončí, takže úklid nikdy nesmaže nahrání, které ještě běží (DEVCR-M2-4 MAJOR-1). JSON těla `createModel`/`updateModel` (popis s náhledem, MOD-017) mají 800 KiB jen pro ověřený token s rolí z brány těchto operací (teacher, admin; gated `bodyLimits` kitu, M2-5 stage 3, DEVCR-M2-4 MINOR-1); anonym a student mají výchozích 100 kB a větší tělo se nečte ani neparsuje, guard odpoví `401`/`403` (integrační test + mutant). Multipart nahrávání (`/api/models/uploads`) to nemění. | #44, #115 | rozhodnuto (kvóta otevřená) |
| T-B4-05 | T, E | Soubor s jiným obsahem, než říká přípona (HTML/SVG se skriptem jako textura), nebo path traversal v názvu souboru. | Typ podle obsahu (magic bytes), ne podle přípony; jen povolené typy (GLB/OBJ, obrázky textur JPEG/PNG, CSV; MTL se ve v1 nepřijímá); název souboru je jen metadata (nikdy cesta), stahování vždy jako `attachment` s enkódovaným názvem (FILE-016–018), `nosniff`; SVG ve v1 nepovoleno (#115). **M2-4:** `@mish/model-files`: magické bajty GLB (verze 2, délka = velikost)/JPEG/PNG (IHDR), OBJ a CSV podle textu (UTF-8 bez NUL); HTML/SVG jako „textura“ = `FILE_TYPE_MISMATCH`. Role ve stromu přijímá jen své typy (FILE-013). OBJ s odkazem, který je cestou nebo URL, se odmítne (FILE-022, `OBJ_EXTERNAL_REFERENCE`); prostý `mtllib` je jen upozornění, prohlížeč (OBJLoader v `@mish/3d-viewer`) MTL nikdy nestahuje. Název souboru: jen poslední segment, bez řídicích a bidi znaků, NFC, max. 200 znaků. OBJ s bajtem NUL za prvními 64 KiB je poškozený. **CSV oblastí a vzorce:** názvy oblastí se neupravují; CSV publikovaného modelu si stáhne i student a název začínající `=`, `+`, `-`, `@` by tabulkový procesor mohl vyhodnotit jako vzorec (CSV injection). Riziko nízké (CSV píše učitel, stahuje se jako `attachment`); ochrana (např. úvodní `'` při exportu) případně později. | #44, #115, #23 | rozhodnuto |
| T-B4-06 | I, E | IDOR u stažení: student stáhne soubor cizího nebo nezveřejněného modelu podle `fileId`. | Soubor se ověří proti stromu modelu z cesty a přístupu k modelu; mimo strom `404` a audit `download/denied` (FILE-019, AUD-009, R8). **M2-4:** `downloadModelFile` ověří `fileId` proti `fileIds` modelu z cesty, ke kterému guard pustil volajícího (D7); mimo strom `404` + audit `download/denied` (`FILE_NOT_IN_MODEL`); mutant bez kontroly test shodí. Stará adresa po náhradě souborů `404`. | #23, #17 | rozhodnuto |
| T-B4-07 | D | Výpočet textur 150MB modelu zpomalí studenty, kteří píšou kvíz. | Oddělený pool pro těžké úlohy (bulkhead, AS-02), limit souběhu operací zpracování modelu. **M2-4:** `file-check` i `model-processing` běží ve frontě na poolu workeru; zpracování (CSV, textury) čte soubory proudem, finální přepnutí modelu je jedna transakce s `ctx.fence`. | #17, #95 | rozhodnuto |
| T-B4-08 | R | Učitel popře, že nahrál škodlivý soubor. | Operace a model nesou `creatorId`; auditní záznam vytvoření modelu (AUD-001) s `user.id` a výsledek kontroly clamd v logu operace. | #17, #86 | rozhodnuto |
| T-B4-09 | T, D | Opakované nebo souběžné nahrání téhož souboru (dvojklik, opakování po výpadku sítě) založí víc souborů a operací; jiný obsah pod stejným klíčem se tiše nahradí. | `Idempotency-Key` povinný; protože tělo je proud, porovnává se (vlastník, klíč, název, velikost, SHA-256 spočítané při čtení); unikátní index (vlastník, klíč) pustí jen první, opakování vrátí původní operaci a nahraný proud se zahodí, jiný obsah = `422 IDEMPOTENCY_KEY_MISMATCH`. Test: opakování 150MiB souboru nevytvoří druhý soubor. | #123, #44 | rozhodnuto |

### B5 – app / prohlížeč ↔ Keycloak

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B5-01 | S | Krádež autorizačního kódu nebo tokenu při přesměrování (podvržené `redirect_uri`, otevřené přesměrování). | Authorization Code + PKCE `S256` (realm: `mish-spa`, implicitní flow vypnutý); `redirectUris` v produkčním realmu jen přesná adresa aplikace (žádné `*` a `localhost`), `webOrigins` jen ta adresa; `state` ověřený v `@mish/auth` (`oidc-client-ts`, stav PKCE jen v `sessionStorage` záložky do návratu); návratová adresa po přihlášení jen cesta vlastního originu (test proti open redirect); návratová stránka skrytého rámu a okna předává URL přes `postMessage` jen na vlastní origin a příjemce kontroluje origin, zdroj a `state` (test s podvrženou zprávou), kód hned maže z adresy a nic neukládá ani neloguje; kód a `state` přicházejí ve fragmentu (`response_mode=fragment`), takže se nedostanou do logu nginx ani do `Referer`. | #21 (W10), #100 | rozhodnuto (realm pro produkci upravit, dnes dev hodnoty) |
| T-B5-02 | S, E | Přijetí podvrženého nebo cizího tokenu (jiný realm, jiný klient, `alg: none`, vypršelý). | App ověřuje podpis podle JWKS realmu (jen RS256/ES256), `iss`, `aud = mish-api`, `exp`/`nbf` s malou tolerancí; JWKS z vnitřní sítě s cache a obnovou při neznámém `kid`. Role jen z `realm_access.roles` (AUTH-001). | #17 (W4) | rozhodnuto |
| T-B5-03 | S | Hádání hesel, credential stuffing na přihlašovací stránce Keycloaku. | `bruteForceProtected: true` v realmu (5 chyb → dočasný zámek, `permanentLockout: false`, aby nikdo nemohl zamknout celou třídu; statický test `tools/ci/src/hardening-config.test.ts`); rate limit v nginx na odeslání hesla (`login-actions/`) a token endpoint, klíčovaný adresou TCP spojení (ne `X-Forwarded-For`), bez ohledu na velikost písmen a koncové lomítko: 30 r/s, burst 300 na adresu. **Odchylka od zadání #93/#94 (W15, rozhodnutí orchestrátora, varianta A):** doslovné „11. přihlášení za minutu z jedné IP → 429“ (10/min) by zamklo třídu 300 studentů za jednou NAT adresou (nfr.md); limit adresy proto zůstává dimenzovaný na třídu (≥ 600 požadavků za minutu, statický test) a hádání hesel jednoho účtu zastaví detekce útoku hrubou silou v Keycloaku. Test v `infra/scripts/smoke.sh` (`rate-limit-probe.mjs`) čte rate a burst z běžícího nginx (`nginx -T`) a dokazuje, že všechny požadavky pod limitem projdou a první nad ním dostane 429, i když každý nese jiné `X-Forwarded-For`, a že každý jiný zápis cesty spadne do stejné zóny. Politika hesel (délka ≥ 12, kontrola proti uniklým heslům) v realmu zatím chybí; po M4 přihlášení přes univerzitní IdP. | #94, #100, W15 | rozhodnuto (rate limit, W15), otevřené (politika hesel) |
| T-B5-04 | E | Ukradený token (XSS, zařízení) použitý dlouho. | Access token 5 min (`accessTokenLifespan: 300`), tokeny jen v paměti (R16), rotace refresh tokenu (`revokeRefreshToken`) k zapnutí, SSO session idle 30 min / max 10 h; SSE končí s `exp` (R16, návrh). **Neověřeno (W10, DEVCR-V4):** `@mish/auth` drží v každé záložce vlastní řetěz tokenů z vlastní tiché obnovy; jestli rotace s `revokeRefreshToken` a detekcí opakovaného použití při víc záložkách neukončí relaci jiné záložky, je nutné vyzkoušet na stacku s produkčním nastavením realmu (dvě záložky, obnova v obou) před uzavřením položky produkčního realmu (M4). | #21, #17, #100 | rozhodnuto (rotace k zapnutí, test víc záložek v M4) |
| T-B5-05 | E | Testovací klient `mish-e2e` s direct grant (heslo přes API) a testovací uživatelé v produkčním realmu. | Produkční realm se generuje bez `mish-e2e` a bez seed uživatelů; kontrola v release skriptu, že realm pro produkci tyto položky nemá. | #100, #101, #15 | otevřené |
| T-B5-06 | E | Administrační konzole Keycloaku dostupná z internetu; správce bez druhého faktoru. | `/admin` Keycloaku se přes veřejný nginx nevystavuje (blokované na bráně, W2; správa jen tunelem / správcovskou sítí); OTP povinné pro účty skupiny `MISH-spravci` a pro master realm. | #14, #94 | v řešení (konzole blokovaná na bráně, #14), otevřené (OTP, #94) |
| T-B5-07 | D | Výpadek Keycloaku: nikdo se nepřihlásí; app bez JWKS neověří tokeny. | Health check a restart v compose, JWKS cache v app (platné tokeny fungují dál do `exp`), monitoring (#96); R-08. | #95, #96 | rozhodnuto |
| T-B5-08 | R | Uživatel popře akci provedenou pod jeho účtem. | Audit s `user.id` (`sub`) a `trace.id` (AUD-003); události přihlášení v Keycloaku (`eventsEnabled`) s uchováním podle #110. | #17, #100 | rozhodnuto (události Keycloaku k zapnutí) |
| T-B5-09 | I | Únik e-mailu a jména přes token nebo API (`preferred_username` v odpovědích). | Do UI a výpisů jen jméno autora (AUD-008), `sub` v logu, ne jméno (AUD-007); token nese jen nutné claimy (scopes klienta). | #17, #100 | rozhodnuto |

### B6 – načítání remotů (Module Federation)

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B6-01 | T, E | Podvržený `remoteEntry.js` nebo chunk (z jiného originu, z cache po změně) spustí cizí kód s přístupem k tokenu. | Remoty se načítají jen ze **stejného originu** z adresáře vydání (seznam remotů je v buildu shellu, ne v datech nebo URL); CSP `script-src 'self'` bez CDN; soubory vydání jsou jen ke čtení (kontejner nginx s read-only mountem). | #18 (W8), #14 | rozhodnuto |
| T-B6-02 | T | Nesoulad verzí: starý shell s novým remotem (rozbitý stav, obejití kontroly v UI). | Jedno vydání do adresáře s verzí, atomické přepnutí (MF-04, #101); `remoteEntry` s hashem v názvu nebo `no-cache` u manifestu, chunky `immutable`. Kontrola v UI je jen pohodlí, rozhoduje server (AUTH-012). | #18, #101 | rozhodnuto |
| T-B6-03 | T | Kompromitovaná závislost (npm) v buildu shellu nebo remotu. | Lockfile, `pnpm install --frozen-lockfile`, skenování závislostí v CI, Renovate s review; žádné skripty `postinstall` mimo povolený seznam (pnpm 12 `allowBuilds`); SBOM obou image jako artefakt vydání a trivy gate v CI (W15, T-X-03). | #13 (W1), #94 | rozhodnuto |
| T-B6-04 | D | Nedostupný nebo poškozený remote shodí celou aplikaci. | Error boundary kolem remotu s `key` podle remotu (MF-06, ověřeno prototypem). | #18 | rozhodnuto |
| T-B6-05 | I | Remote čte data jiného remotu nebo token mimo `@mish/auth`. | Remote nesahá do jiného remotu (MF-02, lint R3); token jen přes API `@mish/auth`, které ho nevystavuje jako globální proměnnou; ve v1 jsou všechny remoty z jednoho repa a jednoho vydání (stejná důvěra). | #13, #21 | přijaté (stejná důvěra ve v1; otevřít s nezávislými remoty po v1) |

### B7 – obsah kapitoly (učitel → student)

Obsah kapitoly je jediné místo, kde text od jednoho uživatele dostanou do prohlížeče všichni ostatní, a nese inline HTML
(formátování, odkazy, odkazy na oblasti modelu). Hranice proto neleží v síti, ale v datech: **jeden whitelist**
v `@mish/content` (M2-2, R33, R34) platí na serveru při uložení i importu (`parseContent` z `@mish/content/schema`)
i v prohlížeči při čtení (renderer `@mish/content/react`), takže uložený obsah je kanonický a renderer je bezpečný
i nad dokumentem, který schématem neprošel.

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-B7-01 | T, E | Uložené XSS: skript, obsluha události (`on*`), `style`, `<svg>`/`<math>` nebo mutace DOM (`<noscript>`, komentáře, neuzavřené značky) v inline HTML bloku spustí kód u studenta s jeho tokenem. | Inline HTML se nikdy nepropouští: parsuje se do stromu povolených uzlů (`b`, `i`, `u`, `s`, `code`, `br`, `a[href]`, `mark.texture-link[data-model-id][data-texture-id][data-color]`) a znovu serializuje s escapovaným textem, takže výstup obsahuje jen tyto značky a atributy bez ohledu na rozdíly parserů; obsah `script`, `style`, `noscript`, `template`, `svg`, `math` aj. se zahodí. Renderer staví React prvky ze stejného stromu, bez `dangerouslySetInnerHTML` (lint VO-04 bez výjimky v balíčku, test). Korpus 70 škodlivých vzorků (OWASP filter evasion, SVG/MathML, mXSS) ověřuje výstup sanitizace i rendereru nezávislým parserem (jsdom); mutanty (`href` bez kontroly schématu, povolený `style`) korpus shodí. Druhá linie: CSP `script-src 'self'` bez `unsafe-inline` (T-B6-01). | M2-2 (#25), M2-5 (volání `parseContent` při uložení), M2-11 (import) | rozhodnuto pro uložení (M2-5: `createChapter` i `updateChapter` ukládají jen výstup `parseContent`, integrační test s `<img onerror>`, `onclick` a `javascript:` a mutant „úprava bez sanitizace“); import zapojí M2-11 přes stejnou cestu |
| T-B7-02 | T, E | Nebezpečná URL v odkazu nebo obrázku: `javascript:`/`vbscript:`/`data:` (i skryté v entitách, tabulátoru, nových řádcích), obrázek z cizího serveru (sledování čtenářů) nebo SVG se skriptem. | Odkaz jen `http`, `https`, `mailto` a relativní; schéma se kontroluje po dekódování entit, hodnota s řídicím znakem se odmítne. Obrázek jen jako data URL PNG/JPEG/WebP s kontrolou magických bajtů a limitem 2 MiB (soubory obrázků až #51 ve v1.1); renderer zdroj ověří znovu a jiný nevykreslí. Href, který parser URL nepřečte (`//`), se zahodí. Odkaz, který podle rozboru URL jako v prohlížeči vede mimo origin aplikace (i `//host`, `\\host`, `/\host`, `http:host`), dostane `rel="noopener noreferrer"`. | M2-2, #51 | v řešení |
| T-B7-03 | T | Import z Moodlu (#115) přinese HTML a SVG mimo editor. | Import převádí HTML na bloky a inline HTML pouští přes stejný whitelist (`parseContent`); nepřevedený kus je blok `unconverted` jen s prostým textem (kontrola kapitoly ho hlásí). SVG ve v1 obsah nepřijímá (jen PNG/JPEG/WebP). | M2-11 (#115) | rozhodnuto |
| T-B7-04 | D | Obří nebo hluboce vnořený dokument zahltí server při ukládání (zablokuje smyčku událostí API) nebo prohlížeč při čtení. | Rozpočet celého dokumentu `CONTENT_LIMITS.documentBytes` = 16 MiB UTF-8 JSON, kontrolovaný v `parseContent`/`parseContentJson` před validací (chyba `document-too-large` na kořeni); dál limity schématu (2000 bloků, 20 000 znaků na inline pole, seznamy do hloubky 8, tabulka 200 × 20, obrázek 2 MiB), vnoření inline značek nejvýš 16, chyby validace nejvýš 20. Tokenizér i stavba stromu jsou lineární (každý token O(1), DEVCR-M2-2 MINOR-1): 300 kB neuzavřených `<span>` 20 ms (dřív 1,7–7,8 s), 5 MB polí na limitu v `parseContentJson` 0,23 s; testy hlídají růst času CPU mezi n a 4n (lineární kód ~4×, kvadratický ~16×, mez 7×), ne milisekundy. Limit těla uložení kapitoly (M2-5) je `documentBytes` v Nest i v nginx (`location ~ ^/api/chapters(/[^/]+)?/?$` s `client_max_body_size 16m`). V app je limit **podmíněný rolí** (`bodyLimits` `{ limit, roles }` v `@mish/service-kit`, DEVCR-M2-5 MAJOR-1): tělo se přečte a parsuje až po ověření tokenu s rolí z brány `createChapter`/`updateChapter` (teacher, admin). Anonym, student nebo podvržený token mají výchozích 100 kB; větší tělo se zahodí bez bufferu a bez `JSON.parse` (`UNREAD_BODY`) a guard odpoví `401`/`403`. nginx v location kapitol odmítne požadavek bez `Authorization` hned `401` (problem+json) ještě před čtením těla; tělo s `Content-Length` nad 16m odmítne `413` (HTML, problem+json pro 413 zavádí M2-4). Uložený dokument musí projít i limitem BSON 16 MiB (Mongo): zápis kontroluje `BSON.calculateObjectSize` (obsah s rezervou 256 kB na zpřístupnění, jiné zápisy 16 kB) a odmítnutí serveru/driveru (10334, 17419/17420, `BSONError`, `RangeError` serializéru) mapuje na `422 CONTENT_INVALID` `document-too-large` místo `500` (DEVCR-M2-5 MINOR-2). Testy: integrační (anonym/student 15–17 MiB → 401/403 bez parsování, učitel 4 MB projde, nad 16 MiB 413, 480 tabulek → 422, zpřístupnění u dokumentu na limitu → 422), `tools/ci` (16m, 401 bez `Authorization`), test kitu; každý s mutantem. **Zbytkové riziko (přijaté):** přihlášený učitel nebo správce smí poslat 16 MiB a app ho parsuje (~0,3–0,6 s smyčky událostí a ~200 MB haldy na tělo, změřeno v DEVCR-M2-5); student s platným tokenem nebo kdokoli s libovolnou hlavičkou `Authorization` donutí nginx bufferovat až 16 MiB a app je zahodit (bez parsování). Brzdí to zóna `api` (100 r/s na adresu); omezení souběhu velkých těl na uživatele a k6 měření patří do #130 (M3). | M2-2, M2-5 | rozhodnuto (M2-2 limity a výkon, M2-5 limity těla) |
| T-B7-05 | S, T | Odkaz na oblast míří na model nebo oblast mimo kapitolu (zavádějící zvýraznění, odkaz na nezveřejněný model). | Kontrola kapitoly (`checkChapter`) hlásí odkaz na oblast mimo modely kapitoly jako chybu, která brání uložení; renderer ukáže tlačítko jen pro oblast, která v načtených modelech existuje, jinak prostý text (#49). Atributy odkazu na oblast mají pevný tvar (id `[A-Za-z0-9_-]`, barva `#rrggbb`). Server (M2-5) staví index oblastí z `models.getAreas` pro modely kapitoly a `AREA_LINK_MISSING` vrací jako `422 CONTENT_INVALID` při uložení i publikování (integrační test). | M2-2, M2-5, M2-8 | v řešení (server M2-5 hotový, renderer M2-8) |

### Napříč hranicemi

| ID | STRIDE | Hrozba | Ošetření | Vlastník | Stav |
|---|---|---|---|---|---|
| T-X-01 | I | Tajemství (hesla Monga, klient `mish-api`, klíče záloh) v repu, image nebo logu. | Žádná tajemství v repu, skener tajemství v CI (KD-05); na VM soubory šifrované **sops + age** (plán M1, §1; postup v runbooku [záloh a obnovy](../runbooks/backup-restore.md#tajemství-na-vm-sops--age), nasazení na VM v M4), předané jako Docker secrets / soubory, ne v `environment` image; rotace popsaná v runbooku. Klíče záloh (age) nejsou v repu ani na VM: testy si generují vlastní páry. | #13, #94, #100 | rozhodnuto |
| T-X-02 | E | Kontejner s rootem nebo zapisovatelným FS rozšíří průnik na VM. | Kontejnery bez roota (`user`), `read_only: true` kde jde, `cap_drop: [ALL]`, `no-new-privileges`; jen nginx publikuje porty. Vlastní image `mish-app` a `mish-web` běží jako `node` (uid 1000), app navíc s `read_only`, `cap_drop: [ALL]` a `no-new-privileges` (W11); nginx od W15 běží celý jako uid 101 (`user: 101:101`, porty 8080/8443 uvnitř kontejneru, porty na hostiteli beze změny), s `read_only`, tmpfs pro pid, dočasné soubory a vygenerovanou konfiguraci, `cap_drop: [ALL]` a `no-new-privileges`; klíč certifikátu patří uid 101 s právy 0400. Oficiální image nginx, ne `nginxinc/nginx-unprivileged`: ten vychází nejvýš ve verzi 1.30.6 s CRITICAL zranitelnostmi nginx opravenými v 1.30.7 (trivy, W15). `infra/deploy/verify.sh` po každém nasazení kontroluje, že žádný proces služeb neběží jako root, s **jedinou přijatou výjimkou**: `tail -f /dev/null` ve vstupním skriptu image clamav (`clamd` a `freshclam` běží jako `clamav`). Mongo, Postgres, Keycloak a clamd zůstávají se zapisovatelným FS (zapisují data a stav mimo svazky); jejich procesy ale root nejsou. | #14 (W2), #94, W11, W15 | rozhodnuto (1 výjimka) |
| T-X-03 | T, E | Zranitelná závislost nebo základní image (R-06). | `security-scan.yml` (W15): trivy selže na každé CRITICAL v `pnpm-lock.yaml` (včetně dev závislostí), ve vlastních image `mish-app` a `mish-web` i v image třetích stran z `infra/compose.yaml`; jediná výjimka je `.trivyignore.yaml`, kde každá položka má jedno CVE, místo, zdůvodnění a platnost nejvýš ~90 dní (test v `tools/ci`); týdenní běh zachytí nová CVE. SBOM (syft, SPDX) obou image je artefakt vydání (`release.yml`). Renovate; aktualizace v rámci vydání (#101). | #13, #94, W15 | rozhodnuto |
| T-X-04 | R, I | Audit nejde dohledat nebo ho lze změnit; audit obsahuje osobní obsah. | Audit jako ECS proud `mish.audit` (R9) odesílaný mimo VM do úložiště logů (#96), kde ho app nemůže měnit; bez obsahu psaného uživatelem (AUD-003); úspěšná stažení se neaudituje (R8). | #17, #96 | rozhodnuto (úložiště logů mimo VM v M4) |
| T-X-05 | E | Chybná buňka matice nebo chybějící kontrola u nové operace (IDOR, eskalace). | Matice jako jediný zdroj pravdy, `x-mish-roles` / `x-mish-permission` u každé operace (Spectral), generované testy povoleno / zakázáno pro každou buňku, `undecided` = `deny`. | #17 (W4), #111 | rozhodnuto |
| T-X-06 | I | Klíč odpovědí kvízu se dostane ke studentovi (R-16). | Kvízy kapitoly bez otázek a odpovědí, `with-answers` jen vlastník a správce (AUTH-013). | #73, #26 | rozhodnuto |
| T-X-07 | T, E, D | Známá CRITICAL zranitelnost v image třetí strany, pro kterou ještě neexistuje opravená verze (stav 2026-11-28, W15). | Keycloak 26.6.2 → **26.7.5** připnutý digestem (odstraněno 5 CRITICAL včetně `keycloak-services` CVE-2026-18963). Zbývají dvě v základu UBI9 každého vydaného image 26.7/26.8: OpenJDK CVE-2026-114938 (spuštění kódu přes poškození paměti, jen x86-64 s AVX-512 VBMI) je **zmírněné** volbou `-XX:UseAVX=2` v `JAVA_OPTS_APPEND` (JIT nepoužije instrukce AVX-512; na amd64 v emulaci ověřeno jen, že JVM volbu přijme – `jcmd VM.flags` ukazuje `UseAVX=2` z příkazové řádky –, účinek tam pozorovat nejde, protože emulovaný procesor AVX-512 nemá a výchozí hodnota je také 2; **na skutečném VM s AVX-512 v M4 ověřit**, že výchozí hodnota je 3 a volba ji sníží na 2; na arm64 volba neexistuje a CVE se netýká); ca-certificates CVE-2026-114406 (nedůvěra mezilehlým CA eMudhra) není dosažitelné, Keycloak nenavazuje odchozí TLS. Obě přijal vlastník projektu 2026-11-28 (W15) jako položky `.trivyignore.yaml` s platností 30 dní. Dále přijaté s platností 90 dní: Go `stdlib` v `gosu` image mongo a postgres (nedosažitelné) a `libxml2` v clamav (dosažitelné přes nahraný soubor, dopad pád clamd, krok skenu selže bezpečně podle D3). **M4 (před skutečným VM a produkcí):** znovu ověřit obě CVE základu Keycloaku a položky odstranit, jakmile vyjde opravený image (volbu `UseAVX` pak zrušit); platnost položek to vynutí sama. | #94, W15, M4 | přijaté s termínem (M4) |

## Co z analýzy plyne pro M1

- **W2 (#14):** T-B1-01, -03, -04, -05, -07, T-B2-01, -02, -04, T-B3-01, -03, T-B4-03, T-B6-01,
  T-X-02 jsou konfigurace nginx, clamd a compose; testy hlaviček proti lokálnímu nginx.
- **W4 / W7 (#17):** T-B2-03, T-B3-04, -05, T-B5-02, T-X-05.
- **W15 (#93, #94):** T-B3-07 (šifrované zálohy), T-B5-03 (limit přihlášení, odchylka od „11./min“), T-X-01
  (sops + age), T-X-02 (nginx bez roota), T-X-03 a T-X-07 (trivy, SBOM, výjimky s termínem).
- **Otevřené** (bez rozhodnutí, vlastník je musí vyřešit do konce M1, jinak zapsat jako přijaté
  riziko v [registru](../risks.md)): T-B5-03 politika hesel, T-B5-05 produkční realm bez e2e klienta
  (obojí s T-B5-01 a T-B5-04 jako [R-23](../risks.md#registr)),
  T-B5-06 OTP správců (konzole Keycloaku je blokovaná na bráně), kvóta úložiště v T-B4-04.

## Kdy analýzu aktualizovat

- nová komponenta nebo externí systém (Moodle / LTI, univerzitní IdP, monitoring mimo VM, úložiště
  záloh, Kafka po v1);
- nový druh vstupu od uživatele (obrázky v kapitole #51, import z Moodlu #52);
- nezávisle vydávané remoty (B6 přestane platit „stejná důvěra“);
- před penetračním testem (M5) a po každém bezpečnostním incidentu.
