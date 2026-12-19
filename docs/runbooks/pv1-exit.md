# Exit milníku Po v1

Runbook uzavření milníku „Po v1“ (PV-15, PLAN-PV1 §5.1). Ruční kontrolní seznam v oddílu 3 automatizuje
`e2e/features/exit-pv1.feature` (oddíl 4), zátěž ověřuje `perf/k6/exam.js` (oddíl 5). Stejné postupy jako
[an-exit.md](an-exit.md) a [v11-exit.md](v11-exit.md); exit-an i exit-v11 musí na stejném stacku zůstat zelené
(regrese).

**Cíl exitu:** `alice` založí kurz [A, B, C], zpřístupní ho skupině a `bart` jde kurzem přes „Další kapitola“; `erik`
kurz ani kapitolu nedostane a `dana` kapitolu `alice` do svého kurzu nedá, protože ji s ní nikdo nesdílí
(`CHAPTER_NOT_SHARED`, [ADR 0010](../adr/0010-spoluprace-na-kapitolach.md) R101; dřív Q13 ne). Přebarvená a přejmenovaná
oblast se po náhradě textury přepojí (dialog dopadů „2 přepojené“), kvíz i odkaz v kapitole platí, `bart` vybere
přebarvenou oblast; odebraná oblast pošle kvíz a kapitolu do „Vyžaduje pozornost“ a výsledek `bart` po další
náhradě dál stáhne soubory své verze. `alice` zúží výsledky a přehled kvízu na skupinu a kurz, `dana` s cizí skupinou
dostane `404`. Heatmapa výběrů ukáže jen buňku s ≥ 5 studenty, `dana` sekci nemá. `bart` najde slovo v obsahu
s úryvkem a proklikem, koncept nenajde (*#462, 19. 12. 2026: úryvky ve výpisu kapitol nejsou; `bart` najde kapitolu
ve výpisu podle slova z jejího textu, filtry platí dál, koncept nenajde*). `alice` importuje knihu na konec kapitoly a obnoví předchozí verzi z historie;
smazání kapitoly vyjmenuje navázaný kvíz. Anatomická orientace pojmenuje stěny kostky. Dosah kapitoly se 4 čtenáři
vrátí `learnerCount: null`. k6 `exam.js` beze změny prahů; p75 prvního zobrazení modelu zapsané (R97).

**Na nasazeném image neověřujeme:**

- uvolnění staršího stromu po smazání kvízu a výsledku (PLAN §5.1 krok 4, druhá půlka; MOD-026, MOD-027): výmaz
  výsledků nemá routu (#110) a denní úloha běží jen podle plánu. Ověřují ho integrační testy
  (MOD-026, MOD-027 v [acceptance-pv1.md](../acceptance-pv1.md));
- import do cizí kapitoly se změnou vlastníka během importu (S9): `changeChapterOwner` nemá UI, jen integrační test;
## 1. Předpoklady

- PV-1 až PV-14 jsou v `main` a CI hlavy `main` je zelené.
- Docker slot přidělený orchestrátorem (stack `mishv1-e2e`, port 9543, nikdy druhý stack souběžně s k6).
- Pokrytí: [acceptance-pv1.md](../acceptance-pv1.md); hrozby S1–S11 jsou v PLAN-PV1 §4.2 a v
  [analýze hrozeb](../security/threat-model.md).
- `DOCKER_HOST` míří na Docker stacku (Colima: `unix://$HOME/.colima/default/docker.sock`): exit čte Mongo stacku přes
  `docker exec` (jen čtení, `e2e/lib/stack-db.ts`) a seed heatmapy přes něj posune čas výběrů (`backdateAreaPicks`).

## 2. Stack se seed daty a syntetickými studenty

```bash
infra/deploy/build-images.sh                                   # čistý strom; za proxy EXTRA_CA_FILE=…
e2e/scripts/stack.sh up <verze>                                 # zapne analytics.collect i analytics.client
node scripts/seed/seed.ts --base-url https://localhost:9543     # seed staging-like (idempotentní)
set -a; . e2e/.stack/stack.env; set +a
perf/k6/create-users.sh mishv1-e2e-keycloak-1 300               # syntetičtí studenti k6-student-001…300
rm -f e2e/.auth/token-* e2e/.auth/seed-*                        # po novém stacku
```

`seed:pv1` (`e2e/lib/seed-pv1.ts`) vznikne při prvním scénáři, který ho potřebuje, sám:

- model „Heatmapa výběrů (exit Po v1)“ učitelky `alice` s texturou oblastí; syntetičtí studenti 031–035 vyberou oblast
  v buňce UV (0,3; 0,7) = buňka x 9, y 22 („Severní pól“), 036–039 jinou buňku (jen 4 studenti, heatmapa ji nesmí
  ukázat). Výběry jdou přes příjem z prohlížeče a pak se v Mongu posunou o den zpět (heatmapa počítá jen dokončené
  dny);
- kapitola „Dosah čtyř čtenářů (exit Po v1)“ se třemi podkapitolami, kterou přečtou studenti 041–044 (4 pseudonymy).

Rozsahy syntetických studentů se s ostatními seedy nepřekrývají (`seed:analytics` 001–014, `heatmapa.feature`
021–029). Další běhy seed najdou podle názvu a jen ověří, že je úplný.

Ostatní data (kurz [A, B, C], skupina, model s texturou a CSV oblastí, kvíz s otázkami na texturu, kapitola s odkazy na
oblasti) si scénáře zakládají samy přes API jako příslušný učitel a v úklidu smažou.

## 3. Scénář exitu (ručně)

1. **Kurzy:** jako `alice` založit kurz s kapitolami A, B, C, publikovat, zpřístupnit skupině s `bart`. Jako `bart`:
   kurz je v „Moje kurzy“, A → „Další kapitola“ → B („Kapitola 2 z 3“). Jako `erik`: kurz i A `404`. Jako `dana`:
   přidat kapitolu `alice` do svého kurzu a kurz zpřístupnit `erik` → `erik` kapitolu `alice` dál nečte.
2. **Trvalá id:** model s texturou a CSV oblastí (Rovník, Severní pól, Jižní pól), kvíz s otázkami na Rovník
   a Jižní pól, kapitola s odkazy na póly. Nahradit texturu s CSV, kde Rovník má jinou barvu a Severní pól se jmenuje
   „Sever“ → dialog dopadů: 2 přepojené („nová barva“, „nový název“). `bart` vyplní kvíz písmeny oblastí → 2/2 body.
   Odkaz „severní čepička“ ve čtečce vybere „Sever“. Další náhrada bez Jižního pólu → dialog jmenuje oblast mezi
   odebranými s kvízem i kapitolou; po uložení obojí ve „Vyžaduje pozornost“ s celkovým počtem; výsledek `bart`
   stáhne soubory své (starší) verze modelu, `erik` `404`.
3. **Výsledky:** přehled a výsledky kvízu `alice` zúžit na skupinu a na kurz; `dana` s filtrem skupiny `alice` → `404`.
4. **Heatmapa:** detail modelu seedu → zapnout „Heatmapa výběrů“ → jedna buňka (pásmo 5–9) v mapě i tabulce
   („Severní pól“); `dana` sekci nemá, API `403`.
5. **Hledání:** `bart` hledá slovo bez diakritiky → úryvek se zvýrazněním, proklik otevře správnou podkapitolu; koncept
   nenajde. *#462 (19. 12. 2026): platí místo toho: ve výpisu kapitol `bart` hledá slovo bez diakritiky, které je jen
   v textu kapitoly → výpis ukáže tu kapitolu (bez úryvků), filtr (např. Autor) výsledek dál zužuje; koncept nenajde.*
6. **Import a historie:** `alice` importuje ZIP knihy do své kapitoly „Přidat na konec“ → souhrn „přibyly 2
   podkapitoly“; historie má 2 verze, obnova první vrátí obsah bez knihy.
7. **Smazání:** smazání kapitoly s kvízem → dialog kvíz vyjmenuje, po smazání kvíz zůstane bez kapitoly.
8. **Orientace:** v editoru modelu „vpředu +z, nahoře +y“, uložit; kostka pohledů pojmenuje stěnu „Anterior, Ant“.
9. **Soukromí:** detail kapitoly seedu dosahu → „Zatím málo dat“ bez tabulky; `GET …/reach` `learnerCount: null`
   pro `alice` i `carol`, v `analytics_statements` 4 různé pseudonymy.

## 4. Automatické ověření na stacku

```bash
cd e2e && pnpm exec bddgen
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
export BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze>
pnpm exec playwright test --project=exit --grep @exit-pv1
pnpm exec playwright test --project=exit --grep @exit-pv1
E2E_EXIT_ENGINES=1 pnpm exec playwright test --project=exit-webkit --grep @exit-pv1
E2E_EXIT_ENGINES=1 pnpm exec playwright test --project=exit-firefox --grep @exit-pv1   # na macOS viz níže
pnpm exec playwright test --project=exit --grep "@exit-an|@exit-v11"
```

**Jeden worker** vynucuje konfigurace (`workers: 1` u projektů `exit`, `exit-firefox`, `exit-webkit`): import
z Moodlu sdílel na bráně zónu `upload` s nahráváním souborů modelů ze souběžných scénářů a souběh dal importu `429`
(„Server je teď vytížený“). Import je proto ve feature první. Od #356 má import vlastní zónu `import` (burst 5) a
nahrávání ji nevyčerpá; jeden worker zůstává, dokud se neuvolní samostatným krokem. Projekty `exit-firefox` a `exit-webkit` existují
jen s `E2E_EXIT_ENGINES=1`, aby nefiltrovaný běh nepustil exit-pv1 ve třech projektech naráz proti téže zóně.

Očekávané: exit-pv1 **dvakrát po sobě** 0 selhání, 0 flaky v Chromiu, aspoň jednou ve WebKitu a ve Firefoxu (axe
sekce heatmapy světle i tmavě běží ve všech třech, sekce je 2D obrázek a tabulka bez WebGL); exit-an a exit-v11 beze
změny zelené. Naměřená čísla jsou v
[acceptance-pv1.md](../acceptance-pv1.md#exit-a-zátěž-pv-15).

**Firefox na macOS:** headless Firefox Playwrightu (build 1572) se na hostiteli nespustí („Could not find profile
folder“). Job `exit-firefox` pak běží v Linuxu v kontejneru `mcr.microsoft.com/playwright:v<verze Playwrightu>-noble`
(stejný engine jako CI): adresář repozitáře připojený na stejnou cestu (symlinky `node_modules`), `--network host`
(stack je na `localhost:9543` VM Colimy), `-e E2E_EXIT_ENGINES=1 -e BASE_URL=… -e RELEASE_DIR=…` a spuštění
`node node_modules/@playwright/test/cli.js test --project=exit-firefox --grep @exit-pv1`.

Scénáře heatmapy a dosahu ale čtou Mongo stacku přes `docker exec` (`e2e/lib/stack-db.ts`), takže kontejner
potřebuje socket Dockeru (`-v /var/run/docker.sock:/var/run/docker.sock`) **a** linuxového klienta `docker` v `PATH`,
který image nemá. Repozitář žádného nedodává. Při PV-15 ho zastoupil jednoúčelový skript nad Engine API, který umí jen
`docker exec` (uložený mimo repozitář u logů PV-15, `wt/runs-pv1/PV-15-logs/ff-docker-shim`). Klient z balíčku
(`apt-get install docker.io` v kontejneru) nebo z image `docker:cli` (připojený do `PATH`) by měl posloužit stejně,
ale **ověřený není**. Bez klienta projdou všechny scénáře kromě heatmapy a dosahu (oba spadnou na čtení Monga).

## 5. Zátěž a první zobrazení modelu

Po oddílu 4, stack nesmí sdílet nic dalšího:

```bash
K6="docker run --rm --network host -v $PWD/perf/k6:/k6:ro -e BASE_URL=https://localhost:9543 grafana/k6:1.0.0"
$K6 run /k6/exam.js                                  # ~16 min, prahy beze změny
$K6 run -e SIZES=500 /k6/search-cap.js               # naposled: kapitoly po sobě nechává
```

p75 prvního zobrazení modelu (R97, spouštěč KTX2 > 3 s): `e2e/specs/perf.spec.ts` „first display of the seeded
model“ otevře jako `bart` detail seedovaného modelu 4× v novém kontextu (prázdná cache) na síti 50 Mbit/s a 20 ms
(`MODEL_NETWORK`) a měří čas od začátku navigace ke značce vieweru `MODEL_RENDERED` (první snímek s modelem a hlavní
texturou, kontrola obrazu ověří, že textura je opravdu vidět). Časy zapíše do
`e2e/test-results/vitals/first-model-display.json`; test sám hlídá p75 < 5 s (nfr.md). Pro exit se pouští 3×
(12 vzorků), p75 se počítá ze všech.

```bash
cd e2e && for i in 1 2 3; do E2E_PERF_ALONE=1 BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> \
  pnpm exec playwright test --project=perf-a --project=perf-b --grep "first display"; \
  cp test-results/vitals/first-model-display.json /tmp/first-model-display-$i.json; done
```

Výsledky zapsat do [acceptance-pv1.md](../acceptance-pv1.md) a do [nfr.md](../nfr.md) („naměřeno“).

## 6. Uzavření

- Zapsat do reportu exitu: verzi, výsledky e2e (čísla), k6, p75, výsledky Done-list mutantů.
- Stack uklidit (`e2e/scripts/stack.sh down`) a slot vrátit; syntetičtí studenti i seed zmizí se svazky.
- Issues milníku navrhnout k uzavření, až je exit-pv1 2× zelený a Full CI zelené.
