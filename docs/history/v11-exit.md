# Exit v1.1

Runbook uzavření v1.1 (V11-11). Ruční kontrolní seznam v oddílu 3 automatizuje `e2e/features/exit-v11.feature`
(oddíl 4). Stejné postupy jako [m3-exit.md](m3-exit.md) a [m2-exit.md](m2-exit.md); obě předchozí exit feature musí na
stejném stacku zůstat zelené (regrese).

**Cíl exitu (plán v1.1, [ADR 0007](../adr/0007-rozsireni-v11.md), #22):** `bart` po přihlášení vidí na `/dashboard`
„Pokračovat ve čtení“ s podkapitolou, kde skončil (i na jiném zařízení), rozepsaný kvíz a poslední výsledky; `alice`
vidí své koncepty, nově odevzdané kvízy s průměrem a nejhorší otázkou a kvíz, který potřebuje opravu. `alice` zavře
editor kapitoly bez uložení, po návratu jí aplikace nabídne obnovení rozepsané verze; dialog odchodu má „Uložit jako
koncept“. Během kvízu vypadne síť, student odpovídá dál – po návratu sítě se odpovědi uloží a nic se neztratí.
`alice` založí skupinu, přidá `bart`, vygeneruje kód; `erik` se zapíše kódem; kapitola zpřístupněná jen skupině je pro
člena vidět a pro studenta mimo skupinu `404`. Obrázek se v editoru nahraje jako soubor (zmenšený, bez metadat). Učitel nahradí model používaný kvízem: před uložením vidí dialog dopadů; starý výsledek
a běžící pokus dál ukazují scénu původní verze.

**Limit R65:** úplně offline **obnovení stránky** aplikaci nenačte (není service worker). Exit proto ověřuje to, co v1.1
slibuje: okno se zavře bez sítě a otevře po jejím návratu, odpovědi z IndexedDB se odešlou.

## 1. Předpoklady

- Všechny položky v1.1 jsou v `main` (V11-1 až V11-10, PR #214–#225) a CI hlavy `main` je zelené.
- Slot pro těžkou práci s Dockerem přidělený orchestrátorem (slot A: 9443/9080).
- Pokrytí: [acceptance-v11.md](acceptance-v11.md) – každé issue a každé pravidlo v1.1 s testem.
- Zbytková rizika v1.1 projitá ([threat model](../security/threat-model.md#zbytková-rizika-v11)).
- Produkční nasazení navíc potřebuje tajemství `GROUP_CODE_KEY` (≥ 32 znaků; staging-like ho má v
  `infra/staging.env.example`).

## 2. Staging-like stack se seed daty

```bash
git checkout main && git pull
infra/deploy/build-images.sh                       # čistý strom; za proxy EXTRA_CA_FILE=…
cp -n infra/staging.env.example infra/staging.env
infra/deploy/ensure-keys.sh                        # ANALYTICS_LEARNER_KEY, jen když chybí (od fáze 3)
SEED=1 infra/deploy/deploy.sh <verze>              # nasazení + verify.sh + seed
```

Seed (`scripts/seed`, [deploy.md](../runbooks/deploy.md#seed-data-d8-m2-14-m3-12-v11-11)) od v1.1 založí i skupinu
**1. ročník (ukázka)** (alice, člen bart) a **Kapitolu pro skupinu (ukázka)** jen pro ni a ověří, že obrázek kapitoly
„Základní tvary (ukázka)“ je uložený soubor. Bez nich exit skončí prvním krokem s návodem, jak seed spustit.

## 3. Scénář exitu (ručně; automaticky jako feature v oddílu 4)

Seed (jako **bart** a **erik**):

1. Bart otevře „Základní tvary (ukázka)“: obrázek se zobrazí (v API je to `imageId`, žádné `data:image`). Bart čte
   „Kapitolu pro skupinu (ukázka)“, erik na její adrese dostane „Kapitola neexistuje“ a ve výpisu ji nenajde.
2. *Dokumentace*: alice vidí *Skupiny studentů*, *Zpřístupnit kapitolu* a *Přehled po přihlášení*; bart *Přehled*,
   *Zapsat se do skupiny kódem* a *Vykonat kvíz*, ne návody učitele.

Jako **bart** na dvou zařízeních (dva prohlížeče nebo anonymní okno):

3. Na prvním: kvíz bez limitu, otázka 1 (*Uloženo*). Vypnout síť, zodpovědět otázky 2 a 4: hláška *Spojení se
   serverem se přerušilo* se 2 odpověďmi „uloženými i v tomto prohlížeči“. Bez sítě okno zavřít, síť zapnout, kvíz
   otevřít: *Pokračovat v kvízu*, na serveru jsou odpovědi 1, 2 a 4. *Shrnutí* → *Opravdu odeslat* → výsledek.
4. Na prvním: přečíst dvě ze tří podkapitol kapitoly a spustit kvíz s limitem (odpovědět na otázku 1).
5. Na druhém: */dashboard* ukáže kapitolu s „Přečteno 2 z 3“, rozepsaný kvíz s *Dokončit* a výsledek z kroku 3;
   *Pokračovat* otevře druhou podkapitolu.

Jako **alice**:

6. */dashboard*: koncept kvízu v *Moje koncepty*, kvíz, který bart odevzdal, v *Nově odevzdaných* s průměrem a nejhorší
   otázkou, kvíz s modelem staženým z publikování v *Vyžaduje pozornost* s *Opravit*.
7. Editor konceptu kapitoly: změnit název, počkat 5 s, zavřít okno. Znovu otevřít: *Obnovit rozepsanou verzi* vrátí
   název. *Zrušit* → dialog *Odejít bez uložení?* se třemi volbami → *Uložit jako koncept*.
8. *Vložit → Obrázek*: fotka větší než 2560 px s polohou v metadatech; po uložení je v kapitole soubor 2560 px široký
   bez metadat; bart obrázek konceptu nestáhne (404).
9. *Kapitoly → Skupiny → Nová skupina*, přidat barta hledáním; v detailu publikované kapitoly odebrat *Všichni
   přihlášení* a přidat zpřístupnění skupině. Bart kapitolu čte, erik ne (404, ve výpisu chybí). *Vygenerovat nový
   kód*; erik ho zadá malými písmeny na *Zapsat se kódem* a kapitolu čte. Alice barta ze skupiny odebere: bart hned
   dostane 404. *#457 (19. 12. 2026): skupiny i Zapsat se kódem jsou v modulu Kurzy: Kurzy → Skupiny
   (`/courses/groups`), Kurzy → Zapsat se kódem (`/courses/join`).*
10. Model, který používá kvíz na texturu (bart má výsledek a druhý pokus rozepsaný): *Upravit model*, nahradit všechny
    soubory, *Uložit změny* → dialog *Uložit změny modelu?* s odkazem na kvíz → *Uložit i tak*. Bart: výsledek
    i běžící pokus ukazují scénu (soubory staré verze 200); erik starý soubor nestáhne (404).

## 4. Automatické ověření na stacku

**Feature exitu** `e2e/features/exit-v11.feature` (projekt Playwright `exit`, Chromium, tag `@exit-v11`) projde oddíl 3
šesti nezávislými scénáři (každý si data vytvoří přes API a po sobě je smaže, i při pádu uprostřed), vše přes skutečné
UI kromě kontrol přes API (uložený obsah kapitoly, stažení souborů, stav pokusu a fronty, postup čtení). Dvě zařízení
jsou dva kontexty prohlížeče bez sdíleného úložiště. Výpadek sítě je `context.setOffline`. Žádné pevné čekání: postup
čtení a fronta se čtou, dokud server nemá očekávaný stav.

```bash
E2E_PORT=9443 e2e/scripts/stack.sh up <verze>                    # deploy.sh + verify.sh
node scripts/seed/seed.ts --base-url https://localhost:9443       # seed staging-like (idempotentní)
cd e2e && pnpm exec bddgen
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-v11
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-m3
BASE_URL=https://localhost:9443 RELEASE_DIR=release/<verze> pnpm exec playwright test --project=exit --grep @exit-m2
```

Po novém stacku (`down` + `up`) smažte uložené tokeny e2e (`rm -f e2e/.auth/token-*`): token z předchozího Keycloaku
je až 5 minut v cache `e2e/lib/api.ts` a warm-up by dostal `401`.

Očekávané: exit-v11 **dvakrát po sobě** 0 selhání, 0 flaky (opakovatelnost: seed se nemění, data scénářů se uklízejí);
exit-m3 a exit-m2 beze změny zelené. Běžná sada (`--project=chromium --project=chromium-bdd --project=perf`) nad stejným
stackem před exitem (přehled `/dashboard` má vlastní perf test).

**Naměřeno (V11-11, 2. 12. 2026, Colima 16 GiB, slot A):** stack 35 s, seed 21 s (druhý běh 0 s), běžná sada 179 passed / 2 skipped (7,3 min), perf 5/5 (5,1 min);
**exit-v11 dva běhy po sobě 12/12, 48 s a 47 s** (včetně warm-upu); exit-m3 zelený 1 min 43 s, exit-m2 36 s. Perf a rozpočty v
[acceptance-v11.md](acceptance-v11.md#výkon-a-rozpočty-nad-seedem-v11-11).

**Done-list mutanty (nasazený image):** (1) seed ukládá obrázek jako data URL (nahrání obrázku vynecháno; od #234 T4 by ho server odmítl) → seed skončí chybou
„… pictures are not stored files“ a exit-v11 „Seed v1.1…“ je červený; (2) `grantApplies` bez kontroly členství
(`target.type === 'group'`) → exit-v11 červený (erik čte kapitolu skupiny). Výsledky v acceptance-v11.

**Návody:** po změně UI v1.1 obnoví obrázky
`node scripts/docs/capture-screenshots.mjs --base https://localhost:9443 --guide <id>` pro `dashboard`, `groups`,
`group-join`, `chapter-access`, `chapter-edit`, `chapter-view`, `quiz-view`, `model-edit` nad stackem se seed daty.
`groups` vygeneruje seed skupině nový kód (předchozí zneplatní – nikdo ho nepoužívá); `model-edit` dialog dopadů jen
ukáže, nic neuloží; `quiz-view` přidá výpadek sítě před shrnutím (krok `offline`). Obrázky jdou do
`apps/api/guides/img`, jen světlý režim, WebP.

## 5. Uzavření

- Zapsat do reportu exitu: verzi, dobu `deploy.sh` a seedu, výsledky e2e (čísla), perf `/dashboard`, otevřená zbytková
  rizika v1.1 (T-V11-R1…R7) a follow-upy.
- Stack uklidit: `e2e/scripts/stack.sh down` (nebo `infra/deploy/compose.sh --profile tools down -v`); slot vrátit.
- Issue #22 navrhnout k uzavření (V11-2, V11-8, V11-10 sloučené), až je `exit-v11.feature` 2× zelená na staging-like
  stacku.
