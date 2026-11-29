# Lokální stack (infra v compose)

Celá infrastruktura v1 podle [ADR 0001](../adr/0001-stack-v1.md) a [ADR 0002](../adr/0002-hosting.md) jako
jeden `docker compose`: MongoDB (jednouzlový replica set), Keycloak 26 + PostgreSQL, nginx (TLS, `/api`,
`/auth`, statický frontend), clamd a zatím zástupná služba `app`. Stejný soubor poběží i na VM; lokální
a „staging-like“ prostředí se liší jen hodnotami v `infra/.env`.

## Spuštění a zastavení

```bash
cp infra/.env.example infra/.env          # jen poprvé; hodnoty jsou jen pro lokální stroj
docker compose -f infra/compose.yaml up -d --wait
infra/scripts/smoke.sh                    # ověří Mongo, Keycloak, hlavičky, clamd; vrací počet chyb
```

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

Administrátorská konzole (`/auth/admin/`) a realm `master` nejsou přes nginx dostupné (404), aby
veřejná brána nenabízela přihlášení správce. Správa jde přes `kcadm.sh` v kontejneru (viz výše;
heslo je `KEYCLOAK_ADMIN_PASSWORD` z `infra/.env`). Kdo lokálně potřebuje konzoli, může si dočasně
vystavit port Keycloaku jen na `127.0.0.1` v neverzovaném override souboru.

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
nic nepustí dál: krok se opakuje s backoffem (10 pokusů od 5 s), soubor zůstane „kontroluje se“ a model z něj
nejde vytvořit (`409 FILE_SCAN_PENDING`). Změřeno 29. 11. 2026 proti `clamav/clamav-debian:1.5.5` s limity
výše (Testcontainers, `apps/api/src/modules/models/models-clamd.test.ts`, Mac s Colimou):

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

**Výměna `app`.** Zástupce se nahradí přepsáním služby `app` v druhém compose souboru (image a
příkaz; healthcheck už míří na `/api/health`), nebo se nginx nasměruje jinam přes `APP_UPSTREAM`. nginx překládá jména
upstreamů při každém požadavku, takže po znovuvytvoření kontejneru `app` ho není třeba restartovat
(ve starém systému to bylo nutné).

## Vydání frontendu

nginx servíruje `/srv/releases/current`, symlink na adresář s verzí ve svazku `mishv1_releases`
(MF-04: shell a remoty jednoho buildu se přepnou najednou). Dokud shell neexistuje (W8), ukazuje
`current` na zástupné vydání `placeholder` (stránka, hashovaný styl a falešný remote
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

Návrat k předchozímu vydání je totéž s jeho adresářem. Release skript s tímto postupem je W11 (#101).

## Bezpečnostní hlavičky

Na každé HTTPS odpovědi (`infra/nginx/snippets/headers-common.conf`): `Strict-Transport-Security`
(1 rok), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`. Frontend a `/api`
mají navíc (`headers-page.conf`) CSP bez `'unsafe-inline'` a `'unsafe-eval'` s `base-uri 'none'` a
`frame-ancestors 'none'` (VO-04, threat model T-B1-02) a `X-Frame-Options: DENY` (T-B1-03). Ve
snippetu je i postup, jak politiku rozšířit (např. `'wasm-unsafe-eval'` pro dekodér KTX2/Draco ve 3D
prohlížeči, až bude potřeba). Textové odpovědi mají `charset=utf-8`.

Stránky Keycloaku (`/auth/`) posílají vlastní CSP a `X-Frame-Options: SAMEORIGIN`: přihlašovací
stránka Keycloaku používá inline obsluhy událostí a jeho SSO iframe potřebuje stejný původ, takže
`headers-page.conf` se tam nepřidává (dvě CSP by platily obě a přihlášení by rozbily).

nginx je okraj sítě: `X-Forwarded-For` nastavuje na adresu, kterou sám vidí, a hlavičky od klienta
(`X-Forwarded-*`, `Forwarded`) nepropouští (T-B2-02). Jinak by klient mohl podstrčit libovolnou IP
do záznamů Keycloaku o útocích i do logů a auditu aplikace.

## Omezení počtu požadavků

`limit_req` v nginx podle adresy spojení (ne podle `X-Forwarded-For`), odpověď `429` (T-B1-05,
T-B5-03). Celá třída může sedět za jednou univerzitní NAT adresou (`nfr.md`: 300 studentů píše kvíz
naráz), proto jsou limity nastavené proti záplavě z jedné adresy, ne proti běžné třídě. Všechny
hodnoty jsou první odhad, **k potvrzení (k6, #130)**.

| Zóna | Na co | Rychlost / nárazově (k potvrzení, k6 #130) |
|---|---|---|
| `api` | každý požadavek na `/api/` | 100/s, burst 500 |
| `login` | `/auth/realms/*/login-actions/…` a token endpoint (heslo, výměna a obnova tokenu), bez ohledu na velikost písmen a koncové lomítko | 30/s, burst 300 (třída 300 studentů ≈ 600 požadavků; ne „10 za minutu“, [T-B5-03](../security/threat-model.md)) |
| `upload` | `POST /api/models`, `PUT /api/models/{id}`, `POST /api/chapters/imports/moodle` | 10/min, burst 5 |
| `submit` | `POST /api/attempts…` (spuštění pokusu) a `POST /api/results` (odevzdání) | 20/s, burst 300 |

Velká těla (160 MB) přijímají jen cesty nahrávání; jinde je limit 1 MB. `smoke.sh` ověřuje `429`
pro login (i když každý požadavek nese jinou `X-Forwarded-For`), upload, spuštění i odevzdání kvízu
jako poslední krok (zóny se pak pár sekund doplňují).

## Pasti

- **Colima a bind mounty:** soubory připojené z `/private/tmp` (a tedy i `$TMPDIR`) se v kontejneru
  objeví prázdné. Vše, co se připojuje, musí ležet pod `/Users/…` — proto příklady výše ukládají
  certifikát do domovského adresáře.
- **Zscaler:** žádná služba stacku se nestaví z Dockerfile, takže CA Zscaleru zatím není potřeba;
  stahují se jen hotové image a signatury clamd (freshclam přes Zscaler na tomto stroji funguje).
  Až bude image `apps/api` stahovat balíčky při buildu, CA se předá jako build arg / build secret
  z neverzovaného souboru (jako `bt image` ve starém systému), nikdy se nezapéká do Dockerfile.
- **Apple Silicon:** `clamav/clamav` nemá image pro arm64, proto `clamav/clamav-debian`.
- **Realm se neaktualizuje:** změna `realm-mish.json` se do běžícího Keycloaku nepropíše (import jen
  do prázdné DB) — `down -v`.
- **SPA:** klient `mish-spa` přijímá redirect na `https://localhost:9443/*` (shell za nginx) a
  `http://localhost:3000/*` (vývojový server Rsbuild); web origins a odhlášení se odvozují z nich (`+`).
- **Zamčená `alice`:** spadne-li `smoke.sh` uprostřed, `trap` ji odemkne; jinak viz „Ochrana proti
  hrubé síle“.

## Doplňky W11 (nginx)

Zvenku je veřejná jen sonda `/api/health`; `/api/health/ready` a `/live` vrací 404 (healthcheck compose
volá app uvnitř sítě). nginx komprimuje JS, CSS, JSON, SVG a JSON z API (ne `text/event-stream`),
SSE `/api/operations/{id}/events` jde bez bufferu s `proxy_read_timeout 60s` a `.glb` má typ
`model/gltf-binary`. Zástupné vydání proto nese i `static/probe/probe.0000w11.*`, na kterých to
`smoke.sh` ověřuje; SSE testuje druhým kontejnerem nginx se stejnou šablonou před
`infra/scripts/sse-probe.mjs` (~22 s). Nasazení skutečného vydání a rollback: [deploy.md](deploy.md).
