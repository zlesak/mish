# 0003 – Kurzy a přístup ke kapitolám

- **Stav:** přijato (body označené „k potvrzení“ jsou otevřené otázky matice oprávnění)
- **Datum:** 2026-11-27, doplněno 2026-11-28 o rozhodnutí M0 D1, D5–D8 ([přehled](README.md#rozhodnutí-m0)); dodatek
  2026-12-01 z [ADR 0007](0007-rozsireni-v11.md), dodatek 2026-12-13 z [ADR 0009](0009-po-v1.md)
- **Issue:** #119 (rozhodnutí v těle a komentáři), matice #111, vlastník #113
- **Navazuje na:** ADR [0001](0001-stack-v1.md) (modulární monolit, hranice modulů), #65 (role),
  #56 (výsledky pro učitele), #97 (zrušené přijaté riziko F16), #53 (pořadí kapitol),
  #120 (obrazovky, v1.1), #121 a #122 (Moodle, po v1), #11 / #35 (migrace – nebude, D8)

## Kontext

Starý systém nemá žádné omezení čtení: každou kapitolu i kvíz vidí každý přihlášený (AUTH-017).
Pro výuku více předmětů to nestačí: učitel potřebuje připravit kapitoly pro jednu skupinu studentů,
ostatním je skrýt a vidět výsledky „svých“ studentů. Validace roadmapy (F16) řešila výsledky
dočasně pravidlem „učitel vidí výsledky ke kvízům, které vlastní“ a chybějící kurz zapsala jako
přijaté riziko (#97). Uživatel rozhodl, že kurzy a přístup patří do datového modelu už v M0 (#119),
protože doplnění přístupu později by měnilo schéma kapitol a filtry všech výpisů.

Omezení:

- Obrazovky pro kurzy, skupiny a jemné zpřístupnění jsou až ve v1.1 (#120), synchronizace z Moodlu
  po v1 (#121). Model a kontrakt ale musí platit od první implementace modulu `chapters`.
- Moodle už přebírá zápisy ze STAGu, proto zdrojem skupin bude Moodle (LTI NRPS), ne STAG.
- Modulární monolit (ADR 0001): každý modul vlastní své kolekce, do cizí nesahá.
- Nový systém startuje bez dat starého systému (D8); žádná migrace obsahu ani zpřístupnění.

## Rozhodnutí

### Model

| Entita | Obsah | Modul |
|---|---|---|
| **Kurz** | název, popis, **seznam vlastníků** (`ownerIds`, učitelé), stav koncept / publikovaný, **seřazený seznam kapitol**; kapitola může být ve více kurzech a nekopíruje se | `courses`, `docs/api/course.yaml` |
| **Skupina** | název, členové (`sub`), **zdroj** `manual` nebo `moodle` (+ LTI `platformIssuer`, `deploymentId`, `contextId`), vlastník | `courses` |
| **Zápis** | student nebo skupina ↔ kurz | `courses` |
| **Zpřístupnění kapitoly** | kapitola → student / skupina / všichni přihlášení, volitelně od–do; původ `direct` nebo `course` (zděděné) | `chapters`, `docs/api/chapter.yaml` |
| **Zpřístupnění kurzu** | kurz → student / skupina / všichni přihlášení, od–do; rozepisuje se na zděděná zpřístupnění kapitol | `courses` |

**Vlastník (D6).** Kapitola, model a kvíz mají samostatné pole `ownerId`; podle něj (u kurzu podle
`ownerIds`) se rozhoduje o oprávnění. `creatorId` zůstává historický autor pro zobrazení a audit.
Nový obsah má `ownerId = creatorId`; změna vlastníka (#113, jen správce) mění jen `ownerId`.

### Pravidla přístupu

1. **Oprávnění se váže ke kapitole.** Student smí číst kapitolu, když je publikovaná a existuje
   **platné zpřístupnění** kapitoly pro něj, pro skupinu, jejímž je členem, nebo pro všechny
   přihlášené. Výsledný přístup je sjednocení všech zpřístupnění kapitoly (CRS-002).
2. **Platnost od–do** je uzavřený interval; chybějící mez = bez omezení (CRS-003). *Uzavřený interval
   je návrh podle filtrů `createdFrom`/`createdTo` (k potvrzení).*
3. **Publikování kapitoly samo založí zpřístupnění „všem přihlášeným“** (D5, CRS-013), pokud ho
   kapitola ještě nemá. Bez dalšího nastavení je tak publikovaná kapitola vidět všem jako dnes;
   jemnější zpřístupnění (studenti, skupiny, od–do, odebrání automatického) přijde s obrazovkami
   ve v1.1 (#120), do té doby jen přes API. Zrušení publikování zpřístupnění nemaže, koncept ale
   student nevidí (pravidlo 1).
   *Upřesnění (#248, CRS-023, 2. 12. 2026):* učitel může při publikování zvolit „jen vybraným skupinám
   a studentům“ (volitelně od–do); pak automatické zpřístupnění nevznikne a zvolená vzniknou týmž
   zápisem, který kapitolu publikuje. Výchozí volba zůstává „všem přihlášeným“.
4. **Kapitola nemusí být v žádném kurzu.** Koncept a kapitolu bez zpřístupnění vidí vlastník a
   správce (CRS-001); student dostane **404** (D7), neprozradí se existence. Zda ji vidí i ostatní
   učitelé, je otázka Q10 (k potvrzení; do rozhodnutí ne). Cizí kapitolu upravuje, publikuje a maže
   jen vlastník a správce (D1).
5. **Kurz oprávnění nenese.** Je seskupení, pořadí kapitol a navigace („Další kapitola“, #53).
   Zpřístupnění kurzu se při uložení **rozepíše** na zděděná zpřístupnění jeho kapitol; kapitola
   přidaná do kurzu je dostane, odebraná je ztratí, zrušení zpřístupnění kurzu nebo smazání kurzu
   zruší zděděná (CRS-005). Zděděné zpřístupnění nejde zrušit u kapitoly (`409 GRANT_INHERITED`).
   Zda se rozepisuje i na cizí kapitoly v kurzu, je Q13 (k potvrzení).
6. **Student vidí kurz**, když je publikovaný a má přístup aspoň k jedné jeho kapitole; nepřístupné
   kapitoly kurzu nevidí, nepřístupný kurz je pro něj 404 (CRS-006, D7).
7. **Kvíz dědí viditelnost z kapitoly** (CRS-007), i pro učitele, který kvíz nevlastní (do rozhodnutí
   Q10). Kvíz bez kapitoly (QZ-004) je Q11 (k potvrzení).
8. **Zápis přístup nedává.** Slouží pro „Moje kurzy“, pro výsledky učitele a jako vstup hromadného
   zpřístupnění.
9. **Výsledky:** učitel vidí výsledky studentů zapsaných (přímo nebo přes skupinu) v kurzu, který
   vlastní (CRS-010, #56). Nahrazuje pravidlo F16; přijaté riziko v #97 je zrušené. Zda jen u kvízů
   z kapitol kurzu, je Q12 (návrh: ano).
10. **Moodle:** role Instructor z LTI nedává globální `teacher` (#121); skupinu se zdrojem `moodle`
    nejde ručně měnit (`409 GROUP_SYNCED`), mění ji jen synchronizace (CRS-008, CRS-009).
11. **Kdo spravuje:** kurzy, skupiny, zápisy a zpřístupnění spravují jejich vlastníci a správce;
    jiný učitel ne. Detail buněk je v [`docs/security/permissions.yaml`](../security/permissions.yaml).
12. **Bez migrace (D8):** nový systém začíná prázdný, takže žádný obsah nedědí zpřístupnění ze
    starého systému; pravidlo CRS-011 (migrace dá kapitolám zpřístupnění všem) je zrušené.

### Umístění v modulech

Názvy modulů podle glosáře („Moduly a remoty“: množné číslo jako cesta API, `chapters`, `courses`). Zpřístupnění kapitol drží modul `chapters`, protože kontrolu přístupu a
filtr výpisů a hledání musí dělat nad svými daty (ADR 0001, pravidlo 2). Kurzy, skupiny a zápisy jsou
nový modul `courses`: kurz má vlastní životní cyklus (vlastníci, stav, verze) a skupiny budou mít
externí zdroj (#121). Rozepsání zpřístupnění kurzu jde přes outbox (`CourseAccessGranted`,
`CourseChaptersChanged`, `CourseAccessRevoked` → modul `chapters`); členství uživatele ve skupinách
čte modul `chapters` synchronně přes veřejné API modulu `courses` (ADR 0001, pravidlo 3 dovoluje
synchronní čtení).

## Zvažované varianty

### A. Oprávnění na kurzu (kapitola dědí z kurzu) — nezvoleno

Jednodušší správa („zapíšu skupinu do kurzu a hotovo“), ale kapitola mimo kurz by nešla nikomu
zpřístupnit, kapitola ve dvou kurzech by měla dva zdroje pravdy a odebrání z kurzu by tiše měnilo
přístup. Uživatel rozhodl pro vazbu na kapitolu (#119, komentář). Pohodlí varianty A zachovává
hromadné zpřístupnění kurzu, které se rozepíše.

### B. Kurz jako kopie kapitol — nezvoleno

Každý kurz by měl vlastní kopie kapitol. Odpadá sdílení přístupu, ale oprava chyby v kapitole by se
musela dělat v každé kopii a výsledky by se dělily podle kopií. #119 výslovně: kapitola se nekopíruje.

### C. Skupiny přímo ze STAGu — odloženo

Moodle už zápisy ze STAGu přebírá a LTI NRPS je standard; přímé napojení na STAG jen pokud Moodle
nepůjde (#121).

### D. Přístup jen v UI (skrývání) — zamítnuto

Skrytí v UI není ochrana; rozhoduje server (AUTH-012) a výpisy filtrují na serveru.

### E. Nová kapitola ve v1 bez zpřístupnění, jen přes API — zamítnuto (D5)

Bez obrazovek (#120 je v1.1) by student novou kapitolu neviděl, dokud ji někdo nezpřístupní voláním
API. Automatické zpřístupnění „všem přihlášeným“ při publikování drží chování starého systému.

## Důsledky

- Každý výpis a hledání kapitol, kvízů a kurzů filtruje podle přístupu na serveru; index hledání
  musí umět filtr podle zpřístupnění (#24, #74).
- Matice oprávnění dostala objekty `course`, `group`, `enrollment`, `access-grant` a nové podmínky
  (`access-grant`, `chapter-access`, `course-owner`, `course-teacher`, …); vlastnictví je `ownerId`.
- Čtení kapitoly je dražší (sjednocení zpřístupnění + skupiny uživatele). Odhad zátěže patří do
  NFR (#112); předpoklad: desítky skupin na uživatele, stovky zpřístupnění na kapitolu.
- Smazání kurzu odebere studentům přístup ke kapitolám, které měli jen přes kurz. UI (#120) to musí
  říct v dialogu dopadů.
- Odchod ze skupiny (ručně nebo synchronizací) okamžitě ukončí přístup přes skupinu; výsledky zůstanou
  (#110, #121).
- **Ve v1 (bez obrazovek #120)** platí: publikovaná kapitola je díky automatickému zpřístupnění (D5)
  vidět všem přihlášeným jako dnes; koncept vidí jen vlastník a správce. Kurzy, skupiny a jemná
  zpřístupnění jdou ve v1 jen přes API.
- Automatické zpřístupnění je obyčejné přímé zpřístupnění: kdo chce kapitolu omezit, ve v1.1 ho
  odebere a přidá zpřístupnění skupině.

## Kdy rozhodnutí otevřít znovu

- Pilot (#103) ukáže, že učitelé zpřístupňují vždy jen celé kurzy → zvážit variantu A.
- Čtení kapitoly přes zpřístupnění překročí rozpočet latence z NFR (#112) → předpočítaná projekce
  přístupu na uživatele.
- Univerzitní IT nepovolí LTI NRPS (#121) → skupiny z Moodle Web Services nebo STAGu.
- Učitelé v pilotu omylem zveřejní kapitolu všem → výchozí automatické zpřístupnění (D5) přehodnotit.

## Zbývá

- Rozhodnout Q10–Q16 v [`docs/security/README.md`](../security/README.md).
- Pravidla CRS-001 až CRS-013 v [`docs/domain-rules.md`](../domain-rules.md) jako testy modulů
  `chapters` a `courses`.
- Vyhledání uživatele podle loginu / e-mailu pro přidání do skupiny (#120).
- Operace změny vlastníka (#113) nad `ownerId` v kontraktech tří modulů.
- Události mezi moduly v návrhu událostí (#3) a outboxu (#17).

## Odkazy

- #119, #120, #121, #122, #111, #113, #56, #97 (komentář o zrušení F16), #53, #47, #11, #35
- Rozhodnutí M0 ([přehled](README.md#rozhodnutí-m0)): [D1 v #111](https://github.com/zlesak/mish/issues/111#issuecomment-7230035144), [D5 v #119](https://github.com/zlesak/mish/issues/119#issuecomment-7230036734),
  [D6 v #113](https://github.com/zlesak/mish/issues/113#issuecomment-7230037028), [D7 v #119](https://github.com/zlesak/mish/issues/119#issuecomment-7230037321), [D8 v #11](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576)
- Validace roadmapy: F16
- `docs/api/course.yaml`, `docs/api/chapter.yaml` (`/chapters/{chapterId}/access-grants`, `state`)

## Dodatek v1.1 ([ADR 0007](0007-rozsireni-v11.md))

Text výše se nemění; v1.1 ho upřesňuje takto:

- **Skupiny bez kurzů (R60):** v1.1 implementuje jen ruční skupiny, zpřístupnění kapitoly skupině a zápis kódem;
  kurzy, zápisy do kurzů a hromadné zpřístupnění kurzem jsou po v1.1 (operace v `course.yaml` s
  `x-mish-status: planned`). Pravidla přístupu (oprávnění na kapitole) platí beze změny.
- **Q14 rozhodnuta, varianta B (R61):** učitel vidí jen své skupiny, cizí skupina je pro něj `404`; správce všechny.
  Přidat do skupiny jde jen známého uživatele; vyhledání podle jména nebo loginu (`searchStudents`) splňuje bod
  „Vyhledání uživatele podle loginu“ v části Zbývá, e-mail MISH nemá.
- **Kód pro zápis patří skupině (R62),** ne kurzu: zápis do kurzu přístup nedává (pravidlo 8), takže kód má smysl jen
  u skupiny. Smazání skupiny odebere její zpřístupnění přes událost `GroupDeleted`.

## Dodatek Po v1 ([ADR 0009](0009-po-v1.md))

Text výše se nemění; Po v1 ho upřesňuje takto:

- **Štíhlé kurzy (R85):** PV-3 implementuje kurzy, seřazené kapitoly a zpřístupnění kurzu s rozpisem na zděděná
  zpřístupnění kapitol; Moje kurzy se odvodí z přístupu (publikované kurzy s aspoň jednou kapitolou, kterou student
  smí číst). **Zápisy do kurzů zůstávají `planned`** (zápis přístup nedává, pravidlo 8); kontrakt zápisů se nemění.
- **Q10 rozhodnuta pro kurzy, varianta A (R86):** učitel vidí všechny kurzy včetně konceptů, jako kapitoly (ADR 0005
  R35) a kvízy (ADR 0006 R49).
- **Q13 rozhodnuta, ne (R86):** zpřístupnění kurzu se rozepíše jen na kapitoly, které vlastní některý vlastník kurzu;
  zpřístupnění, které založil správce, na všechny kapitoly kurzu. Cizí kapitolu v kurzu zpřístupňuje její vlastník
  (D1); student ji na stránce kurzu nevidí, dokud k ní nemá přístup.
  *Upřesněno [ADR 0010](0010-spoluprace-na-kapitolach.md) R100 (18. 12. 2026), viz dodatek níže.*
- **Q15 rozhodnuta, ano (R86):** vlastník kurzu přidává a odebírá spoluvlastníky (najde je omezeným hledáním učitelů
  `searchTeachers`), posledního vlastníka odebrat nejde, každá změna se audituje.
- **Výsledky podle kurzu (R87):** jen filtr, který zužuje to, co učitel vidí (`quiz-owner`), a jen podle kurzu, který
  učitel vlastní (cizí kurz `403`, jinak by prozradil zpřístupnění a členství cizích skupin; zúženo 13. 12. 2026); Q12 a podmínka
  `course-teacher` zůstávají odložené.

## Dodatek ADR 0010 ([Spolupráce na kapitolách](0010-spoluprace-na-kapitolach.md))

Text výše se nemění; ADR 0010 (krok 1, #393) upřesňuje pravidlo 5 a Q13 takto:

- **Dosah zpřístupnění kurzu podle jeho zakladatele (R100):** zpřístupnění kurzu, které založil uživatel X, dosáhne na
  kapitolu kurzu, když X je správce (`createdByAdmin`), X kapitolu vlastní, nebo mu ji vlastník nasdílel (právo
  `share`, v kroku 2 i `edit`). Spoluvlastnictví kurzu samo dosah nerozšiřuje: „některý vlastník kurzu“ z dodatku Po v1
  nahrazuje „ten, kdo zpřístupnění založil“. Pravidlo se vyhodnocuje nad aktuálním vlastníkem a spolupracovníky
  kapitoly při každém přepočtu (CRS-035, CRS-037).
- **Do kurzu jen vlastní nebo sdílená kapitola (R101):** učitel přidá do kurzu kapitolu, kterou vlastní nebo na ní má
  právo; jinak `422 CHAPTER_NOT_SHARED`. Správce přidá jakoukoli (CRS-036). Kapitola, ke které právo zaniklo, v kurzu
  zůstává „Mimo zpřístupnění kurzu“ (R102, CRS-038).
- **Q13 zůstává „ne“** (vlastník kurzu nezpřístupní kapitolu bez souhlasu jejího vlastníka, D1); mění se jen, čí
  souhlas se počítá: vlastník kapitoly souhlasí tím, že je zakladatelem zpřístupnění, nebo že mu kapitolu nasdílel.
