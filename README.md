# MISH

Nová verze aplikace MISH: JS/TS monorepo s mikrofrontendy, mikroslužbami a Kafkou. Nahrazuje Java + Vaadin monolit z [zlesak/mishappfrontend](https://github.com/zlesak/mishappfrontend) se zachováním jeho doménové logiky a ověřeného chování.

Plán přenosu je v epicu (issue „Epic: Přenesení systému…“) a rozdělený do fází a úkolů v issues.

## Plánovaná struktura

```
apps/        shell a mikrofrontendy (React, Module Federation)
services/    mikroslužby (NestJS): model, chapter, quiz, assessment, search, analytics
packages/    sdílená base: ui, 3d-viewer, auth, api-client, i18n, service-kit
infra/       docker compose, Keycloak, nginx, Kafka
e2e/         Playwright, axe, perf a usability testy (akceptační testy přenosu)
perf/        k6 scénáře
docs/        ADR a dokumentace
```
