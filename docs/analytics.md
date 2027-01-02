# Analytika učení – popis zpracování pro pověřence

> **Stav: návrh – ke schválení** pověřencem pro ochranu osobních údajů (#33, #110). Dokud ho pověřenec neschválí,
> jsou příznaky `analytics.collect` a `analytics.client` v produkci **vypnuté** a o studentech se nic nového nesbírá
> ([ADR 0008](adr/0008-analytika-uceni.md) R74). Text pro studenty na stránce Informace schvaluje #136 (M4).
> Místa „**k potvrzení**“ jsou předpoklady vývoje, ne rozhodnutí.

Dokument popisuje, **co** MISH o učení studentů zaznamenává, **proč**, **jak dlouho**, **kdo to vidí** a **jaká práva**
student má. Technické podrobnosti jsou v [ADR 0008](adr/0008-analytika-uceni.md), tvar záznamu v
[katalogu událostí](events.md#události-fáze-3), pravidla v [katalogu pravidel](domain-rules.md#analytika-učení-an)
(AN-001…AN-063) a oprávnění v [matici](security/README.md).

## Účel

1. **Zlepšovat výuku a výukové materiály:** učitel vidí, které otázky kvízu jsou příliš těžké, nejednoznačné nebo
   nerozlišují (rozlišovací schopnost), které oblasti modelu studenti zaměňují, které podkapitoly se čtou a které ne
   a zda studium kapitoly souvisí s výsledkem kvízu – vždy **za skupinu**, ne za jednotlivce.
2. **Pomoci studentovi s vlastním učením:** student vidí svá slabá místa a doporučení, co zopakovat.
3. **Vyhodnotit přínos aplikace** (metriky úspěchu níže, #105) a **výzkum ve výuce** (export s překlíčovanými
   pseudonymy, R80).

Analytika **neslouží k hodnocení studenta**. Učitel nevidí, kolik který student četl nebo jak dlouho měl otevřený
model („doba na stránce není učil se“, #4); hodnocení dál vychází jen z výsledků kvízů, které učitel vidí už dnes
(ADR 0006 R49).

Souhrn užívání (AN-071) slouží i **hlášení vedení**: správce z něj předává anonymní zaokrouhlené počty o užívání aplikace.
Bere je z výsledků kvízů, učebních záznamů a času posledního přihlášeného požadavku (`lastSeen`); zda to tyto účely
dovolují, rozhodne pověřenec (otázka 10).

## Právní titul

- **Předpoklad (k potvrzení pověřencem):** vrstvy T0 a T1 spadají pod stejný účel jako výsledky kvízů – plnění úkolu
  ve veřejném zájmu při výuce (čl. 6 odst. 1 písm. e) GDPR).
- **Vrstva T2** (údaje z prohlížeče) se zapne až po výslovném schválení pověřencem, i kdyby titul pro T0/T1 platil.
- Pokud pověřenec zvolí **souhlas** (opt-in), přepínač v profilu se obrátí na „Souhlasím“ s výchozím stavem vypnuto
  (R74 varianta b, malá změna AN-8).

## Kategorie dat

Ve všech kategoriích je student zastoupen **jen pseudonymem** (viz Pseudonymizace). Záznam nikdy nenese jméno,
e-mail, login, `sub`, IP adresu, `User-Agent`, id pokusu ani id výsledku a nikdy text, který student napsal.

| Vrstva | Kategorie (`category`) | Co se zaznamená | Zdroj |
|---|---|---|---|
| T0 | – (nic nového) | přehled kvality otázek se počítá z **existujících** výsledků kvízů | modul `assessment` |
| T1 | `chapter-opened` | student otevřel kapitolu (nejvýš 1× za 30 min) | server |
| T1 | `subchapter-completed` | student poprvé dočetl podkapitolu | server |
| T1 | `quiz-attempted` | student začal pokus o kvíz (pořadí pokusu) | server |
| T1 | `quiz-completed` | pokus skončil: odevzdán nebo uzavřen po termínu, skóre, doba, u každé otázky správně/špatně/bez odpovědi a odpověď v uzavřeném tvaru (id zvolené možnosti, pořadí, dvojice, barva oblasti; **text otevřené odpovědi ne**), čas poslední odpovědi | server |
| T2 | `subchapter-dwell` | jak dlouho byla podkapitola viditelná (nejvýš 30 min na záznam); provozovatel ji může vypnout příznakem `analytics.reading-time` (AN-047) | prohlížeč |
| T2 | `model-view` | jak dlouho student prohlížel model na jeho stránce (model v kapitole se neměří) a kolikrát otáčel, přibližoval a přepnul texturu (jen počty) | prohlížeč |
| T2 | `area-select` | kam na textuře modelu klikl (souřadnice zaokrouhlená na 1/256 textury) v detailu modelu nebo v kvízu | prohlížeč |

Učitelé a správci (role `teacher`, `admin`) se nezaznamenávají vůbec (AN-012).

**Objem (odhad):** ~1–2 M záznamů ročně při 1 000 studentech, ≤ 1 GB ([nfr](nfr.md#kapacita)).

## Pseudonymizace

- `learnerKey` = prvních 16 bajtů HMAC-SHA-256(`sub`, tajný klíč `ANALYTICS_LEARNER_KEY`) v base64url (128 bitů). Klíč je mimo databázi
  (konfigurace serveru, v produkci povinný, ≥ 32 znaků).
- **Je to pseudonymizace, ne anonymizace – GDPR platí v plném rozsahu.** Kdo má přístup k databázi, spojí pseudonym
  s osobou i **bez klíče**: záznam o pokusu nese kvíz, čas a skóre, které vznikají ve stejné chvíli jako pokus
  a výsledek se jménem uživatele v modulu `assessment`; tím se odhalí i ostatní záznamy téhož studenta. S klíčem jde
  pseudonym spočítat pro kohokoli přímo.
- **Co pseudonym chrání:** export pro výzkum (překlíčovaný), logy, frontu událostí (outbox) a další konzumenty;
  nechrání přístup k DB. Databázi chrání stejná opatření jako dnešní výsledky kvízů; klíč se drží jako ostatní
  tajemství (runbook, AN-10).
- **Rotace klíče** = nová řada pseudonymů; staré záznamy doběhnou retencí (runbook).
- Export **neobsahuje záznamy studentů s námitkou** (AN-052): seznam se čte na začátku každého běhu; když ho nejde
  přečíst, export selže a nezůstane po něm soubor (fail closed). Počet záznamů v auditu je bez nich, spočítaný při spuštění exportu (námitka podaná mezi spuštěním a během se v souboru projeví, v počtu ne).
- Pseudonymy v **exportu** jsou překlíčované náhodným klíčem jednoho exportu, který se neukládá – **podle
  identifikátoru** export nejde spojit s databází ani s jiným exportem (R80). Soubor (NDJSON xAPI 1.0.3) nese na
  řádek: překlíčovaný pseudonym, sloveso, objekt (kapitola, podkapitola, kvíz, otázka, model, oblast), **hodinu**
  (UTC, zaokrouhlenou dolů) a výsledek ze záznamu – skóre, doby v celých sekundách, u otázek uzavřenou odpověď (id
  možností, páry, barvu oblasti) a zda byla správně. **Nenese** přesný čas, pořadí pokusu, správnou odpověď (klíč
  kvízu), jméno, e-mail ani volný text (AN-9, rozhodnutí uživatele k DEVCR-AN-9 MAJOR-1 a MAJOR-2).
- **Co z exportu zůstává spojitelné (zbytkové riziko):** překlíčování brání spojení podle identifikátoru, **ne podle
  obsahu**. Kdo čte `assessment_attempts` nebo `assessment_results` (provozovatel, záloha DB), zná u každého pokusu
  kvíz, čas začátku a odevzdání a skóre; **hodina + skóre + doba v sekundách** u `completed` určí pokus **téměř
  jednoznačně v jakkoli velké skupině**, ne jen v malé. Jeden takto přiřazený řádek prozradí pseudonym exportu,
  a tím **všechny řádky téhož studenta** v souboru (kapitoly, modely, ostatní kvízy). Dva exporty s překrývajícím se
  obdobím jdou stejně spárovat podle shodných řádků a pořadí řádků (soubor je řazený podle skutečného času).
  Zaokrouhlení na hodinu, vynechání pořadí pokusu a času odpovědí to jen ztěžuje pro toho, kdo výsledky kvízů nemá
  (výzkumník sám). Export je proto **pseudonymní osobní údaj**, ne anonymní data: vůči správci DB je fakticky
  spojitelný, chrání jen proti příjemci bez přístupu k DB – dohoda s výzkumníkem musí zakázat re-identifikaci
  i spojování s jinými daty (otázka 5). Doby lze zhrubnout na minuty (jedna konstanta), ani to spojení přes skóre
  a hodinu neodstraní.

## Retence

| Data | Jak dlouho | Poznámka |
|---|---|---|
| Surové záznamy (`analytics_statements`) | **13 měsíců** (395 dní) od vzniku, pak je smaže databáze sama (TTL) | dva semestry + srovnání se stejným semestrem; konfigurovatelné, změna = migrace |
| Námitka (`analytics_preferences`) | dokud ji student nevezme zpět nebo do výmazu | nese jen pseudonym, stav a datum |
| Měsíční souhrny (`analytics_rollups`) | bez limitu **do rozhodnutí #110** (k potvrzení) | jen počty bez pseudonymu a jen za skupiny ≥ 5 studentů – nejsou osobní údaje |
| Záznamy čekající v outboxu | nejvýš 7 dní po předání | výmaz je maže také |
| Mrtvé záznamy outboxu (doručení selhalo 8×) | **365 dní** od dead-letteru (`OUTBOX_DEAD_RETENTION_DAYS`, 7–395), pak je smaže databáze sama (TTL nad `deadAt`, #317) | provozovatel je do té doby doručí znovu nebo smaže (runbook); 30 dní pod retencí surových záznamů kryje událost, která před dead-letterem čekala; výmaz je maže také |
| Zálohy | nejvýš 12 měsíců (#128) | zálohy obsahují `analytics_*` jako ostatní data |
| Export pro výzkum (GridFS `analytics_exports`) | soubor ke stažení 24 h od zapsání, pak ho úklid smaže | po stažení odpovídá za data výzkumník (k potvrzení: dohoda o použití) |

## Kdo co vidí

| Kdo | Co | Podmínka |
|---|---|---|
| Student | své záznamy po kategoriích (počty), nejstarší záznam, retenci, stav námitky; „Moje studium“: rozečtené a dočtené kapitoly, slabá místa (kvízy pod 60 %), doporučení, průměr kvízu | jen sám sebe; průměr kvízu jen při ≥ 5 studentech, nikdy pořadí; název oblasti jen když kvíz dovoluje zobrazit správné odpovědi |
| Učitel | přehled kvality otázek vlastního kvízu, „studium a výsledek“, dosah vlastní kapitoly, problémové oblasti a heatmapa výběrů vlastního modelu | jen vlastní obsah (cizí `403`); heatmapa jen buňky s ≥ 5 studenty, počty v pásmech, výběry do včerejška (viz Heatmapa výběrů); dosah jen při ≥ 5 studentech a bez počtu, když je na jedné straně < 5; porovnání jen při ≥ 5 v obou skupinách a průměry jen v pásmech po 5 bodech; detail otázek (špatné odpovědi, matice záměn) jen při ≥ 5 prvních pokusech, text otevřené odpovědi jen od 2 studentů; rozlišovací schopnost od 10 studentů; **bez prahu** (i z jednoho studenta): přehled kvízu, úspěšnost a podíl nezodpovězených u otázek a problémové oblasti modelu – jsou to výsledky kvízů, které vlastník vidí i jednotlivě (R77); nikdy, co jednotlivec četl nebo prohlížel |
| Správce | všechny agregace, export pro výzkum | export auditovaný, překlíčovaný (pseudonymy i id statementů), jen správce, který ho spustil, ho stáhne |
| Správce (stránka Souhrn užívání) | anonymní počty za 12 měsíců pro vedení, i z výsledků kvízů a posledních přihlášení (#1061) | počty lidí a pokusů zaokrouhlené na desítky a od 10; neúplná ochrana (AN-071…AN-073) |
| Nikdo | aktivita konkrétního studenta (co četl, jak dlouho) | taková operace v aplikaci neexistuje (zbytková rizika agregací viz Rizika) |

Studenti s námitkou se do žádné agregace analytiky učení nezapočítají a **export pro výzkum** neobsahuje žádný jejich záznam (AN-052). Dotazy nad surovými záznamy je vynechají při každém volání;
uložené měsíční souhrny se po podané námitce přepočítají (námitka zařadí běh souhrnu do fronty workeru, nikdy ne
v požadavku, a sdílí ho s denním během – v celém clusteru běží nebo čeká nejvýš jeden; každý běh přepočítá uzavřený
měsíc, jehož souhrn ještě neviděl nejnovější platnou námitku). Přepočítat jde
jen měsíce, jejichž surové záznamy ještě drží retence (13 měsíců): souhrn staršího měsíce už nejde spočítat znovu
a zůstává, jak je – jsou to jen počty bez pseudonymu za skupiny aspoň pěti studentů. U nejstaršího, retencí už
zčásti smazaného měsíce přepočet započítá jen záznamy, které zbyly. Zpětvzetí námitky souhrny nepřepočítává.

## Heatmapa výběrů

Návrh pro pověřence (Po v1, [ADR 0009](adr/0009-po-v1.md) R90, #326; AN-066…AN-069). Vlastník modelu a správce vidí
v detailu modelu, **kam studenti na textuře klikali**: mřížku 32 × 32 nad obrázkem textury a tabulku buněk (nejdřív
20 s nejvyšším pásmem, tlačítkem všechny). Zdroj jsou záznamy T2 `area-select` (souřadnice kliknutí zaokrouhlené na 1/256 textury, R81), nic nového se
nesbírá.

- **Práh k ≥ 5 na buňku na serveru:** buňka se vrátí jen při ≥ 5 různých studentech bez námitky (jeden student s deseti
  kliknutími je jeden); počet studentů celé textury je pod 5 `null` (i nula, jako dosah kapitoly, R91). Studenti
  s námitkou se nezapočtou vůbec.
- **Jen aktuální verze textury:** počítají se výběry aktuální verze modelu; po každé změně modelu (i jen názvu) začíná
  heatmapa od nuly (AN-069). Totéž platí pro nastavení nebo smazání anatomické orientace (MOD-034, PV-14): je to úprava
  modelu, zvýší verzi a heatmapu vynuluje. Produktový follow-up: vést verzi geometrie a masky zvlášť, aby úprava názvu mapu
  nemazala (a vlastník ji nemohl vynulovat, kdy chce).
- **Denní uzávěrka:** počítají se jen výběry, které server uložil před půlnocí dnešního dne (Europe/Prague). Odpověď se
  během dne nemění (ani její `ETag`, `Cache-Control: private, no-store`); dnešní výběry se ukážou zítra, smíchané
  s výběry všech ostatních toho dne. Z času odpověď nese jen datum posledního započteného dne.
- **Pásma místo počtů:** počet studentů buňky i celé textury jen jako `5-9`, `10-19`, `20-49`, `50+`; přesný počet
  server nevrátí ani pořadím (buňky jsou podle pásma, pak podle polohy). Student navíc se projeví jen tím, že buňka
  nebo textura překročí hranici pásma.
- **Jen detail modelu:** výběry v přehrávači kvízu se nezapočtou; kontext kvízu je odložený (`400 PLANNED`), protože
  vlastník kvízu zná čas každého pokusu (R49) a heatmapa po pokusu by ukázala průzkumná kliknutí toho studenta.
- **Žádný čas, pořadí ani souřadnice jednotlivce:** odpověď nese jen buňky a pásma; oblast buňky dopočítá prohlížeč
  vlastníka z obrázku masky, server masku nečte.
- **Bez filtrů:** heatmapa nemá filtr skupiny, kurzu, pokusu ani období – dva dotazy lišící se jedním studentem by
  jeho výběry prozradily (rozdílový útok, DEVCR-PV-5 MAJOR-1). Čas je ale filtr, který vlastník má vždy (dotaz dnes
  a zítra); to řeší uzávěrka a pásma, ne nepřítomnost filtrů.
- **Zbytkové riziko:** viz Rizika („Zbytkové: heatmapa výběrů“).

## Práva studenta

- **Informace při prvním přihlášení:** krátké upozornění na Přehledu řekne, co se o učení ukládá, kdo to vidí a že
  student může podat námitku, s odkazem na ni (AN-070); nežádá souhlas a nic neblokuje.
- **Informace a přístup (čl. 13–15):** v profilu „Data o mém učení“ vidí kategorie a počty svých záznamů, retenci
  a stav sběru (AN-8); odstavec na stránce Informace (text schvaluje #136).
- **Námitka (čl. 21):** přepínačem v profilu („Data o mém učení“). Od té chvíle se z jeho prohlížeče nic neposílá a
  server nic nepřijme, a student se **vynechá ze všech agregací celý** (i se staršími záznamy) **i z exportu pro výzkum** (export, který už běží nebo byl stažen, to nezmění – platí
  od dalšího exportu). Námitku jde vzít zpět;
  záznam o námitce se tím smaže (drží se jen po dobu námitky) a změna se zapíše do auditu (`analytics.objection`,
  bez pseudonymu). Sběrač v téže kartě přestane posílat hned, bez obnovení stránky; jiná už otevřená karta může do
  obnovení dávky posílat dál, ale server je od studenta s námitkou nepřijme (ověřuje ji při každém příjmu). Otázka pro
  pověřence: má námitka zastavit i T1 (server), nebo jen T2 a agregace? Dnes: T1 se dál zapisuje, ale do ničeho se
  nezapočítá; po rozhodnutí jde T1 při námitce také vypnout.
- **Výmaz (čl. 17):** výmaz osobních dat (port `erase`, spouští #110) smaže záznamy, námitku i čekající záznamy
  v outboxu (AN-004). Měsíční souhrny zůstávají, protože nejsou osobní.
- **Kopie dat (čl. 15, 20):** v aplikaci není; plní ji správce ručně jako u ostatních dat (#110, F22).

## Rizika a etika

| Riziko | Opatření |
|---|---|
| Učitel čte agregace jako hodnocení studentů | žádná aktivita jednotlivce, texty v UI „trend skupiny, ne hodnocení studenta“ |
| Odvození jednotlivce z malé skupiny | u souhrnů z čtení a prohlížení práh k ≥ 5 na serveru (ne v UI; souhrny z výsledků kvízů ho nemají, viz Kdo co vidí); „studium a výsledek“ jen když mají obě porovnávané skupiny ≥ 5 studentů – to brání malým skupinám, ale **samo nestačí**: učitel zná jednotlivé výsledky svého kvízu a z přesného průměru podskupiny by dopočítal, kdo do ní patří; proto se průměry podskupin (a průměr kvízu, který student vidí vedle svého výsledku) vracejí jen v pásmech po 5 bodech; dosah podkapitoly bez počtu, když je na kterékoli straně (dočetli/nedočetli, otevřeli/neotevřeli) méně než 5 studentů |
| **Zbytkové:** rozdílové útoky | učitel vidí první pokusy svého kvízu jednotlivě (R49); kombinací agregací, dotazů v různém čase nebo znalosti malé skupiny může o jednotlivci něco odvodit (např. u dosahu může být rozdíl `opened − completed` mezi 1 a 4 – „otevřeli a nedočetli“; opakovaný dotaz po čase ukáže, že přibyl jeden čtenář; pod 5 čtenáři se počet nevrací vůbec, ani nula – R91). Přijato jako zbytkové riziko; zpřísnění (pásma, šum) je otázka pro pověřence |
| Diferencování filtrem skupiny (#229) | učitel si skupiny skládá sám, takže dvě skupiny lišící se jedním studentem by u „studia a výsledku“ prozradily, zda ten student dočetl kapitolu. Znovu otevřeno u #229 (ADR 0008 R77) a **uzavřeno bez filtru**: dopad studia je vždy za celý kvíz, filtr skupiny a kurzu mají jen výsledky a přehled kvízu, které vlastník vidí jednotlivě (R49; ADR 0009 R87 dodatek PV-5) |
| **Zbytkové:** heatmapa výběrů | Revize #326 (DEVCR-PV-9 MAJOR-1) ukázala, že s přesnými počty dal dotaz před a po sezení jednoho studenta přesně jeho buňky a vlastník si mohl úpravou modelu (nová verze) kdykoli začít čisté okno; v kontextu kvízu, kde zná čas každého pokusu (R49), by šlo o přesné přiřazení i průzkumných kliknutí. Opatření: denní uzávěrka (jen výběry před dnešní půlnocí Europe/Prague), pásma 5-9/10-19/20-49/50+ místo počtů, kontext kvízu odložen. **Co zůstává:** vlastník si úpravou modelu mapu vynuluje a druhý den vidí, které buňky toho dne dosáhly pásma ≥ 5; jednoho studenta samotného nevidí nikdy, ale přechod buňky nebo textury přes hranici pásma (4 → 5, 9 → 10, 19 → 20, 49 → 50) v den, kdy ví, že pracoval jediný student, tomu studentovi přisoudí všechny buňky, které toho dne přešly hranici. Přechod si vlastník může i připravit: po vynulování a dni, kdy klikali právě 4 známí studenti, ukáže den s jediným studentem všechny buňky, kde klikl stejně jako oni, tedy často většinu jeho stopy (sonda DEVCR-PV-9 P7). Buňka v témže pásmu jako celá textura naznačuje, že tam klikla většina. Zpětvzetí námitky studenta zpětně započte (může posunout pásmo). Přijato jako zbytkové riziko (rozhodnutí uživatele 12/2026); další zpřísnění (nenulovat mapu při změně názvu či popisu, buňky ukázat až od 10 studentů textury, šum, delší uzávěrka) je otázka pro pověřence |
| Re-identifikace pseudonymu | pseudonymizace, ne anonymizace: s přístupem k DB jde spojit s osobou (viz Pseudonymizace); export překlíčovaný i s id statementů odvozenými z klíče exportu, čas jen na hodinu, doby na sekundy, bez pořadí pokusu a času odpovědí – **zbývá**: kdo čte výsledky kvízů (provozovatel, záloha), přiřadí podle hodiny, skóre a doby pokus téměř jednoznačně v jakkoli velké skupině a s ním všechny řádky studenta; exporty s překrytím jdou spárovat; export je pseudonymní osobní údaj; souhrny bez pseudonymu |
| Doporučení nebo export prozradí klíč kvízu | název oblasti jen u kvízu se zobrazením správných odpovědí; export klíč (správné odpovědi) neobsahuje, jen zda byla odpověď správně |
| Podvržené údaje z prohlížeče | identita jen z tokenu, server přijme jen tři druhy událostí, ořízne hodnoty, čte jen objekty, ke kterým má student přístup; T2 je orientační |
| Volný text studentů | do záznamu se nedává; v přehledu učitele jen text, který napsali aspoň 2 studenti, max. 5 a 100 znaků |
| Zahlcení | limity dávky (20 událostí, 8 kB), 120 událostí/min na studenta, 6 000/min na server |
| Sdílený počítač | T2 se drží jen v paměti prohlížeče, nic se neukládá do zařízení |

## Metriky úspěchu (#105, R83)

Počítají se z agregací této fáze (bez nových údajů o studentech) a slouží k vyhodnocení po semestru (#103, M4).
Dotazník spokojenosti se dělá **univerzitním formulářem mimo MISH** (žádná nová osobní data v aplikaci).

| Metrika | Definice | Zdroj | Cíl (k potvrzení) |
|---|---|---|---|
| Aktivní studenti za týden | počet různých pseudonymů s aspoň jedním záznamem T1 v kalendářním týdnu (bez námitek), za semestr jako trend | `analytics_statements` / měsíční souhrny | stabilní nebo rostoucí během semestru |
| Dosah kapitol | podíl podkapitol, které dočetlo ≥ 50 % studentů, kteří kapitolu otevřeli (kapitoly s ≥ 5 studenty) | dosah kapitoly (R75 bod 3) | ≥ 70 % podkapitol |
| Výsledky kvízů | průměr a trend prvních pokusů po kvízech; srovnání „četli kapitolu“ vs. „nečetli“ | přehled kvízu, studium a výsledek (R75) | čtenáři ≥ ostatní |
| Kvalita otázek | podíl kvízů (s ≥ 10 studenty), kde žádná otázka nemá rozlišovací schopnost pod 0 a úspěšnost pod 10 % | analýza otázek (T0) | ≥ 80 % kvízů |
| Využití doporučení | podíl studentů se slabým místem, kteří po doporučení otevřeli doporučenou kapitolu do 14 dní | T1 + Moje studium | sledovat (bez cíle v pilotu) |

Metriky počítá správce dotazem nad souhrny nebo z exportu (runbook, AN-9/AN-10); obrazovka pro ně ve fázi 3 není (Souhrn užívání, AN-071, je samostatný přehled počtů pro vedení).

## Otevřené otázky pro pověřence

1. Právní titul pro T0/T1 (předpoklad čl. 6(1)(e)) a pro T2.
2. Námitka vs. souhlas; má námitka zastavit i T1?
3. Retence surových záznamů (návrh 13 měsíců) a měsíčních souhrnů (návrh bez limitu, jen k ≥ 5).
4. Pseudonym v outboxu (R72): přijatelné s výmazem i v outboxu?
5. Export pro výzkum: kdo smí být příjemcem, dohoda o použití (včetně zákazu re-identifikace), je potřeba DPIA?
   Studenti s námitkou v exportu nejsou; námitka podaná po stažení souboru ale u výzkumníka nic nesmaže – má to
   řešit dohoda (výmaz na žádost), nebo stačí krátká doba souboru (24 h) a nové exporty bez nich?
   Export je pseudonymní, ne anonymní: kdo má přístup k výsledkům kvízů (provozovatel, záloha), přiřadí podle
   hodiny, skóre a doby v sekundách řádek k osobě téměř jednoznačně v jakkoli velké skupině, a tím všechny řádky
   téhož studenta (viz Pseudonymizace). Chrání jen proti příjemci bez přístupu k DB. Stačí to (s dohodou a DPIA),
   nebo má být export hrubší (doby na minuty, bez doby, den místo hodiny, zamíchané pořadí)?
6. Záznam o činnostech zpracování a případné DPIA (#110).
7. Znění odstavce na stránce Informace (#136).
8. Stačí zbytková ochrana agregací (k ≥ 5, potlačení u „studia a výsledku“ a dosahu), nebo chcete pásma či šum
   (dosah kapitoly pod 5 studentů už přesný počet nevrací, R91)? Přijatelné je, že záznamy jsou s přístupem k DB re-identifikovatelné
   (pseudonymizace, ne anonymizace)?
9. Námitka a export: export po námitce studenta vynechá, ale co bylo předáno dřív, zůstává u příjemce (export nese
   jen překlíčovaný pseudonym, příjemce studenta nenajde). Má dohoda o použití dat ukládat příjemci něco při námitce
   podané po předání?
10. Hlášení vedení (Souhrn užívání, AN-071): smí se k němu použít výsledky kvízů, učební záznamy a čas posledního
    přihlášeného požadavku (`lastSeen`), a má to stát v textu na stránce Informace?
