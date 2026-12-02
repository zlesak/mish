# Exit M3

Runbook uzavření M3 (M3-13). Ruční kontrolní seznam v oddílu 3 automatizuje `e2e/features/exit-m3.feature`
(oddíl 4). Stejné postupy jako [m2-exit.md](m2-exit.md); k6 scénář zkouškového (#130) je samostatný krok (oddíl 5).

**Cíl exitu (PLAN-M3 §5.3, #22):** učitel napíše kvíz se všemi šesti typy otázek (včetně kliknutí do oblasti modelu),
naváže ho na kapitolu a publikuje; student ho najde ve výpisu i v kapitole, vyplní po jedné otázce, zavře okno
a pokračuje, otázku na model zodpoví klávesnicí, odešle s jednou nezodpovězenou; správné odpovědi uvidí až po
povolení učitelem; minutový pokus po vypršení uzavře server z uložených odpovědí; učitel vidí výsledky a přehled,
jiný učitel ne; model v kvízu nejde smazat; výsledek zůstane čitelný po smazání kvízu.

## 1. Předpoklady

- Všechny položky M3 jsou v `main` a gate posledního PR prošel (záznam `mish-gate` pro hlavu `main`).
- Slot pro těžkou práci s Dockerem přidělený orchestrátorem (staging-like = porty 9543/9180, e2e stack 9443/9080).
- Pokrytí pravidel: [acceptance-m3.md](../acceptance-m3.md) bez řádku „?“.
- Zbytková rizika M3 projitá ([threat model](../security/threat-model.md), B8).

## 2. Staging-like stack se seed daty

```bash
git checkout main && git pull
infra/deploy/build-images.sh                       # čistý strom; za proxy EXTRA_CA_FILE=…
cp -n infra/staging.env.example infra/staging.env
infra/deploy/ensure-keys.sh                        # ANALYTICS_LEARNER_KEY, jen když chybí (od fáze 3)
SEED=1 infra/deploy/deploy.sh <verze>              # nasazení + verify.sh + seed
```

Seed (`scripts/seed`) vytvoří i dva kvízy kapitoly „Základní tvary (ukázka)“: **Kvíz: základní tvary (ukázka)**
(šest typů otázek, textura nad koulí, správné odpovědi se ukazují) a **Krátký kvíz na čas (ukázka)** (limit 1 minuta).
Bez nich exit skončí hned prvním krokem s návodem, jak seed založit.

## 3. Scénář exitu (ručně; automaticky jako feature v oddílu 4)

Jako **alice** (učitel) na https://localhost:9543:

1. *Kvízy → Vytvořit kvíz*: název, popis, limit 20 minut, spjatá kapitola „Základní tvary (ukázka)“. Šest otázek,
   po jedné od každého typu; otázka na texturu s modelem „Koule (ukázka)“ a oblastí „Rovník“. Panel *Kontrola* hlásí
   „Kvíz je vyplněný správně“. *Uložit a publikovat*.

Jako **bart** (student):

2. Kvíz najde v *Kvízy* (hledání podle názvu) i v kapitole pod textem, v sekci *Ověřte si znalosti*.
3. *Spustit kvíz*, zodpoví otázky 1 a 2, zavře okno a kvíz otevře znovu: nabídne *Pokračovat v kvízu* s oběma
   odpověďmi a časem, který běžel dál.
4. Otázku na model zodpoví bez myši (číslo otázky Enter, písmena Tab/Mezerník/šipky), otázku 3 (otevřená) nechá
   prázdnou; *Shrnutí* vypíše jen otázku 3; *Opravdu odeslat*. Výsledek ukáže „Nezodpovězeno“ u otázky 3
   a „Správné odpovědi vyučující nezveřejnil“.

Jako **alice**:

5. V editoru kvízu zapne *Ukázat studentům správné odpovědi*, *Uložit změny*. Bart po obnovení výsledku vidí u otázek
   „Správná odpověď“.

Jako **bart**:

6. Spustí *Krátký kvíz na čas (ukázka)*, odpoví na první otázku a okno zavře. Počká na vypršení (limit 1 minuta +
   rezerva serveru 15 s, tj. do asi 80 s): pokus se uzavře sám, výsledek má poznámku „Odesláno po vypršení času“
   a uložená odpověď je vyhodnocená. Žádné posouvání hodin.

Jako **alice** a **dana** (druhý učitel):

7. Alice: *Účet → Moje výsledky* (Výsledky kvízů) ukáže výsledek barta; *Přehled kvízu* ukáže 1 pokus, 1 studenta
   a úspěšnost šesti otázek (otevřená 0 %). Dana: výsledek ani přehled alicina kvízu nevidí (prázdný výpis, přehled
   „nepodařilo se načíst“).
8. Model „Koule (ukázka)“ nejde smazat (409 `MODEL_IN_USE`, v `params.quizzes` je napsaný kvíz).
9. Alice kvíz smaže (*Smazat* v detailu). Výsledek barta zůstane čitelný na své adrese.
10. *Dokumentace*: alice vidí návody ke kvízům (Vykonat, Vytvořit, Upravit a druhy otázek, Smazat, Výsledky
    studentů), bart jen *Vykonat kvíz*; obrázky se načtou.

## 4. Automatické ověření na stacku

**Feature exitu** `e2e/features/exit-m3.feature` (projekt Playwright `exit`, Chromium, tag `@exit-m3`) projde oddíl 3
jedním scénářem v pořadí kroků 1–10, vše přes skutečné UI kromě kontrol přes API (uložený kvíz s klíčem, nepřítomnost
klíče v odpovědi studentovi, stav pokusu, použití modelu). Čeká na **skutečné** vypršení minutového limitu (poll stavu
pokusu, žádný pevný `sleep`, žádné posouvání hodin). Na konci alice kvíz smaže (i při pádu uprostřed ho smaže úklid);
výsledky studentů zůstávají (přežijí kvíz, ASM-043), proto scénář netvrdí přesné počty u seed kvízu a jde pouštět znovu.

Feature neběží v běžné sadě (`chromium-bdd` ji vynechává přes `@exit`): potřebuje seed data a trvá přes minutu.

```bash
E2E_PORT=9443 e2e/scripts/stack.sh up <verze>                    # deploy.sh + verify.sh
node scripts/seed/seed.ts --base-url https://localhost:9443       # seed staging-like (idempotentní)
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-m3
```

(`--project=exit` bez `--grep` spustí i `exit-m2`.) Na skutečném staging-like stacku stejně s `BASE_URL=https://localhost:9543`.
Očekávané: 0 selhání, 0 flaky.

**Naměřeno (M3-13, 1. 12. 2026, Colima 16 GiB, slot A, vydání ze stromu M3-13):** scénář exitu **dva běhy po sobě
zelené, 1 min 43 s a 1 min 43 s** celkem včetně warm-upu (z toho vypršení minutového pokusu asi 75 s); `exit-m2` po něm
beze změny zelený (33 s); `specs/docs.spec.ts` 13/13. Seed 21 s, nasazení stacku 35 s.

**Návody:** po změně UI kvízů obnoví obrázky
`node scripts/docs/capture-screenshots.mjs --base https://localhost:9443 --guide quiz-view` (a `quiz-create`, `quiz-edit`,
`quiz-delete`, `quiz-results`) nad stackem se seed daty. Pořadí je důležité: `quiz-view` odevzdá pokus bartovi, bez
kterého `quiz-results` nemá co ukázat; po přerušeném běhu `quiz-view` zůstane bartovi rozepsaný pokus seed kvízu
a skript ho musí nejdřív odevzdat (nebo počkat na limit 20 minut). Každý běh `quiz-view` přidá seed kvízu jeden
výsledek. Obrázky jdou do `apps/api/guides/img`, jen světlý režim, WebP (kvízové dohromady asi 580 kB).

## 5. Uzavření

- k6 scénář zkouškového (#130, `perf/k6`, M3-11) proběhne exkluzivně podle jeho runbooku, bez dalšího stacku a gate.
- Zapsat do reportu exitu: verzi, dobu `deploy.sh`, výsledky e2e (čísla), dobu gate posledního PR, k6 prahy,
  otevřená zbytková rizika.
- Stack uklidit: `e2e/scripts/stack.sh down` (nebo `infra/deploy/compose.sh --profile tools down -v`); slot vrátit.
- Issue #22 uzavřít, až je `exit-m3.feature` zelená na staging-like stacku a k6 zelený.
