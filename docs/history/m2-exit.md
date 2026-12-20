# Exit M2

Runbook uzavření M2 (M2-14b návrh, M2-14c doplnil feature exitu a návody nového systému se snímky obrazovky).
Ruční kontrolní seznam v oddílu 3 automatizuje `e2e/features/exit-m2.feature` (oddíl 4).

**Cíl exitu (PLAN-M2, #22):** učitel nahraje model (antivirus, kontrola, převod), vytvoří a publikuje kapitolu
s modely podkapitol a odkazy na oblasti, importuje kapitolu z Moodlu; student ji najde (výpis i fulltext), přečte
a proklikne oblasti. Vše na lokálním **staging-like** stacku (`infra/deploy/deploy.sh`, [deploy.md](../runbooks/deploy.md)) a
v `e2e.yml` (dnes lokální gate, [e2e.md](../runbooks/e2e.md#doba-běhu-lokální-gate-místo-githubu)).

## 1. Předpoklady

- Všechny položky M2 jsou v `main` a gate posledního PR prošel (záznam `mish-gate` pro hlavu `main`).
- Slot pro těžkou práci s Dockerem přidělený orchestrátorem (staging-like = porty 9543/9180).
- Pokrytí pravidel: [acceptance-m2.md](acceptance-m2.md) bez řádku „?“ (každé pravidlo má test nebo důvod).
- Zbytková rizika M2 projitá a přijatá: [threat model](../security/threat-model.md#zbytková-rizika-m2-nahrávání-převod-obsah-import)
  T-M2-R1 až R12; otevřené (T-M2-R2 kvóta, T-M2-R10 metadata obrázků) mají vlastníka a termín.

## 2. Staging-like stack se seed daty

```bash
git checkout main && git pull
infra/deploy/build-images.sh                       # čistý strom; za proxy EXTRA_CA_FILE=…
cp -n infra/staging.env.example infra/staging.env
infra/deploy/ensure-keys.sh                        # ANALYTICS_LEARNER_KEY, jen když chybí (od fáze 3)
SEED=1 infra/deploy/deploy.sh <verze>              # nasazení + verify.sh + seed (3 modely, 2 kapitoly)
```

Očekávané: `release <verze> is live`, `seed done`, výpis seedu „3 models, 2 chapters, N guides“. Exit 4 = vydání
běží, seed selhal (deploy.md, tabulka situací).

## 3. Scénář exitu (ručně; automaticky jako feature v oddílu 4)

Jako **alice** (učitel) na https://localhost:9543:

1. *Modely → Nahrát model*: OBJ + hlavní textura + textura oblastí + CSV (např. syntetické soubory, které vypíše
   `scripts/seed/synthetic.ts`, nebo vlastní model **mimo repo**). Kontrola souborů doběhne (antivirus), zpracování
   a převod (Meshopt) skončí, model se publikuje.
2. *Kapitoly → Vytvořit kapitolu*: tři podkapitoly (nadpisy 1. úrovně), výchozí model, jiný model u podkapitoly 3,
   odkaz na oblast v textu, obrázek s popisem pro čtečky. Publikovat (dialog upozornění projde).
3. *Kapitoly → Importovat z Moodlu* (UI z M2-11): archiv IMS CP se dvěma stránkami → nová kapitola v konceptu
   se souhrnem importu; publikovat.

Jako **bart** (student):

4. *Kapitoly*: najde kapitolu z kroku 2 podle názvu i podle slova z textu (fulltext, M2-9).
5. Otevře ji, přejde na podkapitolu 3 (model se přepne), klikne na odkaz oblasti → oblast se ve scéně zvýrazní.
6. Koncept kapitoly ani modelu nevidí (výpis bez něj, detail = stránka „nepodařilo se načíst“ / 404).

## 4. Automatické ověření na stacku

**Feature exitu** `e2e/features/exit-m2.feature` (projekt Playwright `exit`, Chromium) projde oddíl 3 jedním
scénářem v pořadí: alice nahraje a publikuje model (OBJ + JPG + CSV z `e2e/fixtures/models`, kontrola souborů
s antivirem, zpracování), napíše kapitolu se dvěma podkapitolami, nahraným modelem jako výchozím, seed modelem
„Válec (ukázka)“ u podkapitoly 2 a odkazem na oblast „Rovník“, publikuje ji přes dialog s upozorněními; bart ji najde
fulltextem podle slova, které je jen v textu, otevře ji, odkaz zvýrazní oblast a v podkapitole 2 vidí válec; alice
importuje knihu z Moodle (syntetický ZIP sestavený v testu, `e2e/fixtures/moodle`) do konceptu, který bart nevidí
(API 404 i stránka); carol předá kapitolu daně (dana ji upraví, alice už ne); dokumentace ukáže návod „Vytvořit
kapitolu“ alici a bartovi ne (404). Na konci carol vytvořený obsah smaže, takže jde spustit znovu. Seed data
(`scripts/seed`) jsou předpoklad: první krok ověří, že je bart vidí, jinak scénář skončí s návodem, jak je založit.

Feature neběží v běžné sadě (`chromium-bdd` ji vynechává): potřebuje seed data a jeho nahrávání (5 souborů) by
s ostatními specy přetáhlo burst nahrávací zóny nginx (e2e.md). Po běžné sadě na tomtéž stacku:

```bash
E2E_PORT=9443 e2e/scripts/stack.sh up <verze>         # deploy.sh + verify.sh (jako SEED=1 deploy.sh, seed až níž)
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> \
  pnpm exec playwright test --project=chromium --project=chromium-bdd --project=perf   # běžná sada
node ../scripts/seed/seed.ts --base-url https://localhost:9443   # seed staging-like (idempotentní)
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-m2
node ../perf/upload-150mb.ts --base-url https://localhost:9443      # test 150 MB (ručně, volitelně)
```

Na skutečném staging-like stacku (`infra/deploy/deploy.sh`, port 9543) stejně s `BASE_URL=https://localhost:9543`.
(`RELEASE_DIR`: vydání vybalené z image jako v [deploy.md](../runbooks/deploy.md#m1-exit-ověření).) Očekávané: 0 selhání,
0 flaky; perf vypíše LCP/CLS všech rout M2 a „first model display … ms“ pod 5000 ms (p75).

**Naměřeno (M2-14c, 30. 11. 2026, Colima 16 GiB, slot A, vydání z větve M2-14c):** scénář exitu **27,5 s a 28,6 s**
(dva běhy po sobě na tomtéž stacku, druhý po úklidu prvního; s warm-upem 31–33 s). Seed 20 s, nasazení stacku
`stack.sh up` 34 s, běžná sada (`chromium`, `chromium-bdd`, `perf`) 318 s: 118 prošlo, 2 přeskočené, 0 selhání.

**Návody:** dokumentace (`/help`) má návody nového systému se snímky obrazovky; po změně UI je obnoví
`node scripts/docs/capture-screenshots.mjs --base https://localhost:9443` nad stackem se seed daty e2e i
`scripts/seed` (deklarace snímků `scripts/docs/screenshots.config.mjs`, jen světlý režim, WebP; obrázky návodů pro
role jdou do `apps/api/guides/img`, veřejných do `apps/shell/public/docs/img`).

## 5. Uzavření

- Zapsat do reportu exitu: verzi, dobu `deploy.sh`, výsledky e2e/perf (čísla), dobu gate posledního PR, otevřená
  zbytková rizika.
- Stack uklidit: `infra/deploy/compose.sh --profile tools down -v`; slot vrátit.
- Issue #22 uzavřít, až je feature `exit-m2.feature` zelená na staging-like stacku (M2-14c ji dodal).
