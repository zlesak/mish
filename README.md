# MISH

Nová verze aplikace MISH: JS/TS monorepo, ve v1 modulární monolit v NestJS a mikrofrontendy (React, Module Federation) stavěné a nasazované společně. Nahrazuje Java + Vaadin monolit z [zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend) se zachováním jeho doménové logiky a ověřeného chování.

Plán přenosu je v epicu (issue „Epic: Přenesení systému…“) a rozdělený do fází a úkolů v issues.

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

Monorepo: pnpm workspaces + Turborepo, Node 24 LTS (`.nvmrc`). Co je už založené, je označené ✓; ostatní přibude
v dalších úkolech M1.

```
apps/api/      ✓ NestJS modulární monolit; moduly ve složkách src/modules/<modul> (models, chapters, quizzes,
                 assessment, search, docs, courses, operations), mezi sebou jen přes index.ts (AR-03);
                 všechny cesty pod /api, zatím ukázkový modul ping a /api/health
apps/shell/    ✓ host MF (React, Rsbuild): layout, routing, přihlášení (OIDC PKCE), lišta cookies
apps/models/   ✓ remote MF; další remoty apps/chapters/, apps/quizzes/ (jeden za řez, kvízy v1 jsou jeden remote),
                 stavěné a nasazované spolu se shellem, jedna verze (MF-04)
packages/      sdílené: ui, 3d-viewer, auth, api-client, i18n (ve frontendu sdílené singletony),
               service-kit (outbox, logy, health); konvence v packages/README.md
tools/         ✓ nastavení MF společné aplikacím (mf-config) a mutanty kontrol CI (guards)
infra/         docker compose, Keycloak, nginx, clamd
e2e/           Playwright, axe, perf a usability testy (akceptační testy přenosu)
perf/          k6 scénáře s prahy z docs/nfr.md
docs/          ADR, kontrakty API, katalog doménových pravidel
prototypes/    prototyp Module Federation (#5), jen jako reference; mimo workspace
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

CI (`.github/workflows/ci.yml`) spouští totéž: na PR jen pro dotčené balíčky (`--affected`, build vždy celý), na
`main` vše; navíc commitlint (Conventional Commits, PR-01), gitleaks a `pnpm audit` (blokuje jen PR, který mění
závislosti; ostatní hlásí noční `audit-nightly.yml` do issue se štítkem `security`).

Moduly backendu ani remoty na sebe nesahají jinak než přes veřejné API; události mezi moduly
jdou přes outbox v Mongu.

## Po v1

Cílem zůstává architektura z epicu: remoty vydávané nezávisle, mikroslužby podle domén a Kafka se
Schema Registry, hlavně kvůli analytice učení. Zavádí se až s konkrétním důvodem (druhý tým, zátěž,
analytika); spouštěče jsou v [ADR 0001](docs/adr/0001-stack-v1.md).
