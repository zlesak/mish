# Exit fáze Analytika učení

Runbook uzavření fáze 3 (AN-10, #29, [ADR 0008](../adr/0008-analytika-uceni.md)). Ruční kontrolní seznam v oddílu 3
automatizuje `e2e/features/exit-an.feature` (oddíl 4), zátěž ověřuje `perf/k6/learning.js` souběžně s `exam.js`
(oddíl 5). Stejné postupy jako [v11-exit.md](v11-exit.md); exit-v11 musí na stejném stacku zůstat zelený (regrese).

**Cíl exitu (PLAN-AN „Exit fáze“):** `bart` přečte dvě podkapitoly kapitoly a vyplní kvíz `alice`; v
`analytics_statements` jsou záznamy s pseudonymem (žádné `sub`, jméno ani e-mail v kolekci ani v outboxu). `alice` na
přehledu svého kvízu vidí u každé otázky obtížnost, rozlišovací schopnost, podíl nezodpovězených a „došel čas“,
nejčastější špatné odpovědi a u otázky na texturu matici záměn oblastí – vše jako tabulku; `dana` přehled cizího kvízu
nedostane. `alice` v detailu své kapitoly vidí dosah podkapitol jen při ≥ 5 studentech, jinak „Zatím málo dat“. `bart`
v „Moje studium“ vidí slabé oblasti a doporučení kapitoly; u kvízu bez zobrazení správných odpovědí se oblast
nejmenuje. `bart` v profilu vidí, co se o něm sbírá, a podá námitku – události z prohlížeče se přestanou posílat.
`carol` vyexportuje NDJSON xAPI; pseudonymy v exportu se liší od uložených. Výmaz `bart` smaže jeho záznamy včetně
čekajících v outboxu. k6: příjem při 300 studentech p95 < 100 ms, `exam.js` dál p95 < 300 ms.

**Výmaz na nasazeném image neověřujeme:** port `erase` nemá routu, operaci výmazu přináší #110 (M4). Ověřuje ho
integrační test (AN-004 v [acceptance-an.md](acceptance-an.md)).

## 1. Předpoklady

- AN-1 až AN-9 jsou v `main` a CI hlavy `main` je zelené.
- Docker slot přidělený orchestrátorem (stack `mishv1-e2e`, port 9543, nikdy druhý stack souběžně s k6).
  Na druhém slotu (`mishv1-e2e2`, 9443) nastav v shellu `COMPOSE_PROJECT_NAME=mishv1-e2e2 STATE_DIR=e2e/.stack2`
  (příkazy níže z nich berou env soubor a jména kontejnerů, exit je čte v `stack-db`) a 9543 v příkazech nahraď 9443
  ([e2e.md](../runbooks/e2e.md), „Dva sloty souběžně“).
- Pokrytí: [acceptance-an.md](acceptance-an.md); hrozby B11 a zbytková rizika T-AN-R* v
  [analýze hrozeb](../security/threat-model.md#b11--učební-události-prohlížeč--příjem-outbox--analytics-export).
- `DOCKER_HOST` míří na Docker stacku (Colima: `unix://$HOME/.colima/default/docker.sock`): exit čte Mongo stacku přes
  `docker exec` (jen čtení, `e2e/lib/stack-db.ts`).

## 2. Stack se seed daty, syntetickými studenty a zapnutým sběrem

```bash
infra/deploy/build-images.sh                                   # čistý strom; za proxy EXTRA_CA_FILE=…
e2e/scripts/stack.sh up <verze>                                 # zapne analytics.collect i analytics.client, vygeneruje klíč
node scripts/seed/seed.ts --base-url https://localhost:9543     # seed staging-like (idempotentní)
set -a; . "${STATE_DIR:-e2e/.stack}/stack.env"; set +a
# syntetičtí studenti k6-student-001…300 (jen testovací realm)
perf/k6/create-users.sh "${COMPOSE_PROJECT_NAME:-mishv1-e2e}-keycloak-1" 300
rm -f e2e/.auth/token-* e2e/.auth/seed-*                        # po novém stacku
```

`seed:analytics` (`e2e/lib/seed-analytics.ts`) vznikne při prvním scénáři exitu sám: kapitola a kvíz „(analytika
e2e)“ učitelky `alice`, 6 syntetických studentů kapitolu dočte a odpoví správně, 6 ji jen otevře a odpoví špatně
(„tibie“, jiná oblast), 2 kvíz spustí a nechají ho uzavřít úlohou (došel čas). Vše přes skutečné API (postup čtení,
příjem z prohlížeče, pokusy), nic přímo do databáze. První běh čeká na uzavírací úlohu (~2,5 min), další běhy seed
najdou podle názvu a použijí znovu.

## 3. Scénář exitu (ručně)

Jako **bart**: otevřít novou kapitolu `alice`, přejít na 2. podkapitolu, vyplnit kvíz kapitoly špatně a odeslat.
V `analytics_statements` (`docker exec … mongosh`) jsou nové záznamy s `k` = 22 znaků base64url a nikde `sub`,
jméno ani e-mail (ani v `kit_outbox` typu `LearningEventRecorded`). Profil → „Data o mém učení“: tabulka 7 druhů se
zdrojem a počtem; „Moje studium“: „Zopakujte si kapitolu …“, oblast modelu jen u kvízu se zobrazením správných odpovědí.

Jako **alice**: přehled kvízu analytiky → „Kvalita otázek“ (3 řádky, rozlišovací schopnost, nezodpovězeno, došel čas),
„Zobrazit podrobnosti otázky 2“ → „tibie“, otázky 3 → tabulka vybraných oblastí; „Studium a výsledek“ s oběma
skupinami. Kapitola analytiky → „Dosah kapitoly“ s tabulkou; nová kapitola → „Zatím málo dat (méně než 5 studentů)“.
Jako **dana**: přehled kvízu analytiky bez kvality otázek, API přehledu, dosahu i studia `403`.

Jako **erik** (automat používá jeho, aby námitka nezasáhla souběžné čtení `bart`): profil → zaškrtnout námitku („Námitka je uložená…“), otevřít kapitolu analytiky, přejít na další
podkapitolu, přepnout kartu: v síťovém logu žádné `POST /api/learning-events`. Námitku vzít zpět.

Jako **carol**: export za poslední den (`docs/runbooks/analytics.md`, Export), soubor NDJSON xAPI 1.0.3; žádné
`actor.account.name` není hodnotou `k` v databázi. `alice` export nespustí ani nestáhne (`403`).

## 4. Automatické ověření na stacku

```bash
cd e2e && pnpm exec bddgen
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-an
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-an
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-v11
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=chromium --project=chromium-bdd --grep @analytics
```

Očekávané: exit-an **dvakrát po sobě** 0 selhání, 0 flaky (scénáře si data vytvoří a smažou; seed analytiky se jen
čte); exit-v11 beze změny zelený; analytické feature a API spec exportu zelené. Naměřená čísla jsou v
[acceptance-an.md](acceptance-an.md#exit-a-zátěž-an-10).

## 5. Zátěž (k6)

Až po oddílu 4: objem z `seed-learning-volume.sh` (rok historie, ≈ 900 000 záznamů) zpomalí API spec exportu
(`analytics-export.spec.ts` kontroluje každý řádek exportu za 30 dní, s objemem ~100 000 řádků dvakrát, přes 10 min).

```bash
perf/k6/seed-learning-volume.sh "${COMPOSE_PROJECT_NAME:-mishv1-e2e}" 3000   # rok historie na studenta, jen pro k6
```

Po k6 se objem dá odebrat (jen testovací stack; záznamy mají `_id` s předponou `vol-`), pokud se mají e2e pouštět znovu:

```bash
docker exec "${COMPOSE_PROJECT_NAME:-mishv1-e2e}-mongo-1" sh -c 'mongosh --quiet \
  "mongodb://$MONGO_APP_USER:$MONGO_APP_PASSWORD@localhost:27017/$MONGO_DB?authSource=$MONGO_DB&directConnection=true" \
  --eval "db.analytics_statements.deleteMany({ _id: /^vol-/ }).deletedCount"'
```

Dva procesy k6 současně ze stejné adresy (NAT třídy), stack nesmí sdílet nic dalšího:

```bash
docker run --rm --network host -v "$PWD/perf/k6:/k6:ro" -e BASE_URL=https://localhost:9543 grafana/k6:1.0.0 run /k6/exam.js &
sleep 20
docker run --rm --network host -v "$PWD/perf/k6:/k6:ro" -e BASE_URL=https://localhost:9543 grafana/k6:1.0.0 run /k6/learning.js
```

Prahy `learning.js`: `POST /api/learning-events` p95 < 100 ms, `/api` p95 < 300 ms, `GET /api/analytics/me/data`
p95 < 300 ms, chyby < 1 %, žádné `429`, každá dávka doby čtení uložená (počet v `/me/data` po běhu). Prahy `exam.js`
beze změny. Výsledek zapsat do [nfr.md](../nfr.md) („naměřeno“).

## 6. Uzavření

- Zapsat do reportu exitu: verzi, čísla k6, výsledky e2e, otevřená zbytková rizika T-AN-R* a follow-upy.
- Stack uklidit (`e2e/scripts/stack.sh down`) a slot vrátit; syntetičtí studenti i objem z `seed-learning-volume.sh`
  zmizí se svazky. Na druhém slotu potom `unset COMPOSE_PROJECT_NAME STATE_DIR`, ať další `deploy.sh` nebo
  `stack.sh` v tomtéž shellu nejde na slot 2.
- Issue #29 (a #4, #30–#33, #105 v řezu fáze) navrhnout k uzavření, až je exit-an 2× zelený a Full CI zelené; zapnutí
  sběru v produkci čeká na pověřence (#110, #136).
