# Provoz: kudy začít

Rozcestník pro toho, kdo MISH provozuje. **Žádný produkční server zatím není** (skutečný VM přijde s #114): postupy
platí pro lokální „staging-like“ stack, který se od VM liší jen env souborem ([deploy.md](deploy.md#na-vm-m4-114)).
Přebíráte-li projekt, začněte [předávacím seznamem](../handover.md); vývojář [úvodem pro vývojáře](../developer-start.md).

## Kdy který runbook

| Situace | Kam |
|---|---|
| Co mám pravidelně dělat | [maintenance.md](maintenance.md) |
| Nasadit vydání, vrátit ho, dokončit přerušené nasazení | [deploy.md](deploy.md) |
| Zálohovat, obnovit celý stack nebo jeden modul, tajemství a klíče na VM | [backup-restore.md](backup-restore.md) |
| Spustit infrastrukturu lokálně, porty, uživatelé, realm, certifikát, hlavičky, antivirus | [local-stack.md](local-stack.md) |
| Uživatel nadiktoval „Kód pro správce“ | [deploy.md](deploy.md#hledání-chyby-podle-kódu) |
| Aplikace nenaběhne po migraci (zámek) | [deploy.md](deploy.md#zámek-migrací) |
| Databáze neodpovídá | [deploy.md](deploy.md#výpadek-databáze) |
| Nahrání nebo import zůstal „zpracovává se“ | [deploy.md](deploy.md#nedokončené-operace-522) |
| Antivirus spadl | [deploy.md](deploy.md#clamd-se-po-pádu-sám-obnoví-304) |
| Zamčený účet po chybných heslech | [local-stack.md](local-stack.md#ochrana-proti-hrubé-síle) |
| Analytika učení: zapnutí, klíč, retence, export, výmaz | [analytics.md](analytics.md) |
| CI, štítek `full-ci`, noční běhy, issue „CI na main červené“ | [ci.md](ci.md) |
| E2E testy a jednorázový stack | [e2e.md](e2e.md) |
| Snímky obrazovek v návodech | [guide-screenshots.md](guide-screenshots.md) |
| Zranitelnost nahlášená zvenku | [SECURITY.md](../../SECURITY.md) |

## První tři příkazy při potížích

```bash
infra/deploy/compose.sh ps                                             # které služby běží a jsou healthy
infra/deploy/compose.sh logs --since 30m app nginx keycloak            # logy (aplikace v ECS JSON)
curl --cacert infra/.deploy/ca.pem https://localhost:9543/api/health   # na VM adresa VM (bez --cacert u platného certifikátu)
```

Vývojový stack (projekt `mishv1`) místo `infra/deploy/compose.sh` používá `docker compose -f infra/compose.yaml`.

## Co zatím chybí

Než se systém nasadí studentům, je potřeba (a dnes to v repozitáři není): monitoring a alerty, runbook incidentu a
stavová stránka (#96), pravidelné spouštění záloh, jejich kopie mimo server a upozornění na nepovedenou zálohu (#93),
úklid starých vydání a rotace logů kontejnerů, produkční realm Keycloaku a dohoda s provozovatelem (#114).
