# scripts/seed

Ukázková data staging-like stacku. Nový systém startuje bez dat starého (D8), takže seed dává prázdné databázi obsah,
na kterém jde aplikaci vyzkoušet a změřit.

## Co vytvoří

Přes veřejné API jako učitelka `alice` z testovacího realmu (a každý název končí „(ukázka)“):

- 3 syntetické modely (koule, válec, anuloid; `synthetic.ts` je generuje v paměti, žádné skutečné modely v repu nejsou),
- 3 kapitoly (jedna čitelná jen skupinou) s obrázkem a odkazy na oblasti modelu,
- 2 kvízy první kapitoly (všechny typy otázek; kvíz na čas),
- skupinu „1. ročník (ukázka)“ se studentem `bart`,
- ověří, že `/docs/index.json` (návody) odpovídá.

Je idempotentní: položku najde podle přesného názvu a znovu ji použije, druhý běh nic nového nevytvoří.

## Spuštění

```sh
SEED=1 infra/deploy/deploy.sh <verze>                          # nasadit a hned naplnit
NODE_EXTRA_CA_CERTS=infra/.deploy/ca.pem node scripts/seed/seed.ts --base-url https://localhost:9543    # samostatně po nasazení (Node 24)
```

Volby `--user`, `SEED_PASSWORD` a `SEED_STUDENT_PASSWORDS` (výchozí hesla jsou v testovacím realmu) jsou popsané
v hlavičce `seed.ts`. Proti produkci seed selže už na přihlášení (realm klienta `mish-e2e` nemá). Podrobnosti, mazání
seed dat a vztah k seedu e2e: [`docs/runbooks/deploy.md`](../../docs/runbooks/deploy.md) (oddíl Seed data). Test:
`seed.test.ts`.

## Docs dataset (#488)

`NODE_EXTRA_CA_CERTS=e2e/.stack2/ca.pem node scripts/seed/seed.ts --dataset docs --base-url <url>` builds the dataset of the guide screenshots (personas,
a real femur model from the folder in `MISH_DOCS_ASSETS`, a course, quizzes and a class's learning records) on the
dedicated docs slot only (`COMPOSE_PROJECT_NAME=mishv1-e2e2`, `STATE_DIR=e2e/.stack2`, `https://localhost:9443`;
anything else is refused): `docs-data.ts`, `docs-seed.ts`, personas `docs-personas.sh`, test `docs-seed.test.ts`. Runbook:
[`docs/runbooks/guide-screenshots.md`](../../docs/runbooks/guide-screenshots.md).
