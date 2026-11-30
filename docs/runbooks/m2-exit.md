# Exit M2 (návrh runbooku)

> **Návrh (M2-14b, 30. 11. 2026).** Doplní ho M2-14c: BDD feature `e2e/features/exit-m2.feature` nad staging-like
> stackem (po UI importu z Moodlu, M2-11) a texty návodů pro nový systém se snímky obrazovky. Do té doby je to
> kontrolní seznam pro ruční ověření a pro orchestrátora.

**Cíl exitu (PLAN-M2, #22):** učitel nahraje model (antivirus, kontrola, převod), vytvoří a publikuje kapitolu
s modely podkapitol a odkazy na oblasti, importuje kapitolu z Moodlu; student ji najde (výpis i fulltext), přečte
a proklikne oblasti. Vše na lokálním **staging-like** stacku (`infra/deploy/deploy.sh`, [deploy.md](deploy.md)) a
v `e2e.yml` (dnes lokální gate, [e2e.md](e2e.md#doba-běhu-lokální-gate-místo-githubu)).

## 1. Předpoklady

- Všechny položky M2 jsou v `main` a gate posledního PR prošel (záznam `mish-gate` pro hlavu `main`).
- Slot pro těžkou práci s Dockerem přidělený orchestrátorem (staging-like = porty 9543/9180).
- Pokrytí pravidel: [acceptance-m2.md](../acceptance-m2.md) bez řádku „?“ (každé pravidlo má test nebo důvod).
- Zbytková rizika M2 projitá a přijatá: [threat model](../security/threat-model.md#zbytková-rizika-m2-nahrávání-převod-obsah-import)
  T-M2-R1 až R12; otevřené (T-M2-R2 kvóta, T-M2-R10 metadata obrázků) mají vlastníka a termín.

## 2. Staging-like stack se seed daty

```bash
git checkout main && git pull
infra/deploy/build-images.sh                       # čistý strom; za proxy EXTRA_CA_FILE=…
cp -n infra/staging.env.example infra/staging.env
SEED=1 infra/deploy/deploy.sh <verze>              # nasazení + verify.sh + seed (3 modely, 2 kapitoly)
```

Očekávané: `release <verze> is live`, `seed done`, výpis seedu „3 models, 2 chapters, N guides“. Exit 4 = vydání
běží, seed selhal (deploy.md, tabulka situací).

## 3. Scénář exitu (ručně, do M2-14c jako feature)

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

```bash
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9543 RELEASE_DIR=release/<verze> \
  pnpm exec playwright test --project=chromium --project=chromium-bdd --project=perf
node ../perf/upload-150mb.ts --base-url https://localhost:9543      # test 150 MB (ručně, volitelně)
```

(`RELEASE_DIR`: vydání vybalené z image jako v [deploy.md](deploy.md#m1-exit-ověření).) Očekávané: 0 selhání,
0 flaky; perf vypíše LCP/CLS všech rout M2 a „first model display … ms“ pod 5000 ms (p75).

## 5. Uzavření

- Zapsat do reportu exitu: verzi, dobu `deploy.sh`, výsledky e2e/perf (čísla), dobu gate posledního PR, otevřená
  zbytková rizika.
- Stack uklidit: `infra/deploy/compose.sh --profile tools down -v`; slot vrátit.
- Issue #22 uzavřít až s M2-14c (feature `exit-m2.feature` zelená na staging-like stacku).
