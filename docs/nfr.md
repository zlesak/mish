# Nefunkční požadavky v1

Cíle, podle kterých se rozhoduje o hostingu ([ADR 0002](adr/0002-hosting.md)), nastavují prahy
zátěžových testů (#95, #15), alerty monitoringu (#96) a zálohy (#93). Bez čísel by každá z těchto
věcí měla vlastní, tiše odlišný výklad toho, co je „dost rychlé“ (validace roadmapy, F03).

Zdroj: issue #112. Čísla mají jeden ze dvou stavů:

- **potvrzeno** – cíl v1 potvrzený uživatelem (hodnoty z těla #112).
- **k potvrzení** – pracovní hodnota navržená sem, aby k6 a monitoring měly prahy. Platí, dokud ji
  uživatel nepotvrdí nebo nezmění v #112; změna se zapíše sem.

Čísla se týkají **produkce a stagingu stejné velikosti** (ADR 0002). Lokální vývoj na nich nestojí.

## Výkon

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| Načtení stránky (LCP) | **< 2,5 s** (p75 opakovaných měření) | potvrzeno | Playwright na stagingu, `PerformanceObserver` pro `largest-contentful-paint`, studená cache, síť podle „Referenční síť“ níže; stránky: úvod, výpis modelů, detail kapitoly, start kvízu | perf testy v CI proti stagingu (#15, rozpočet po routách #13); v provozu p75 z RUM (#96) |
| Odezva na interakci (INP) | **≤ 200 ms** (p75) | k potvrzení (hranice „dobré“ podle Core Web Vitals) | v provozu RUM (`web-vitals`, #96) po routě a remotu; v CI orientačně Playwright se skriptovanou interakcí (otevření filtru, přepnutí textury, výběr odpovědi) | RUM a alert (#96); rozpočet v CI (#13) |
| Posun rozvržení (CLS) | **≤ 0,1** (p75) | k potvrzení (hranice „dobré“ podle Core Web Vitals) | Playwright na stagingu (stejné stránky jako LCP, včetně načtení remotu) a RUM | rozpočet v CI (#13); RUM (#96) |
| Odezva API | **p95 < 300 ms** | potvrzeno | k6, metrika `http_req_duration` pro `/api/**` mimo nahrání a stažení souborů, při zátěži z „Kapacita“ | k6 práh `p(95)<300` (#95); alert v monitoringu (#96) při překročení 15 min v kuse |
| První zobrazení modelu | **< 5 s** od otevření detailu po vykreslenou scénu s texturou | potvrzeno | Playwright, scénář jako `e2e/model-load.perf.spec.ts` a `e2e/threejs-canvas-perf.spec.ts` starého systému, referenční model a síť níže | perf testy v CI proti stagingu (#15); prototyp řezu (#5) |
| Chybovost při zátěži | < 1 % požadavků | k potvrzení | k6, `http_req_failed` | k6 práh `rate<0.01` (#95), dnes stejný práh v `perf/smoke.js` starého systému |
| Nahrání modelu | soubor 150 MB: operace zpracování modelu včetně antiviru (clamd) a výpočtu textur doběhne **< 60 s** od přijetí souboru | k potvrzení | integrační test / k6 s jedním souborem na hraně limitu | k6 (#95); ADR 0001 (clamd jako krok `VIRUS_SCAN` operace zpracování modelu, [D3](adr/README.md#rozhodnutí-m0)) |

### Rozpočty velikosti (mikrofrontendy)

Frontend je shell + remoty se sdílenými singletony ([ADR 0001](adr/0001-stack-v1.md)). LCP závisí na
tom, kolik JS musí přijít před prvním vykreslením (shell → `remoteEntry` → chunk remotu), proto má
rozpočet každá vrstva. Velikosti jsou JS **po kompresi (gzip)** pro první načtení routy, bez
obrázků, modelů a fontů. **Všechny hodnoty jsou k potvrzení** a zkalibruje je prototyp shellu +
2 remotů (ADR 0001, „Zbývá“).

| Část | Rozpočet | Stav |
|---|---|---|
| Shell (vlastní kód, bez sdílených singletonů) | ≤ 80 kB | k potvrzení |
| Sdílený **JavaScript** jedné routy bez Three.js: singletony (`react`, `react-dom`, router, `@tanstack/react-query`, `@mish/i18n`, `@mish/auth`) + vstupní body `@mish/ui`, které routa vykreslí; CSS se nepočítá | ≤ 225 kB na routu | rozhodnuto 28. 11. 2026 (uživatel) pod podmínkou, že uživatelské menu v hlavičce stáhne kód popoveru až při prvním otevření; původně ≤ 150 kB, pak ≤ 210 kB pro všechny singletony najednou |
| `@mish/3d-viewer` včetně `three` (jen routy se scénou, stáhne se jednou) | ≤ 250 kB | k potvrzení |
| `remoteEntry` jednoho remotu | ≤ 15 kB | rozhodnuto ([ADR 0004](adr/0004-nastroje-platformy-v1.md#r15--rozpočet-remoteentry-15-kb) R15); původně ≤ 10 kB, prototyp naměřil 14,2 kB i s externím runtime MF |
| Vstupní chunk jednoho remotu (bez sdílených) | ≤ 100 kB | k potvrzení |
| **Celkem pro první načtení routy bez scény** | ≤ 350 kB | k potvrzení |
| **Celkem pro první načtení routy se scénou** | ≤ 600 kB | k potvrzení |

Naměřené hodnoty z prototypu shellu + 2 remotů jsou v [ADR 0001, Výsledek prototypu](adr/0001-stack-v1.md#výsledek-prototypu)
(měřicí skripty v `prototypes/mf/`); rozpočty výše tím nejsou změněné kromě `remoteEntry` (10 → 15 kB
28. 11. 2026, ADR 0004 R15: zbytek nad 10 kB je runtime bundleru a metadata sdílení, které konfigurací nezmizí) a
sdílených singletonů. Ty se měnily dvakrát:

- **150 → 210 kB** (28. 11. 2026, rozhodnutí uživatele k ADR 0004 R12): prototyp naměřil 132,8 kB singletonů bez
  `@mish/i18n` a `@mish/auth`, samotný `@mish/i18n` (i18next, react-i18next, i18next-icu, intl-messageformat
  s parserem ICU) má 38,2 kB gzip, protože sdílené moduly se netreeshakují.
- **210 kB pro všechny singletony → 225 kB sdíleného kódu na routu** (28. 11. 2026, rozhodnutí uživatele po
  přeměření s `@mish/ui`, #19). `@mish/ui` jako jeden singleton měl 72,1 kB gzip a všechny singletony dohromady
  253 kB. Proto se `@mish/ui` sdílí po komponentách (`@mish/ui/button`, `@mish/ui/dialog`, …; poskytuje je jen shell)
  a routa stáhne jen ty, které vykreslí. Rozpočet se tím počítá **na routu**: základ, který potřebuje každá routa,
  plus vstupní body `@mish/ui` té routy. Naměřeno (gzip): základ 183,0 kB (`react` a `react-dom` 69,9, `react-router`
  61,3, TanStack Query 13,5, `@mish/i18n` 38,2), k tomu `@mish/ui` pro stránku jen s tlačítkem 26,4 kB (celkem
  209,4 kB) a pro typický výpis (šablona stránky, hlavička, patička, pole, hlášení, skeleton, prázdný stav,
  stránkování, toasty) 38,0 kB (celkem 221,0 kB).
- **Počítá se jen JavaScript** (gzip), stejně jako u ostatních řádků tabulky. CSS se do tohoto rozpočtu
  nepočítá: tokeny, globální CSS a CSS Modules komponent `@mish/ui` mají na typickém výpisu ~7,5 kB gzip
  (naměřeno 7 479 B), s nimi by výpis vyšel na ~228,5 kB. CSS hlídá rozpočet celé routy (350 kB) a LCP.
- **Známé riziko:** zbývá ~4 kB a `@mish/auth` (#21, klient OIDC s PKCE) se do nich velmi pravděpodobně nevejde. Až
  se změří (W10), rozpočet se otevře znovu s naměřeným číslem; není to schválená rezerva.
- **Podmínka:** uživatelské menu v hlavičce stáhne kód popoveru (zásobník overlay z React Aria, ~38 kB) až při
  prvním otevření. Kdyby se načítalo s hlavičkou, typický výpis vyjde na 259 kB a rozpočet neplatí. Líné menu
  dodá shell (#18).

Rozpočty celé routy (350 / 600 kB) a cíle LCP se nemění a zůstávají závazné: víc pro sdílený kód znamená méně pro
vlastní kód shellu a remotů. Rozpočet 225 kB hlídá zatím test na fixture host + remote v `packages/ui`
(`test-mf`, se změřeným základem jako konstantou); kontrolu na skutečném shellu po routách zapne MF-05 v #18. Ta
musí měřit ze statistik buildu nebo mapy chunků: `mf-manifest.json` shellu u sdílených vstupů `@mish/ui` žádné
soubory neuvádí, takže součet podle manifestu by `@mish/ui` vynechal.

Kontrola v CI: rozpočet po routách a po remotech včetně `remoteEntry` (MF-05) zapíná shell a platforma MF (#18), CI běží v #13; `three` a ostatní singletony se v manifestu
buildu smějí objevit jen jednou (zásada MF-01 ve [vývojových zásadách](development-guidelines.md)).

### Referenční síť a referenční model

„Běžná síť“ z #112 je potřeba zafixovat, jinak cíl 5 s pro model nejde měřit: model o 30 MB se při
10 Mbit/s stahuje přes 24 s, při 100 Mbit/s asi 2,4 s.

| Parametr | Pracovní hodnota | Stav |
|---|---|---|
| Síť pro LCP | 10 Mbit/s dolů, 40 ms RTT (emulace v Playwright / Chrome DevTools) | k potvrzení |
| Síť pro první zobrazení modelu | 50 Mbit/s dolů, 20 ms RTT (univerzitní síť, domácí připojení) | k potvrzení |
| Referenční model | typický model z produkce, **do 20 MB** včetně hlavní textury | k potvrzení (skutečné velikosti modelů neznáme) |

Pro modely nad referenční velikost platí místo cíle 5 s požadavek na viditelný průběh načítání.

## Kapacita

Čísla, se kterými počítá k6 a dimenzování VM. #112 se na ně ptá, ale neuvádí je; níže jsou
**pracovní hodnoty k potvrzení**.

| Veličina | Pracovní hodnota | Stav | Proč tato hodnota |
|---|---|---|---|
| Studentů za rok | 1 000 | k potvrzení | předpoklad: několik ročníků po stovkách studentů |
| Učitelů | 30 | k potvrzení | předpoklad |
| Souběžně aktivních, běžný den | 100 | k potvrzení | ~10 % studentů za rok |
| Souběžně aktivních, zkouškové | 300 | k potvrzení | jeden celý ročník |
| **Kvíz: souběžně píšících** | **300** (celý ročník na cvičení) | k potvrzení | návrhová zátěž pro k6 |
| Kvíz: start | 300 pokusů během 2 min | k potvrzení | všichni začínají na pokyn |
| Kvíz: odevzdání | 300 odevzdání během poslední 1 min (vč. automatického odeslání při vypršení času) | k potvrzení | nejhorší špička: automatické odeslání při vypršení (ASM-013) soustředí odevzdání do stejných sekund |
| Kvíz: průběžné ukládání odpovědí | 300 studentů, každý jeden zápis odpovědi za ~10 s (≈ 30 zápisů/s) | k potvrzení | otevřená odpověď se serveru hlásí po každé pauze v psaní (ASM-014); interval je odhad |
| Rezerva | jednorázový běh k6 na 2× návrhovou zátěž (600) bez pádu, prahy výkonu se při něm nevyžadují | k potvrzení | ověřuje, že systém při překročení degraduje, ne padá |
| Souběžná nahrání modelů | 2 | k potvrzení | nahrávají jen učitelé |

### Obsah

| Veličina | Pracovní hodnota | Stav |
|---|---|---|
| Počet modelů | 200, růst 30 % ročně | k potvrzení |
| Velikost modelu | průměr 30 MB, maximum **150 MB** na soubor | maximum převzaté ze starého systému (`spring.servlet.multipart.max-file-size=150MB`), průměr k potvrzení |
| Kapitoly | 500 | k potvrzení |
| Kvízy | 300 | k potvrzení |
| Výsledky kvízů | 20 000 ročně (1 000 studentů × 20 pokusů) | k potvrzení |

Z toho plyne řádově 6 GB modelů v GridFS po startu a jednotky GB ročně navíc; 200 GB disku z ADR 0002
s tím má rezervu. Data ze starého systému se nepřebírají ([D8](adr/README.md#rozhodnutí-m0)), takže čísla potvrdí až měření na stagingu a provoz pilotu (#103).

## Dostupnost a provoz

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| Dostupnost v semestru | **99,5 %** měsíčně (≈ 3,6 h výpadku) | potvrzeno | externí kontrola každou minutu: úvodní stránka a health endpoint app (#17), mimo sledovaný VM | monitoring a alert (#96) |
| Dostupnost ve zkouškovém | **vyšší než v semestru**; pracovně 99,9 % (≈ 45 min měsíčně) | „vyšší“ potvrzeno, číslo k potvrzení | jako výše | #96; zajišťuje se zákazem nasazování a údržby ve zkouškovém (ADR 0002) |
| Mimo semestr | bez cíle (best effort) | k potvrzení | — | — |
| Plánované odstávky | jen mimo výuku, ohlášené aspoň 3 pracovní dny předem; do dostupnosti se nepočítají | „mimo výuku“ potvrzeno, lhůta k potvrzení | kalendář odstávek | dohoda s provozovatelem (#114) |

## Zálohy a obnova

| Metrika | Cíl | Stav | Jak se měří | Kde se hlídá |
|---|---|---|---|---|
| RPO (kolik dat smíme ztratit) | 24 h | k potvrzení (návrh z #93) | interval úspěšných záloh Monga (vč. GridFS) a Postgresu Keycloaku | alert na nepovedenou zálohu (#93, #96) |
| RTO (jak rychle obnovit) | 4 h | k potvrzení (návrh z #93) | zkouška obnovy na čistý VM, změřený čas od rozhodnutí po funkční systém | zkouška obnovy před přepnutím a jednou za semestr (#93) |
| Uchování záloh | denní 14 dní, týdenní 8 týdnů, měsíční 12 měsíců | k potvrzení (návrh z #93) | — | #93 |

RPO 24 h znamená, že výpadek večer po zkouškovém dni může vzít výsledky celého dne. Je potřeba
rozhodnout, zda to ve zkouškovém stačí (otevřený bod v #93).

## Podporované prohlížeče a zařízení

Scéna 3D modelu vyžaduje **WebGL 2**; prohlížeč bez něj dostane srozumitelnou hlášku, ne prázdné
plátno.

| Platforma | Prohlížeče | Stav |
|---|---|---|
| Desktop (Windows, macOS, Linux) | poslední 2 hlavní verze Chrome, Edge, Firefox; Safari poslední 2 verze; Firefox ESR | k potvrzení |
| Mobil a tablet | Safari na iOS / iPadOS poslední 2 verze; Chrome na Androidu poslední 2 verze | k potvrzení |

| Role a činnost | Zařízení | Stav |
|---|---|---|
| Student: kapitoly, modely, kvíz, výsledky | desktop i mobil (studenti používají mobil i notebook, `docs/user-testing-plan.md` starého systému) | k potvrzení |
| Učitel: tvorba kapitol a kvízů, nahrání modelů | desktop / notebook; na mobilu jen čtení a výsledky | k potvrzení |

Přístupnost: **WCAG 2.2 AA** (epic #1, #39), axe bez `serious`/`critical` pro každý řez. Z WCAG plyne
i šířka: obsah musí jít používat při 320 CSS px bez vodorovného posouvání (kritérium 1.4.10).

E2e testy (#15) běží v Chromiu, Firefoxu a WebKitu z Playwright; mobil se v CI emuluje (viewport a
dotyk), na skutečném zařízení se ověřuje v pilotu (#103).

## Odkazy

- #112 (zdroj čísel), #95 a #15 (k6, perf testy), #13 (CI), #18 (rozpočty MF v CI), #96 (monitoring, RUM), #93 (zálohy), #99 a
  [ADR 0002](adr/0002-hosting.md) (dimenzování VM), [ADR 0001](adr/0001-stack-v1.md) (komponenty v1),
  #39 (přístupnost), #103 (pilot), #114 (dohoda s provozovatelem).
- Validace roadmapy (27. 11. 2026): F03.
