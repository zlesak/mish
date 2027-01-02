# Nasazení a rollback vydání

Jak se jedno vydání MISH (image aplikace + statické vydání frontendu z jednoho commitu, MF-04) dostane
na stack a jak se jedním příkazem vrátí. Postup je stejný pro lokální prostředí „staging-like“ (M1, rozhodnutí
uživatele k R19/R20: skutečný VM a doména přijdou s #114 v M4; [ADR 0002](../adr/0002-hosting.md)) i pro budoucí VM; liší se
jen soubor s konfigurací. Lokální vývojový stack popisuje [local-stack.md](local-stack.md).

## Z čeho se vydání skládá

| Co | Kde vzniká | Obsah |
|---|---|---|
| `mish-app:<verze>` | `infra/docker/app.Dockerfile` | `apps/api` (NestJS) + migrace `apps/api/migrations`, běží jako `node` (uid 1000) |
| `mish-web:<verze>` | `infra/docker/web.Dockerfile` | výstup `pnpm build:release` (shell v kořeni, `remotes/<jméno>/`, `release.json`) a nástroj `release-volume`, který vydání nahraje do svazku nginx |

Verze má tvar `<RRRR.MM.DD>-<sha7>` (stejně jako `pnpm build:release`), obraz nese plný commit v
popisku `org.opencontainers.image.revision`. Aplikace ho vrací v `GET /api/health`
(`{"status":"UP","version":"<sha>"}`) a frontend v `/release.json` (`version`, `commit`, `remotes`).
Žádný image nemá tag `latest`; základní image jsou připnuté tagem i digestem; posouvat je má
Renovate, který zatím neběží ([plán údržby](maintenance.md#aktualizace-závislostí)).

nginx zůstává oficiální image s konfigurací z `infra/nginx`. Servíruje `/srv/releases/current`, což je
symlink na adresář vydání ve svazku `releases`. Stará vydání ve svazku zůstávají, proto je rollback
frontendu jen přepnutí symlinku.

## Soubory

| Soubor | Účel |
|---|---|
| `infra/compose.yaml` + `infra/compose.staging.yaml` | stack; druhý soubor nahradí zástupnou `app` skutečným image a přidá službu `release` (profil `tools`, nikdy neběží trvale) |
| `infra/staging.env` (z `staging.env.example`) | konfigurace prostředí: adresa, porty, hesla, `MISH_REGISTRY` |
| `infra/.deploy/release.env` | stav: `MISH_VERSION` právě nasazeného vydání (zapisuje `deploy.sh`); jiný adresář přes `STATE_DIR`, relativní od kořene repozitáře |
| `infra/deploy/compose.sh` | `docker compose` s oběma soubory a oběma env soubory – pro ruční příkazy používejte jen tohle |
| `infra/deploy/build-images.sh` | postaví oba image z aktuálního commitu (lokálně; na VM se v M4 stahují) |
| `infra/deploy/deploy.sh <verze>` | nasazení |
| `infra/deploy/rollback.sh` | návrat na předchozí vydání |
| `infra/deploy/verify.sh <verze>` | kontrola běžícího vydání (spouští ji i `deploy.sh`) |
| `<svazek releases>/deployments.log` | jeden řádek JSON na každé přepnutí; z něj `rollback.sh` zjistí předchozí vydání |

## Porty lokálního staging-like prostředí

Projekt `mishv1-staging`, **HTTPS 9543, HTTP 9180** (<https://localhost:9543/>). Může běžet současně s
vývojovým stackem (`mishv1`, 9443/9080) i se starým systémem (443/80, 8443/8080); svazky se nemíchají.
Keycloak realmu `mish` má pro `mish-spa` povolenou i adresu `https://localhost:9543/*`.

## První spuštění

```bash
cp infra/staging.env.example infra/staging.env
infra/deploy/ensure-keys.sh        # vygeneruje ANALYTICS_LEARNER_KEY (šablona ho nemá, ADR 0008 R73)
# Proxy s vlastní CA (např. firemní TLS proxy na notebooku): CA jako BuildKit secret, nikdy v repu ani v image
EXTRA_CA_FILE=/cesta/k/ca.pem infra/deploy/build-images.sh     # vypíše verzi, např. 2026.11.28-e90639d
infra/deploy/deploy.sh 2026.11.28-e90639d
```

`build-images.sh` odmítne strom s necommitnutými změnami: image hlásí commit jako svou verzi, musí tedy
být postavený přesně z něj. Nic se nikam neposílá (registr přijde v M4).

## Jak spouštět

Na VM vždy uvnitř `tmux` nebo `screen` (`tmux new -s deploy`), případně `nohup infra/deploy/deploy.sh <verze> >
deploy.out 2>&1 &`: výpadek SSH pak nasazení nepřeruší. Když přesto přijde `SIGHUP` (zavřený terminál), `deploy.sh`
ho zachytí stejně jako Ctrl-C: během startu app nastartuje předchozí app a skončí kódem 130. Každý krok jde i do
`infra/.deploy/deploy.log`, takže výsledek přerušeného běhu se dá dočíst.

Najednou běží jen jedno nasazení nebo rollback (zámek `infra/.deploy/deploy.lock`, `infra/deploy/lock.sh`). Druhý
běh hned skončí s „another deploy is running: pid … <čas> <příkaz>“. Zámek po procesu, který už neběží (SIGKILL,
restart VM), se převezme sám s hláškou „removing stale deploy lock“; ručně (`rm -r infra/.deploy/deploy.lock`) jen
když držitel prokazatelně neběží. `rollback.sh` zámek drží od plánování a `exec`em ho předá `deploy.sh`, takže po
přerušení rollbacku nezůstane běžet osiřelý `deploy.sh`.

## Co dělá `deploy.sh`

1. Ověří, že oba image existují (jinak je stáhne z `MISH_REGISTRY`).
2. `release install`: nahraje frontend vydání do svazku pod jménem verze (zkopíruje do dočasného
   adresáře a přejmenuje; existující stejné vydání nechá být, jiné se stejným jménem odmítne). Ještě se
   nic neservíruje.
3. `compose up -d --wait`: nastartuje novou app a čeká, až je **ready** (healthcheck
   `/api/health/ready` uvnitř sítě: Mongo a Keycloak odpovídají). App před `listen` spustí migrace
   indexů (`migrate-mongo`, kolekce `platform_migrations`); selhání migrace = app nenastartuje.
   Hned jak je app ready, zapíše `infra/.deploy/release.env` (od té chvíle `compose.sh` startuje tuto
   verzi app, i kdyby skript dál nedoběhl).
4. `release switch`: přepne `current` jedním `rename` symlinku a zapíše řádek do `deployments.log`.
5. Spustí `verify.sh`.

Pořadí „nejdřív app, pak frontend“: starý frontend funguje proti novému API, nový frontend se ukáže až
když jeho API odpovídá. Když nová app nenaběhne, skript nastartuje znovu předchozí image app, frontend
nepřepne a **ohlásí skutečný výsledek obnovy**: `DEPLOY FAILED: frontend unchanged, previous app … ready`
(exit 1), nebo `DEPLOY FAILED AND RESTORE FAILED: API DOWN` (exit 3) – pak postup v sekci „Přerušené
nebo nepovedené nasazení“. Přerušení (Ctrl-C, výpadek SSH, `SIGTERM`) během startu app zachytí `trap`:
skript nastartuje předchozí app a skončí kódem 130.

`verify.sh` kontroluje: popisek commitu obou image = `version` z `/api/health` přes nginx = `commit`
z `/release.json`; aktuální vydání ve svazku; `remoteEntry.js` každého remotu z `release.json`; `GET
/api/ping` (prázdný modul M1); ready UP uvnitř sítě a 404 zvenku; záznam migrací v Mongu; app a oba
image bez roota; každá služba s healthcheckem (mj. `clamd`) je `healthy` (čeká se až `HEALTH_WAIT_S`, výchozí
180 s, na služby, které ještě startují; selhání jmenuje službu a její stav, #304); žádný proces služeb jako root
kromě výjimek níže. Návratový kód = počet chyb.

Během výměny kontejneru app odpovídá `/api` krátce 502: **typicky 1–2 s, déle, když se start nového
kontejneru zdrží** (jednou naměřeno 24,6 s při studeném stacku hned po startu Colimy); stránka frontendu
zůstává 200. Jedna instance app je rozhodnutí v1 (ADR 0001); bez výpadku by bylo nutné provozovat dvě.

## Rollback

```bash
infra/deploy/rollback.sh
```

Vrátí se na vydání nasazené před aktuálním (podle `deployments.log`; další spuštění po **dokončeném**
rollbacku jde o další vydání zpět). Když se app a frontend liší (předchozí rollback nebo nasazení se
přerušilo nebo selhalo v půli: `infra/.deploy/release.env` ≠ `current` ve svazku), `rollback.sh` nejde
dál zpět, ale dokončí přechod na vydání, které už servíruje frontend (`deploy.sh <verze> --finish`). Opakovat
ho je tedy bezpečné. Pořadí je opačné: nejdřív frontend (starý frontend funguje proti novějšímu API), pak předchozí
image app. **Naměřeno lokálně: 13 s** (třikrát 13 s, 2026-11-28, z toho ~10 s start app a čekání na ready);
sonda každých ~0,13 s zaznamenala během rollbacku nejvýš jednu odpověď 502 na `/api/health`, stránka
byla celou dobu 200.

Migrace se při rollbacku **nevracejí** (`down` se nikdy nespouští automaticky). Proto musí každá migrace
fungovat i se starší verzí app: indexy přidávat, ne měnit význam polí; odstranění pole nebo indexu až
ve vydání, které po předchozím vydání už nic nečte.

## Přerušené nebo nepovedené nasazení

Stav zjistíte třemi příkazy:

```bash
cat infra/.deploy/release.env                              # app, kterou compose.sh startuje
infra/deploy/compose.sh run --rm -T release current        # vydání frontendu, které nginx servíruje
infra/deploy/compose.sh ps app                             # běží app a je healthy?
```

| Situace | Co udělat |
|---|---|
| `deploy.sh` skončil exit 1 (nová app nenaběhla, předchozí běží) | opravit příčinu (log nové app vypsal skript), nasadit znovu |
| exit 3 nebo `INTERRUPTED: API DOWN` (ani předchozí app neběží) | `infra/deploy/deploy.sh <verze, která naposledy fungovala>`; když nenaběhne kvůli zámku migrací, viz níže |
| exit 4 (`seed FAILED`, jen se `SEED=1`) | vydání je nasazené a běží; opravit příčinu z výpisu seedu a spustit znovu `NODE_EXTRA_CA_CERTS=infra/.deploy/ca.pem node scripts/seed/seed.ts --base-url <EXTERNAL_BASE_URL>` (idempotentní) |
| přerušeno při instalaci nebo přepínání frontendu | `deploy.sh <verze>` znovu: instalace i přepnutí jsou idempotentní |
| app a frontend se liší (`release.env` ≠ `current`) | `infra/deploy/rollback.sh` (dokončí přechod na verzi frontendu), nebo `deploy.sh <nová verze>` |

### Zámek migrací

Migrace drží zámek (`platform_migrations_lock`, dokument `_id: "migrations"`) **jen když opravdu něco
migrují**, jako pronájem na 60 s, který běžící start obnovuje každých 15 s. Start bez čekajících migrací
zámek vůbec nečte, takže předchozí vydání nastartuje vždy. Start s čekajícími migracemi na živý zámek čeká
až 120 s a pak skončí chybou, která jmenuje držitele (`host:pid`) a tuto sekci; zámek s prošlým
pronájmem (držitel spadl: OOM, restart VM, `SIGKILL`) převezme sám. Ruční uvolnění je potřeba, jen když
držitel prokazatelně neběží a nechcete čekat na konec pronájmu:

```bash
infra/deploy/compose.sh exec mongo mongosh --quiet --norc "mongodb://mongo:27017/mish?replicaSet=rs0" --eval '
  db.auth(process.env.MONGO_APP_USER, process.env.MONGO_APP_PASSWORD);
  printjson(db.platform_migrations_lock.findOne()); db.platform_migrations_lock.deleteOne({ _id: "migrations" })'
```

## Stav a údržba

```bash
infra/deploy/compose.sh ps                               # služby
infra/deploy/compose.sh logs -f app                      # logy app (ECS JSON)
infra/deploy/compose.sh run --rm -T release list         # vydání ve svazku, * = aktuální
infra/deploy/compose.sh run --rm -T release previous     # kam by šel rollback
infra/deploy/verify.sh "$(sed -n 's/^MISH_VERSION=//p' infra/.deploy/release.env)"
infra/deploy/compose.sh --profile tools down -v          # úplný úklid lokálního prostředí
```

Stará vydání ve svazku zatím nikdo nemaže (jedno vydání má jednotky MB); úklid starších než N vydání
je úkol na M4 spolu s VM.

### Starší stromy souborů modelů (MOD-026…028, R89)

Náhrada souborů modelu ponechá starý strom (`previousTrees`), když model používá kvíz nebo když na některý jeho soubor
odkazuje pokus či výsledek. Denní úloha fronty `models.previous-trees` (běží po startu app a pak jednou za 24 h)
uvolní strom, na jehož vlastní soubory už žádný pokus ani výsledek neodkazuje a který je starší než 24 h; soubory
současného stromu a jiného ponechaného stromu nikdy nemaže. Po každém běhu zapíše jeden řádek logu (jen počty):

```bash
infra/deploy/compose.sh logs app | grep '"event.action":"models-previous-trees"'
# mish.models.models, .released_trees, .released_files, .kept_trees, .previous_tree_bytes, .warnings
```

Varování `"event.action":"models.previous_trees"` (úroveň `warn`) má dva důvody v `event.reason`: `TREE_COUNT`
(model s více než 20 staršími stromy, pole `mish.model.id`, `mish.models.previous_trees`) a `STORAGE_SHARE` (starší
stromy všech modelů dohromady přes 10 % rozpočtu `MODELS_STORAGE_BUDGET_GB`, výchozí 200 podle disku z ADR 0002
(`infra/compose.staging.yaml` ji do aplikace nepředává, na stagingu platí vždy výchozí hodnota; změna vyžaduje doplnit ji
do `environment` služby `app`);
pole `mish.models.previous_tree_bytes`, `mish.models.budget_bytes`). Úloha přitom nic navíc nemaže: stromy drží
výsledky studentů. Co dál: zjistit, proč se model tak často nahrazuje (vlastník), a při plném disku
otevřít R89 b (strop počtu stromů) – výsledky by pak přišly o scénu. Úloha, která selže 3×, skončí ve stavu `dead`
s alertem v logu jako ostatní úlohy fronty; další běh přijde s restartem app nebo za 24 h.

### Nedokončené operace (#522)

Operace, jejíž úloha skončila ve stavu `dead`, nejdřív uklidí po sobě (model opustí „zpracovává se“, nezkontrolovaný
soubor a nepovedený archiv importu se smažou) a pak přejde do `failed`: s `OPERATION_TIMED_OUT`, když poslední pokus
překročil časový limit, jinak s `INTERNAL_ERROR`. Co už je zapsané (vyměněné soubory modelu, importovaná kapitola),
zůstává. Když úklid selže nebo proces mezitím skončí, operace zůstane nedokončená a úloha fronty
`operations.failed-cleanup` (po startu app a pak každou minutu, nejvýš 100 operací na běh, nejdéle nekontrolované
první) ho zopakuje; stejně uklidí operaci, jejíž úloha ve frontě chybí. Opakované selhání úklidu:

```bash
infra/deploy/compose.sh logs app | grep '"event.action":"operation-cleanup-failed"'
# mish.operation.id, mish.operation.kind, err
```

Řádek `error` se opakuje, dokud úklid neprojde. Nejčastější příčina je nedostupné Mongo: po jeho obnovení se operace
dokončí sama při dalším běhu.

**Opakuje se každou minutu pro stejné `mish.operation.id`, i když Mongo běží** (`/api/health/ready` je v pořádku):
sám se nespraví a restart app nepomůže, úklid naráží na chybu v datech nebo v kódu.

1. Uložit řádek logu (`mish.operation.id`, `mish.operation.kind`, `err`) a nahlásit ho vývojářům jako chybu. Po nasazení
   opravy operaci dokončí další běh sám.
2. Než se opraví, podle `mish.operation.kind`:
   - `file-check`: učitel nahraje soubor znovu.
   - `model-processing`, náhrada souborů u modelu, který už soubory má: model **nemazat** – smazání odstraní i jeho
     fungující dosavadní soubory. Ty dál slouží; nové soubory nahraje učitel znovu, až operace skončí (do té doby je
     náhrada odmítnutá s `MODEL_PROCESSING`).
   - `model-processing`, nový model bez souborů: učitel založí nový model; ten zaseknutý může smazat (jde to jen u
     nepoužitého modelu). Po smazání už úklid nemá co dělat a operace přejde do `failed`; když dál hází chybu, platí
     bod 1.
   - `chapter-import-moodle`: **nejdřív zkontrolovat, jestli kapitola už nevznikla** (nová kapitola v seznamu kapitol
     učitele; u importu do existující kapitoly její obsah). Kapitola se zapisuje před dokončením operace, takže opakovaný
     import by založil druhou, v režimu přidání by obsah přidal podruhé. Import opakovat, jen když tam obsah není.
3. V databázi nic ručně nepřepisovat ani nemazat: stav operace, modelu a souborů musí zůstat spolu v souladu.

## Logy

Co se píše: app ECS JSON na standardní výstup (metoda a cesta bez dotazu, `trace.id`, `user.id`; audit `mish.audit`),
brána přístupový řádek na standardní výstup a chyby na chybový. Ostatní služby (Keycloak, PostgreSQL, MongoDB, clamd)
píšou svůj výchozí výstup.

Kde a kolik: vše drží Docker na disku VM (`json-file`, čte se `infra/deploy/compose.sh logs <služba>`). Každý kontejner
má nejvýš `LOG_MAX_FILE` souborů po `LOG_MAX_SIZE` (výchozí 10 × 100 MB, tedy asi 1 GB na kontejner); nejstarší soubor
se zahazuje, takže doba uchování závisí na provozu a nový kontejner (nasazení nové verze) začíná s prázdným logem.
Odesílání logů mimo VM zatím není (#96). Jiné meze se nastaví v souboru prostředí a platí od dalšího vytvoření
kontejnerů.

Brána (AUD-016):

- Přístupový řádek: adresa, čas, `"metoda cesta protokol"` bez dotazu, stav, velikost, odkazující stránka bez dotazu a
  fragmentu, prohlížeč, `X-Forwarded-For`, `request_id`. Cesta je tak, jak ji klient poslal, a může v ní být id záznamu
  nebo uživatele. Řádek, který nginx nepřečetl, má místo metody a cesty `-`.
- Chybové řádky nginx nejdou přeformátovat: nesou celý řádek požadavku i `Referer`. Veřejný server proto píše jen
  úroveň `error` (selhání upstreamu, příliš velké tělo; ne odmítnutí limitem, to je stav `429` v přístupovém řádku) a
  `/api/users`, `/api/results`, přihlašovací cesty `/auth/`, `/api/rum` a server pro prosté HTTP píšou jen kritická
  selhání brány samé (disk, oprávnění; úroveň `crit`), která celý řádek požadavku nesou také. Ostatní selhání, například
  upstreamu, je u nich jen stav (`502`, `504`) v přístupovém řádku. U ostatních cest může chybový řádek dotaz obsahovat, například hledaný text, i z
  adresy stránky, ze které požadavek přišel.

## Hledání chyby podle kódu

Stránka chyby ukazuje pod nadpisem a textem **Kód pro správce** ve tvaru `3F9A-C21B`. Tlačítko „Kopírovat údaje“ dá
uživateli do schránky kód, čas a adresu stránky; u odpovědi serveru nebo brány i celé id požadavku a stav (u obsahu,
který nejde otevřít, stav ne: je v logu).

**Jeden příkaz najde každý kód.** Zadejte ho tak, jak ho uživatel nadiktoval; na pomlčce a velikosti písmen nezáleží:

```bash
kod='3F9A-C21B'
infra/deploy/compose.sh logs app nginx | grep -iE "(\"trace\.id\":\"|request_id=|\"mish\.rum\.fault\":\")${kod:0:4}-?${kod: -4}"
```

Co se našlo, říká, odkud kód je:

| Řádek                    | Čí je kód                                                           | Co dál                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| app, `trace.id`          | požadavek, na který odpovědělo API (prvních osm znaků `X-Request-Id`) | řádek `mish.http` nese stav, cestu a `user.id`; ostatní řádky se stejným `trace.id` říkají, co se stalo                                         |
| nginx, `request_id=`     | požadavek, na který brána odpověděla sama (502, 503, 504, 429, 413)  | stav je v řádku; důvod bývá v sousedních řádcích `[error]` téhož času (`upstream`; odmítnutí limitem jen stav `429`)                                          |
| app, `mish.rum.fault`    | pád stránky nebo nenačtená část aplikace (kód vyrobil prohlížeč)     | řádek nese `error.type`, očištěný text chyby, šablonu stránky, verzi aplikace a prohlížeč; žádného uživatele                                    |

Id od API je v logu brány taky (`request_id=`), takže u odpovědi app se najdou oba řádky.

Kód z pádu prohlížeče se nenajde, když hlášení neodešlo: prohlížeč ztratil spojení, app
nebo brána hlášení nepřijala (v logu nginx řádek `"POST /api/rum"` se stavem) nebo app zahodila dávku nad strop
3 000 událostí za minutu (`rum rate cap reached`). Bez kódu jsou chyby přihlášení a odpovědi, které nedošly
(výpadek sítě): tam hledejte podle času a adresy stránky v logu nginx.

## Seed data (D8, M2-14, M3-12, V11-11)

Nový systém startuje bez dat starého systému (D8), staging-like stack proto dostane **ukázková seed data**: 3 modely
(koule, válec, anuloid; každý s hlavní texturou, texturou oblastí a CSV se třemi oblastmi) a 2 publikované kapitoly
nad nimi (podkapitoly s modely, odkazy na oblasti, obrázek s popisem pro čtečky) a od M3-12 **2 publikované kvízy**
kapitoly „Základní tvary (ukázka)“: „Kvíz: základní tvary (ukázka)“ se všemi šesti typy otázek (otázka na texturu nad
oblastí „Rovník“ koule, správné odpovědi se po odeslání ukazují) a „Krátký kvíz na čas (ukázka)“ s limitem 1 minuta
(vypršení a uzavření pokusu serverem, exit-m3). Od v1.1 (V11-11) přibývá **skupina „1. ročník (ukázka)“** učitelky
`alice` se studentem `bart` a **třetí kapitola „Kapitola pro skupinu (ukázka)“** zpřístupněná jen té skupině (student
`erik` ji nevidí, exit-v11). Obrázek kapitoly „Základní tvary (ukázka)“ seed nejdřív nahraje (`uploadChapterImage`) a kapitola nese jeho
`imageId` (CH-033; data URL by server odmítl); seed pak ověří, že v uložené kapitole je id a žádná data URL, a jinak skončí chybou. Návody (dokumentace) jsou součástí
vydání (veřejné v `apps/shell/public/docs`, ostatní v `apps/api/guides`, podává je API), seed jen ověří, že `/docs/index.json` odpovídá. Všechny soubory jsou **syntetické**
(generuje je `scripts/seed/synthetic.ts` v paměti: OBJ z parametrické plochy, PNG přes zlib); skutečné modely
uživatelů do repa nepatří a seed je nikdy nepoužívá.

```bash
SEED=1 infra/deploy/deploy.sh <verze>                         # nasadit a hned naplnit (exit 4 = nasazeno, seed selhal)
NODE_EXTRA_CA_CERTS=infra/.deploy/ca.pem node scripts/seed/seed.ts --base-url https://localhost:9543   # samostatně, kdykoli po nasazení (Node 24)
```

- Přihlašuje se jako `alice` (učitel testovacího realmu) heslem z `infra/keycloak/realm-mish.json` přes klienta
  `mish-e2e`; jiný uživatel `--user`, heslo `SEED_PASSWORD`. Produkční realm klienta `mish-e2e` nemá, takže seed proti
  produkci selže už na přihlášení (threat model T-M2-R12).
- **Certifikát** brány je self-signed a seed ho ověřuje: `deploy.sh` ho po každém nasazení zapíše do `ca.pem` ve svém
  stavovém adresáři (`infra/.deploy`; u `e2e/scripts/stack.sh` `e2e/.stack*`) a Node ho dostane přes
  `NODE_EXTRA_CA_CERTS` (`SEED=1` to dělá sám). Stack, který běží z dřívějška a `ca.pem` nemá, ho dostane jedním
  příkazem (kontejner `<projekt>-nginx-1`: `mishv1-staging` pro staging-like, `mishv1-e2e` pro výchozí e2e slot):
  `docker exec mishv1-staging-nginx-1 cat /etc/nginx/ssl/fullchain.pem > infra/.deploy/ca.pem`
- **Členové skupiny** musí být známí uživatelé (R61): seed se proto jednou přihlásí i jako každý člen (`bart`, heslo
  z realmu, jinak `SEED_STUDENT_PASSWORDS=bart:…`) a udělá jeden požadavek; pak ho `alice` najde přes `searchStudents`.
  Opakovaný běh doplní chybějícího člena a kapitole pro skupinu vrátí jediné zpřístupnění té skupině (publikování
  přidá „všem přihlášeným“, seed ho odebere).
- **Idempotentní:** položka se hledá podle přesného názvu (končí „(ukázka)“); nalezená se použije znovu a jen se znovu
  publikuje, když ji někdo stáhl do konceptu. Druhý běh nic nového nevytvoří (unit test `scripts/seed/seed.test.ts`).
- Nahrání jde stejnou cestou jako z UI: odkládací oblast, `file-check` s clamd, operace `model-processing`; seed čeká
  na konec každé operace a skončí chybou s kódem operace, když neuspěje.
- **Hledání podle názvu** čte stránky výpisu po 100, dokud nenajde přesný název (filtr `name` je podřetězec, takže na
  stacku s mnoha podobnými názvy může být seed až za první stránkou); nad 20 stránek seed skončí chybou místo
  vytvoření duplicity.
- Smazat seed data = smazat kvízy, kapitoly, skupinu a modely „(ukázka)“ v UI (nejdřív kvízy a kapitoly: použitý model
  nejde smazat, MOD-010),
  nebo `infra/deploy/compose.sh --profile tools down -v` (celý stack).
- e2e sada má vlastní seed ve warm-upu (`e2e/lib/seeding.ts`: model, kapitola se 4 podkapitolami, model v konceptu),
  protože její testy potřebují přesně tu strukturu; sdílí se syntetický obrázek (`scripts/seed/data.ts`).

## M1 exit (ověření)

Po nasazení (vydání ve svazku je `current`; sada čte mapy chunků téhož vydání, proto ho nejdřív vybalí z image):

```bash
docker create --name w mish-web:<verze> && docker cp w:/release/<verze> release/<verze> \
  && docker cp w:/release/meta/<verze> release/meta/<verze>; docker rm w
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=chromium --project=chromium-bdd -g @stack
```

Testy se značkou `@stack` v jediné e2e sadě (`e2e/`, W14; dřív `apps/shell/e2e-staging`) ověří, že vydání
servíruje shell a všechny čtyři remoty z téhož vydání, `/api/health` hlásí commit z `release.json`, `/api/ping` odpovídá,
že `alice` (teacher) a `bart` (student) se přihlásí přes Keycloak stagingu (klient `mish-spa`, authorization
code + PKCE; `e2e/specs/release-stack.spec.ts` i přes přihlášení v shellu, `e2e/features/prihlaseni.feature`)
a hlavičky a přístupnost všech rout. Celou sadu proti vlastnímu stacku se stejným `deploy.sh` spouští
`e2e/scripts/stack.sh` (CI `e2e.yml`), viz [e2e.md](e2e.md).

## Výjimky „bez roota“

Vlastní image běží jako `node`. nginx od W15 běží celý jako uid 101 (`user: 101:101`, uvnitř kontejneru
porty 8080/8443, na hostiteli beze změny; read-only FS). Z ostatních služeb běží jako root jen:

- **`tail -f /dev/null` ve vstupním skriptu image clamav** (drží kontejner naživu) a **`infra/clamd/supervise.sh`**
  (vstupní bod služby `clamd`, viz níže); `clamd` a `freshclam` běží jako `clamav`.

`verify.sh` jiné procesy s rootem hlásí jako chybu ([threat model T-X-02](../security/threat-model.md)).

### clamd se po pádu sám obnoví (#304)

Vstupní skript image clamav končí `tail -f /dev/null`, takže po zabití `clamd` (OOM killer jádra) kontejner dál
„běžel“ jako `unhealthy` a Docker ho nerestartoval (restart jen při ukončení, ne při `unhealthy`). Služba `clamd` má
proto vlastní vstupní bod `infra/clamd/supervise.sh`: spustí původní `/init` a sleduje proces `clamd` (po smrti
zůstává zombie, proto čte stav z `/proc`). Jakmile `clamd` skončí, skript ukončí kontejner kódem 1 a
`restart: unless-stopped` ho nastartuje znovu. Změřeno na `clamav/clamav-debian:1.5.5`: `kill -9 clamd` → nový
kontejner `healthy` za ~10 s (podpisy jsou v image; studený start se stahováním může trvat minuty). Rozepsané
`file-check` to přečkají: dokud antivirus neodpovídá, pauzy mezi pokusy jsou 5, 10, 20, 40 a pak vždy 60 s, takže
kontrola pokračuje nejpozději minutu po jeho návratu. Zkouší se asi půl hodiny od prvního selhání výpadku (nejvýše
33 pokusů; antivirus, který spojení přijme a neodpoví, jich stihne méně), totéž platí pro import z Moodle. Tyto pokusy
se nepočítají do 10 pokusů pro ostatní chyby. Formulář mezitím říká, že kontrola trvá déle než obvykle. Kdyby obnova trvala déle, operace skončí `INTERNAL_ERROR` a nahrání se musí
zopakovat. První nasazení po této změně kontejner `clamd` znovu vytvoří (nový vstupní bod): krátký výpadek
`file-check`, který opakování pokryjí. Ruční zásah `docker restart` už není potřeba; `verify.sh` navíc selže, když `clamd` zůstane `unhealthy`.

## Výpadek databáze

Když Mongo neodpovídá nebo se k němu nedá připojit, API odpovídá `503 SERVICE_UNAVAILABLE` s `Retry-After: 5` (v logu
`database unavailable`); u požadavku, který na odmlčený server čeká, přijde asi po 20 s plus
`MONGO_SERVER_SELECTION_TIMEOUT_MS` (nenastavená = `OUTBOUND_TIMEOUT_MS`, 2 s). Nad 20 s tu proměnnou v provozu
nenastavovat, jinak může brána (60 s) odpovědět `504` dřív. `infra/compose.staging.yaml` ji do kontejneru aplikace
nepředává, na stagingu tedy platí výchozí hodnota; změna vyžaduje doplnit ji do `environment` služby `app`. 503 neříká, že se nic nezapsalo: odpověď se mohla ztratit až po
zápisu, a klient proto výsledek zápisu ověřuje čtením. `/api/health/ready` a přihlášení viz
[local-stack.md](local-stack.md).

## nginx: co se týká nasazení

- `/api/health` je jediná veřejná sonda; `/api/health/*` (ready, live) vrací zvenku 404 bez ohledu na
  velikost písmen (`location ~*`); app navíc směruje s rozlišením velikosti (`/api/Health/ready` → 404).
- `/api/public-sample/**` (veřejná ukázková kapitola, CH-078) je bez přihlášení: limit `zone=sample`, 30 r/s s burstem
  600 na adresu, a nejvýš 400 souběžných požadavků z adresy (`limit_conn`); `status`, na který se ptá úvodní stránka,
  má vlastní `zone=sample-status` (30 r/s, burst 300). Platí k tomu i obecný limit `/api/`. Odpovědi mají
  `Cache-Control: no-store`, takže před bránu se pro ně nedává žádná mezipaměť.
- `POST /api/rum` (W12) má vlastní limit `zone=rum`: 20 r/s s burstem 100 na adresu (třída za jednou NAT adresou;
  objem hlídá strop událostí v app). Platí i pro `/api/rum/` a jinou velikost písmen; app směruje s rozlišením
  velikosti i koncového lomítka (`/api/ping/` → 404). Do přístupového logu se zapisují jen nepřijaté dávky, bez
  adresy počítače, stránky a prohlížeče, a chybové řádky nginx má tato cesta vypnuté (#1048).
- gzip pro JS, CSS, JSON, SVG a JSON z API; nikdy pro `text/event-stream`.
- SSE `/api/operations/{id}/events`: bez bufferu, `proxy_read_timeout 60s` (heartbeat app 15 s).
  Každé znovupřipojení SSE je nový požadavek v `limit_req zone=api` (100 r/s na adresu, burst 500), takže
  třída za jednou NAT adresou, která se připojí znovu naráz, se do limitu vejde.
- `.glb` jako `model/gltf-binary`.
- App důvěřuje `X-Forwarded-For` jen jednoho skoku (`trust proxy` = 1); nginx hlavičku přepisuje.
- `stop_grace_period: 15s` > `QUEUE_SHUTDOWN_GRACE_MS` (7 s) + rezerva; měnit obojí společně
  (`tools/ci/tests/release-config.test.ts` vztah hlídá).

Vše ověřuje `infra/scripts/smoke.sh` na vývojovém stacku (SSE se skutečnou šablonou nginx před
`infra/scripts/sse-probe.mjs`).

## Na VM (M4, #114)

Předpoklady na VM: Linux x86-64, Docker Engine s Compose **≥ 2.24** (`!reset` v
`compose.staging.yaml`), `bash`, `curl`, `jq`, `git`; pro privátní registr `docker login` (GHCR: token s
`read:packages`) jednou pro uživatele, pod kterým běží nasazení. `verify.sh` bere jako CA `fullchain.pem`
z brány; s certifikátem od Let's Encrypt musí soubor obsahovat celý řetězec.

Stejné soubory a skripty. Rozdíly: `staging.env` s doménou VM a porty 80/443 (na hostiteli; nginx v kontejneru
dál poslouchá na 8080/8443 bez roota), hesla generovaná
(`openssl rand -hex 32`; hex, protože heslo aplikace jde do URL připojení k Mongu; stejně i `GROUP_CODE_KEY`, klíč
HMAC kódů pro zápis do skupiny – jeho změna zneplatní vydané kódy, R62, a `ANALYTICS_LEARNER_KEY`, klíč HMAC
pseudonymu studenta v analytice učení – ADR 0008 R73: povinný, ≥ 32 znaků, vývojový klíč app odmítne; jeho změna
začne novou řadu pseudonymů, staré záznamy doběhnou retencí 395 dní a přehled studenta o sobě je přestane vidět;
retence surových záznamů je TTL index z migrace `20261203000000-analytics-indexes.cjs`, změna = nová migrace
(drop + create indexu, ne `collMod`: migrace běží pod uživatelem app s `readWrite`), ne úprava té staré; vygeneruje ho `infra/deploy/ensure-keys.sh` a patří do `staging.env.sops`, veřejný ani
krátký klíč app v produkci nepřijme), **`FEATURE_FLAGS` bez `"analytics.collect":true`, dokud sběr neschválí
pověřenec (ADR 0008 R74, #110)**, skutečný certifikát
ve svazku `gateway-certs`, `MISH_REGISTRY` s registrem (image se stahují, ne staví), Keycloak v režimu
`start` s produkčním realmem. Verze a changelog vydání dělá release-please (R21,
`.github/workflows/release.yml`: PR, tag a vydání na GitHubu, k němuž z tagovaného commitu postaví oba image a přiloží
jejich SBOM; image nikam nenahrává a nic nenasazuje). Image pro e2e a trivy staví (jednou za běh), kontroluje a předává
job `images` v `.github/workflows/e2e.yml` (bez push; kdy běží: [ci.md](ci.md)).

**release-please potřebuje nastavení repozitáře** „Allow GitHub Actions to create and approve pull
requests“ (Settings → Actions → General; v zlesak/mish zapnuto 2026-11-28, API
`can_approve_pull_request_reviews: true`), jinak každý běh skončí chybou. PR s vydáním otevřený přes
`GITHUB_TOKEN` nespustí žádný workflow, CI na něm tedy samo neproběhne. Před sloučením
([ci.md](ci.md#podmínka-sloučení)) se spustí ručně (PR zavřít a znovu otevřít, nebo do jeho větve pushnout commit). V M4 GitHub App nebo fine-grained token místo `GITHUB_TOKEN`.
