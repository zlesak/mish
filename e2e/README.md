# e2e

Jediná e2e sada (`@mish/e2e`, Playwright + BDD): akceptační testy systému nad skutečným vydáním. Co přesně hlídá každý
soubor, flaky testy a zátěž k6: [`docs/runbooks/e2e.md`](../docs/runbooks/e2e.md).

## Obsah

- `specs/*.spec.ts`: Playwright testy (routy, bezpečnostní hlavičky, výkon, rozpočty, modely, kapitoly, kvízy, skupiny).
- `features/*.feature`: scénáře česky (Gherkin, `playwright-bdd`), TS-02; `exit-m2`, `exit-m3`, `exit-v11`, `exit-an` a
  `exit-pv1` jsou exit scénáře na stacku se seed daty.
- `lib/`, `fixtures/`, `setup/` (warm-up: přihlášení a seed položek přes API), `scripts/stack.sh` (jednorázový stack).

## Projekty Playwrightu (`playwright.config.ts`)

| Projekt | Co |
|---|---|
| `chromium`, `chromium-bdd` | celá sada v Chromiu (s WebGL); `-bdd` jsou české scénáře |
| `firefox`, `webkit` (a `-bdd`) | jen testy se značkou `@cross-browser` |
| `perf` | LCP a CLS na každé routě, běží sám po ostatních |
| `exit` | exit scénáře (`@exit`), jen výslovně, na staging-like stacku se seed daty |
| `authz` | sweep matice oprávnění (`specs/authz-sweep.spec.ts`, #365): každá operace × identita × třída objektu proti `permissions.yaml` a kontraktům, ≤ 10 požadavků/s, ~7,5 min; vybírá se výslovně (`--project=authz`), běh bez `--project` proti stacku ho ale zahrne jako `exit`; potřebuje syntetické studenty k6 a `DOCKER_HOST` stacku ([docs/runbooks/e2e.md](../docs/runbooks/e2e.md)) |
| `warm-up-<prohlížeč>` | příprava na stacku, závislost ostatních projektů |
| `seed-guard-<prohlížeč>` | teardown warm-upu (#463): po všech projektech, které warm-up použily, porovná seedovanou kapitolu se stavem, který warm-up zapsal pro tento běh (verze, publikovaná, modely podkapitol 3 a 4, model podkapitoly 4 dál v konceptu; `lib/seed-guard.ts`); jinak selže a řekne, kdy byla zapsána |

Testy se značkou `@stack` potřebují compose stack; bez něj se přeskočí.

## Spuštění

```sh
# bez stacku: server vydání nastartuje Playwright sám
pnpm build:release && cd e2e && pnpm e2e

# proti stacku jako v CI
infra/deploy/build-images.sh
e2e/scripts/stack.sh up <verze>
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=chromium --project=chromium-bdd
e2e/scripts/stack.sh down                     # vždy; smaže i svazky
```

Docker sloty (druhý vedle výchozího: `COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2`, port 9443; stejné
proměnné i pro `pnpm exec playwright`, viz `lib/stack-env.ts`), porty, proxy s vlastní CA a řešení potíží jsou v
[runbooku](../docs/runbooks/e2e.md). CI: Chromium na každém PR, ostatní prohlížeče v noci a se štítkem `full-ci`
([`docs/runbooks/ci.md`](../docs/runbooks/ci.md)).
