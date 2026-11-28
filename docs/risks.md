# Registr rizik

Registr rizik nového systému MISH (epic #1, fáze #92, issue #97). Drží na jednom místě, co může projekt
nebo provoz ohrozit, co s tím děláme a kdo za to odpovídá. Je to živý dokument: mění se při každé revizi
(viz [Politika řízení rizik](#politika-řízení-rizik)) a každé nové riziko, které se objeví v issue nebo
při incidentu, se sem zapíše.

Proč v repu: rizika mají stejný životní cyklus jako kód a rozhodnutí (ADR). Změna registru prochází
pull requestem, takže je dohledatelné, kdo co a kdy přijal.

> **Otevřený bod (nelze vyřešit v repu):** bezpečnostní politika a požadavky univerzity / fakulty
> (IT oddělení) a vstup pověřence pro ochranu osobních údajů (DPO) **zatím nejsou zjištěné**.
> Registr a politika níže jsou proto návrh projektu; po získání politiky univerzity se s ní porovnají
> a upraví (stupnice, kdo smí rizika přijímat, lhůty revizí). Úkol zůstává otevřený v #97, osobní
> data řeší #110 (M4), licence #107 (M4).

Označení D1–D8 v registru odkazují na rozhodnutí M0 zapsaná v
[`docs/adr/README.md`](adr/README.md#rozhodnutí-m0) (každé s odkazem na komentář v příslušném issue).

## Stupnice

Dopad a pravděpodobnost mají tři stupně. Víc stupňů by při jednom vývojáři a bez historie incidentů
dávalo jen zdánlivou přesnost.

| Stupeň | Dopad | Pravděpodobnost |
|---|---|---|
| **V** (vysoký) | ztráta nebo únik dat studentů, nemožnost složit zkoušku / test, výpadek přes RTO (#93), porušení zákona | očekáváme, že nastane aspoň jednou za semestr nebo během projektu |
| **S** (střední) | omezení funkcí, ruční náprava, zpoždění milníku | může nastat během projektu |
| **N** (nízký) | nepohodlí, kosmetika, náprava do dne bez dopadu na studenty | nepravděpodobné |

**Stav:** `otevřené` (opatření zatím nejsou hotová) · `zmírňované` (část opatření hotová) ·
`přijaté` (vědomě neřešíme dál, podepsáno vlastníkem, viz politika) · `uzavřené` (riziko zaniklo).

**Vlastník** je role, ne jméno, aby registr přežil změnu lidí. Dnes všechny role zastává jeden člověk
(vývojář a vlastník projektu, repo `zlesak`); to je samo o sobě riziko R-01.

## Registr

Data revize jsou návrh do dalšího semestrálního přezkumu; konkrétní den se doplní podle harmonogramu
semestru (pilot ani přepnutí nesmí padnout do zkouškového období, epic #1).

| ID | Riziko | Dopad | Pravd. | Opatření | Vlastník | Stav | Revize |
|---|---|---|---|---|---|---|---|
| R-01 | **Bus factor = 1.** Celý systém zná a spravuje jeden vývojář; při jeho nedostupnosti nikdo neumí obnovit provoz ani nasadit opravu. | V | V | Ve v1 jen ~6 nasaditelných komponent místo ~14 (#5). Provozní dokumentace a runbooky (obnova #93, nasazení a návrat #101). Předávací postup a **druhý správce s přístupy** k serveru, Keycloaku, zálohám a tajemstvím (#97). Rozhodnutí v ADR, ne v hlavě. | vlastník projektu | otevřené | 2027-02 (návrh) |
| R-02 | **Ztráta dat** (obsah, modely v GridFS, výsledky, uživatelé v Keycloaku). Ve starém systému jen ruční tar běžícího volume bez ověřené obnovy a bez zálohy Keycloaku (#92); nový systém začíná s prázdnou databází (D8), riziko se týká dat vzniklých v něm. | V | S | Konzistentní zálohy Mongo včetně GridFS a PostgreSQL Keycloaku, šifrované, mimo server, 3-2-1 (#93). **Zkouška obnovy** před přepnutím a jednou za semestr. Alert při nepovedené záloze. | provozovatel / správce | otevřené | 2027-02 (návrh) |
| R-03 | **Únik výsledků studentů** (osobní údaje): cizí výsledek přes API, logy, staging s ostrými daty, zálohy. | V | S | Student vidí jen své výsledky (AUTH-014), učitel jen výsledky studentů svého kurzu (#119, #56, #111). Matice oprávnění s testem každé buňky (#111). Logy bez obsahu, jen `sub` (AUD-003, AUD-007). Anonymizovaná data na stagingu (#100). Šifrované zálohy (#93). Analýza hrozeb ([`docs/security/threat-model.md`](security/threat-model.md)), ASVS L2 ([`docs/security/asvs-l2.md`](security/asvs-l2.md)), skenování (#94), penetrační test (M5, #94, před přepnutím #37). Doby uchování a výmaz s DPO (#110, M4). | vlastník projektu + DPO | otevřené | 2027-02 (návrh) |
| R-04 | **Výpadek v době zkoušek / testů.** Jeden VM bez redundance (#99); výpadek během časovaného kvízu znamená nedokončený pokus. | V | S | Žádné nasazení ani údržba ve zkouškovém období a během ohlášených testů (návrh pravidla do #101). Monitoring a alerty (#92), RTO z #93 (návrh 4 h) a čísla dostupnosti z #112. Chybové stránky a chování při výpadku (#64). Dohoda s provozovatelem o údržbě a kontaktech (#114, M4). | provozovatel / správce | otevřené | 2027-02 (návrh) |
| R-05 | **Ztráta odevzdání na hraně termínu.** Server odmítne vše po termínu bez tolerance (ASM-018); automatické odeslání při pomalém spojení může dorazit pozdě a výsledek se ztratí (katalog, otevřená otázka 2; zlesak/mishappfrontend#99). | S | S | Rozhodnout toleranci termínu (#69) před řezem Assessment (#27); e2e na pozdní automatické odeslání. Offline odevzdání až ve v1.1 (#64, #87). | vlastník projektu | otevřené | s řezem #27 |
| R-06 | **Zranitelné závislosti** (npm ekosystém, base image, Keycloak 21.1.1 ve starém systému). | S | V | SBOM a skenování závislostí a image v CI, ASVS (#94). Pravidelné aktualizace v rámci vydávání (#101). Méně komponent ve v1 (#5). | vývojář | otevřené | 2027-02 (návrh) |
| R-07 | **Škodlivý soubor** v nahraném modelu, textuře, CSV nebo importovaném archivu (malware, ZIP bomba, SVG/HTML se skriptem). | V | S | clamd přímým voláním jako krok `VIRUS_SCAN` dlouhé operace zpracování modelu (nahrání vrací 202); nezkontrolovaný soubor se nikdy nepoužije (#86, #5, [rozhodnutí D3](https://github.com/zlesak/mish/issues/86#issuecomment-7230035860)). Bezpečné zpracování archivů a vloženého obsahu (#115, validace F31). Stahování jako `attachment` (FILE-018) a enkódovaný název souboru. Ručně znovu nahraný obsah ze starého systému prochází stejnou kontrolou ([`docs/data-migration.md`](data-migration.md)). | vývojář | otevřené | 2027-02 (návrh) |
| R-08 | **Nedostupný Keycloak** (nebo později univerzitní IdP): nikdo se nepřihlásí, celý systém stojí. | V | S | Keycloak + PostgreSQL ve stejném compose s health checkem a monitoringem (#92). Záloha databáze Keycloaku a exportu realmu (#93). Při napojení univerzitní identity (#100) dohodnout s IT dostupnost IdP a kontakt; Keycloak jako broker, aby výpadek IdP neznamenal ztrátu účtů. | provozovatel / správce | otevřené | 2027-02 (návrh) |
| R-09 | ~~**Přijaté riziko (validace F16): ve v1 není entita „kurz“.**~~ **Zrušeno 27. 11. 2026.** Původně: učitel vidí výsledky ke kvízům, které vlastní; u sdíleného kvízu vidí všichni spoluvlastníci všechny výsledky. | – | – | Riziko zaniklo změnou rozsahu: kurzy, skupiny a zpřístupnění kapitol jsou v datovém modelu, kontraktech a oprávněních od M0 (#119), obrazovky ve v1.1 (#120); učitel vidí výsledky studentů svého kurzu (#56). Zrušení přijetí: komentář v #97. Nová rizika, která kurzy přinášejí: R-19, R-20, R-21. | vlastník projektu | uzavřené (nahrazeno #119) | – |
| R-10 | **Vendor lock-in**: Keycloak, MongoDB + GridFS, hosting (univerzitní IT / CESNET / komerční cloud, #99). | S | N | Standardy místo proprietárních API: OIDC (aplikace čte jen claimy tokenu, AUTH-001/003), docker compose (#5), OpenAPI kontrakty. Data exportovatelná běžnými nástroji (`mongodump`, export realmu). Kritérium „umístění dat v EU“ a náklady v ADR hostingu (#99). | vlastník projektu | otevřené | s ADR #99 |
| R-11 | ~~**Migrace dat ztratí vlastnictví obsahu nebo poškodí kvízy** (validace F10, F11): nový realm s jinými `sub` (AUTH-003), staré konvence indexů (DATA-004), nečitelné typové aliasy (DATA-001…003, zlesak/mishappfrontend#96).~~ **Uzavřeno 28. 11. 2026:** produkční data starého systému nejsou, data se nepřevádějí a nový systém začíná s prázdnou databází ([rozhodnutí D8](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576), [`docs/data-migration.md`](data-migration.md)). Z rizika zbývá jen čtení po restartu (DATA-001/002) jako požadavek řezů #26, #27. | – | – | – | vývojář | uzavřené (D8) | – |
| R-12 | **Pohyblivý cíl a rozsah v1** (validace F22, epic): 85 ze 110 issues má štítek v1, mnoho funkcí nad paritu; přepis se nedokončí. | V | V | Ve v1 parita, opravené chyby a legislativní minimum; rozšíření do milníku v1.1 (validace F22). Starý systém zmrazen (#10). Kurzy (#119) zvětšují rozsah: ve v1 jen datový model, kontrakty a oprávnění, obrazovky ve v1.1 (#120), synchronizace z Moodlu po v1 (#121). Mikrofrontendy přes Module Federation už ve v1 (změna #5, 27. 11. 2026) přidávají práci na platformě v M1 (shell, remoty, sdílené singletony), viz R-22. Řez je hotový až se zelenými e2e, axe a perf testy. | vlastník projektu | zmírňované | každý milník |
| R-13 | **Nejistý hosting a provozovatel** (validace §3: „nejméně jistý článek je #99, třetí strana“); bez stagingu se zastaví M1. | V | S | V M0 jen ADR s kandidáty, výchozí docker compose na jednom VM (#99, rozhodnutí 27. 11. 2026); staging lze zřídit podle ADR. Dohoda a SLA v M4 (#114). | vlastník projektu | zmírňované | s ADR #99 |
| R-14 | **Regrese přístupnosti** (WCAG 2.2 AA): přepis UI se nepřenese sám (epic, rizika). | S | S | Axe sweep bez `serious`/`critical` je podmínka hotovosti každého řezu; `@mish/ui` s tokeny a kontrasty; prohlášení o přístupnosti (#39). | vývojář | otevřené | každý řez |
| R-15 | **Nefunkční staré odkazy** z kurzů v Moodle po přepnutí (validace F12). Bez migrace (D8) staré ID v novém systému neexistují, takže odkaz na konkrétní kapitolu nebo kvíz přesměrovat nejde. | N | S | Zjistit, zda se staré odkazy vůbec používají (otázka Q-2 v [`docs/data-migration.md`](data-migration.md)); podle toho v #37 přesměrovat staré routy aspoň na výpisy a e2e na staré odkazy. Dopad i pravděpodobnost sníženy, protože produkční data a tedy ani ostré odkazy nejsou (D8). | vývojář | otevřené (přeformulováno po D8) | před přepnutím (#37) |
| R-16 | **Únik klíče odpovědí** přes REST API: dnes kapitola vrací své kvízy včetně `answers` (katalog, otevřená otázka 7); ve Vaadinu to nevadilo, v REST by to dostal student. | V | S | Kontrakt: kvízy kapitoly bez otázek a odpovědí; student dostane kvíz bez klíče (AUTH-013); test v řezech #25 a #26. | vývojář | otevřené | s řezy #25, #26 |
| R-17 | **Nevyřešená ochrana osobních údajů** (doby uchování, výmaz, záznam o činnostech zpracování) a s tím riziko, že nový systém drží data déle, než smí. Z migrace žádné osobní údaje nepřicházejí (D8). | V | S | Rozhodnout s DPO před pilotem (#110, M4). | vlastník projektu + DPO | otevřené | před pilotem (#103, M4) |
| R-18 | **Nejasná licence obsahu a 3D modelů** (#107): zobrazování nebo stahování modelů bez práv. | S | S | Inventura licencí modelů, které se mají ručně znovu nahrát ze starého systému (#107, M4); pole autor / zdroj / licence; potvrzení práv při nahrání. | vlastník projektu + univerzita | otevřené | před pilotem (#103, M4) |
| R-19 | **Chybně nastavené zpřístupnění kapitoly** (#119): kapitola nebo její kvízy (viditelnost se dědí) se zpřístupní komu nemají – např. „všem přihlášeným“ místo skupině, špatné datum od–do, zpřístupnění zděděné z kurzu, o kterém učitel neví; nebo naopak student o přístup přijde. | S | S | Výchozí stav bez zpřístupnění: kapitolu vidí jen vlastníci a správce (#119); student na nezpřístupněnou kapitolu nebo koncept dostane 404, které neprozradí existenci ([D7](https://github.com/zlesak/mish/issues/119#issuecomment-7230037321)). Ve v1 publikování automaticky vytvoří zpřístupnění „všem přihlášeným“ ([D5](https://github.com/zlesak/mish/issues/119#issuecomment-7230036734), chování jako dnes); jemnější zpřístupnění až s obrazovkami ve v1.1 (#120), takže učitel nesmí počítat s omezeným přístupem k publikované kapitole – upozornit v UI publikování. Výsledný přístup = sjednocení zpřístupnění, zděděná zpřístupnění viditelná v detailu kapitoly (#119, #120). Podmínka čtení kapitoly v matici #111 s testem každé buňky; filtrování kapitol podle přístupu v kontraktech. Klíč odpovědí se studentovi nikdy neposílá bez ohledu na zpřístupnění (AUTH-013, R-16). **Návrh:** změny zpřístupnění do auditu. | vývojář | otevřené | s ADR #119, pak s řezy #25 a #120 |
| R-20 | **Synchronizace z Moodlu odebere přístup** (#121, po v1): chyba nebo prázdná odpověď NRPS vyprázdní skupinu a studenti ztratí přístup ke kapitolám, třeba těsně před testem; nebo odchod z kurzu v Moodlu nastane omylem. | S | S | Odchod z kurzu odebere jen členství ve skupině, výsledky zůstávají (#121, retence #110). Audit změn skupin (#121). **Návrh do #121:** neodebírat hromadně při prázdné nebo chybové odpovědi synchronizace a hlásit to správci; záloha přes Moodle Web Services (#121). Ruční skupiny zůstávají pro předměty bez Moodlu (#120). | vývojář | otevřené (po v1) | s ADR #121 |
| R-21 | **Chybné spárování identity z LTI** (#121, po v1): uživatel přicházející z Moodlu dostane druhý účet (ztratí vlastnictví a výsledky), nebo je spárován s cizím účtem; role „Instructor“ z Moodlu by mohla eskalovat na `teacher`. | V | N | Párování podle univerzitního loginu (případně e-mailu) na tentýž účet jako při přímém přihlášení přes Keycloak; **nepárovaný účet se nezakládá potichu, ale nahlásí** (#121, #11, [`docs/data-migration.md`](data-migration.md#moodle-lti-odkaz-ne-migrace)). Role z Moodlu platí jen pro danou skupinu, globální `teacher` nedává (#121, #65, #111). Testy párování a neeskalace rolí (#121). | vývojář | otevřené (po v1) | s ADR #121 |
| R-22 | **Složitost mikrofrontendů pro jednoho vývojáře** (změna #5, 27. 11. 2026: Module Federation už ve v1, shell + remote za každý řez, sdílené singletony `react`, `@mish/ui`, `@mish/3d-viewer` s Three.js, `@mish/i18n`, `@mish/auth`): rozjetí verzí sdílených singletonů mezi shellem a remoty, **Three.js načtené dvakrát** (dvě instance, nefunkční scéna, větší přenos), větší bundly a pomalejší načtení 3D scény proti rozpočtům z NFR (#112), obtížné ladění chyb přes hranice remotů. Zvyšuje i R-01. | S | S | Shell i remoty se **stavějí a nasazují společně** z monorepa jednou pipeline, s jednou verzí (#5); nezávislé verze až s druhým týmem. **V CI (#13):** kontrola, že sdílené singletony mají v shellu i remotech stejnou verzi a že Three.js je v sestavení jen jednou; rozpočty velikosti každého remotu a doby načtení scény podle #112 (porovnání s `e2e/threejs-canvas-perf.spec.ts`). **Prototyp shellu + 2 remotů se sdíleným `@mish/3d-viewer`** v #5 před M1, s měřením. Pro ladění: source mapy remotů a korelační ID v logu chyb z frontendu (#17, #18). | vývojář | otevřené | s prototypem #5, pak každý milník |
| R-23 | **Slabé nastavení realmu Keycloaku přejde do produkce.** Dnešní `infra/keycloak/realm-mish.json` je vývojový: bez politiky hesel (`passwordPolicy`), bez rotace refresh tokenu (`revokeRefreshToken`), klient `mish-e2e` s přihlášením heslem přes API (direct grant) a `mish-spa` s adresami přesměrování na `localhost`. V produkci by to dovolilo slabá hesla, delší zneužití ukradeného tokenu, obejití přihlašovací stránky (a s ní ochrany proti hádání hesel) a krádež autorizačního kódu přes podvržené přesměrování. | V | S | Produkční realm se generuje zvlášť: politika hesel (délka ≥ 12, kontrola proti uniklým heslům, bez pravidel složení; ASVS 2.1.x), `revokeRefreshToken: true`, bez `mish-e2e` a seed uživatelů, `redirectUris` / `webOrigins` jen přesná adresa aplikace; release skript tyto vlastnosti ověří a jinak nasazení zastaví. Hrozby [T-B5-01, T-B5-03, T-B5-04, T-B5-05](security/threat-model.md#b5--app--prohlížeč--keycloak). | vývojář | otevřené | M1 (pravidla realmu #94, #100), kontrola v release skriptu #101 |
| R-24 | **Nešifrovaná a neautentizovaná vnitřní síť compose.** Mezi nginx → app a app → clamd neběží TLS ani autentizace, app → Mongo jen heslo (SCRAM) bez TLS (ASVS 1.2.2, 1.9.x, 2.10.1, 9.2.2). Kdo získá přístup do vnitřní sítě nebo na VM, čte a mění provoz mezi komponentami. | S | N | Všechny komponenty na jednom VM v síti compose bez publikovaných portů, jen nginx venku ([T-B2-01](security/threat-model.md#b2--nginx--app)); kontejnery bez roota a s read-only FS ([T-X-02](security/threat-model.md#napříč-hranicemi)); TLS na hranici s internetem a u odesílání logů a záloh mimo VM. Zbytek je navržený k přijetí, viz [Přijatá rizika](#přijatá-rizika). | vývojář | přijaté (čeká na podpis) | při rozdělení komponent na více strojů nebo přechodu na k8s |

## Přijatá rizika

Přijaté riziko platí, až když ho vlastník podepíše (viz politika). Do té doby má v registru stav
„přijaté (čeká na podpis)“. Zrušené přijetí se nemaže, jen přeškrtne s důvodem.

K přijetí je navržené R-24 (čeká na podpis vlastníka); jediné dřívější přijaté riziko (R-09) bylo zrušeno změnou rozsahu.

| ID | Co se přijímá | Proč | Do kdy / kdy znovu otevřít | Podpis vlastníka (jméno, datum) |
|---|---|---|---|---|
| ~~R-09~~ | ~~Ve v1 žádná entita „kurz“; výsledky vidí vlastníci kvízu, u sdíleného kvízu všichni spoluvlastníci všechny výsledky.~~ | **Přijetí zrušeno 27. 11. 2026** (komentář v #97): kurzy jsou v modelu od M0 (#119), UI ve v1.1 (#120). Podpis už není potřeba; řádek zůstává kvůli dohledatelnosti. | – | – |
| R-24 | Ve v1 vnitřní síť docker compose bez TLS a bez vzájemné autentizace komponent (kromě hesla do Monga). | Všechny komponenty běží na jednom VM v izolované síti bez publikovaných portů; TLS a certifikáty uvnitř by pro jednoho vývojáře přidaly správu vnitřní CA a rotaci bez odpovídajícího snížení rizika (útočník na VM má i tajemství). Analýza hrozeb a ASVS ([odchylky](security/asvs-l2.md#souhrn-mezer)). | Znovu otevřít při rozdělení komponent na více strojů, přechodu na k8s, nebo pokud provozovatel (#114) vyžaduje šifrování uvnitř. | čeká na podpis |

## Politika řízení rizik

> **Schváleno** uživatelem 28. 11. 2026 (#97). Bezpečnostní politika univerzity a vstup pověřence pro ochranu osobních údajů zůstávají otevřeným bodem (návaznost na #110 v M4).

Politika projektu; po zjištění bezpečnostní politiky univerzity se s ní sladí (otevřený bod výše).

**Kdo rizika přijímá.**

- Riziko s dopadem **N** nebo **S** přijímá vlastník projektu.
- Riziko s dopadem **V**, které se týká osobních údajů nebo bezpečnosti, nemůže přijmout sám vývojář:
  **návrh** je, aby ho spolupodepsal garant za univerzitu / fakultu a u osobních údajů DPO. Kdo to
  konkrétně je, se určí podle politiky univerzity (otevřený bod, #97).
- Přijetí rizika neznamená „neřešit nic“: vždy se zapíše důvod, jaká zmírnění platí a kdy se riziko
  znovu otevře.

**Jak se podepisuje.** Přijaté riziko se zapíše do tabulky [Přijatá rizika](#přijatá-rizika) pull
requestem; podpis = jméno a datum v řádku, doplněné vlastníkem rizika (případně spolupodepisujícím)
a schválení toho pull requestu. Tím je podpis dohledatelný v historii repa. Pokud univerzita vyžaduje
listinný nebo jiný formální podpis, odkaz na něj se zapíše do stejného řádku.

**Revize.**

- **Jednou za semestr** (návrh: na začátku semestru, mimo zkouškové období): projít každý řádek, upravit
  dopad, pravděpodobnost, stav a datum revize, doplnit nová rizika z issues.
- **Po každém incidentu** (výpadek, ztráta dat, bezpečnostní událost): do týdne revize dotčených rizik,
  odkaz na postmortem, případně nové riziko.
- **U milníků:** před přepnutím provozu (#37) musí být registr zrevidovaný; přepnutí je podmíněné
  dokončením fáze #92 včetně registru rizik.
- Přijatá rizika se znovu otevírají v termínu uvedeném v tabulce nebo dřív, když se změní předpoklad,
  na kterém přijetí stálo.

**Nové riziko** může zapsat kdokoli (issue nebo pull request); ID se nepřečíslovávají, zaniklé riziko
zůstane ve stavu „uzavřené“.

## Bus factor (R-01): co je potřeba mít

Samostatně, protože jde o jedno ze dvou rizik s dopadem i pravděpodobností V (spolu s R-12) a jediné, které se nedá zmírnit kódem.
Úkoly vycházejí z #97:

- [ ] Provozní dokumentace: nasazení, návrat k předchozí verzi (#101), obnova ze zálohy krok za krokem (#93).
- [ ] Předávací postup: kde jsou tajemství, kdo má přístup k serveru, Keycloaku, DNS, zálohám a GitHubu.
- [ ] **Druhý správce s přístupy**, který si aspoň jednou vyzkoušel obnovu a nasazení podle dokumentace.
