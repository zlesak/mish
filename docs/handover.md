# Předání projektu

Seznam pro předávajícího a nástupce (riziko [R-01](risks.md#bus-factor-r-01-co-je-potřeba-mít), #97, #108).
Do repozitáře patří jen **názvy systémů**, nikdy hesla, klíče ani kontakty; ty se předávají správcem hesel.

## Otevřené: rozhodne vlastník projektu

- [ ] **Kdo MISH po předání udržuje:** *není rozhodnuto*
- [ ] **Na jak dlouho:** *není rozhodnuto*
- [ ] **S jakým rozpočtem** (čas, server, doména): *není rozhodnuto*

Podklad k času a serveru: [ADR 0002](adr/0002-hosting.md), [plán údržby](runbooks/maintenance.md).

## Co předat

Položky označené „zatím není“ vzniknou s nasazením (#114).

| Systém | Co | Stav |
|---|---|---|
| GitHub, repozitář `zlesak/mish` | správcovská role, nastavení (ruleset `main`, Actions, Security), neveřejná hlášení zranitelností; případný převod repozitáře | existuje |
| Správce hesel správců | místo, kde budou níže uvedená tajemství | domluvit |
| Server (VM) a účet nasazení | SSH, sudo, `/etc/mish/` | zatím není |
| DNS doména a TLS certifikát | registrátor nebo univerzitní IT, obnova certifikátu | zatím není |
| Registr image (GHCR) | token pro stažení na VM | zatím není |
| Keycloak | správcovský účet, produkční realm, [účty a role](runbooks/accounts.md) | zatím jen testovací realm |
| Hesla databází a `staging.env` | `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `KEYCLOAK_DB_PASSWORD` | jen hodnoty na jedno použití |
| Klíče aplikace | `ANALYTICS_LEARNER_KEY` (vygeneruje `infra/deploy/ensure-keys.sh`), `GROUP_CODE_KEY` (nevygeneruje ho nic: ručně `openssl rand -hex 32` do env souboru místo hodnoty ze šablony); ztráta = nové pseudonymy a kódy | vzniknou s prostředím |
| Klíče záloh (age) a sops | soukromé klíče mimo server | zatím nejsou |
| Zálohy | kde leží a kopie mimo server | zatím nejsou |
| Podklady snímků návodů | složka modelů pro `MISH_DOCS_ASSETS`, **není v repozitáři** ([postup](runbooks/guide-screenshots.md)) | má ji autor |
| Starý systém | `zlesak/mishappfrontend`, jen pro dohledání pravidel | existuje |
| Lidé a dohody | IT oddělení a pověřenec (#110), fakulty kvůli logům a licencím modelů (#107) | otevřené body |

Při odchodu správce nestačí odebrat klíče: viz [plán údržby](runbooks/maintenance.md#ročně-nebo-při-události).

## Druhý správce si jednou ručně vyzkouší

Vše jde na lokálním staging-like stacku, bez serveru. Zapište datum a co v dokumentaci chybělo.

- [ ] `pnpm install`, `pnpm build:release` ([úvod](developer-start.md#první-spuštění))
- [ ] Sestavení image, nasazení se seed daty a přihlášení jako učitel a student ([deploy.md](runbooks/deploy.md#první-spuštění))
- [ ] Nasazení druhého vydání, `rollback.sh` a zpět nasazení aktuálního vydání s `verify.sh`
- [ ] Vlastní klíč age, záloha, smazání dat a **obnova** se změřeným časem ([backup-restore.md](runbooks/backup-restore.md))
- [ ] Nový uživatel, role učitele a odemčení účtu přes `kcadm.sh` ([accounts.md](runbooks/accounts.md))
- [ ] Nahrání certifikátu ([postup](runbooks/maintenance.md#nahrání-certifikátu))
- [ ] Nalezení požadavku v logu podle kódu pro správce ([deploy.md](runbooks/deploy.md#hledání-chyby-podle-kódu))
- [ ] Malá změna přes pull request až po sloučení ([CONTRIBUTING](../CONTRIBUTING.md))

## První den nástupce

1. Přečíst [README](../README.md), [úvod pro vývojáře](developer-start.md), [rozcestník provozu](runbooks/README.md) a
   [registr rizik](risks.md).
2. Ověřit přístupy z tabulky výše (přihlásit se, ne jen dostat heslo).
3. Projít otevřená issues se štítky `ci` a `security`, Security záložku a otevřené PR.
4. Zkontrolovat, že plánované workflow běží ([plán údržby](runbooks/maintenance.md#čtvrtletně)).
5. Naplánovat body z předchozího oddílu a doplnit tento seznam o to, co chybělo.
