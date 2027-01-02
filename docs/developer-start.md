# Úvod pro vývojáře

Co je MISH, role a funkce: [kořenové README](../README.md#architektura). Pravidla práce:
[CONTRIBUTING](../CONTRIBUTING.md) a [vývojové zásady](development-guidelines.md). Proč je to takhle:
[ADR](adr/README.md), začněte [0001](adr/0001-stack-v1.md) (architektura) a [0004](adr/0004-nastroje-platformy-v1.md)
(nástroje).

## Mapa

Jeden repozitář, jedno vydání: `nginx` servíruje statický frontend a předává `/api` aplikaci NestJS a `/auth`
Keycloaku; data jsou v MongoDB (soubory v GridFS), účty v Keycloaku s PostgreSQL, nahrávané soubory kontroluje clamd
([schéma](../README.md#architektura)).

| Kde | Co | Popis |
|---|---|---|
| `apps/api` | backend, modulární monolit | [moduly a hranice](../apps/api/README.md) |
| `apps/shell` | hostitel: přihlášení, navigace, přehled, profil | seznam remotů v `apps/shell/src/remotes.ts` |
| `apps/models`, `apps/chapters`, `apps/quizzes`, `apps/courses` | mikrofrontendy (Module Federation) | jeden expose `./App` |
| `packages/*` | sdílené knihovny | [popis každé](../packages/README.md) |
| `tools/`, `e2e/`, `infra/`, `scripts/`, `perf/` | kontroly CI, akceptační testy, provoz, seed a snímky, zátěž | [tools](../tools/README.md), [e2e](../e2e/README.md), [infra](../infra/README.md) |
| `docs/api` | OpenAPI kontrakty; z nich se generuje `@mish/api-client` | [api](api/README.md) |

## První spuštění

Node 24 (`.nvmrc`), pnpm z `package.json`.

```sh
nvm use && corepack enable && pnpm install
pnpm check                                   # lint, typecheck, testy, build všeho (dlouhé; testy serveru potřebují Docker)
pnpm turbo run build --filter=@mish/api      # jen API i s balíčky, na kterých stojí
pnpm build:release                           # frontend jako ve vydání → release/<verze>/
node tools/mf-config/src/serve.ts 6010 release/<verze>   # statický náhled vydání bez API a přihlášení
```

- `pnpm --filter <balíček> build` balíčky, na kterých závisí, **nesestaví**; na čerstvé kopii spadne na
  „Cannot find module '@mish/…'“. Použijte `pnpm turbo run <úloha> --filter=<balíček>`.
- `pnpm --filter @mish/shell dev` (port 3000) běží jen shell: stránky remotů se v něm nenačtou (`/remotes/…` vrací
  stránku shellu). Na práci s remoty použijte `pnpm build:release` nebo celý stack.
- Celý systém se seed daty: [README, rychlý start](../README.md#rychlý-start) (potřebuje Docker).
- API samo potřebuje MongoDB a Keycloak a proměnné `MONGO_URL` a `OIDC_ISSUER`, jinak skončí chybou, která je jmenuje.

Jeden soubor testů: `cd packages/quiz-core && pnpm exec vitest run tests/validate --maxWorkers=1`. Testy
`apps/api` potřebují Docker vždy (Testcontainers spouští MongoDB).

## Jak přidat…

### Modul serveru

[apps/api, Přidání modulu](../apps/api/README.md#přidání-modulu); vzor rozložení je `apps/api/src/modules/ping`.

### Mikrofrontend (remote)

Nejdřív zvažte, zda stránka nepatří do některého ze stávajících. Vzor je `apps/courses`.

1. `apps/<jméno>/`: `package.json`, `rsbuild.config.ts` (jméno remotu na dvou místech), `tsconfig.json`,
   `vitest.config.ts`, `src/App.tsx`, `src/index.ts`, `src/env.d.ts`, `tests/`;
2. `tools/mf-config/index.js` → `remoteNames`;
3. v `apps/shell`: `src/remotes.ts`, `src/remote-modules.d.ts`, `src/RemoteRoute.tsx` (`lazyRemotes`),
   `src/layout/ShellPage.tsx` (popisek a pořadí v navigaci), `src/layout/PhoneMenu.tsx` (ikona) a alias
   `<jméno>/App` v `vitest.config.ts`;
4. texty `nav.<jméno>` v `packages/i18n/locales/{cs,en}/shell.json` a texty remotu ve vlastním jmenném prostoru
   (doslovný text v JSX lint odmítne);
5. `docs/api/rum.yaml` (seznam remotů v hlášeních z prohlížeče);
6. `tools/guards/package.json` (závislost), `.github/workflows/mf-checks.yml` (cesty); až má stránky v `src/routes.ts`,
   i `e2e/lib/route-list.ts`;
7. `pnpm install` (nový balíček v lockfile), `pnpm --filter @mish/i18n generate:pseudo`,
   `pnpm --filter @mish/api-client generate`.

Ověření: `pnpm build:release` (hlásí remoty, které zkontroloval), `pnpm turbo run lint typecheck test --filter=@mish/shell`
a testy `tools/guards` a `tools/ci`; sdílené singletony popisují [konvence balíčků](../packages/README.md#konvence).

### Text

[i18n.md, Jak přidat text](i18n.md#jak-přidat-text): `cs` i `en`, pak `pnpm --filter @mish/i18n generate:pseudo` a
`pnpm --filter @mish/i18n check:i18n`.

### Doménové pravidlo

1. Řádek v [katalogu](domain-rules.md#jak-katalog-číst) s novým číslem (čísla se nepřečíslovávají) a stavem.
2. Test, jehož název začíná identifikátorem, dřív než kód (TS-01).
3. Týká-li se pravidlo toho, co uživatel vidí: návody v `apps/api/guides/*.json` (a snímky,
   [postup](runbooks/guide-screenshots.md)), texty; u oprávnění [matice](security/permissions.yaml).

### Migraci

Soubor `apps/api/migrations/<RRRRMMDDhhmmss>-<co>.cjs` s `up(db)` a `down(db)`. Spouští se sama před startem API a běží
pod uživatelem aplikace (jen `readWrite`). `up` musí jít spustit opakovaně a starší verze aplikace s ním musí dál
fungovat, protože `rollback.sh` migrace nevrací ([deploy.md](runbooks/deploy.md#rollback)). Test:
`apps/api/tests/migrations/run-migrations.test.ts`.

## Kam patří testy

| Co ověřujete | Kam |
|---|---|
| jednotka nebo komponenta | `tests/` balíčku se stejnou strukturou jako `src/` (TS-09) |
| modul serveru s databází | `apps/api/tests/modules/<modul>/` |
| scénář v prohlížeči nad celým stackem | `e2e/features/*.feature` (česky) nebo `e2e/specs/` ([e2e.md](runbooks/e2e.md)) |
| pravidlo, které má hlídat CI | `tools/guards/tests/`, `tools/ci/tests/` |
