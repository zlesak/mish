# MISH

MISH je webová aplikace pro výuku s 3D modely: učitel nahraje model, napíše k němu kapitolu a kvíz, student čte,
vybírá oblasti na modelu a odpovídá. Tento repozitář je **nový systém v JS/TS**: JS/TS monorepo, ve v1 modulární
monolit v NestJS a mikrofrontendy (React, Module Federation) stavěné a nasazované společně.

Starý Java + Vaadin systém ([zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend)) nikdy neběžel
v produkci, takže se **nic nemigruje** a nový systém začíná s prázdnou databází (rozhodnutí D8,
[`docs/data-migration.md`](docs/data-migration.md)). Ze starého systému se přebírá doménová logika a ověřené chování,
zapsané jako [katalog pravidel](docs/domain-rules.md), ne jeho data ani kód.

## Stav a milníky

- **M0, M1, M2 (modely a kapitoly), M3 (kvízy) i v1.1 (přehled, skupiny, obrázky kapitol, offline odpovědi) jsou
  hotové.** Doklady: [`docs/acceptance-m2.md`](docs/acceptance-m2.md),
  [`docs/acceptance-m3.md`](docs/acceptance-m3.md), [`docs/acceptance-v11.md`](docs/acceptance-v11.md) a exit runbooky
  ([M2](docs/runbooks/m2-exit.md), [M3](docs/runbooks/m3-exit.md), [v1.1](docs/runbooks/v11-exit.md)).
- **Analytika učení (fáze 3) je hotová** podle [ADR 0008](docs/adr/0008-analytika-uceni.md): sběr, přehledy, námitka a
  export v Mongu, bez nových komponent. Doklad: [`docs/acceptance-an.md`](docs/acceptance-an.md). V produkci se sbírá až
  po schválení pověřencem (příznaky výchozí vypnuté).
- **Dál:** M4 Pilot, potom první ostré spuštění, **„Spuštění v1“**.

## Architektura v1

Ve v1 běží šest nasaditelných komponent na jednom VM přes docker compose: aplikace (NestJS), frontend
(shell a remoty z jednoho buildu), MongoDB, Keycloak + PostgreSQL, nginx a clamd. Doménové hranice jsou stejné jako v cílové architektuře,
jen je hlídá lint místo sítě. Proč, a co by rozhodnutí změnilo, je v ADR:

- [ADR 0001 – Stack a architektura v1](docs/adr/0001-stack-v1.md)
- [ADR 0002 – Hosting v1](docs/adr/0002-hosting.md)
- [Nefunkční požadavky v1](docs/nfr.md) (výkon, kapacita, dostupnost, prohlížeče)
- [Vývojové zásady](docs/development-guidelines.md) a [slovník pojmů](docs/glossary.md) (schváleno, #123)
- [Texty, překlady a formáty](docs/i18n.md) (`@mish/i18n`: jak přidat text, chybu z API, číslo nebo datum)

## Struktura (v1)

Monorepo: pnpm workspaces + Turborepo, Node 24 LTS (`.nvmrc`).

```
apps/api/        NestJS modulární monolit (README v apps/api); moduly v src/modules/<modul>: models, chapters
                   (podsložky reading a images), quizzes, assessment, search, docs, courses (ve v1.1 skupiny,
                   ADR 0003 a 0007), users, flags, rum, operations a ukázkový ping; mezi sebou jen přes index.ts
                   (AR-03); všechny cesty pod /api
apps/shell/      host MF (React, Rsbuild): layout, routing, přihlášení (OIDC PKCE), lišta cookies, příznaky a RUM
apps/models/     remote MF modelů; dále apps/chapters/ (kapitoly, editor Tiptap, čtení, skupiny), apps/quizzes/
apps/chapters/     (kvízy jsou jeden remote) a apps/courses/ (výpis, stránka a editor kurzů, #381); remoty se
apps/quizzes/      stavějí a nasazují se shellem, jedna verze (MF-04)
apps/courses/
packages/        sdílené: ui, tokens, i18n, auth, api-client, 3d-viewer, content, model-files, quiz-core, flags,
                   rum, learning, access, course-context, service-kit (přehled a konvence v packages/README.md)
tools/           mf-config (MF společné aplikacím), guards (mutanty kontrol CI), ci (plán a kontroly workflow)
infra/           docker compose, Keycloak, nginx, Mongo, clamd, zálohy, skripty nasazení (README v infra)
e2e/             Playwright a BDD scénáře, axe, perf (README v e2e)
perf/            k6 scénáře s prahy z docs/nfr.md a ruční test nahrání 150 MB
scripts/         seed (ukázková data, scripts/seed/README.md), api (Spectral), security (matice oprávnění),
                   docs (snímky obrazovek pro návody)
docs/            ADR, kontrakty API, bezpečnost, katalog pravidel, runbooky (rozcestník docs/README.md)
prototypes/      prototyp Module Federation (#5), jen jako reference; mimo workspace
```

## Vývoj

```sh
nvm use                       # Node 24 podle .nvmrc
corepack enable               # pnpm ve verzi z package.json (packageManager)
pnpm install
pnpm turbo run lint typecheck test build
pnpm format:check
```

Lokální běh: API na portu 3100, shell na 3000 (realm Keycloaku počítá s `http://localhost:3000/*`; když je port
obsazený, dev server skončí chybou místo přesunu na 3001) a `/api` z něj jde proxy na API, stejně jako v nginx.

```sh
pnpm --filter @mish/api build && pnpm --filter @mish/api start   # http://localhost:3100/api/health
pnpm --filter @mish/shell dev                                    # http://localhost:3000, /api → :3100
```

## Celý lokální stack se seed daty

Pro práci na frontendu stačí `pnpm --filter @mish/shell dev` výše. Celý systém (Mongo, Keycloak, nginx, clamd,
app a web z vydání) běží z `docker compose` a naplní se ukázkovými daty (3 syntetické modely, kapitoly, kvízy a
skupina):

```sh
infra/deploy/build-images.sh                       # vypíše verzi; strom musí být commitnutý
SEED=1 infra/deploy/deploy.sh <verze>              # nasadí a naplní seed daty (https://localhost:9543)
node scripts/seed/seed.ts --base-url https://localhost:9543   # nebo seed zvlášť, kdykoli po nasazení
```

Postupy a porty: [`docs/runbooks/local-stack.md`](docs/runbooks/local-stack.md) (jen infrastruktura),
[`docs/runbooks/deploy.md`](docs/runbooks/deploy.md) (vydání a seed), [`scripts/seed`](scripts/seed/README.md) a
`e2e/scripts/stack.sh` (jednorázový stack pro e2e, [`docs/runbooks/e2e.md`](docs/runbooks/e2e.md)).

## CI

Varianta B ([`docs/runbooks/ci.md`](docs/runbooks/ci.md)): repozitář je veřejný, CI běží na GitHub Actions a drží
rychlý PR, těžké kontroly se spouští jen při změně příslušných cest, v noci a na požádání.

- `ci.yml` (každý PR a push na `main`): lint, typecheck, testy a build (na PR jen dotčené balíčky, `--affected`, na
  `main` vše), formát, commitlint (Conventional Commits, PR-01), gitleaks a kontrola závislostí (`pnpm audit` blokuje jen
  PR, který mění závislosti; ostatní hlásí noční `audit-nightly.yml` do issue se štítkem `security`).
- `e2e.yml`: Chromium na každém PR s kódem; Firefox a WebKit, image a trivy v noci, týdně a se štítkem.
- `full-ci.yml`: celou sadu (všechny prohlížeče, Storybooky, image, trivy, záloha a obnova) spustí štítek **`full-ci`**
  na PR (kontrola `Full CI result`), v noci po změně `main` a ručně. Rizikové PR dostávají i `needs-human-review`.
- Další workflow se spouštějí podle změněných cest (MF checks, API lint, Security matrix, Security scan, Storybooky,
  Backup and restore); `release.yml` je release-please; `ci-alert.yml` otevře issue, když selže noční, týdenní nebo ruční
  běh, který nepatří žádnému PR.
- Ruleset `protect-main`: PR povinný, jen squash merge, povinné kontroly `Lint, typecheck, test, build`,
  `Secret scan (KD-05)` a `Dependency review`, žádný force-push. Zbytek kontrol podle změněných souborů odvozuje
  `tools/ci/expected-checks.mjs`.

Moduly backendu ani remoty na sebe nesahají jinak než přes veřejné API; události mezi moduly
jdou přes outbox v Mongu.

## Dokumentace a runbooky

Rozcestník s popisem všech složek je [`docs/README.md`](docs/README.md). Nejčastěji potřebné:

- runbooky: [lokální stack](docs/runbooks/local-stack.md), [nasazení](docs/runbooks/deploy.md),
  [e2e](docs/runbooks/e2e.md), [záloha a obnova](docs/runbooks/backup-restore.md), [CI](docs/runbooks/ci.md);
- kontrakty a pravidla: [`docs/api`](docs/api/README.md) (OpenAPI), [`docs/security`](docs/security/README.md)
  (matice oprávnění, analýza hrozeb, ASVS), [`docs/domain-rules.md`](docs/domain-rules.md) (katalog pravidel),
  [`docs/adr`](docs/adr/README.md) (rozhodnutí a proč).

## Přispívání

Postup, formát commitů, šablona PR, štítky a pravidla testů jsou v [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Licence

MIT, viz [`LICENSE`](LICENSE).

**Logo MISH** (myška s fonendoskopem, `apps/shell/public/icons/`, `favicon.ico`, `apple-touch-icon.png`): ilustraci
vygenerovala umělá inteligence (potvrdil autor projektu 2. 12. 2026, #254); originál je `MISH_icon.ico` (256 × 256)
ze starého systému. Má ji právo používat autor projektu a je součástí repozitáře pod licencí MIT; velikosti 192 a 512 px
jsou zvětšením originálu. Případná změna loga je jen výměna těchto souborů.

## Po v1

Cílem zůstává architektura z epicu: remoty vydávané nezávisle a mikroslužby podle domén. Zavádí se až
s konkrétním důvodem (druhý tým, zátěž); spouštěče jsou v [ADR 0001](docs/adr/0001-stack-v1.md). Kafka a ClickHouse
přijdou jen při spouštěči [ADR 0008 R82](docs/adr/0008-analytika-uceni.md#r82--kdy-kafka-a-clickhouse) (objem dat,
druhá škola, přepočet historie nebo proudové napojení skladu, #16); analytika učení dnes běží v Mongu.
