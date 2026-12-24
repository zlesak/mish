# apps/api

Modulární monolit v NestJS ([ADR 0001](../../docs/adr/0001-stack-v1.md)): jeden proces, doménové hranice stejné jako
v cílové architektuře, jen je hlídá lint místo sítě. Všechny cesty jsou pod `/api`.

## Moduly

Složky v `src/modules/<modul>`; slovník pojmů a vlastnictví kolekcí viz [AR-02](../../docs/development-guidelines.md).

| Modul | Co dělá |
|---|---|
| `models` | 3D modely, jejich soubory, texturové oblasti, použití modelu |
| `chapters` | kapitoly a jejich obsah; podsložky `reading` (postup čtení), `images` (obrázky kapitol), `import` |
| `courses` | kurzy (seřazené kapitoly a jejich zpřístupnění) a skupiny studentů s kódem pro zápis ([ADR 0003](../../docs/adr/0003-kurzy-a-pristup.md), [0007](../../docs/adr/0007-rozsireni-v11.md)) |
| `quizzes`, `assessment` | kvízy a jejich hodnocení: pokusy, výsledky |
| `search` | hledání jako projekce z událostí ostatních modulů |
| `docs` | návody (dokumentace v aplikaci) pro přihlášené z `guides/`, jen česky; veřejné jsou v `apps/shell/public/docs` |
| `analytics` | analytika učení: příjem událostí z prohlížeče, přehledy pro učitele a studenta, export pro výzkum |
| `summary` | veřejné počty publikovaného obsahu pro úvodní stránku, `GET /api/summary` |
| `users` | známí uživatelé (hledání při přidávání do skupiny) |
| `flags` | příznaky funkcí, `GET /api/flags` |
| `rum` | příjem web-vitals a chyb z prohlížeče, `POST /api/rum` ([README modulu](src/modules/rum/README.md)) |
| `operations` | dlouhé asynchronní operace (nahrání, zpracování) a jejich průběh přes SSE |
| `ping` | ukázkový modul |

Společné jádro (JWT, matice oprávnění, `Result` / `Problem`, logy, outbox, fronta) je v balíčku
[`@mish/service-kit`](../../packages/README.md), ne v modulech.

## Hranice modulů (AR-03)

Modul smí importovat jiný jen přes jeho `index.ts` (veřejné API); `eslint-plugin-boundaries` to hlídá v `lint`
a mutanty v [`tools/guards`](../../tools/README.md) dokazují, že pravidlo zabírá. Události mezi moduly jdou přes outbox
v Mongu ([katalog událostí](../../docs/events.md)). Každý modul vlastní kolekce s prefixem modulu a do cizí nesahá.

## Přidání modulu

1. Složka `src/modules/<modul>/` s `<modul>.module.ts`, controllerem, službou a `index.ts`, který exportuje jen to, co
   mají vidět ostatní moduly (modul sám, případně port ve `public-api.ts`).
2. Pojem nejdřív do [slovníku](../../docs/glossary.md), kontrakt do [`docs/api/<modul>.yaml`](../../docs/api/README.md)
   a operace do [matice oprávnění](../../docs/security/permissions.yaml); kontroly v CI hlídají shodu s kódem.
3. Modul zaregistruj v `src/app.module.ts`; kolekce a indexy zakládej migrací v `apps/api/migrations` (spouští je `src/migrations`).
4. Po změně kontraktu `pnpm --filter @mish/api-client generate`.
5. Test hranic a oprávnění patří ke každému modulu; pravidla testů v [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Příkazy

```sh
pnpm --filter @mish/api build && pnpm --filter @mish/api start   # http://localhost:3100/api/health
pnpm --filter @mish/api test
```

Spuštění potřebuje proměnné `MONGO_URL` a `OIDC_ISSUER` (bez výchozích hodnot,
[`config.ts`](../../packages/service-kit/src/config/config.ts)) a běžící MongoDB (replica set) a Keycloak. Bez
`NODE_ENV=development` (výchozí je `production`) jsou povinné i `ANALYTICS_LEARNER_KEY` a `GROUP_CODE_KEY`, každá aspoň
32 znaků (`openssl rand -hex 32`).

Další: [`docs/README.md`](../../docs/README.md), [`docs/domain-rules.md`](../../docs/domain-rules.md).
