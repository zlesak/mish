# Runbook: plán údržby

Co, jak často, čím a jak poznat, že to dopadlo dobře. Časy jsou **hrubé odhady**, ne měření. Dokud není server
(#114), platí hned jen části o repozitáři; řádky „na serveru“ začnou platit s ním (lokálně si je lze vyzkoušet na
staging-like stacku). Nasazení a údržbu neplánujte do zkouškového období ([ADR 0002](../adr/0002-hosting.md)).
`compose.sh` níže = `infra/deploy/compose.sh`.

## Denně (na serveru, dokud chybí monitoring #96)

| Co | Proč | Čím | Dobře je, když | Čas |
|---|---|---|---|---|
| Aplikace odpovídá | výpadek nikdo jiný neohlásí | `curl -fsS <adresa>/api/health`; `compose.sh ps` | `"status":"UP"`, všechny služby `healthy` | 2 min |
| Vznikla záloha | RPO 24 h ([nfr.md](../nfr.md)) | [backup.sh](backup-restore.md#záloha); **sama se zatím nespouští** | nejnovější adresář `mish-backup-*` je z posledních 24 h a nekončí `.partial` | 2 min |

## Týdně

| Co | Proč | Čím | Dobře je, když | Čas |
|---|---|---|---|---|
| Červené běhy na `main` | noční a týdenní běhy GitHub spolehlivě neohlásí | `gh issue list --label ci`; [ci.md](ci.md#noční-a-týdenní-běhy) | žádné otevřené issue „CI na main červené“ | 5 min |
| Zranitelné závislosti | [audit-nightly.yml](../../.github/workflows/audit-nightly.yml) vede jedno issue | `gh issue list --label security`; GitHub → Security (Dependabot, CodeQL, secret scanning, neveřejná hlášení) | nic otevřeného, nebo u každé položky je rozhodnutí | 10 min |
| Týdenní běhy (pondělí) | nové CVE v image a obnova se posunutými image | Actions → **E2E**, **Security scan**, **Backup and restore** | tři zelené běhy z tohoto týdne | 5 min |
| Aktualizace závislostí | viz níže | PR s aktualizacemi | PR se zelenými kontrolami sloučené | 30–60 min |
| Logy (na serveru) | tiché chyby | [příkaz](#příkazy-na-serveru); log aplikace se ztratí, když nasazení vytvoří kontejner znovu, takže i před nasazením | nic, nebo vysvětlené ([deploy.md](deploy.md#nedokončené-operace-522), [analytics.md](analytics.md#co-sledovat)) | 10 min |

### Aktualizace závislostí

Konfigurace [`renovate.json`](../../renovate.json) (pondělí ráno, 7 dní stará verze, skupiny, Node bez skoku hlavní
verze) je připravená, ale **v repozitáři zatím není žádný PR od Renovate**: dokud se jeho GitHub aplikace nezapne,
nikdo verze sám neposouvá. Dependabot alerty hlásí jen zranitelnosti. Do té doby ručně `pnpm outdated -r`, změna v
`package.json` (přesné verze), `pnpm install`, PR se štítkem `full-ci`. PR se zabezpečovací výjimkou v
`pnpm-workspace.yaml` (`overrides`) zkontrolujte, zda výjimku ještě potřebuje.

## Měsíčně (na serveru)

| Co | Proč | Čím | Dobře je, když | Čas |
|---|---|---|---|---|
| Disk | modely v GridFS, zálohy, stará vydání, image a logy nikdo sám nemaže | `df -h`; `docker system df -v`; `du -sh <adresář záloh>` | zaplněno pod ~80 %; `logs app` bez `models.previous_trees` ([deploy.md](deploy.md#starší-stromy-souborů-modelů-mod-026028-r89)) | 15 min |
| Staré zálohy | doba uchování (návrh #93: denní 14 dní, týdenní 8 týdnů, měsíční 12 měsíců) zatím není automatická | ruční smazání adresářů | zůstává jen to, co odpovídá dohodnuté době | 10 min |
| Certifikát | vypršení zastaví všechny | [příkaz](#příkazy-na-serveru), nový se nahrává [takto](#nahrání-certifikátu) | zbývá víc než 30 dní (self-signed z `cert-init` platí 825 dní a sám se neobnoví) | 5 min |
| Antivirové signatury | `freshclam` v kontejneru je stahuje sám | [příkaz](#příkazy-na-serveru) | datum databáze je nejvýš několik dní staré | 2 min |
| Retenční úlohy | běží samy (TTL indexy a fronta), ověřit, že běží | [příkaz](#příkazy-na-serveru) | `models-previous-trees` přibývá denně, bez chyb; přehled dob v [events.md](../events.md) a [analytics.md](analytics.md#kde-data-leží) | 5 min |
| Aktualizace serveru (OS, Docker) | mimo repozitář | podle dohody s provozovatelem (#114) | služby po restartu `healthy`, `verify.sh` bez chyb | 30 min |

### Příkazy na serveru

Na staging-like stacku a na VM, z kořene repozitáře (vývojový stack: `docker compose -f infra/compose.yaml`).

```bash
# logy za týden (jen od posledního vytvoření kontejneru)
infra/deploy/compose.sh logs --since 168h app | grep -E 'dead-letter|operation-cleanup-failed|"log.level":"(error|fatal)"'
# do kdy platí certifikát
infra/deploy/compose.sh exec -T nginx cat /etc/nginx/ssl/fullchain.pem | openssl x509 -noout -enddate
# datum antivirových signatur
infra/deploy/compose.sh exec clamd clamdscan --version
# retenční úlohy
infra/deploy/compose.sh logs app | grep -E 'models-previous-trees|analytics-rollup'
```

### Nahrání certifikátu

Certifikát je ve svazku `gateway-certs` jako `fullchain.pem` (celý řetězec) a `privkey.pem`; nginx ho má jen ke čtení,
proto se kopíruje jednorázovým kontejnerem služby `cert-init`. V `certs/` mějte oba nové soubory (mimo repozitář,
cestu upravte) a po nahrání je smažte. Nejdřív si uložte starý pár (do `stare/`, je v něm soukromý klíč). **Na stacku
zatím nevyzkoušeno.**

```bash
# uložit starý pár
infra/deploy/compose.sh run --rm -T --no-deps -v /cesta/k/stare:/out --entrypoint sh cert-init -c \
  'cp /certs/fullchain.pem /certs/privkey.pem /out/'
# patří nový klíč k novému certifikátu? Dál jen při „SEDÍ“: s jiným klíčem nginx nenaběhne
crt="$(openssl x509 -in /cesta/k/certs/fullchain.pem -noout -pubkey)" &&
  key="$(openssl pkey -in /cesta/k/certs/privkey.pem -pubout)" && [ "$crt" = "$key" ] && echo SEDÍ || echo NESEDÍ
# nahrát a restartovat
infra/deploy/compose.sh run --rm -T --no-deps -v /cesta/k/certs:/in:ro --entrypoint sh cert-init -c \
  'cp /in/fullchain.pem /in/privkey.pem /certs/ && chown 101:101 /certs/*.pem && chmod 400 /certs/privkey.pem'
infra/deploy/compose.sh up -d --force-recreate nginx
```

Pak zkontrolujte datum platnosti (příkaz výše) a `infra/deploy/verify.sh <verze>`. Když nginx nenaběhne, nahrajte stejným
příkazem zpět pár ze `stare/`.

## Čtvrtletně

| Co | Proč | Čím | Dobře je, když | Čas |
|---|---|---|---|---|
| Výjimky skeneru image | v [`.trivyignore.yaml`](../../.trivyignore.yaml) platí nejvýš ~90 dní (`expired_at`), pak běh zčervená | upgrade image, nebo nové posouzení a nové datum | žádná položka nevyprší do příští kontroly | 30 min |
| Image třetích stran | opravy chyb; Renovate zatím neběží | postup níže | `smoke.sh`, `verify.sh` a CI zelené | 1–3 h |
| Přístupy | kdo už nemá mít přístup | GitHub, server, Keycloak (`MISH-ucitele`, `MISH-spravci`), držitelé klíčů záloh | seznam odpovídá skutečnosti | 20 min |
| Plánované workflow | GitHub je u veřejného repozitáře po 60 dnech bez aktivity vypne | Actions → levý seznam | žádný workflow není „disabled“ | 2 min |

### Image třetích stran

Verze jsou v [`infra/compose.yaml`](../../infra/compose.yaml) (`mongo`, `postgres`, `keycloak` s digestem,
`clamav-debian`, `nginx`; `mongo` a `nginx` na více místech) a základ Node v `infra/docker/*.Dockerfile` (tag a
digest). Vždy: **nejdřív záloha**, jeden image na PR se štítkem `full-ci`, nasazení, `infra/scripts/smoke.sh`
(vývojový stack) a `verify.sh`.

| Image | Při upgradu | Dá se vrátit? |
|---|---|---|
| Keycloak | tag i digest; přečíst poznámky k upgradu; při startu sám převede databázi | **Ne.** Starší verze převedenou databázi nepodporuje; zpět jen ze zálohy udělané před upgradem ([pozor](#návrat-po-upgradu-keycloaku)) |
| PostgreSQL | oprava (17.x): jen tag. Nová hlavní verze nepřečte staré datové soubory; **postup pro hlavní verzi PostgreSQL zatím není sepsaný** | po hlavní verzi jen ze zálohy |
| MongoDB | oprava: jen tag. Hlavní verze po jedné, s `featureCompatibilityVersion` podle dokumentace MongoDB | po zvýšení `featureCompatibilityVersion` počítejte jen se zálohou |
| clamav-debian | tag; zkontrolovat [`supervise.sh`](../../infra/clamd/supervise.sh) (`tools/ci/tests/clamd-recovery.test.ts`) | ano |
| nginx | tag; `smoke.sh` ověří hlavičky a limity | ano |

#### Návrat po upgradu Keycloaku

[`restore.sh`](backup-restore.md#obnova-celého-stacku) obnovuje **obě databáze najednou do prázdných svazků**. Kvůli
Keycloaku tím přijdete i o všechno, co od zálohy přibylo v MongoDB (kapitoly, modely, výsledky). **Svazek `mongo-data`
nikdy nemažte bez ověřené zálohy.** Vrátit jen databázi Keycloaku jde jen ručně; **tento postup nikdo nevyzkoušel**.
Účty a hesla vzniklé po záloze se ztratí. `<záloha>` je ta udělaná **před upgradem**.

1. Čerstvá záloha současného stavu a ověření zálohy, ke které se vracíte. **Pokračujte jen bez chyby.** Neběží-li
   Keycloak, `backup.sh` odmítne začít; pak místo něj uložte aspoň `pg_dump` jeho databáze
   ([co záloha obsahuje](backup-restore.md#co-se-zálohuje)).

   ```bash
   (
     set -euo pipefail
     MISH_COMPOSE=infra/deploy/compose.sh AGE_RECIPIENTS_FILE=/etc/mish/backup-recipients.txt \
       infra/backup/backup.sh /var/backups/mish
     (cd <záloha> && shasum -a 256 -c SHA256SUMS)
     age -d -i <soukromý klíč> <záloha>/keycloak-db.pgdump.age |
       infra/deploy/compose.sh exec -T keycloak-db sh -c 'pg_restore -l >/dev/null && cat >/dev/null'
     echo OVĚŘENO
   )
   ```

2. Až po „OVĚŘENO“: vraťte starý tag image v `infra/compose.yaml` a pak:

   ```bash
   (
     set -euo pipefail
     infra/deploy/compose.sh stop keycloak
     infra/deploy/compose.sh up -d --wait keycloak-db
     infra/deploy/compose.sh exec -T keycloak-db psql -U keycloak -d postgres \
       -c 'DROP DATABASE keycloak' -c 'CREATE DATABASE keycloak'
     age -d -i <soukromý klíč> <záloha>/keycloak-db.pgdump.age |
       infra/deploy/compose.sh exec -T keycloak-db pg_restore -U keycloak -d keycloak --no-owner --single-transaction
     infra/deploy/deploy.sh <verze>
   )
   ```

Po upgradu Keycloaku, Monga a Postgresu musí projít `infra/backup/test/backup-restore-test.sh` (CI **Backup and
restore**). `rollback.sh` vrací jen app a frontend, **ne** tyto image ani migrace.

## Jednou za semestr

| Co | Proč | Čím | Dobře je, když | Čas |
|---|---|---|---|---|
| Zkouška obnovy na čisté prostředí | záloha bez vyzkoušené obnovy je jen předpoklad | [backup-restore.md](backup-restore.md#obnova-celého-stacku); změřit čas | počty sedí s manifestem, přihlášení funguje, čas pod RTO 4 h; výsledek zapsaný v issue | 2–4 h |
| Revize rizik | [politika](../risks.md#politika-řízení-rizik) | [risks.md](../risks.md), PR | každý řádek má nové datum revize | 1 h |
| Nácvik návratu vydání | [rollback](deploy.md#rollback) | mimo provoz: zapsat si nasazenou verzi (`infra/.deploy/release.env`), `infra/deploy/rollback.sh`, pak `infra/deploy/deploy.sh <zapsaná verze>` | `verify.sh <zapsaná verze>` bez chyb a běží zase aktuální vydání | 30 min |

## Ročně nebo při události

| Co | Kdy | Postup |
|---|---|---|
| Node | Node 24 je podporovaný do dubna 2028; přejít **nejpozději do 30. 10. 2027** ([ADR 0004, R2](../adr/0004-nastroje-platformy-v1.md#r2--běhové-prostředí-node-24-lts)) | nové ADR; `.nvmrc`, `engines`, oba Dockerfile |
| Konec podpory ostatních (MongoDB, PostgreSQL, Keycloak, nginx, React, NestJS) | data v repozitáři nejsou | ročně ověřit na stránkách dodavatelů (nebo endoflife.date) proti verzím v `infra/compose.yaml` a `package.json` |
| Spouštěče ADR | ročně | oddíly „Kdy rozhodnutí otevřít znovu“ v [ADR](../adr/README.md) |
| Rotace hesel a klíčů | odchod správce nebo podezření na únik | [hesla](backup-restore.md#rotace-hesel-databází-a-správce-keycloaku); `ANALYTICS_LEARNER_KEY` jen při úniku ([analytics.md](analytics.md#klíč-pseudonymu-analytics_learner_key)); `GROUP_CODE_KEY` zneplatní vydané kódy skupin ([deploy.md](deploy.md#na-vm-m4-114)) |
| Klíče správce (age, sops) | odchod správce | odebrat jeho veřejný klíč z `/etc/mish/backup-recipients.txt` a `.sops.yaml` (`sops updatekeys`); **starým klíčem dál otevře dřívější zálohy a dřívější verze `staging.env.sops` z historie**, proto vyměnit i hesla a klíče v souboru. Soukromý klíč potřebný ke starým zálohám neničit, dokud zálohy existují |
| Vydání | po sloučení změn | release-please otevře PR; postup [deploy.md](deploy.md#na-vm-m4-114) |
