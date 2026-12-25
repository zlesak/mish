# MISH – persony pro exploratorní testování

Stav k 13. 12. 2026 (main `57927fe`). Zdroje: testovací realm `infra/keycloak/realm-mish.json`, matice oprávnění
`docs/security/permissions.yaml` a `docs/security/README.md`, seed `scripts/seed`, routy aplikací, `docs/nfr.md`.

## Jak persony používat

- **Prostředí:** lokální stack `https://localhost:9543` naplněný seedem (`SEED=1 infra/deploy/deploy.sh <verze>`
  nebo `NODE_EXTRA_CA_CERTS=infra/.deploy/ca.pem node scripts/seed/seed.ts --base-url https://localhost:9543`). Hesla účtů jsou v testovacím realmu, sem se
  neopisují.
- **Jedna session = jedna persona + jedna charta** (60–90 min). Na začátku si zapiš personu, chartu a stav dat, na
  konci nálezy, otázky a pokrytí. Kombinace person (např. Alice tvoří, Bart čte) testuj ve dvou oknech prohlížeče
  (jedno anonymní), ne střídáním přihlášení v jednom.
- **Role se načítají z tokenu.** Změna skupiny v Keycloaku se projeví až po odhlášení a novém přihlášení.
- **Co je chyba v oprávněních:** cizí nebo nepřístupný objekt má být „jako neexistující“ (`404`, D7); chybějící
  role vrací `403 ROLE_REQUIRED` s vysvětlením, jak roli získat; zamítnutí podmínkou `403 NOT_PERMITTED`.
  Prozrazení existence, jména nebo počtu u cizího obsahu je nález.

## Model rolí v kostce

| Role | Kdo ji má | Klíčová pravidla |
|---|---|---|
| *anonymní* | kdokoli bez přihlášení | jen veřejné stránky (úvod, Informace, přihlášení, veřejné návody); každé API kromě veřejného seznamu vrací `401` |
| `student` | **každý přihlášený** (výchozí role realmu) | čte publikované kapitoly, které má zpřístupněné (osobně, skupinou, všem); vyplňuje kvízy; vidí jen své výsledky; „Moje studium“ a „Data o mém učení“ jen o sobě |
| `teacher` | skupina `MISH-ucitele` | tvoří a upravuje **svůj** obsah (kapitoly, modely, kvízy, skupiny, zpřístupnění); výsledky a analytika jen ke svým kvízům a kapitolám; má i `student` |
| `admin` | skupina `MISH-spravci` | upravuje, publikuje a maže **cizí** obsah, mění vlastníka, reindex hledání, export pro výzkum, vidí operace všech; **sám obsah netvoří** (D2) |

Role se sčítají (učitel je zároveň student, správce-učitel má obojí). Obsah bez vlastníka mění jen správce (D1).

## Přehled person

| # | Persona | Účet | Skupiny / role | K čemu hlavně |
|---|---|---|---|---|
| P0 | Návštěvník | – | anonymní | veřejné stránky, přihlášení, přesměrování |
| P1 | Bart – student ve skupině | `bart` | student; člen skupiny „1. ročník (ukázka)“ | čtení, modely, kvízy, výsledky, Moje studium, námitka |
| P2 | Erik – student mimo skupinu | `erik` | student; žádná skupina | co vidí „cizí“ student, zápis kódem, IDOR mezi studenty |
| P3 | Alice – učitelka a autorka | `alice` | teacher (+ student); vlastní všechen seed obsah | tvorba, publikace, zpřístupnění, skupiny, výsledky, analytika |
| P4 | Dana – učitelka bez obsahu | `dana` | teacher (+ student); nic nevlastní | hranice „vlastní vs. cizí“ mezi učiteli |
| P5 | Carol – správkyně | `carol` | admin (+ student); **ne** teacher | správa cizího obsahu, vlastník, reindex, export, operace |
| V1–V5 | Varianty | upravené účty | viz níže | kombinace rolí, přístupnost, mobil, offline |
| X1–X3 | Mimo aplikaci | – | – | provoz, pověřenec, výzkumník (kontext, ne testovací účty) |

---

## P0 – Návštěvník (anonymní)

- **Kdo:** uchazeč, rodič, kolega z jiné fakulty; přijde z odkazu nebo vyhledávače.
- **Cíl:** pochopit, co aplikace je, a přihlásit se.
- **Kam smí:** `/` (úvod se 3D ukázkou), `/info`, `/sign-in`, `/help` (jen veřejné návody).
- **Co zkoušet:**
  - přímý vstup na chráněnou adresu (`/dashboard`, `/chapters/<id>`, `/quizzes/results`) → přihlášení a po něm návrat
    na původní adresu;
  - staré adresy (`/administration/*`) a neexistující cesty → stránka „Tuto stránku jsme nenašli“, ne prázdno;
  - cookies lišta, odkaz „Přeskočit na obsah“, úvodní scéna bez WebGL 2 (srozumitelná hláška);
  - veřejný návod vs. návod jen pro role (nesmí se ukázat ani jeho název).
- **Heuristiky:** únik dat v HTML/JS bez přihlášení, chování po vypršení relace, zpět/vpřed po odhlášení.

## P1 – Bart, student ve skupině

- **Kdo:** student 1. ročníku, anatomii se učí na mobilu cestou a na notebooku doma; s 3D ovládáním nemá zkušenost.
- **Cíl:** projít kapitolu, prohlédnout si model, vyplnit kvíz a vědět, kde má mezery.
- **Data ze seedu:** je ve skupině „1. ročník (ukázka)“, takže čte i kapitolu zpřístupněnou jen skupině; má k
  dispozici 2 kvízy první kapitoly (všechny typy otázek, jeden na čas).
- **Typické cesty:** `/dashboard` → kapitola → odkaz na oblast modelu → model (otáčení, přiblížení, kostka pohledu,
  celá obrazovka) → kvíz `/quizzes/:id/attempt` → výsledek `/quizzes/results/:id` → `/profile` (Moje studium, Data o
  mém učení).
- **Smí:** číst publikované zpřístupněné kapitoly a modely, vyplnit kvíz, vidět své výsledky (správné odpovědi jen
  když je kvíz ukazuje), podat námitku proti analytice, zapsat se kódem do další skupiny.
- **Nesmí:** koncepty, cizí výsledky, přehled kvízu, editaci, analytiku učitele – vše `403`/`404`, v UI bez odkazů.
- **Co zkoušet:**
  - kvíz na čas: vypršení s rozepsanou odpovědí (odešle se), obnova stránky, druhá záložka, ztráta sítě uprostřed;
  - postup čtení a „pokračovat, kde jsem skončil“; rozepsaná práce na přehledu;
  - Moje studium: doporučení (jedno na kapitolu a oblast), slabé oblasti; po námitce se události z prohlížeče
    přestanou posílat (záložka Síť) a texty to vysvětlí;
  - mobil 320 px, dotyk na scéně, otočení zařízení, zoom 200 %.
- **Heuristiky:** IDOR změnou id v URL (cizí výsledek, cizí pokus), dvojité odeslání, zpět po odeslání kvízu.

## P2 – Erik, student mimo skupinu

- **Kdo:** student, který se zapsal pozdě nebo přestoupil; zatím v žádné skupině.
- **Cíl:** dostat se k obsahu, který mu vyučující nasdílel kódem.
- **Data ze seedu:** není ve skupině → kapitola jen pro skupinu je pro něj **jako neexistující**.
- **Typické cesty:** `/dashboard` (prázdný nebo skoro prázdný stav), `/courses` a tlačítko *Zapsat se kódem* (zadání kódu v okně), pak znovu přehled.
- **Co zkoušet:**
  - přímá adresa kapitoly jen pro skupinu → `404`, ne `403`, a nikde název kapitoly (hledání, přehled, odkazy z
    kvízu, obrázky kapitoly);
  - zápis kódem: platný, neplatný, prošlý, smazaný kód, kód zadaný s mezerami, opakovaný zápis;
  - kvíz vázaný na nepřístupnou kapitolu vs. kvíz bez kapitoly (ten vidí každý přihlášený);
  - Bartův výsledek nebo pokus otevřený Erikem → `404`.
- **Heuristiky:** prázdné stavy (jsou srozumitelné a říkají, co dělat?), únik přes hledání a náhledy.

## P3 – Alice, učitelka a autorka

- **Kdo:** vyučující anatomie, připravuje obsah na semestr; zkušená s Moodlem, méně s 3D.
- **Cíl:** nahrát modely, napsat kapitoly s odkazy na oblasti, sestavit kvízy, zpřístupnit je skupině a po termínu
  vyhodnotit výsledky.
- **Data ze seedu:** vlastní 3 modely (koule, válec, anuloid), 3 kapitoly, 2 kvízy a skupinu „1. ročník (ukázka)“.
- **Typické cesty:** `/models/new` (nahrání, kontrola souborů, zpracování s průběhem) → `/chapters/new` (editor,
  obrázky, odkazy na oblasti, import z Moodlu) → publikace a zpřístupnění → `/courses/groups` (skupina, kód) →
  `/quizzes/new` → `/quizzes/:id/results` (přehled, analýza otázek, matice záměn) → dosah v detailu kapitoly,
  problémové oblasti v detailu modelu.
- **Co zkoušet:**
  - souběh: stejná kapitola nebo model ve dvou oknech → druhé uložení dostane konflikt (`409`) a dialog, nic se tiše
    nepřepíše; rozepsaná verze přežije zavření prohlížeče;
  - nahrazení souborů modelu, který používá kvíz nebo kapitola (dialog dopadů); smazání používaného modelu se odmítne;
  - smazání kapitoly s kvízy (kvízy se odpojí), zrušení publikace, zpřístupnění od–do (budoucí, prošlé);
  - import z Moodlu: souhrn, nepřevedené prvky, vadný nebo nebezpečný archiv;
  - výsledky a analytika: málo dat (pod 5 studentů nic přesného), velké množství výsledků, tabulková alternativa grafů;
  - Alice je zároveň studentka: může si kvíz vyzkoušet, ale její učební události se nesbírají.
- **Heuristiky:** dlouhé názvy a texty, speciální znaky, velké soubory, přerušené nahrávání, zrušení operace.

## P4 – Dana, učitelka bez obsahu

- **Kdo:** nová kolegyně nebo vyučující jiného předmětu; v systému zatím nic nemá.
- **Cíl:** začít s vlastním obsahem a podívat se, jak to dělají kolegové.
- **Klíčová hranice:** cizí obsah **číst** smí (i koncepty kolegů), ale **neupraví, nepublikuje, nesmaže** ho
  (to smí jen vlastník a správce, D1); výsledky a analytika cizích kvízů a kapitol `403`.
- **Co zkoušet:**
  - Alicina kapitola, model a kvíz: tlačítka úprav se nezobrazí a přímé adresy `/edit` i API vrátí odmítnutí;
  - Alicin přehled kvízu, dosah kapitoly, problémové oblasti, Bartův výsledek → odmítnuto bez úniku dat;
  - Alicina skupina → pro Danu neexistuje (`404`); Dana založí vlastní skupinu a kód;
  - prázdné stavy „zatím nemáte žádný obsah“ a první kroky;
  - po změně vlastníka (Carol převede Alicin kvíz na Danu) Dana vidí výsledky a Alice ne.
- **Heuristiky:** filtry výpisů (moje vs. vše), hledání, odkazy z kapitol na cizí modely.

## P5 – Carol, správkyně (bez role teacher)

- **Kdo:** pracovnice ústavu nebo IT podpora; řeší provoz, odchody kolegů a požadavky na data.
- **Cíl:** opravit nebo uklidit cizí obsah, převést obsah po odchodu vyučujícího, obnovit hledání, připravit export.
- **Klíčová hranice (D2):** samotná role `admin` **nedává tvorbu** – Carol nezaloží kapitolu, model ani kvíz.
  Cizí obsah upraví, publikuje, smaže a změní mu vlastníka. Skupiny vidí všechny.
- **Co zkoušet:**
  - tlačítka „Nová kapitola / model / kvíz“ chybí, přímé adresy `/new` vrátí srozumitelné `403` s vysvětlením role;
  - změna vlastníka kapitoly, modelu a kvízu (a co se stane s výsledky a analytikou);
  - reindex hledání jako dlouhá operace (průběh, zrušení, operace jiných uživatelů);
  - export pro výzkum: NDJSON xAPI, časy na hodiny, bez klíče odpovědí, studenti s námitkou vynechaní; stáhnout ho
    smí jen ten, kdo ho spustil;
  - výsledky a analytika: přehled kvízu a dosah vidí ke čtení.
- **Heuristiky:** hromadné a destruktivní akce (potvrzení, vratnost), audit (kdo co změnil).

---

## Varianty (připravit úpravou účtu v Keycloaku)

| Varianta | Jak připravit | Proč testovat |
|---|---|---|
| **V1 Správce-učitel** | `carol` přidat do `MISH-ucitele` (nebo `alice` do `MISH-spravci`) | sčítání rolí: tvoří vlastní i spravuje cizí; žádná akce se nemá zdvojit ani zmizet |
| **V2 Učitel, který přišel o roli** | `dana` odebrat z `MISH-ucitele` po založení obsahu | svůj obsah už neupraví (role se kontroluje dřív než vlastnictví); výsledky a analytika zmizí |
| **V3 Student s námitkou** | Bart podá námitku v profilu | události z prohlížeče se neposílají, je vynechán z agregací i exportu, může námitku vzít zpět |
| **V4 Student s asistivní technologií** | Bart + VoiceOver/NVDA, jen klávesnice, zoom 400 %, vysoký kontrast | WCAG 2.2 AA: scéna z klávesnice, tabulková alternativa grafů, posuvné tabulky, oznamování změn |
| **V5 Student na mobilu se slabým připojením** | Bart na iOS Safari / Android Chrome, omezení sítě, režim letadlo | offline odpovědi v kvízu, obnovení po výpadku, první zobrazení modelu do 5 s |

## Mimo aplikaci (kontext, ne testovací účty)

- **X1 Provozovatel:** spravuje VM, Keycloak (uživatelé, skupiny), zálohy a nasazení; s aplikací pracuje přes
  runbooky, ne přes UI. Relevantní pro testy výpadku a obnovy (M4).
- **X2 Pověřenec pro ochranu osobních údajů:** schvaluje sběr analytiky a texty (otázky v `docs/analytics.md`, #136,
  #110). V aplikaci nepracuje; do jeho rozhodnutí je sběr v produkci vypnutý.
- **X3 Výzkumník:** dostane od správce exportovaný soubor NDJSON; do aplikace nepřistupuje. Testuje se, že export
  neobsahuje nic, co by studenta identifikovalo.

## Budoucí persony (zatím netestovatelné)

- **Vlastník a spoluvlastník kurzu** – přijde s kurzy v milníku „Po v1“ (#228).
- **Vyučující a student přes Moodle (LTI 1.3)** – #121, #122; chybí testovací Moodle.
- **Student zapsaný z univerzitní identity** – #230, #134; chybí univerzitní IdP (M4).

## Rychlá matice: persona × oblast

| Oblast | P0 | P1 Bart | P2 Erik | P3 Alice | P4 Dana | P5 Carol |
|---|---|---|---|---|---|---|
| Úvod, Informace, veřejné návody | ano | ano | ano | ano | ano | ano |
| Čtení zpřístupněných kapitol a modelů | – | ano (i skupinové) | jen pro všechny | ano | ano | ano |
| Koncepty a cizí obsah – čtení | – | ne (404) | ne (404) | vlastní | cizí ano | cizí ano |
| Tvorba obsahu | – | – | – | ano | ano | **ne** |
| Úprava / publikace / smazání cizího | – | – | – | ne | ne | ano |
| Změna vlastníka | – | – | – | ne | ne | ano |
| Skupiny a kódy | – | zápis kódem | zápis kódem | vlastní | vlastní | všechny |
| Vyplnění kvízu | – | ano | podle kapitoly | ano (bez sběru) | ano (bez sběru) | ano (bez sběru) |
| Výsledky | – | vlastní | vlastní | ke svým kvízům | ke svým kvízům | ke čtení všechny |
| Analytika učitele (přehled, dosah, oblasti) | – | ne | ne | ke svému obsahu | ke svému obsahu | ano |
| Moje studium, data o učení, námitka | – | ano | ano | ano | ano | ano |
| Reindex, operace jiných, export pro výzkum | – | ne | ne | ne | ne | ano |

## Doporučené charty (start)

1. *Prozkoumej hranici „cizí obsah“ s Danou a Erikem pomocí přímých adres a API, abys našel únik existence nebo dat.*
2. *Prozkoumej kvíz na čas s Bartem na mobilu při výpadku sítě, abys našel ztracenou nebo zdvojenou odpověď.*
3. *Prozkoumej nahrazení modelu používaného kvízem s Alicí, abys našel rozbité odkazy, otázky a výsledky.*
4. *Prozkoumej správu Carol bez role učitele, abys našel akci, kterou smí, ale UI ji nenabízí (nebo naopak).*
5. *Prozkoumej scénu a přehledy jen klávesnicí a čtečkou (V4), abys našel nedosažitelný ovládací prvek.*
6. *Prozkoumej námitku proti analytice (V3), abys ověřil, že po ní nic neodchází a texty jsou srozumitelné.*
