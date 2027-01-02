# Lokální stack (infra v compose)

Celá infrastruktura v1 podle [ADR 0001](../adr/0001-stack-v1.md) a [ADR 0002](../adr/0002-hosting.md) jako
jeden `docker compose`: MongoDB (jednouzlový replica set), Keycloak 26 + PostgreSQL, nginx (TLS, `/api`,
`/auth`, statický frontend), clamd a služba `app`. V samotném `compose.yaml` je `app` zástupce se stejným
kontraktem jako `apps/api`; skutečné image `mish-app` a `mish-web` k němu přidá při nasazení
`infra/compose.staging.yaml` ([deploy.md](deploy.md)). Stejné soubory poběží i na VM; lokální a „staging-like“
prostředí se liší overlayem `compose.staging.yaml` a env souborem (`infra/.env` × `infra/staging.env`).

## Spuštění a zastavení

```bash
cp infra/.env.example infra/.env          # jen poprvé; hodnoty jsou jen pro lokální stroj
docker compose -f infra/compose.yaml up -d --wait
infra/scripts/smoke.sh                    # ověří Mongo, Keycloak, hlavičky, clamd; vrací počet chyb
```

Na čerstvém stacku servíruje nginx zástupné vydání (`current` → `placeholder`), které nemá `page-init.js` ani
`mf-manifest.json`: `smoke.sh` to napíše a kontrolu hlaviček těchto dvou souborů přeskočí. U každého jiného vydání
musí oba soubory existovat, jinak je to chyba. U vydání se přeskočí kontroly, které potřebují soubory zástupného
vydání (`/static/probe/*`, `/remotes/placeholder/*`): cache hlavičky, bezpečnostní hlavičky, gzip a MIME typy
hashovaných souborů a remotů se pak nezkontrolují. Nedělá to ani `infra/deploy/verify.sh` (ze souborů vydání ověří
jen, že se servíruje `remoteEntry.js` každého remotu a stránka shellu). Když některá sonda (`rate-limit-probe.mjs`,
`sse-probe.mjs`, `clamd-instream.pl`) nedostane žádnou odpověď (nepřipojí se nebo neověří certifikát), skončí kódem 3
a `smoke.sh` ohlásí jednu chybu s hláškou `connection error:` / `certificate error:` místo kontrol, které na ní
závisí: nic se nezměřilo. Spojení, které brána ukončí až po první odpovědi, taková chyba není: `rate-limit-probe.mjs`
výsledek změří (v JSON `connectionEnded`) a selžou jednotlivé kontroly (např. přihlášení bez jediné `429`). Když
`sse-probe.mjs` po odpovězeném prvním požadavku nedostane odpověď na druhý (SSE), skončí kódem 1 bez naměřených
hodnot a kontroly SSE selžou.

```bash
docker compose -f infra/compose.yaml down        # zastaví, data zůstanou
docker compose -f infra/compose.yaml down -v     # zastaví a smaže data, certifikát i vydání
```

`up --wait` skončí, až jsou všechny služby `healthy` (na tomto Macu z čistého stavu ~20 s; clamd může
při prvním stažení signatur trvat déle). Projekt se jmenuje `mishv1`, takže kontejnery a svazky se
nepletou se starým systémem (projekt `mish`).

Každé heslo v `compose.yaml` je povinné a nemá výchozí hodnotu. Chybí-li, compose nenastartuje a řekne
které, např. `required variable MONGO_ROOT_PASSWORD is missing a value: set MONGO_ROOT_PASSWORD in
infra/.env`. Kde je stack dostupný ze sítě, hesla se generují (`openssl rand -base64 32`).

## Porty a adresy

| Co | Adresa | Poznámka |
|---|---|---|
| frontend (aktuální vydání) | <https://localhost:9443/> | self-signed certifikát, prohlížeč ho jednou odsouhlasí |
| API | `https://localhost:9443/api/...` | nginx předá celou cestu na `APP_UPSTREAM` (výchozí `app:3000`) |
| Keycloak | `https://localhost:9443/auth/realms/mish` | issuer tokenů = tato adresa |
| HTTP | <http://localhost:9080/> | jen přesměrování na `EXTERNAL_BASE_URL` |

Porty 80/443 a 8080/8443 na tomto stroji používají stacky starého systému, proto 9080/9443
(`HTTP_PORT`, `HTTPS_PORT`). Při změně portu nebo hostitele se musí shodovat `EXTERNAL_BASE_URL`,
`EXTERNAL_HOSTNAME` a `HTTPS_PORT`. HTTPS odpovídá jen na hostitele `EXTERNAL_HOSTNAME`; jiná
hlavička `Host` (i `https://127.0.0.1:9443`) dostane `421`, aby `X-Forwarded-Host` pro app nešel
podvrhnout. Mongo, Keycloak, Postgres a clamd nevystavují žádný port; jsou dostupné jen ze sítě
compose.

Certifikát bránu vydá `cert-init` jen tehdy, když ve svazku `mishv1_gateway-certs` žádný není. Pro
curl bez `-k`:

```bash
docker compose -f infra/compose.yaml exec -T nginx cat /etc/nginx/ssl/fullchain.pem > /Users/$USER/mish-ca.pem
curl --cacert /Users/$USER/mish-ca.pem -I https://localhost:9443/
```

Skutečný certifikát (staging, produkce) se nahraje do stejného svazku jako `fullchain.pem` a
`privkey.pem` a pak `docker compose -f infra/compose.yaml up -d --force-recreate nginx`: nginx běží bez roota
jako uid 101 (W15) a `cert-init`, který se při `up` spustí znovu, oba soubory předá uid 101 (klíč 0400). Po
pouhém `restart nginx` by klíč patřící rootu nginx nepřečetl.

## Uživatelé (testovací realm)

Realm `mish` z `infra/keycloak/realm-mish.json` se importuje při prvním startu Keycloaku
(`KEYCLOAK_COMMAND=start-dev --import-realm`). Je to **testovací** realm, do produkce nepatří.

| Uživatel | Heslo | Role v tokenu (`realm_access.roles`) |
|---|---|---|
| `alice` | `password` | `teacher` (skupina `MISH-ucitele`), `student` |
| `bart` | `password` | `student` |
| `carol` | `password` | `admin` (skupina `MISH-spravci`), `student` — `admin` neobsahuje `teacher` (D2) |
| `dana` | `password` | `teacher` (skupina `MISH-ucitele`), `student` — druhá učitelka: cizí obsah (D1) se testuje učitel proti učiteli |
| `erik` | `password` | `student` — druhý student, v ukázkových datech není ve skupině |

Token pro testy API (klient `mish-e2e` s password grantem, jen dev/test):

```bash
curl --cacert /Users/$USER/mish-ca.pem -d grant_type=password -d client_id=mish-e2e \
  -d username=alice -d password=password \
  https://localhost:9443/auth/realms/mish/protocol/openid-connect/token
```

Realm se importuje jen do prázdné databáze Keycloaku. Změna `realm-mish.json` se projeví po
`down -v` (nebo po smazání svazku `mishv1_keycloak-db-data`).

### Ochrana proti hrubé síle

Zapnutá v realmu (#14, převzato z mishappfrontend#70): po **5 chybných heslech** se účet dočasně
zamkne (60 s, s každým dalším zamčením déle, nejvýš 15 min), počítadlo se nuluje po 12 h. Pokusy
rychlejší než 1 s po sobě zamknou účet hned na 60 s. Zamčený účet dostane stejnou chybu jako špatné
heslo (`invalid_grant`), aby útočník nepoznal, že zámek nastal. `smoke.sh` zamčení ověřuje na `alice`
a na konci ji odemkne. Ruční odemčení:

```bash
docker compose -f infra/compose.yaml exec keycloak /opt/keycloak/bin/kcadm.sh config credentials \
  --config /tmp/kcadm.config --server http://localhost:8080/auth --realm master --user admin
docker compose -f infra/compose.yaml exec keycloak /opt/keycloak/bin/kcadm.sh \
  delete attack-detection/brute-force/users --config /tmp/kcadm.config -r mish   # všechny uživatele
```

### Administrace Keycloaku

Přidání uživatele a role: [accounts.md](accounts.md).

Administrátorská konzole a admin REST API Keycloaku (`/auth/admin…`) a realm `master` nejsou přes
nginx dostupné: brána odpoví 404 sama, bez předání Keycloaku, a to v každém zápisu, který nginx
normalizuje na tuto cestu (bez koncového lomítka, s dotazem, se zdvojeným lomítkem, s `./..`, s `%XX`,
s `;` i v jiné velikosti písmen; #369). Jiné zápisy, např. `/auth/admin.`, dojdou do Keycloaku a ten je
za správu nepovažuje (400/404). Brána tak nenabízí přihlášení správce. Varianty hlídá
`tools/ci/tests/gateway-auth-admin.test.ts`, `infra/scripts/smoke.sh` a přes živou bránu
`e2e/specs/gateway-auth-admin.spec.ts` (#375). Správa jde přes `kcadm.sh`
v kontejneru (viz výše; heslo je `KEYCLOAK_ADMIN_PASSWORD` z `infra/.env`). Kdo lokálně potřebuje
konzoli, může si dočasně vystavit port Keycloaku jen na `127.0.0.1` v neverzovaném override souboru.

### Produkce

`KEYCLOAK_COMMAND=start` (bez `--import-realm` a bez `start-dev`): zapne kontroly, které vývojový režim
vypíná, a testovací uživatelé ani klient `mish-e2e` se do produkce nedostanou. Produkční realm (bez
testovacích uživatelů a s ostrými redirect URI) se zavede zvlášť — patří k #100 / W11. Bootstrap
správce (`KEYCLOAK_ADMIN_*`) je jen pro první start; pak se nahradí trvalým účtem.

## Co kde běží

| Služba | Účel | Zdraví |
|---|---|---|
| `mongo` | MongoDB 8, replica set `rs0` s jedním členem `mongo:27017`, autentizace s keyfile | healthy až když je uzel PRIMARY |
| `mongo-keyfile` | jednorázově vytvoří keyfile pro replica set | skončí 0 |
| `keycloak`, `keycloak-db` | přihlášení, role, uživatelé; Postgres 17 | `/auth/health/ready` na portu 9000 |
| `clamd` | antivirus pro krok `VIRUS_SCAN` (D3), TCP 3310 | `PING` → `PONG` |
| `app` | **zástupce** `apps/api` se stejným kontraktem: `/api/health` vrací `{"status":"UP"}` (skutečná app přidá `version` = commit), zbytek `/api` 503, mimo `/api` 404; skutečný image nasazuje [deploy.md](deploy.md) | `/api/health` |
| `nginx` | TLS, `/api` → app, `/auth` → Keycloak, frontend z `/srv/releases/current`; běží celý jako uid 101, uvnitř kontejneru porty 8080/8443, read-only FS (W15) | `/healthz` na portu 8080 |
| `cert-init`, `release-init` | jednorázově: self-signed certifikát, zástupné vydání | skončí 0 |

**Připravenost neověřuje přihlášení.** `/api/health/ready` hlásí `UP`, když odpovídá Mongo a Keycloak vydá veřejné
klíče (`certs`). Ty drží Keycloak v paměti, takže při výpadku `keycloak-db` zůstává `UP`, i když přihlášení
končí 500. Přihlášení se ověří uvnitř sítě Keycloaku: `/auth/health/ready` na portu 9000 (jeho součástí je
spojení s databází), zvenku jen skutečným přihlášením (`smoke.sh`, nebo token testovacího uživatele na
vývojovém stacku). Healthcheck služby `keycloak` v `docker compose ps` ukazuje totéž co port 9000.

**Mongo.** Replica set se iniciuje v healthchecku (`rs.initiate` při `NotYetInitialized`). Aplikace se
připojuje jako `MONGO_APP_USER` s právem `readWrite` jen na databázi `MONGO_DB`, nikdy jako root:

```
mongodb://$MONGO_APP_USER:$MONGO_APP_PASSWORD@mongo:27017/$MONGO_DB?replicaSet=rs0&authSource=$MONGO_DB
```

Uživatel aplikace vzniká skriptem `infra/mongo/init-app-user.js` jen při prvním startu s prázdným
svazkem. Healthcheck (`infra/mongo/healthcheck.js`) i `smoke.sh` berou hesla z prostředí kontejneru,
ne z příkazové řádky. Shell s rootem: `docker compose -f infra/compose.yaml exec mongo mongosh -u root -p`.

**clamd.** `StreamMaxLength 160M` (výchozí 25M by 150MB soubor odmítlo), `MaxFileSize 160M`,
`MaxScanSize 400M` a `AlertExceedsMax yes`: soubor, který clamd kvůli limitům nezkontroluje celý,
dostane nález `Heuristics.Limits.Exceeded.*` místo tichého `OK`. Aplikace volá clamd protokolem
INSTREAM; referenční klient je `infra/scripts/clamd-instream.pl`. `clamdscan` se k ověření limitů
nehodí: posílá jen tolik dat, kolik dovoluje jeho vlastní konfigurace, a pak hlásí `OK`.

**clamd a nahrávání modelů (M2-4).** Modul `models` volá clamd jako krok `VIRUS_SCAN` operace `file-check`
(`CLAMD_HOST`, výchozí `clamd`; `CLAMD_PORT` 3310; `CLAMD_TIMEOUT_MS` 120 000 na celý soubor). Nedostupný clamd
nic nepustí dál: krok se opakuje s backoffem (od 5 s, nejvýš po 60 s, 33 pokusů, ~30 min), soubor zůstane „kontroluje se“ a model z něj
nejde vytvořit (`409 FILE_SCAN_PENDING`).
`infra/compose.staging.yaml` proměnné `CLAMD_*` do kontejneru aplikace nepředává (`infra/compose.yaml` má místo
aplikace jen zástupce), takže na stagingu vždy platí výchozí hodnoty; zápis do `staging.env` nic nezmění. Změna
vyžaduje doplnit proměnnou do `environment` služby `app`. Změřeno 29. 11. 2026 proti `clamav/clamav-debian:1.5.5` s limity
výše (Testcontainers, `apps/api/tests/modules/models/models-clamd.test.ts`, Mac s Colimou):

| Soubor | Velikost | Kontrola (nahrání až `clean`) | Nález |
|---|---:|---:|---|
| `simple_model.glb` (starý systém) | 3,9 MB | 0,4 s | žádný |
| `femur.obj` (starý systém, s `mtllib`) | 10,9 MB | 0,9 s | žádný |
| `femur.1001.jpg` / `-parts1.jpg` / `-parts2.jpg` | 2,0 / 0,7 / 0,8 MB | 0,4–0,5 s | žádný |
| `femur.1001-parts1.csv` / `-parts2.csv` | < 1 kB | 0,1 s | žádný |
| generovaný GLB na hraně limitu | 150 MiB | nahrání 2,9–4,8 s, kontrola 14,4–15,1 s | žádný; RSS app +25 MB |

Start kontejneru clamd s načtením signatur trvá ~45 s. `AlertExceedsMax` u skutečných modelů ani u souboru
na hraně limitu falešný nález nedal. nginx pouští na `/api/models/uploads` nejvýš 151 MiB (150 MiB souboru + rámec
multipartu) a tělo nebufferuje; větší tělo odmítne `413` jako problem+json `FILE_TOO_LARGE`.

**Převod modelů (M2-12, ADR 0005 R28/R29).** Operace `model-processing` má krok `CONVERT`: soubor modelu (kořen
stromu) jako OBJ se převede na GLB s kompresí Meshopt (`EXT_meshopt_compression`, pozice a normály kvantované
`KHR_mesh_quantization`, texturové souřadnice nekvantované a svisle přepočtené z pravidla OBJ na pravidlo glTF, MOD-038), GLB se jen znovu zakóduje s Meshopt (už komprimovaný nebo
nezmenšený zůstane, jak je); textury zůstanou, jak byly nahrané. Originál zůstává souborem modelu ke stažení
(`model.id`), prohlížeč načte `viewerFileId`. Výpočet běží ve `worker_threads` uvnitř app, jeden převod najednou na
proces, každý v novém vlákně. `infra/compose.staging.yaml` do kontejneru aplikace předává z tabulky jen `FEATURE_FLAGS`.
Pro `MODEL_CONVERSION_*` a `MODELS_STORAGE_BUDGET_GB` proto na stagingu vždy platí výchozí hodnoty a zápis do
`staging.env` nic nezmění; změna vyžaduje doplnit proměnnou do `environment` služby `app`.

| Proměnná | Výchozí | K čemu |
|---|---:|---|
| `MODEL_CONVERSION_TIMEOUT_MS` | 120 000 | nejdelší převod **od žádosti včetně čekání na vlákno** (max. 540 000, pod 10min timeoutem úlohy fronty); 150MB OBJ trvá ~3 s na Macu, na malém VM čekejte ~10 s, 120 s je ~10× rezerva a patologický soubor blokuje frontu nejvýš 2 min |
| `MODEL_CONVERSION_MAX_HEAP_MB` | 256 | halda V8 vlákna (`resourceLimits`); **minimum 64**: vlákno s 1–2 MB shodí při startu celý proces |
| `MODEL_CONVERSION_MAX_MEMORY_MB` | 512 | všechny ArrayBuffery převodu (typovaná pole, paměť wasm, kopie zapisovače) se odečtou **před** alokací; halda je nepočítá. Vlákno tak nepřesáhne ~0,9 GB (512 + halda 256 + mladá generace 32 + ~60 kód a wasm), v mezích app 0,5–1 GB (ADR 0002) |
| `MODEL_CONVERSION_GLB_RECODE_MAX_MB` | 32 | GLB větší než tohle se znovu nekóduje (`unchanged`, servíruje se, jak je; R28: GLB jen optimalizace) |
| `FEATURE_FLAGS='{"models.conversion":false}'` | zapnuto | vypne převod úplně (D4): modely se servírují, jak byly nahrané |
| `MODELS_STORAGE_BUDGET_GB` | 200 | rozpočet úložiště souborů modelů (disk z ADR 0002); nic neodmítá, jen denní úklid starších stromů zapíše varování `models.previous_trees`, když starší stromy všech modelů dohromady přesáhnou 10 % (MOD-028, runbook deploy.md) |

Selhání převodu (limit, timeout, nečitelný soubor) zpracování nezastaví: model zůstane s originálem, operace
`succeeded` s upozorněním `MODEL_CONVERSION_FAILED` (`reason`: `TIMEOUT`, `RESOURCE_LIMIT`, `INVALID_FILE`, `ERROR`)
v `result.warnings` i v `conversionWarning` modelu; v logu app řádek `event.dataset: mish.models.conversion`.
Změřeno 29. 11. 2026 (Mac, Node 24, `convert.test.ts`, `convert-processing.test.ts`):

| Soubor | Před | Po (GLB) | Převod |
|---|---:|---:|---:|
| `femur.obj` (starý systém, 100 000 trojúhelníků) | 10,9 MB | 0,93 MB | 0,3 s |
| `simple_model.glb` (starý systém, textura uvnitř beze změny) | 3,9 MB | 3,5 MB | < 0,1 s |
| generovaný OBJ na hraně limitu (722 500 vrcholů, 1,44 mil. trojúhelníků) | 149,8 MB | 5,2 MB | celé zpracování 2,7–3,3 s |

Během převodu 150MB OBJ odpovídá `GET /api/health/live` nejhůř za 12 ms (p95 9 ms, v klidu p95 2 ms); RSS procesu
(app i vlákno převodu, v testu s Mongo klientem a Vitestem) vystoupá z ~550 MB na ~820 MB a po převodu vlákno paměť
vrátí. Na VM počítejte pro app s rezervou ~300 MB na jeden běžící převod.

**Proč se GLB nepřevedl (dotazy učitelů).** U GLB je převod jen optimalizace, takže většina důvodů znamená, že se
model zobrazí z nahraného souboru, bez upozornění. V logu app je `event.dataset: mish.models.conversion` a
`mish.conversion.unchanged_reason` nebo `error.message`:

| Výsledek | Důvod | Co učitel vidí |
|---|---|---|
| `unchanged` | GLB větší než `MODEL_CONVERSION_GLB_RECODE_MAX_MB` (32 MB) | nic, model z originálu |
| `unchanged` | GLB už je komprimovaný Meshopt, nebo by po převodu nebyl menší | nic |
| `unchanged` | rozšíření mimo povolený seznam (např. `EXT_structural_metadata`, `EXT_mesh_features`, `KHR_accessor_float16/64`, neznámé; Draco a povinné textury KTX2 odmítne už kontrola nahrání) | nic |
| `unchanged` | víc než 64 obrázků | nic |
| `INVALID_FILE` | GLB s URI (externí soubor, URL, `data:`), dva obrázky na jednom bufferView, klíč nebo hodnota mimo schéma glTF 2.0 (např. přepsaný typ v `sparse.values`), `byteStride` mimo 4–252 / ne násobek 4 / menší než prvek, accessor mimo bufferView, poškozená hlavička nebo JSON | upozornění `MODEL_CONVERSION_FAILED`, model z originálu |
| `RESOURCE_LIMIT` | deklarované velikosti (accessory, Meshopt, obrázky, zápis) přesahují rozpočet; u OBJ extrémně hustý soubor | upozornění, model z originálu |
| `TIMEOUT` | převod nad 120 s (včetně čekání na vlákno) | upozornění, model z originálu |

Povolená rozšíření GLB: `EXT_meshopt_compression`, `KHR_mesh_quantization`, `KHR_texture_transform`,
`KHR_texture_basisu`, `EXT_texture_webp`, `EXT_texture_avif`, `KHR_materials_*`, `KHR_materials_variants`,
`KHR_lights_punctual`, `KHR_node_visibility`, `KHR_mesh_primitive_restart`, `KHR_xmp_json_ld`. U OBJ se nad 64
trojúhelníků na vrchol jen vynechá optimalizace vertex cache (soubor se převede, jen o něco méně těsně).

Pro HTML dokumenty má CSP navíc `'wasm-unsafe-eval'` (dekodér Meshopt, viz Bezpečnostní hlavičky).

**Import z Moodlu (M2-11, #115).** `POST /api/chapters/imports/moodle` (multipart: nejdřív `mainModelId`, pak `file`)
uloží ZIP proudem do GridFS (`chapters_import_files`, nejvýš 150 MiB; nginx 151m bez bufferování, `413` jako
problem+json) a spustí operaci `chapter-import-moodle`: `VIRUS_SCAN` stejným clamd jako modely (vlastní klient,
stejné proměnné `CLAMD_*`; clamd ZIP rozbaluje sám), pak omezený převod a koncept kapitoly. Jeden import naráz na
proces; převod má vlastní limit `MOODLE_IMPORT_CONVERT_MS` (60 000, pak `tooComplex`, bez opakování; jiná chyba převodu po kontrole antivirem je konečná `INTERNAL_ERROR`), timeout celé operace `MOODLE_IMPORT_TIMEOUT_MS` (300 000). Archiv se po importu smaže. Vypínač: příznak
`chapters.moodle-import` (`FEATURE_FLAGS='{"chapters.moodle-import":false}'` → route `404`). Proměnné
`MOODLE_IMPORT_*` (stejně jako `CLAMD_*`) `infra/compose.staging.yaml` nepředává, na stagingu tedy platí výchozí hodnoty;
změna vyžaduje doplnit proměnnou do `environment` služby `app`. Proč import neprošel
(`error.params.reason` u `ARCHIVE_REJECTED`), aby učitel dostal odpověď:

| `reason` | Co se stalo | Co poradit |
|---|---|---|
| `notMoodleExport` | není ZIP, chybí `imsmanifest.xml` (CH-024), manifest s `DOCTYPE` nebo poškozený | exportovat knihu z Moodlu znovu jako balíček IMS |
| `tooLarge` | po rozbalení příliš velký: poměr komprese > 100 u položky nad 1 MiB, součet deklarovaných velikostí > 512 MiB, položka se rozbalí víc, než hlásí, celkem přečteno > 64 MiB (každé čtení se počítá větší z deklarované a komprimované velikosti), nebo clamd nezkontroloval celý (`AlertExceedsMax`) | rozdělit kapitolu na menší |
| `tooManyFiles` | víc než 2000 položek nebo centrální adresář > 2 MiB | odstranit z exportu nepotřebné soubory |
| `unsafePath` | cesta s `..`, absolutní, se `\` nebo řídicím znakem, hlubší než 16, jméno > 512 B, symlink | archiv nevznikl v Moodlu; nepřijímat |
| `encrypted` | šifrovaná položka | exportovat bez hesla |
| `invalidArchive` | ZIP64, vícedílný, neznámá komprese, duplicitní nebo překrývající se položky, neshoda hlaviček, CRC | exportovat znovu |
| `noContent` | žádná položka manifestu s existující stránkou (CH-028) | zkontrolovat, že export obsahuje kapitoly |
| `tooComplex` | převod nestihl vlastní limit `MOODLE_IMPORT_CONVERT_MS` (60 s); konečné, neopakuje se | rozdělit kapitolu nebo zjednodušit stránky |

`MALWARE_DETECTED` = clamd našel malware (signatura jen v auditu). Nepřevedené části jsou v souhrnu (`result.skipped`):
`MISSING_HTML`, `HTML_TOO_LARGE` (stránka > 1 MiB), `HTML_TOO_COMPLEX` (> 20 000 uzlů nebo hloubka > 256),
`UNSUPPORTED_ELEMENT` (video, audio, iframe, H5P, vložené SVG, vzorec, formulář → blok „nepřevedeno“), `MISSING_IMAGE`,
`EXTERNAL_IMAGE` (obrázek z webu se nestahuje), `IMAGE_UNSUPPORTED_TYPE` (BMP a jiné), `IMAGE_TOO_LARGE` (> 2 MiB,
SVG > 512 KiB), `IMAGE_INVALID`, `SVG_SANITIZED` (SVG se uložilo očištěné; `<use>` a `<symbol>` se vždy zahodí), `SVG_REJECTED`, `ARCHIVE_LINK` (odkazy uvnitř archivu na jiné než obrázky nepřevedeny, jen text; `params.count`; odkaz bez schématu na jiný server, např. `//host`, zůstane jen textem bez hlášení, jako nepovolené schéma), `IMAGE_IN_INLINE` (obrázek v položce seznamu, buňce, citaci nebo nadpisu), `TEXT_TRUNCATED`, `CONTENT_LIMIT` (bloky, položky seznamu,
tabulka nebo 12 MiB obrázků v dokumentu), `SUBCHAPTER_LIMIT` (> 500 podkapitol), `PAGE_ENCODING` (stránka nebo manifest není v UTF-8 ani
v kódování, které sám uvádí; přečte se jako UTF-8 – stránka převedená je, přehled ji proto neuvádí pod „Nepřevedeno“,
ale zvlášť ke kontrole), `MORE_SKIPPED`. Převod: podkapitola
= nadpis úrovně 1, nadpisy stránky pod ním podle pořadí úrovní na stránce (nejvyšší použitá → 2, další → 3, ostatní → 4; skutečné knihy začínají h3/h4), `<hr>` se zahodí, obrázek má `alt`
z atributu a popisek z textu odstavce. Odkaz na obrázek JPG/PNG/GIF uvnitř archivu (relativní cesta, stejná
pravidla cest) nechá text odkazu a za blok přidá obrázek s `alt` = text odkazu (prázdný → název souboru); stejné limity,
kontrola magických bajtů, jedno čtení na soubor a rozpočet jako u vložených obrázků (rozhodnutí uživatele, M2-11).

**Výměna `app`.** Zástupce se nahradí přepsáním služby `app` v druhém compose souboru (image a
příkaz; healthcheck už míří na `/api/health`), nebo se nginx nasměruje jinam přes `APP_UPSTREAM`. nginx překládá jména
upstreamů při každém požadavku, takže po znovuvytvoření kontejneru `app` ho není třeba restartovat
(ve starém systému to bylo nutné).

## Vydání frontendu

nginx servíruje `/srv/releases/current`, symlink na adresář s verzí ve svazku `mishv1_releases`
(MF-04: shell a remoty jednoho buildu se přepnou najednou). Dokud se nenasadí první vydání
([deploy.md](deploy.md)), ukazuje `current` na zástupné vydání `placeholder` (stránka, hashovaný styl a falešný remote
`remotes/placeholder/`, na kterém `smoke.sh` ověřuje pravidla níže).

Aby přepnutí bylo atomické i v prohlížeči, řídí nginx cache podle tvaru jmen (Rsbuild):

| Cesta | `Cache-Control` | Chybějící soubor |
|---|---|---|
| `/static/**` (hashované soubory shellu) | `public, max-age=31536000, immutable` | `404` |
| `/remotes/<remote>/static/**` (hashované soubory remotu) | `public, max-age=31536000, immutable` | `404` |
| `/remotes/<remote>/remoteEntry.js`, `mf-manifest.json` a ostatní pod `/remotes/` | `no-cache` | `404` |
| vše ostatní (`index.html`, soubory v kořeni vydání, klientské routy) | `no-cache` | `index.html` (routy vlastní shell) |

Pod `/static/` a `/remotes/` proto smí být jen soubory s hashem v názvu, resp. soubory s pevným
jménem, které se mají pokaždé ověřit. Přepnutí je jedno přejmenování symlinku (atomické):

```bash
docker run --rm -v mishv1_releases:/srv/releases -v "$PWD/dist:/dist:ro" nginx:1.30.8-alpine sh -c '
  cp -R /dist /srv/releases/2026.12.01-abc123 &&
  ln -s 2026.12.01-abc123 /srv/releases/current.next &&
  mv -T /srv/releases/current.next /srv/releases/current'
```

Návrat k předchozímu vydání je totéž s jeho adresářem. Při nasazení to dělá nástroj `infra/deploy/release-volume.mjs`
v image `mish-web` ([deploy.md](deploy.md)).

## Bezpečnostní hlavičky

Na každé HTTPS odpovědi (`infra/nginx/snippets/headers-common.conf`): `Strict-Transport-Security`
(1 rok), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`. Frontend a `/api`
mají navíc (`headers-page.conf`) CSP bez `'unsafe-inline'` a `'unsafe-eval'` s `base-uri 'none'` a
`frame-ancestors 'none'` (VO-04, threat model T-B1-02) a `X-Frame-Options: DENY` (T-B1-03). HTML dokumenty
(`location /`: `index.html` a všechny routy shellu) dostávají `headers-document.conf`, tedy stejnou politiku
s jediným zdrojem navíc, `script-src 'wasm-unsafe-eval'` (M2-12): dekodér Meshopt převedených modelů ve 3D
prohlížeči kompiluje WebAssembly. Skripty, styly, remoty a `/api` ho nemají; `tools/ci/tests/csp-wasm.test.ts`
hlídá, že se obě politiky jinak neliší. Textové odpovědi mají `charset=utf-8`.

Stránky Keycloaku (`/auth/`) posílají vlastní CSP a `X-Frame-Options: SAMEORIGIN`: přihlašovací
stránka Keycloaku používá inline obsluhy událostí a jeho SSO iframe potřebuje stejný původ, takže
`headers-page.conf` se tam nepřidává (dvě CSP by platily obě a přihlášení by rozbily).

nginx je okraj sítě: `X-Forwarded-For` nastavuje na adresu, kterou sám vidí, a hlavičky od klienta
(`X-Forwarded-*`, `Forwarded`) nepropouští (T-B2-02). Jinak by klient mohl podstrčit libovolnou IP
do záznamů Keycloaku o útocích i do logů a auditu aplikace.

## Omezení počtu požadavků

`limit_req` v nginx podle adresy spojení (ne podle `X-Forwarded-For`), odpověď `429` (T-B1-05,
T-B5-03). Cesty zóny `upload` ji vracejí jako problem+json s `Retry-After: 2`, stejně jako `impact` s `Retry-After: 6`. Celá třída může sedět za jednou univerzitní NAT adresou (`nfr.md`: 300 studentů píše kvíz
naráz), proto jsou limity nastavené proti záplavě z jedné adresy, ne proti běžné třídě. Všechny
hodnoty jsou první odhad; **kalibrace k6 (M3-11, 30. 11. 2026) je potvrdila**, viz níže.

| Zóna | Na co | Rychlost / nárazově (potvrzeno kalibrací k6, M3-11) |
|---|---|---|
| `api` | každý požadavek na `/api/` | 100/s, burst 500 |
| `login` | `/auth/realms/*/login-actions/…` a token endpoint (heslo, výměna a obnova tokenu), bez ohledu na velikost písmen a koncové lomítko | 30/s, burst 300 (třída 300 studentů ≈ 600 požadavků; ne „10 za minutu“, [T-B5-03](../security/threat-model.md)) |
| `upload` | `POST /api/models`, `POST /api/models/uploads`, `POST /api/models/pictures`, `PUT /api/models/{id}`, `POST /api/chapters/images` | 30/min na adresu, burst 40; zdroj pravdy je šablona `default.conf.template` |
| `import` | `POST /api/chapters/imports/moodle` | 30/min na adresu, burst 5; vlastní bucket, nahrávání souborů ho nevyčerpá (#356) |
| `submit` | `POST /api/attempts` (spuštění pokusu) a `POST /api/attempts/{id}/submit` (odevzdání) | 20/s, burst 300 |
| `attempt-write` | `PUT /api/attempts/{id}/answers/{questionId}` (průběžné uložení odpovědi, R48) – klíčem je **podpis tokenu bez posledního znaku** (z hlavičky `Authorization`, „Bearer“ v libovolné velikosti písmen jako v app; poslední znak podpisu má volné bity a jde zapsat čtyřmi platnými způsoby), ne adresa, takže třída za jednou NAT adresou se nesčítá; token jen ve sdílené paměti zóny, do logu se nepíše; bez tokenu ve tvaru JWT se nepočítá (app vrátí 401) | 5/s, burst 20 na token; app navíc strop 2000 uložení na pokus (R52, `422 ANSWER_INVALID` / `ATTEMPT_WRITE_LIMIT`) |
| `rum` | `POST /api/rum` | 20/s, burst 100 |
| `sample` | `/api/public-sample/**` kromě `status` (veřejná ukázková kapitola, bez přihlášení, CH-078); k tomu `limit_conn` nejvýš 400 souběžných požadavků z adresy | 30/s, burst 600 |
| `sample-status` | `GET /api/public-sample/status` (ptá se každá úvodní stránka) | 30/s, burst 300 |
| `learning` | `POST /api/learning-events` | 20/s, burst 40 |
| `impact` | `POST /api/models/{id}/impact` | 10/min na token, burst 5 |

**Kalibrace zón (M3-11, `perf/k6/zones.js`, třída 300 studentů z jedné adresy, staging-like stack, Colima 16 GiB):** bez jediné
`429` prošlo přihlášení (300 password grantů + 300 obnovení tokenu během 10 s, zóna `login`), start 300 pokusů za 10 s a
odevzdání 300 za 10 s (`submit`), 300 uložení v jedné vteřině (každý student jiný token, `attempt-write`) i všechny běhy
`exam.js` (16 751 požadavků, 0× `429`). Smyčka 80 uložení jednoho tokenu a smyčka paralelních startů dostaly `429`, druhý
token ze stejné adresy hned potom prošel a po 30 s adresa fungovala. **Mez zóny `login`:** přihlašovací vlna musí mít
zónu plnou. První běh kalibrace pustil 600 požadavků na token endpoint hned po předchozích 300 přihlášeních (setup) a
136 z nich dostalo `429` (burst 300 + 30 r/s se nestihl doplnit); po 20 s pauze prošlo 600 za 10 s čistě. Hodnoty zón se
nemění; třída, která se přihlásí dvakrát za sebou do deseti sekund, `429` dostane.

Velká těla přijímají jen cesty nahrávání (`/api/models/uploads` a `/api/chapters/imports/moodle` 151 MiB, obrázek kapitoly 6 MiB, obrázek modelu a zápis kapitoly 2 MiB); jinde je limit 1 MB, u uložení odpovědi pokusu (R42) a u `/api/learning-events` jen 16 KiB (app tam bere nejvýš 8 KiB). `smoke.sh` ověřuje `429`
pro login (i když každý požadavek nese jinou `X-Forwarded-For`), upload, import z Moodlu (vlastní zóna: hned po
vyčerpání zóny `upload` projde, nad svým burstem `429`, #356), spuštění i odevzdání kvízu
a uložení odpovědí (jeden token omezen i se schématem `bearer`, druhý token ze stejné adresy projde) jako poslední krok (zóny se pak pár sekund doplňují).

## Časové limity požadavků

Kolik času smí požadavek trvat, je na jednom místě tady; hodnoty drží `default.conf.template` (brána) a `apps/api`
(server).

| Co | Brána (nginx) | Server (app) |
|---|---|---|
| Hlavičky požadavku | výchozí `client_header_timeout` 60 s na celé hlavičky | 60 s (`headersTimeout`, výchozí v Node) |
| Tělo běžného požadavku | 30 s mezi dvěma čteními (`client_body_timeout`) | celé do 300 s, pak `408` a zavřené spojení (`apps/api/src/shared/request-limit.ts`, počítá se od konce hlaviček) |
| Nahrání souboru modelu (`/api/models/uploads`) | 120 s mezi dvěma čteními, celková doba bez limitu, tělo se nebufferuje | celé do `MODEL_UPLOAD_MAX_DURATION_S` (výchozí 3600 s), pak `400` `UPLOAD_TOO_SLOW` |
| Import z Moodlu (`/api/chapters/imports/moodle`) | stejně jako nahrání souboru modelu | celé do `MOODLE_IMPORT_MAX_DURATION_S` (výchozí 3600 s), pak `400` `UPLOAD_TOO_SLOW` |
| Odpověď po odeslání celého těla | `proxy_read_timeout` 300 s u nahrání a importu, jinde výchozích 60 s | — |

`requestTimeout` serveru Node je jeden pro všechny cesty, proto je nastavený nad nejdelší možné nahrávání (5 h) a
obecných 300 s hlídá aplikace sama u každého požadavku. Výjimku dostane jen požadavek, jehož soubor už přijímá
`receiveSingleFile` (tedy po ověření uživatele), a po odpovědi limit zase platí. Zastavené nahrávání ukončí jako první
klient (60 s bez odeslaného bajtu), pak brána (120 s, app vidí přerušené spojení) a nejpozději limit nahrávání v app; ve
všech případech app smaže, co už uložila. Odpověď `UPLOAD_TOO_SLOW` přijde, dokud klient ještě posílá tělo, a prohlížeč ji
může ztratit (WebKit přes HTTP/2, když brána proud ukončí); stránka pak hlásí přerušené nahrávání a radí rychlejší
připojení, pokud se to opakuje.

## Pasti

- **Colima a bind mounty:** soubory připojené z `/private/tmp` (a tedy i `$TMPDIR`) se v kontejneru
  objeví prázdné. Vše, co se připojuje, musí ležet pod `/Users/…` — proto příklady výše ukládají
  certifikát do domovského adresáře.
- **Zscaler:** žádná služba samotného `compose.yaml` se nestaví z Dockerfile, takže CA Zscaleru tu není
  potřeba; stahují se jen hotové image a signatury clamd (freshclam přes Zscaler na tomto stroji funguje).
  Image `mish-app` a `mish-web` staví `infra/deploy/build-images.sh`; CA se předá jako BuildKit secret
  (`EXTRA_CA_FILE=/cesta/ca.pem`) z neverzovaného souboru a nikdy se nezapéká do vrstvy image.
- **Apple Silicon:** `clamav/clamav` nemá image pro arm64, proto `clamav/clamav-debian`.
- **Realm se neaktualizuje:** změna `realm-mish.json` se do běžícího Keycloaku nepropíše (import jen
  do prázdné DB) — `down -v`.
- **SPA:** klient `mish-spa` přijímá redirect na `https://localhost:9443/*` (shell za nginx),
  `https://localhost:9543/*` (staging-like), `http://localhost:3000/*` (vývojový server Rsbuild), `https://localhost/*` a
  `https://mish/*`; web origins a odhlášení se odvozují z nich (`+`).
- **Zamčená `alice`:** spadne-li `smoke.sh` uprostřed, `trap` ji odemkne; jinak viz „Ochrana proti
  hrubé síle“.

## Brána: veřejné sondy, komprese a SSE

Zvenku je veřejná jen sonda `/api/health`; `/api/health/ready` a `/live` vrací 404 (healthcheck compose
volá app uvnitř sítě). nginx komprimuje JS, CSS, JSON, SVG a JSON z API (ne `text/event-stream`),
SSE `/api/operations/{id}/events` jde bez bufferu s `proxy_read_timeout 60s` a `.glb` má typ
`model/gltf-binary`. Zástupné vydání proto nese i `static/probe/probe.0000w11.*`, na kterých to
`smoke.sh` ověřuje; SSE testuje druhým kontejnerem nginx se stejnou šablonou před
`infra/scripts/sse-probe.mjs` (~22 s). Nasazení skutečného vydání a rollback: [deploy.md](deploy.md).
