# Runbook: zálohy a obnova (verze 1)

Stav M1 (W15, #93). Zálohu dělá `infra/backup/backup.sh` na běžícím stacku, obnovu `infra/backup/restore.sh`.
Že obojí funguje, dokazuje test `infra/backup/test/backup-restore-test.sh`, který v CI pouští
`.github/workflows/backup-restore.yml`. **Mimo verzi 1:** kopie záloh mimo VM (3-2-1), upozornění na
nepovedenou zálohu a zkouška obnovy s měřením RTO (vše M4, před pilotem).

## Co se zálohuje

| Soubor v adresáři zálohy | Obsah | Proč takhle |
|---|---|---|
| `mongo.archive.gz.age` | `mongodump --oplog --archive --gzip` celého replica setu: všechny databáze včetně kolekcí modulů, outboxu, fronty a souborů v GridFS | `--oplog` zachytí zápisy během dumpu, obnova je přehraje (`--oplogReplay`), takže data odpovídají jednomu okamžiku, i když app běží |
| `keycloak-db.pgdump.age` | `pg_dump -Fc` databáze Keycloaku: uživatelé, hesla (hashe), role, nastavení realmu, relace | úplná obnova Keycloaku 1 : 1 |
| `realm-mish.json.age` | `kc.sh export` realmu `mish` i s uživateli | čitelná záloha pro ruční zásah (např. obnova jednoho uživatele); `restore.sh` ji nepoužívá |
| `manifest.json.age` | čas, verze Monga, Postgresu a Keycloaku, počty dokumentů, souborů v GridFS (s hashem obsahu) a uživatelů realmu | po obnově se počty porovnají |
| `SHA256SUMS` | kontrolní součty čtyř šifrovaných souborů | obnova nejdřív ověří, že záloha není poškozená |

Všechny části šifruje **age** už při streamování z kontejneru; nešifrovaný dump se nedotkne disku hostitele.
Adresář vzniká jako `<jméno>.partial` a přejmenuje se až po dokončení všech částí, takže napůl zapsaná
záloha nikdy nevypadá jako platná. Hesla databází se nikde neobjeví v příkazové řádce: nástroje běží uvnitř
kontejnerů a berou je z jejich prostředí.

Mongo a Postgres se zálohují po sobě, ne v jednom okamžiku. Uživatel založený v Keycloaku právě během zálohy
tedy může v obnoveném Keycloaku chybět, i když na něj už ukazují data v Mongu. Každá část je sama o sobě
konzistentní.

## Klíče

Záloha se šifruje **veřejným** klíčem (příjemcem), obnova potřebuje **soukromý**. Na VM, kde se zálohuje,
leží jen veřejné klíče; soukromý klíč mají jen správci mimo VM (správce hesel, offline kopie). Kdo ovládne VM,
starší zálohy tak nerozšifruje.

```bash
age-keygen -o mish-backup-key.txt          # na počítači správce, nikdy na VM a nikdy do repa
age-keygen -y mish-backup-key.txt          # vypíše veřejný klíč age1…
# na VM: veřejné klíče všech správců, jeden na řádek (každý z nich pak zálohu otevře sám)
sudo install -m 0644 /dev/stdin /etc/mish/backup-recipients.txt <<<"age1…"
```

V repozitáři žádný klíč není. Test si při každém běhu generuje vlastní pár a po skončení ho smaže.

## Záloha

Potřeba: `docker compose`, `age`, `jq`. Běží mongo, keycloak-db a keycloak.

```bash
# vývojový stack (infra/.env)
AGE_RECIPIENTS_FILE=/etc/mish/backup-recipients.txt infra/backup/backup.sh /var/backups/mish
# staging-like stack nebo VM (staging.env a nasazené vydání)
MISH_COMPOSE=infra/deploy/compose.sh AGE_RECIPIENTS_FILE=/etc/mish/backup-recipients.txt \
  infra/backup/backup.sh /var/backups/mish
```

Poslední řádek výstupu je cesta k nové záloze. Malá databáze trvá řádově desítky sekund; nejdéle trvá
export realmu (spouští druhý proces Keycloaku se správcovským portem 9001, protože 9000 drží server).
Pravidelné spouštění (cron/systemd timer), mazání starých záloh a kopie mimo VM přijdou s VM v M4.

## Obnova celého stacku

Obnova jde **do prázdných databází**: svazky `mongo-data` a `keycloak-db-data` musí být smazané (nebo jde o nový
compose projekt). `mongorestore` neumí přehrát oplog spolu s mazáním uživatelů ani s filtrem kolekcí, a obnova
přes živá data stejně není to, co člověk ve spěchu chce. `restore.sh` proto odmítne stack, kde Mongo **nebo**
databáze Keycloaku nějaká data má.

Po obnově zkontrolujte **veřejnou ukázkovou kapitolu** (CH-078): záloha vrací i její označení ze svého času, takže
kapitola, kterou správce mezitím přestal zveřejňovat, je znovu čitelná bez přihlášení. Jako správce ji otevřete z odkazu
**Prohlédnout ukázku** na úvodní stránce a podle potřeby ji zrušte. Totéž platí po obnově modulu `chapters` (a
`models`, jehož publikované modely ukázka zobrazuje).

**Nikdy `down -v`.** Smazalo by i svazky, které v záloze nejsou (viz níže): vydání frontendu a na VM skutečný
certifikát, který by `cert-init` potichu nahradil self-signed.

### Co záloha neobsahuje

| Co | Kde | Po obnově |
|---|---|---|
| vydání frontendu (shell a remoty) | svazek `releases` | zůstává, pokud se svazek nesmaže; jinak ho vrátí `deploy.sh <verze>` |
| certifikát TLS | svazek `gateway-certs` | zůstává; po ztrátě nahrát znovu (local-stack.md) |
| hesla a nastavení stacku | `infra/.env`, `staging.env` (na VM `staging.env.sops`) | zůstávají; zálohují se zvlášť (sops, níže) |
| stav nasazení (nasazená verze) | `infra/.deploy/` (`STATE_DIR`) | zůstává |
| keyfile replica setu | svazek `mongo-keyfile` | zůstává, jinak se vygeneruje nový (nevadí) |

### Vývojový stack

```bash
docker compose -f infra/compose.yaml down                    # jen kontejnery, svazky zůstanou
docker volume rm mishv1_mongo-data mishv1_keycloak-db-data   # jen data Monga a Keycloaku
AGE_IDENTITY_FILE=~/mish-backup-key.txt infra/backup/restore.sh /var/backups/mish/mish-backup-<čas>
docker compose -f infra/compose.yaml up -d --wait
```

### Staging-like stack a VM

```bash
export MISH_COMPOSE=infra/deploy/compose.sh
VERSION="$(sed -n 's/^MISH_VERSION=//p' infra/.deploy/release.env)"      # verze, která běžela
infra/deploy/compose.sh down                                             # jen kontejnery
P="$(infra/deploy/compose.sh config --format json | jq -r .name)"        # mishv1-staging
docker volume rm "${P}_mongo-data" "${P}_keycloak-db-data"
AGE_IDENTITY_FILE=~/mish-backup-key.txt infra/backup/restore.sh /var/backups/mish/mish-backup-<čas>
infra/deploy/deploy.sh "$VERSION"                                        # nastartuje zbytek a ověří (VERIFY OK)
```

`restore.sh` spustí jen `mongo` a `keycloak-db`, obnoví Mongo s přehráním oplogu a pak databázi Keycloaku,
nakonec spustí Keycloak a porovná počty s manifestem. Ostatní služby (app, nginx, clamd) před ním nespouštějte:
Keycloak by do prázdné databáze naimportoval realm a obnova by ji odmítla jako neprázdnou.

**Hesla po obnově.** Uživatele Monga (root a aplikace) si cílový stack zakládá sám při prvním startu z hodnot ve
svém env souboru a `mongorestore` bez `--drop` je ponechá; uživatelé ze zálohy je nepřepíší. Obnova tedy funguje
i po rotaci hesel Monga i hesla databáze Keycloaku (test to ověřuje se změněnými hesly). Naopak **správce a
uživatelé Keycloaku** jsou v databázi Keycloaku, takže přijdou ze zálohy i s hesly z doby zálohy;
`KEYCLOAK_ADMIN_PASSWORD` z env souboru se uplatní jen v prázdné databázi.

`restore.sh` před prvním zápisem ověří `SHA256SUMS` a rozšifruje manifest; poškozená záloha nebo špatný klíč
skončí chybou, než se cokoli zastaví nebo přepíše. Na konci vypíše počty po obnově. Rozdíl proti manifestu je
jen varování: manifest se počítá hned po dumpu, a když app během zálohy zapisovala, obnovený stav odpovídá
konci oplogu, ne okamžiku počítání.

## Obnova kolekcí jednoho modulu

Když se pokazí data jednoho modulu (AR-02: kolekce `<modul>_*` a bucket GridFS `<modul>.files` /
`<modul>.chunks`), jde vrátit jen ten, do běžícího stacku, ostatní moduly zůstanou beze změny:

```bash
docker compose -f infra/compose.yaml stop app       # nic nesmí zapisovat mezitím
AGE_IDENTITY_FILE=~/mish-backup-key.txt infra/backup/restore.sh --module models /var/backups/mish/mish-backup-<čas>
docker compose -f infra/compose.yaml start app
```

Kolekce modulu se nahradí (`--drop`) stavem ze zálohy bez přehrání oplogu: každá kolekce je taková, jakou ji
dump přečetl. Odkazy z jiných modulů na smazané nebo nové dokumenty (např. kapitola na model) se tím
nespraví; po obnově modulu je potřeba je zkontrolovat.

## Test obnovy (CI)

`infra/backup/test/backup-restore-test.sh` (lokálně stejně jako v CI, ~1,5 min) na vlastním compose
projektu `mishv1-backup-test`:

1. naplní tři kolekce modulů, čtyři soubory ve dvou bucketech GridFS (jeden přes několik chunků) a uživatele
   realmu s heslem;
2. udělá zálohu; ověří hlavičku age u každé části, že cizí klíč zálohu neotevře, že poškozenou zálohu obnova
   odmítne a že export realmu obsahuje uživatele;
3. `compose down -v` (ověří, že žádný svazek nezůstal; v testovacím projektu je to v pořádku, na stacku s vydáním
   a certifikátem ne – viz výše) a změní hesla Monga a databáze Keycloaku v env souboru;
4. obnoví do čistého stacku a porovná počty dokumentů všech kolekcí, soubory, chunky a hash obsahu GridFS
   a počet uživatelů realmu (přes API Keycloaku); obnovený uživatel se přihlásí původním heslem, aplikace
   novým heslem Monga, staré heslo z doby zálohy už neplatí;
5. ověří, že obnova do stacku s daty je odmítnutá; v modulu `models` změní jeden dokument, jeden přidá a smaže
   soubory GridFS, obnoví samotný modul a čeká přesně stav ze zálohy, zatímco novější dokument jiného modulu
   zůstane;
6. smaže jen svazek Monga a ověří, že plnou obnovu odmítne, protože databáze Keycloaku data má.

## Tajemství na VM (sops + age)

Hesla a klíče stacku (`staging.env` na VM, později produkční env) se nedrží v čitelné podobě v repu ani mimo
VM. Na VM (M4) platí:

- `staging.env` je v repu nasazení uložený jen šifrovaně jako `staging.env.sops` (sops, formát dotenv,
  šifrování age). Příjemci: klíč VM (soukromý klíč VM leží jen na VM v `/etc/mish/sops-age-key.txt`,
  `0400 root`) a klíče správců.
- Nasazení ho rozšifruje těsně před `compose` do souboru s právy `0600`, který čte jen uživatel nasazení:
  `SOPS_AGE_KEY_FILE=/etc/mish/sops-age-key.txt sops -d --input-type dotenv --output-type dotenv
  staging.env.sops > infra/staging.env`.
- Nový správce nebo rotace klíče: přidat/odebrat příjemce v `.sops.yaml` a `sops updatekeys staging.env.sops`;
  rotace hesel databází **nestačí změnit v env souboru** (postup níže). Starší záloha se obnoví i po rotaci hesel
  Monga a databáze Keycloaku (cílový stack si ponechá své uživatele Monga, viz obnova výše); heslo správce
  Keycloaku ale přijde ze zálohy, takže po obnově staré zálohy platí to z doby zálohy, dokud ho správce znovu
  nezmění (`kcadm.sh set-password`).
- Klíč záloh (age) a klíč sops jsou různé páry: zálohy může otevřít jen správce, ne VM.

### Rotace hesel databází a správce Keycloaku

`MONGO_*_PASSWORD`, `KEYCLOAK_DB_PASSWORD` a `KEYCLOAK_ADMIN_PASSWORD` se uplatní **jen při prvním startu s prázdným
svazkem**. Změna jen v env souboru by po nasazení nechala databázi se starým heslem a aplikace by se nepřipojila.
**Naplánujte to jako odstávku** a zatím to berte jako nevyzkoušené (nikdo to na stacku nezkusil, poprvé mimo provoz):

1. záloha;
2. na VM nejdřív zapsat nové hodnoty do `sops staging.env.sops` (jinak je další rozšifrování přepíše starými);
3. změnit hesla v běžících službách (příkazy níže, hesla zadávat na výzvu);
4. rozšifrovat do `infra/staging.env` (lokálně soubor rovnou upravit) a nasadit aktuální verzi,
   `infra/deploy/deploy.sh <verze>`.

Nasazení vytvoří znovu služby, kterým se změnilo prostředí (Mongo, PostgreSQL, Keycloak, app), takže po tu dobu
systém neběží. Po změně hesla roota je `mongo` až do nasazení `unhealthy` (healthcheck má ještě staré). Heslo správce
Keycloaku se v env souboru jen eviduje, do běžícího stacku se z něj nepřenáší.

```bash
# Mongo (MONGO_APP_PASSWORD; jen hex, jde do URL). Root obdobně: getSiblingDB("admin") a MONGO_INITDB_ROOT_USERNAME
infra/deploy/compose.sh exec mongo mongosh --quiet --norc "mongodb://mongo:27017/?replicaSet=rs0" --eval '
  db.getSiblingDB("admin").auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
  db.getSiblingDB(process.env.MONGO_DB).changeUserPassword(process.env.MONGO_APP_USER, passwordPrompt())'
# PostgreSQL Keycloaku (KEYCLOAK_DB_PASSWORD)
infra/deploy/compose.sh exec keycloak-db psql -U keycloak -d keycloak -c '\password keycloak'
# správce Keycloaku
infra/deploy/compose.sh exec keycloak /opt/keycloak/bin/kcadm.sh config credentials \
  --config /tmp/kcadm.config --server http://localhost:8080/auth --realm master --user admin
infra/deploy/compose.sh exec keycloak /opt/keycloak/bin/kcadm.sh set-password \
  --config /tmp/kcadm.config -r master --username admin
```

Konkrétní soubory `.sops.yaml` a `staging.env.sops` vzniknou s VM v M4 (#114); v M1 žádný skutečný VM není a
lokální `.env` / `staging.env` obsahují jen hodnoty na jedno použití ([threat model T-X-01](../security/threat-model.md)).

## Kdy runbook aktualizovat

Nová služba s daty (přidat do zálohy i do testu), nový modul s GridFS (vzor `<modul>.*`), změna hlavní verze
Monga, Postgresu nebo Keycloaku (obnova dumpu do novější verze ověřit testem), zálohy mimo VM a RTO (M4).
