# Runbook: monitoring (logy, přehledy, upozornění)

Volitelný samostatný compose projekt v [`infra/monitoring/`](../../infra/monitoring). Skripty nasazení ho
nespouštějí ani nezastavují a aplikace na něm nezávisí. Aplikace sama žádné metriky nepíše: čísla o stroji,
kontejnerech a dostupnosti webu měří sběrač, všechno ostatní se čte z logů.

| Kde | Soubor | Služby |
|---|---|---|
| stroj monitoringu | `compose.yaml` | Grafana 13.4.1 (přehledy a upozornění), Loki 3.6.24 (logy), Prometheus v3.17.0 (čísla) |
| vedle aplikace | `collector.yaml` | Grafana Alloy v1.23.0 (sběrač) |
| navíc, jeden stroj | `collector.same-host.yaml` | sběrač se připojí do sítě monitoringu |
| navíc, dva stroje | `compose.remote.yaml` | příjem od sběrače přes TLS s klientským certifikátem |

## Než to spustíte

1. **Logy aplikace musí nést jméno služby.** Sběrač čte soubory logů kontejnerů a jméno služby bere z řádku
   samotného. Docker ho tam zapíše, když má služba ve stacku aplikace tuto volbu:

   ```yaml
   logging:
     driver: json-file
     options:
       labels: com.docker.compose.service,com.docker.compose.project
   ```

   Bez ní monitoring funguje, jen štítek `service` je u všech řádků `unknown` (upozornění na něm nezávisí).
2. **Konfigurace:** `cp infra/monitoring/monitoring.env.example infra/monitoring/monitoring.env` a doplnit
   `MONITORING_GRAFANA_ADMIN_PASSWORD` (bez něj se Grafana nespustí) a `MONITORING_SITE_URL`.
3. **Log zálohy:** upozornění na zálohu čte soubor `backup*.log` v `MONITORING_BACKUP_LOG_DIR` (výchozí
   `/var/log/mish`). Úloha cron, která zálohuje ([backup-restore.md](backup-restore.md)), do něj musí psát a
   soubor musí být čitelný všem:

   ```bash
   infra/backup/backup.sh /srv/backups >>/var/log/mish/backup.log 2>&1
   ```

## Spuštění

### Jeden stroj

```bash
cd infra/monitoring
docker compose --env-file monitoring.env -f compose.yaml up -d --wait
docker compose --env-file monitoring.env -f collector.yaml -f collector.same-host.yaml up -d
```

Paměť v klidu: Grafana asi 300 MB, Loki a sběrač kolem 100 MB, Prometheus desítky MB (s provozem porostou; stropy
jsou v compose souborech). Grafana naslouchá jen na `127.0.0.1:3000`; z jiného počítače přes tunel
(`ssh -L 3000:127.0.0.1:3000 uživatel@stroj`). Přehledy jsou ve složce MISH.

Monitoring na stejném stroji neohlásí výpadek celého stroje. Pro provoz patří na druhý
([ADR 0002](../adr/0002-hosting.md)), nebo musí dostupnost hlídat ještě někdo zvenčí.

### Dva stroje

Na stroji monitoringu vytvořte certifikáty a spusťte ho s příjmem; `10.0.0.2` je adresa, na kterou se sběrač
připojuje (ideálně v privátní síti nebo VPN, porty 3100 a 9090 omezte firewallem na stroj aplikace):

```bash
cd infra/monitoring
./make-certs.sh 10.0.0.2
# v monitoring.env: MONITORING_INGEST_BIND=10.0.0.2
docker compose --env-file monitoring.env -f compose.yaml -f compose.remote.yaml up -d --wait
```

Na stroj aplikace zkopírujte do `infra/monitoring/certs/` soubory `ca.pem`, `client.pem` a `client.key`,
v `monitoring.env` nastavte `MONITORING_LOKI_URL`, `MONITORING_PROMETHEUS_URL` (cesta
`/api/v1/metrics/write`) a `MONITORING_TLS_*` podle `monitoring.env.example` a spusťte:

```bash
docker compose --env-file monitoring.env -f collector.yaml up -d
```

`ca.key` uschovejte mimo oba stroje. Certifikáty platí 825 dní; obnovte je znovu skriptem (starý adresář
`certs/` odsuňte). Disk stroje monitoringu tento sběrač nehlídá.

## Aktualizace a zastavení

- Po `git pull` spusťte stejné příkazy `up -d` znovu. Po změně souborů v `alloy/`, `loki/` nebo `grafana/`
  přidejte `--force-recreate`.
- Verze obrazů se mění v compose souborech (tag i digest).
- Zastavení: tytéž příkazy s `down` místo `up`. Data zůstávají ve svazcích; `down -v` je smaže.
- Heslo Grafany se z proměnné čte jen při prvním startu. Změna později:
  `docker compose … exec grafana grafana cli admin reset-admin-password <heslo>`.

## Upozornění

Bez `MONITORING_ALERT_WEBHOOK_URL` a `MONITORING_ALERT_EMAIL` se nikam nic neposílá, stav upozornění je
vidět jen v Grafaně (Alerting). E-mail potřebuje poštovní server (`MONITORING_SMTP_*`). Texty upozornění
neobsahují údaje z logů. Délky a prahy se mění proměnnými `MONITORING_FOR*`, `MONITORING_WINDOW` a dalšími
v `compose.yaml`.

<a id="site-down"></a>
### Web neodpovídá

Kontrola `MONITORING_SITE_URL` 2 minuty selhává, nebo sběrač neposílá data. **Nejdřív:** otevřít web; na stroji
aplikace `infra/deploy/compose.sh ps` a `… logs --tail 100 nginx app`. Když web běží, zkontrolovat sběrač.

<a id="server-errors"></a>
### Chyby serveru

Za posledních 10 minut víc než 5 % odpovědí brány je 5xx a je jich aspoň 10. **Nejdřív:** přehled „MISH –
chyby“; kód `request_id` z řádku brány je v řádcích aplikace jako `trace.id`. Po nasazení zvážit
[rollback](deploy.md).

<a id="not-ready"></a>
### Databáze nebo přihlášení nejsou připravené

Aplikace 2 minuty hlásí `readiness check failed`. **Nejdřív:** pole `mish.check` v řádku říká, co neodpovídá;
`compose.sh ps` a logy služby `mongo` nebo `keycloak`, volné místo na disku.

<a id="disk-full"></a>
### Dochází místo na disku

Na některém z disků pod sledovanými adresáři (logy kontejnerů, log zálohy) zbývá 15 minut méně než 15 %. **Nejdřív:** `df -h`, `docker system df`; staré
image (`docker image prune`), staré zálohy. Svazky nemažte.

<a id="backup-missing"></a>
### Záloha selhala nebo chybí

Za 26 hodin není v logu řádek o dokončené záloze, nebo v něm přibyla chyba. **Nejdřív:** přečíst log zálohy,
spustit zálohu ručně ([backup-restore.md](backup-restore.md)). Po prvním nasazení hlásí, dokud první záloha
neproběhne.

<a id="certificate"></a>
### Certifikát brzy vyprší

Do konce platnosti zbývá méně než 21 dní. **Nejdřív:** obnovit certifikát brány
([deploy.md](deploy.md)) a ověřit, že ho nginx načetl.

<a id="refused-logins"></a>
### Mnoho odmítnutých přihlášení

Keycloak za 10 minut odmítl víc než 30 přihlášení. **Nejdřív:** v Grafaně Explore
`{dataset="keycloak"} |= "LOGIN_ERROR"`: jedna adresa nebo jeden účet ukazuje na hádání hesla (účty chrání
dočasné zamčení), hodně účtů s jinou chybou na poruchu nebo špatné nastavení.

<a id="denied"></a>
### Mnoho odepřených přístupů

Za 10 minut víc než 20 záznamů auditu s výsledkem `denied`. **Nejdřív:** přehled „MISH – audit“: kdo
(`user.id`), co (`event.action`) a proč (`mish.reason`).

<a id="upload-rejected"></a>
### Antivirus odmítl nahraný soubor

Záznam auditu s důvodem `MALWARE_DETECTED`. Soubor už je smazaný. **Nejdřív:** dohledat v přehledu Audit,
kdo a kdy ho nahrál, a dát mu vědět; jeho počítač může být napadený.

## Co se ukládá a jak dlouho

| Co | Kde | Jak dlouho (proměnná) |
|---|---|---|
| logy všech kontejnerů na stroji aplikace a log zálohy | Loki | 30 dní (`MONITORING_LOG_RETENTION`) |
| audit (`dataset="mish.audit"`) | Loki | 365 dní (`MONITORING_AUDIT_RETENTION`) |
| čísla o stroji, kontejnerech a webu | Prometheus | 30 dní a nejvýš 5 GB (`MONITORING_METRICS_RETENTION`, `…_MAX_SIZE`) |
| uživatelé a nastavení Grafany, stav upozornění | svazek `grafana-data` | do smazání svazku |

Loki má omezenou rychlost zápisu, ne celkovou velikost; místo hlídá upozornění na disk.

**Logy obsahují osobní údaje:** identifikátory uživatelů, názvy kapitol a souborů v auditu, v řádcích
Keycloaku jména účtů a IP adresy, v řádcích brány IP adresy. Do Grafany proto patří jen lidé, kteří je smí
vidět, a kopie v Loki se řídí stejnými pravidly jako logy na stroji aplikace.

Štítky v Loki jsou jen `service`, `dataset` a `level`. Ostatní (uživatel, `trace.id`, cesta) se hledá v textu
řádku (`| json`).

## Co sběrač vidí

Docker socket sběrač nedostává. Běží jako uid 0 se všemi capabilities odebranými, se souborovým systémem jen pro
čtení a s těmito adresáři jen pro čtení: logy kontejnerů Dockeru, adresář s logem zálohy, `/sys/fs/cgroup` a
certifikáty. **Adresář `/var/lib/docker/containers` ale vedle logů obsahuje i konfiguraci kontejnerů včetně
proměnných prostředí, tedy hesel stacku.** Kdo by ovládl sběrač, mohl by je přečíst. Sběrač proto nic
nepublikuje a běží z připnutého obrazu.

Kontejnery jsou v číslech vedené pod zkráceným id (jméno ukáže `docker ps`).

Řádek brány pozná sběrač podle tvaru `[dd/Mmm/rrrr:čas] "požadavek" stav `; na ostatním obsahu řádku nezávisí.
Jiný formát data nebo jiné pořadí těchto tří částí by rozbilo upozornění na chyby serveru a přehledy brány.

## Co musí rozhodnout provozovatel

- kam chodí upozornění a kdo na ně reaguje,
- doby uchování (výše jsou jen výchozí hodnoty) a kdo smí logy číst,
- jeden nebo dva stroje, adresa a zabezpečení přístupu ke Grafaně (bez TLS ji nepublikujte mimo `127.0.0.1`),
- prahy upozornění po prvních týdnech provozu.
