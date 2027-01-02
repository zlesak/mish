# infra

Infrastruktura v1 podle [ADR 0001](../docs/adr/0001-stack-v1.md) a [ADR 0002](../docs/adr/0002-hosting.md): jeden
`docker compose` na jednom VM. Lokálně a na stagingu je to tentýž soubor, liší se hodnotami v env souboru.

| Složka nebo soubor | Co |
|---|---|
| `compose.yaml` | služby: MongoDB (replica set), Keycloak + PostgreSQL, nginx, clamd a `app`; vydání (app a web) nasazuje `deploy/deploy.sh` |
| `compose.staging.yaml`, `staging.env.example` | staging-like stack (HTTPS 9543) vedle vývojového |
| `deploy/` | skripty vydání: `build-images.sh`, `deploy.sh`, `verify.sh`, `rollback.sh`, `compose.sh`, zámek nasazení |
| `docker/` | `app.Dockerfile`, `web.Dockerfile` |
| `nginx/` | konfigurace brány (TLS, `/api`, `/auth`, CSP a hlavičky, rate limity) |
| `keycloak/` | realm `mish` (testovací uživatelé a role) |
| `mongo/` | healthcheck a založení uživatele aplikace |
| `backup/` | záloha a obnova (`backup.sh`, `restore.sh`) |
| `monitoring/` | volitelný monitoring (logy, přehledy, upozornění), samostatné compose projekty |
| `security/` | trivy gate a SBOM image |
| `scripts/` | `smoke.sh` a sondy (SSE, rate limit, clamd) |
| `app-placeholder/` | zástupná služba `app` pro samotnou infrastrukturu (bez vydání) |

## Runbooky

- [Lokální stack](../docs/runbooks/local-stack.md): spuštění, porty, uživatelé testovacího realmu.
- [Nasazení](../docs/runbooks/deploy.md): vydání, rollback, seed data, VM.
- [Záloha a obnova](../docs/runbooks/backup-restore.md).
- [Monitoring](../docs/runbooks/monitoring.md).
- [E2E](../docs/runbooks/e2e.md) a [CI](../docs/runbooks/ci.md): jak se stack používá v testech a kdy ho CI staví.

Tajemství nepatří do repozitáře; v repu jsou jen `*.example` a hodnoty testovacího realmu.
