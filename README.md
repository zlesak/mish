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

## Plánovaná struktura (v1)

Přesné rozložení balíčků určí volba monorepa (Nx nebo pnpm + Turborepo, #13).

```
apps/shell/  host MF (React): layout, routing, přihlášení (OIDC PKCE), lišta cookies
apps/models/, apps/chapters/, apps/quiz-authoring/, apps/assessment/
             remoty MF, jeden za řez; staví se a nasazují spolu se shellem, jedna verze
apps/api/    NestJS modulární monolit: moduly models, chapters, quizzes, assessment, search, docs, courses
packages/    sdílené: ui, 3d-viewer, auth, api-client, i18n (ve frontendu sdílené singletony),
             service-kit (outbox, logy, health)
infra/       docker compose, Keycloak, nginx, clamd
e2e/         Playwright, axe, perf a usability testy (akceptační testy přenosu)
perf/        k6 scénáře s prahy z docs/nfr.md
docs/        ADR, kontrakty API, katalog doménových pravidel
```

Moduly backendu ani remoty na sebe nesahají jinak než přes veřejné API; události mezi moduly
jdou přes outbox v Mongu.

## Po v1

Cílem zůstává architektura z epicu: remoty vydávané nezávisle, mikroslužby podle domén a Kafka se
Schema Registry, hlavně kvůli analytice učení. Zavádí se až s konkrétním důvodem (druhý tým, zátěž,
analytika); spouštěče jsou v [ADR 0001](docs/adr/0001-stack-v1.md).
