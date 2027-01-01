# 0010 – Spolupráce na kapitolách

- **Stav:** přijato
- **Datum:** 2026-12-18
- **Issue:** #393 (krok 1 – právo `share` a pravidlo dosahu), #394 (krok 2 – právo `edit`); viz
  [Rozdělení do dvou kroků](#rozdělení-do-dvou-kroků)
- **Navazuje na:** ADR [0003](0003-kurzy-a-pristup.md) (pravidlo 5 – kurz oprávnění nenese; dodatek Po v1),
  [0005](0005-obsah-v1.md) (R32 výběr nového vlastníka, R35 učitel vidí všechny kapitoly), [0006](0006-kvizy-v1.md)
  (R49 výsledky vidí vlastník kvízu), [0009](0009-po-v1.md) (R85 štíhlé kurzy, **R86 Q13 ne / Q15 ano**, R92 historie
  verzí, R93 import do existující kapitoly), rozhodnutí M0 [D1, D6, D8](README.md#rozhodnutí-m0); otázka matice Q3

## Kontext

Kurz oprávnění nenese: jeho zpřístupnění se rozepíše na zděděná zpřístupnění kapitol kurzu (ADR 0003 pravidlo 5,
CRS-005). Aby vlastník kurzu nezpřístupnil cizí kapitolu, R86 (Q13 ne) omezilo rozpis na kapitoly, které vlastní
**některý vlastník kurzu**; zpřístupnění od správce dosáhne na všechny (CRS-026, `inheritedGrants` v
`apps/api/src/modules/chapters/course-grants.ts`). Zároveň R86 (Q15 ano) dovolilo vlastníkovi kurzu přidávat
spoluvlastníky.

Při práci s kurzy se ukázalo, že tyhle dvě volby spolu nesedí. Pravidlo rozpisu se ptá „vlastní kapitolu **některý**
vlastník kurzu?“, ne „vlastní ji **ten, kdo zpřístupnění založil**?“:

- Alice má kurz „Neuroanatomie“ zpřístupněný skupině `G`. Přidá Danu jako spoluvlastnici (Q15) a Dana do kurzu přidá
  svou kapitolu `ch-d`. Od té chvíle Alicino zpřístupnění `G` dosáhne i na `ch-d` – Dana nic nezpřístupnila, jen
  přijala spoluvlastnictví a přidala kapitolu.
- Obráceně: Alice přidá Danu do kurzu, ve kterém už Danina kapitola je (přidaná dřív jako cizí, s odznakem
  „Zpřístupňuje vlastník kapitoly“). Přidáním spoluvlastníka se Danina kapitola zpřístupní všem, komu Alice kurz
  zpřístupnila, a Dana o tom neví vůbec.

To porušuje princip, na kterém R86 stojí: **o tom, kdo kapitolu čte, rozhoduje její vlastník** (D1). Spoluvlastnictví
kurzu je důvěra ke správě kurzu (pořadí, texty, zpřístupnění), ne souhlas s tím, aby zpřístupnění ostatních
spoluvlastníků platila pro mé kapitoly.

Druhá strana téhož: učitelé jednoho pracoviště si obsah navzájem přebírají (R35), ale kapitolu kolegy dnes do svého
kurzu přidají jen jako „cizí“, na kterou jejich zpřístupnění kurzu nedosáhne. Kolega jim nemá jak říct „tuhle kapitolu
smíš používat ve svých kurzech“ – jediná cesta je udělat z nich spoluvlastníky kurzu, a tím vzniká problém výše. Na
společné psaní kapitoly (spoluautorství) MISH nemá nic: upravuje jen vlastník a správce (D1, Q3 předpoklad „jeden
vlastník“).

Aplikace nebyla nasazená a nemá data (D8): schéma kapitoly, kontrakty a pravidla rozpisu jdou změnit bez migrace a bez
zpětné kompatibility.

Když nerozhodneme: spoluvlastnictví kurzu dál tiše rozšiřuje dosah zpřístupnění na kapitoly, jejichž vlastník
nesouhlasil (T-B9-06 je ošetřené jen pro učitele, který spoluvlastníkem není).

## Rozhodnutí

| R | Otázka | Volba | Krok |
|---|---|---|---|
| R99 | Model práv ke kapitole | vlastník + seznam spolupracovníků s právem `share` nebo `edit`; právo čtení se nezavádí (R35) | 1 (`share`), 2 (`edit`) |
| R100 | Na které kapitoly dosáhne zpřístupnění kurzu | podle **zakladatele zpřístupnění**: správce → všechny; jinak kapitoly, které zakladatel vlastní nebo na nich má `share`/`edit`; spoluvlastnictví kurzu samo nic nerozšiřuje | 1 |
| R101 | Kterou kapitolu smí učitel přidat do kurzu | jen vlastní nebo sdílenou (`share`/`edit`); správce jakoukoli; odznak „cizí kapitola“ nahrazuje údaj o dosahu | 1 |
| R102 | Kapitola v kurzu, ke které právo zaniklo | zůstává v kurzu, zděděná zpřístupnění se přepočítají, UI ji označí „Mimo zpřístupnění kurzu“ | 1 |
| R103 | Správa spolupracovníků | vlastník kapitoly a správce; známý učitel; nejvýš 50; přepočet zděděných ve stejné transakci jako změna vlastníka; audit | 1 |
| R104 | Spoluvlastníci kurzu | dál spravují kurz (pořadí, texty, zpřístupnění, spoluvlastníky); každý přidává jen kapitoly, ke kterým má právo | 1 |
| R105 | Změna vlastníka kapitoly a spolupracovníci (krok 1) | spolupracovníci zůstávají, nový vlastník ze seznamu vypadne, předchozí vlastník nic automaticky nedostane | 1 (krok 2 viz O5) |
| R106 | Spoluautor (`edit`) | obsah, import do existující kapitoly, historie a obnova; zahrnuje `share`; podrobnosti O1–O6 | 2 |
| R107 | Modely a kvízy | zatím jeden vlastník (D6); spolupráce na nich je možné pozdější rozšíření | – |
| R108 | Data a migrace | `collaborators: [{ userId, right }]` na dokumentu kapitoly; bez migrace (D8) | 1, 2 |
| R109 | Postup a zápis | dva kroky; toto ADR + dodatky ADR 0003 a 0009; pravidla v prefixech `CRS`, `CH`, `SRC`, `AUD` | – |

### R99 – Model práv ke kapitole

- **Varianty:** a) **vlastník + spolupracovníci s právem `share` nebo `edit`** (`edit` zahrnuje `share`); b) plný
  model „rwx“ s právem čtení; c) více vlastníků kapitoly (`ownerIds` jako u kurzu).
- **Volba:** a.
- **Práva:**

  | Právo | Kdo | Co smí navíc proti ostatním učitelům |
  |---|---|---|
  | **vlastník** (`ownerId`) | jeden učitel (D6) | vše: obsah, publikování, zpřístupnění, historie, mazání, změna vlastníka (jen správce, R32 – beze změny), správa spolupracovníků |
  | **`edit`** – spoluautor | 0–n učitelů | obsah, import do existující kapitoly, historie verzí a obnova; zahrnuje `share` (krok 2) |
  | **`share`** – sdílet / využít | 0–n učitelů | přidat kapitolu do svých kurzů; jeho zpřístupnění kurzu pak na kapitolu dosáhne (R100) |
  | (bez práva) | ostatní učitelé | kapitolu čtou (R35, `chapter.read-others`), do kurzu ji nepřidají |

- **Proč:** učitel už čte všechny kapitoly (R35), takže právo čtení by nic nepřidalo a jen by zdvojilo
  `chapter.read-others`. Dvě úrovně pokryjí oba skutečné případy – „smíš ji používat ve svých kurzech“ a „píšeme ji
  spolu“ – a nechají jednoho vlastníka (D6), který rozhoduje o publikování, zpřístupnění a smazání. Více vlastníků
  (c) by rozmazalo, kdo odpovídá za smazání a kdo dostane kapitolu při odchodu učitele, a D1 by se muselo přepsat.
- **Otevřít znovu, když:** učitelé chtějí soukromé koncepty (spouštěč R35) – pak by právo čtení dávalo smysl.

### R100 – Dosah zpřístupnění kurzu (upravuje R86 Q13)

- **Varianty:** a) **podle zakladatele zpřístupnění a jeho práv ke kapitole**; b) jen kapitoly, které zakladatel
  vlastní, bez práva `share` (zamítnuto, viz [Zamítnuté varianty](#zamítnuté-varianty)); c) dnešní pravidlo + souhlas
  spoluvlastníka (zamítnuto); d) dnešní pravidlo (kapitoly kteréhokoli vlastníka kurzu).
- **Volba:** a. Zpřístupnění kurzu, které založil uživatel X, dosáhne na kapitolu C kurzu, když:
  1. X je správce (`createdByAdmin`, beze změny proti CRS-026), **nebo**
  2. X vlastní C (`C.ownerId == X`), **nebo**
  3. X má na C právo `share` nebo `edit` (`C.collaborators` obsahuje X).

  Spoluvlastnictví kurzu samo nerozšiřuje nic. Pravidlo se vyhodnocuje nad **aktuálním** stavem kapitoly (vlastník,
  spolupracovníci) při každém přepočtu, ne při založení zpřístupnění; zda je X pořád vlastníkem kurzu, nehraje roli
  (zpřístupnění je zpřístupnění kurzu, smazat ho smí každý vlastník kurzu, `course.grant-access`).
- **Proč:** o čtenářích kapitoly rozhoduje vlastník kapitoly – buď sám (je zakladatelem), nebo tím, že zakladateli dal
  právo `share`. Spoluvlastník kurzu, kterému vlastník kapitoly nic nedal, na ni nedosáhne, ať je kurz čí chce.
  Projekce kurzu v `chapters` už `creatorId` zpřístupnění drží (`ProjectedCourseGrant`), spolupracovníci jsou na
  dokumentu kapitoly, takže `inheritedGrants` nepotřebuje žádný nový zdroj ani událost: místo
  `p.ownerIds.includes(ownerId)` se ptá `g.creatorId === ownerId || collaborators.some(c => c.userId === g.creatorId)`.
- **Důsledek:** jedna kapitola v kurzu může mít zděděná jen z části zpřístupnění kurzu (Alicina ano, Danina ne).
  Pole `Course.chapters[].ownedByCourseOwner` (jedna hodnota za kapitolu) to neumí vyjádřit; nahradí ho údaj, **čí**
  zpřístupnění kurzu na kapitolu dosáhnou (R101, [API](#náčrt-api)).
- **Otevřít znovu, když:** učitelé chtějí, aby zpřístupnění kurzu platilo „za kurz“ bez ohledu na zakladatele
  (sdílený kurz s jedním zpřístupněním pro všechny kapitoly) – pak varianta c jako výslovné nastavení kurzu.

### R101 – Přidání kapitoly do kurzu a odznak „cizí kapitola“ (upravuje R86)

- **Varianty:** a) **učitel přidá jen vlastní nebo sdílenou kapitolu** (`share`/`edit`), správce jakoukoli; b) přidat
  jde dál jakoukoli kapitolu, jen dosah se řídí R100 (dnešní odznak zůstane); c) přidat jde jakoukoli, ale cizí
  kapitola pošle vlastníkovi „žádost o sdílení“.
- **Volba:** a. Nově přidaná kapitola (`updateCourse`, `createCourse`), na kterou volající nemá právo, je `422
  VALIDATION_FAILED` s `errors[].code` `CHAPTER_NOT_SHARED` na `/chapterIds/{i}`; kapitoly, které už v kurzu jsou,
  se nekontrolují (jako dnes `CHAPTER_NOT_FOUND`, jinak by uložení pořadí selhalo po odebrání práva). Správce
  (`course.edit-others`) přidá jakoukoli kapitolu – jeho zpřístupnění dosáhne na všechny (R100 bod 1).
- **Odznak:** „Zpřístupňuje vlastník kapitoly“ (`foreign.badge`) přestává dávat smysl – kapitola přidaná učitelem
  je vždy vlastní nebo sdílená. Místo něj kurz u každé kapitoly řekne, čí zpřístupnění na ni dosáhnou
  (`grantingOwnerIds`), a UI ukáže z pohledu přihlášeného:
  - bez odznaku – moje zpřístupnění kurzu na kapitolu dosáhnou (vlastním ji nebo ji sdílím);
  - **„Jen zpřístupnění spoluvlastníků“** – kapitolu do kurzu přidal spoluvlastník, který na ni má právo, já ne;
    tooltip jmenuje, čí zpřístupnění platí;
  - **„Mimo zpřístupnění kurzu“** – žádné zpřístupnění vlastníka kurzu na ni nedosáhne (R102), jen zpřístupnění
    správce nebo přímá zpřístupnění kapitoly.
- **Proč:** b by nechalo v kurzech kapitoly, na které vlastník kurzu nemůže nic zpřístupnit, a učitel by se o tom
  dozvěděl až od studentů; přesně tenhle stav dnes odznak vysvětluje. a místo toho říká předem: „tuhle kapitolu si
  nech od vlastníka nasdílet“. c je dobrý pozdější krok (spouštěč R86 „žádost o zpřístupnění“), ale potřebuje
  notifikace, které MISH nemá.
- **Otevřít znovu, když:** učitelé chtějí do kurzu dát cizí kapitolu jen jako „doporučené čtení“ bez zpřístupnění, nebo
  vznikne kanál pro žádosti (varianta c).

### R102 – Kapitola v kurzu, ke které právo zaniklo

- **Varianty:** a) **kapitola zůstane v kurzu**, zděděná zpřístupnění se přepočítají (zmizí ta, jejichž zakladatel už
  právo nemá), UI ji vlastníkům kurzu označí „Mimo zpřístupnění kurzu“ (nebo „Jen zpřístupnění spoluvlastníků“);
  b) kapitola se z kurzu automaticky odebere; c) odebrání práva se odmítne, dokud je kapitola v kurzu.
- **Volba:** a.
- **Proč:** b mění kurz (pořadí, „Další kapitola“) bez zásahu jeho vlastníků a přes modul (`chapters` by musel psát do
  `courses`); c by vlastníkovi kapitoly bránilo vzít souhlas zpět – a právě to má vlastník mít vždy. a odebere hned to,
  na čem záleží (přístup studentů přes kurz), a pořadí kurzu nechá vlastníkům kurzu: kapitolu odeberou, nebo si o
  sdílení řeknou znovu. Studenti kapitolu bez jiného zpřístupnění na stránce kurzu nevidí (CRS-006 beze změny).
- **Stejně se chová:** odebrání spolupracovníka, snížení `edit` → `share` (nemění dosah), změna vlastníka kapitoly
  (CRS-029), smazání kapitoly (kurz ji vynechá jako dnes).
- **Otevřít znovu, když:** vlastníci kurzů hlásí kurzy plné kapitol „Mimo zpřístupnění kurzu“ – pak upozornění
  v přehledu učitele (vzor „Vyžaduje pozornost“, CH-039).

### R103 – Správa spolupracovníků

- **Varianty:** a) **spolupracovníky spravuje vlastník kapitoly a správce**, jednotlivě (přidat/změnit/odebrat
  jednoho), bez vlivu na `version` obsahu; b) celý seznam jako pole v `updateChapter` nad `version`; c) spolupracovník
  `edit` smí přidávat další.
- **Volba:** a.
- **Pravidla:**
  - spolupracovník je známý uživatel s rolí `teacher` (`422 VALIDATION_FAILED` `COLLABORATOR_NOT_TEACHER`, vzor
    `OWNER_NOT_TEACHER`), není vlastníkem kapitoly (`422` `COLLABORATOR_IS_OWNER`), v seznamu je nejvýš jednou;
  - kapitola má nejvýš 50 spolupracovníků (`422 COLLABORATOR_LIMIT_REACHED`, `params.maxCollaborators`);
  - učitele vlastník najde stávajícím `searchTeachers` (≥ 3 znaky, ≤ 20, jen id, jméno a login; R86);
  - seznam spolupracovníků čte vlastník a správce; spolupracovník vidí své právo (`myRight`), jiný učitel nic –
    z kurzu jen to, čí zpřístupnění na kapitolu dosáhnou (`grantingOwnerIds`, jen vlastníci kurzu);
  - každá změna ve **stejné transakci** přepočítá zděděná zpřístupnění kapitoly ze všech kurzů (`reconcileChapter`,
    stejný mechanismus a stejný zápis `courseSync` jako změna vlastníka, CRS-029), takže souběh s konzumentem událostí
    kurzu skončí konfliktem a opakováním, ne trvalým zpřístupněním;
  - každá změna se audituje (`chapter.collaborators`: kapitola, uživatel, staré a nové právo; bez obsahu).
- **Proč:** a nekoliduje s úpravou obsahu (spoluautor, který právě píše, nedostane `409` jen proto, že vlastník
  někoho přidal) a je idempotentní (`PUT` jednoho uživatele). Správu jen vlastníkem drží D1: kdo smí kapitolu
  zpřístupnit, rozhoduje vlastník; spolupracovník `edit`, který by smel přidávat další, by mohl rozdávat `share`, a tím
  zpřístupnění (R100).
- **Otevřít znovu, když:** kapitoly spravují celé týmy (> 50 spolupracovníků) – pak sdílení se skupinou učitelů.

### R104 – Spoluvlastníci kurzu

- **Volba:** spoluvlastníci kurzu (Q15) dál spravují kurz celý: název, popis, stav, pořadí, odebírání kapitol,
  zpřístupnění kurzu a spoluvlastníky (`course.edit-own`, `course.grant-access`, `course.manage-owners` beze změny
  buněk). Přidat smí každý jen kapitolu, ke které má právo sám (R101). Zpřístupnění kurzu dosáhne podle svého
  zakladatele (R100), takže spoluvlastník, který kurz zpřístupní skupině, zpřístupní jen kapitoly, na které má právo.
- **Zpřístupnění odebraného spoluvlastníka** zůstává (je to zpřístupnění kurzu) a dosahuje dál podle práv svého
  zakladatele; ostatní vlastníci ho vidí a mohou smazat. Tak je to dnes a R100 to nemění.
- **Proč:** spoluvlastnictví je důvěra ve správu kurzu (ADR 0009 R87 dodatek PV-5); jen přestává být cestou ke
  cizím kapitolám.

### R105 – Změna vlastníka kapitoly (krok 1)

- **Volba:** `changeChapterOwner` (jen správce, R32) spolupracovníky nemění, kromě nového vlastníka, který ze seznamu
  vypadne (vlastník je víc než `edit`). Předchozí vlastník automaticky nedostane nic. Zděděná zpřístupnění se
  přepočítají jako dnes (CRS-029, teď podle R100).
- **Proč:** nejmenší změna, která drží invariant „vlastník není spolupracovník“; zda má předchozí vlastník zůstat
  spoluautorem, je otázka kroku 2 (O5).

### R106 – Spoluautor (`edit`, krok 2)

- **Volba:** spolupracovník s právem `edit` smí to, co dnes `chapter.edit-own`, `chapter.import-moodle-existing`,
  `chapter.read-history` a `chapter.restore-version` dávají vlastníkovi, a vše, co dává `share`. Nesmí smazat
  kapitolu, měnit vlastníka ani spolupracovníky. Zbytek určují [rozhodnuté otázky O1–O6](#rozhodnuté-otázky-kroku-2-o1o6).
- **Proč:** spoluautor potřebuje psát a vrátit se k verzi; vše, co mění, **kdo** kapitolu čte nebo zda existuje,
  zůstává vlastníkovi (D1).

### R107 – Modely a kvízy

- **Volba:** model i kvíz mají dál jednoho vlastníka (D6, Q3 pro ně platí). Kvíz kapitoly zůstává kvízem vlastníka
  kvízu; výsledky vidí jeho vlastník (R49), ne spolupracovníci kapitoly.
- **Možné rozšíření:** stejný tvar `collaborators` na modelu (sdílet = použít v kapitole i v kurzu kolegy, edit =
  nahrávat soubory) a na kvízu (edit = otázky; výsledky jsou samostatná otázka ochrany osobních údajů). Spouštěč:
  učitelé chtějí společně připravovat model nebo kvíz, nebo O2 skončí „spoluautor vidí výsledky“.

### R108 – Data a migrace

- **Volba:** dokument kapitoly dostane `collaborators: [{ userId, right: 'share' | 'edit' }]` (výchozí `[]`; krok 1
  jen `share`). Index `collaborators.userId` pro výpis „sdílené se mnou“. Bez migrace dat (D8); seedy e2e dostanou
  sdílenou kapitolu (`dana` → `alice` `share`). Kontrakty se mění bez zpětné kompatibility (`ownedByCourseOwner` se
  odebere, ne označí jako zastaralé).
- **Proč:** spolupracovníci patří ke kapitole a modul `chapters` je jejich jediný zapisovatel; přepočet zděděných
  zpřístupnění je v tom samém modulu i transakci (R103), takže není potřeba nová událost ani projekce.

### R109 – Postup a zápis

- **Varianty:** a) dva kroky (krok 1 `share` a R100–R105, krok 2 `edit`), toto ADR + dodatky ADR 0003 a 0009;
  b) jeden krok; c) jen dodatek ADR 0009.
- **Volba:** a.
- **Proč:** krok 1 opravuje dosah zpřístupnění (bezpečnost, D1) a nečeká na nic; krok 2 má vlastní otázky O1–O6
  a mění matici u úprav, historie a importu. Přijaté ADR se nepřepisují (pravidla README), proto nový záznam.

## Rozhodnuté otázky kroku 2 (O1–O6)

Rozhodnuto uživatelem 18. 12. 2026 v #393; všech šest otázek podle návrhu. Platí pro krok 2 (#394), krok 1 je nemění.

| # | Otázka | Rozhodnutí | Proč |
|---|---|---|---|
| O1 | Kdo smí publikovat a rušit publikování? | **jen vlastník a správce** (`chapter.publish-*` beze změny) | publikování může založit zpřístupnění „všem přihlášeným“ (CRS-013) nebo vybraným (CRS-023) – rozhoduje o čtenářích, tedy D1. Spoluautor smí upravit i publikovanou kapitolu (jako vlastník, změna se projeví hned; R93 a R92 už s tím počítají). |
| O2 | Kdo vidí výsledky kvízů připojených ke kapitole? | **nikdo nový** – dál vlastník kvízu (R49); dosah kapitoly (`chapter.read-reach`) jen vlastník | výsledky jsou osobní údaje studentů; spoluautorství kapitoly není důvod je rozšiřovat. Kdo je potřebuje, dostane kvíz (R107 rozšíření). |
| O3 | Jak ukázat autora v historii verzí? | každá verze nese **kdo uložil** (`savedBy`, už dnes „kdo a kdy“, CH-042) a UI ukáže jméno; `creatorId` zůstává historický autor (D6); studentovi se spoluautoři neukazují | historie bez jména uložitele by při dvou autorech nedávala smysl; jméno ukazujeme jako ve výpisech (AUD-008), nikdy id. |
| O4 | Smí spoluautor spravovat přímá zpřístupnění kapitoly? | **ne** – panel Zpřístupnění zůstává vlastníkovi a správci (`access-grant.manage` beze změny) | o čtenářích rozhoduje vlastník (D1). Spoluautor (stejně jako `share`) zpřístupní kapitolu jen přes **svůj kurz** (R100) – viditelně, jen svým skupinám a odvolatelně odebráním práva. UI to vlastníkovi řekne při udělení práva. |
| O5 | Co při změně vlastníka? | dialog změny vlastníka nabídne **„ponechat předchozímu vlastníkovi právo upravovat“** (výchozí vypnuto); spoluautor může být novým vlastníkem (pak ze seznamu vypadne, R105); historii čte nový vlastník i spoluautoři (T-PV1-R3 se rozšíří) | nejmenší oprávnění jako výchozí; typické předání (učitel odchází) nic nechat nemá, předání kolegovi při společné práci ano. |
| O6 | Vidí spoluautor seznam spolupracovníků? | **ano, jen ke čtení** | spoluautor potřebuje vědět, s kým kapitolu píše; spravuje ho dál jen vlastník (R103). |

## Zamítnuté varianty

- **a) Jen text v UI.** Nechat pravidlo rozpisu a do dialogu spoluvlastníka kurzu napsat „zpřístupnění kurzu pak platí i
  pro kapitoly nového spoluvlastníka“. Zamítnuto: text čte ten, kdo spoluvlastníka **přidává** (Alice), ne vlastník
  kapitoly (Dana), takže to souhlas vlastníka kapitoly není; D1 zůstává porušené a druhý případ z Kontextu (Danina
  kapitola už v kurzu) text nevyřeší vůbec.
- **b) Jen zakladatel zpřístupnění, bez práva `share`.** Zpřístupnění dosáhne jen na kapitoly, které zakladatel sám
  vlastní. Zamítnuto: dosah opraví, ale kurz více učitelů pak potřebuje, aby každý spoluvlastník zpřístupnil kurz
  zvlášť pro tytéž skupiny, a kapitolu kolegy nejde ve vlastním kurzu použít vůbec – učitelé, kteří si obsah přebírají
  (R35), by kapitoly kopírovali. `share` je přesně ten chybějící souhlas vlastníka, jen vázaný na kapitolu.
- **c) Souhlas spoluvlastníka za kurz.** Při přijetí spoluvlastnictví Dana souhlasí, že zpřístupnění kurzu dosáhnou na
  její kapitoly v tom kurzu. Zamítnuto: souhlas je vázaný na kurz, ne na kapitolu, takže pokryje i kapitoly přidané
  později a zpřístupnění dalších spoluvlastníků, které Alice přidá; je „vše, nebo nic“, odvolat ho jde jen odchodem
  z kurzu a potřebuje stav souhlasu kurz × vlastník (nové obrazovky a události). Kapitolu kolegy ve vlastním kurzu bez
  spoluvlastnictví neřeší.
- **d) Q13 ano** (vlastník kurzu zpřístupní cizí kapitolu) zůstává zamítnuté (R86).

## Důsledky

- **D1 platí i v kurzech s více vlastníky:** zpřístupnění kurzu dosáhne jen tam, kde vlastník kapitoly souhlasil
  (je zakladatelem, nebo dal `share`/`edit`). Q13 se nemění na „ano“, mění se, **čí** souhlas se počítá.
- **`share` je předání moci zpřístupnit.** Kdo má `share`, zpřístupní kapitolu komukoli, komu zpřístupní svůj kurz
  (svým skupinám, jednotlivcům, „všem přihlášeným“). UI to vlastníkovi řekne při udělení práva; odvolání práva
  zpřístupnění ze všech kurzů toho učitele hned odebere (R102).
- **Matice:** nové podmínky `chapter-collaborator` (krok 1) a `chapter-editor` (krok 2), nová akce
  `chapter.manage-collaborators`; v kroku 2 nové buňky u úprav, importu a historie. Q3 je pro kapitoly rozhodnutá
  (spolupracovníci, ne spoluvlastníci), pro modely a kvízy platí dál (R107). Viz [delta matice](#delta-matice-oprávnění).
- **Kontrakty:** `Course.chapters[].ownedByCourseOwner` se nahradí `grantingOwnerIds`; `CourseAccessGrant` dostane
  `unreachedChapterIds`; `listChapters` filtr `shareable`; `Chapter.myRight`; nové operace spolupracovníků.
- **Katalog pravidel:** CRS-026 zrušeno a nahrazeno CRS-035; CRS-027 a CRS-029 upřesněná; nová CRS-034…039,
  SRC-026, AUD-012 (krok 1) a CH-046…049 (krok 2). Viz [delta katalogu](#delta-katalogu-pravidel).
- **Testy Po v1, které ověřují dnešní rozpis „kapitoly kteréhokoli vlastníka kurzu“, se změní** (případ
  „Danina kapitola v Alicině kurzu, Dana spoluvlastník“ je nově bez zděděného zpřístupnění od Alice).
- **Přidání spoluvlastníka kurzu přestane mít vliv na přístup studentů** – dialog Q15 to může říct a nic víc
  nepotřebuje.
- **Riziko:** učitelé budou muset kolegy o sdílení požádat mimo MISH (bez notifikací). Přijato; spouštěč u R101 c.

## Delta analýzy hrozeb

Nová hranice nevzniká (B9 – kurzy a zpřístupnění, B7 – obsah kapitoly). Změny proti
[`threat-model.md`](../security/threat-model.md):

| ID | STRIDE | Hrozba | Ošetření | Krok |
|---|---|---|---|---|
| **T-B9-06** (upravená) | E, I | Vlastník **nebo spoluvlastník** kurzu zpřístupní přes kurz kapitolu, jejíž vlastník nesouhlasil (D1). Dnes otevřené pro spoluvlastníka: zpřístupnění Alice dosáhne na kapitolu spoluvlastnice Dany. | R100: dosah podle zakladatele zpřístupnění a jeho práva ke kapitole (vlastník, `share`, `edit`), ne podle vlastníků kurzu; přidání kapitoly jen s právem (R101); přepočet při změně vlastníka i spolupracovníků (CRS-029, CRS-037). | 1 |
| **T-B9-10** (nová) | E | Učitel si právo ke kapitole přidělí sám nebo ho rozdá dál (spoluautor přidá dalšího spolupracovníka), a tím rozšíří, kdo kapitolu zpřístupní. | `chapter.manage-collaborators` jen vlastník (`owner`) a správce; spolupracovník `403`; spolupracovník musí být známý učitel; oprávnění se rozhoduje znovu na kapitole přečtené v transakci zápisu (zápis není verzovaný, předání kapitoly mezi kontrolou a zápisem tak bývalému vlastníkovi nic nedovolí); audit `chapter.collaborators` (AUD-012). | 1 |
| **T-B9-11** (nová) | E | Souběh: vlastník odebere právo ve chvíli, kdy konzument událostí kurzu zapisuje zděděné zpřístupnění od toho učitele, nebo kdy ho učitel přidává do kurzu → zděděné zpřístupnění přežije odebrání práva. | Odebrání práva a přepočet (`reconcileChapter`) v jedné transakci a zápis `courseSync` na kapitole, který zapisuje i konzument (vzor DEVCR-PV-3 MAJOR-1); bezpečnost stojí na přepočtu, ne na kontrole při přidání (kapitola přidaná v souběhu zůstane v kurzu „Mimo zpřístupnění kurzu“, R102). Test: 10 kol souběhu, libovolné pořadí doručení. | 1 |
| **T-B9-12** (nová) | I | Výčet spolupracovníků cizích kapitol (kdo s kým spolupracuje) přes nové pole a výpisy. | Seznam spolupracovníků jen vlastník a správce; jiný učitel vidí jen své `myRight`; `grantingOwnerIds` jen pro učitele a jen vlastníky kurzu (spoluvlastníci si důvěřují, Q15); student nic (`ROLE_REQUIRED`, pole se mu nevrací). | 1 |
| **T-B7-15** (nová) | E, I | Spoluautor obejde vlastníka: smaže kapitolu, publikuje ji, změní zpřístupnění nebo vlastníka, nebo z historie získá pasáže smazané před tím, než dostal právo. | Buňky `chapter-editor` jen u úprav, importu do existující kapitoly, historie a obnovy (R106); publikování, zpřístupnění, mazání, vlastník a spolupracovníci zůstávají `owner`/správce (O1, O4). Historie: přijaté riziko (viz T-SPK-R2). | 2 |

**Zbytková rizika:**

| ID | Riziko | Proč přijatelné | Spouštěč přehodnocení |
|---|---|---|---|
| T-SPK-R1 | `share` je předání moci zpřístupnit: sdílející zpřístupní kapitolu komukoli přes svůj kurz, i „všem přihlášeným“. | Je to účel práva; vlastník ho uděluje vědomě (text v UI), odvolání platí hned; spolupracovníci jsou učitelé téhož pracoviště (R35). | podnět „sdílet jen do kurzu, ne zpřístupnit“ – pak zvláštní právo bez dosahu |
| T-SPK-R2 | Spoluautor čte celou historii, i pasáže smazané před tím, než právo dostal (rozšiřuje T-PV1-R3). | Historie je obsah učitelů, ne studentů; retence 20 verzí / 180 dní. | výmaz osobních údajů (#110), podnět „smazat verzi“ |
| T-SPK-R3 | Učitel, kterému odeberou roli `teacher`, má `share` dál a jeho dříve založená zpřístupnění kurzu dosahují dál (role jsou jen v tokenu, přepočet je nezná). | Stejné jako dnes u vlastníka kurzu; jeho kurzy může spravovat správce. | univerzitní IdP s odebíráním rolí (M4) |

## Delta matice oprávnění

Změny v [`permissions.yaml`](../security/permissions.yaml) (a souhrnu v [`security/README.md`](../security/README.md)):

```yaml
conditions:
  owner:
    note: >-
      … Spoluvlastnictví kapitol, modelů a kvízů není (Q3); kapitola má místo toho spolupracovníky (ADR 0010 R99).
  chapter-collaborator:          # krok 1
    description: >-
      Přihlášený má na kapitole právo share nebo edit (chapter.collaborators[].userId == token.sub), ADR 0010 R99.
      Sám o sobě nic nedovoluje v modulu chapters; rozhoduje dosah zpřístupnění kurzu (R100, pravidlo modulu)
      a přidání kapitoly do kurzu (R101, pravidlo modulu courses).
  chapter-editor:                # krok 2
    description: Přihlášený má na kapitole právo edit (ADR 0010 R106).
  not-chapter-editor:            # krok 2
    description: Opak chapter-editor.

actions:
  chapter:
    manage-collaborators:        # krok 1, nové
      operations: [listChapterCollaborators, putChapterCollaborator, deleteChapterCollaborator]
      basis: [CRS-034, CRS-037, AUD-012, 'ADR 0010 R103', D1]
      cells:
        teacher: { effect: allow, when: [owner], note: 'jen vlastník; spolupracovník 403 (R103)' }
        admin:   { effect: allow }
      note: >-
        Spolupracovník je známý učitel (422 COLLABORATOR_NOT_TEACHER), ne vlastník, nejvýš 50; změna přepočítá
        zděděná zpřístupnění kapitoly ve stejné transakci (CRS-037) a audituje se (chapter.collaborators).
        Student ROLE_REQUIRED, neexistující kapitola 404.
    # krok 2 (R106) – nové akce vedle *-own, buňky ostatních beze změny:
    edit-collaborator:           # updateChapter
      cells: { teacher: { effect: allow, when: [chapter-editor] } }
    import-moodle-existing:      # přidat buňku
      cells: { teacher: { effect: allow, when: [import-target, chapter-editor] } }
    read-history:                # přidat buňku
      cells: { teacher: { effect: allow, when: [chapter-editor] } }
    restore-version:             # přidat buňku
      cells: { teacher: { effect: allow, when: [chapter-editor] } }
    edit-others:                 # zúžit podmínku zamítnutí
      cells: { teacher: { effect: deny, when: [not-owner, not-chapter-editor], note: D1 } }
    # publish-*, delete-*, change-owner, access-grant.manage, read-reach: beze změny (O1, O2, O4)

  course:
    edit-own:
      note: >-
        … Přidat lze jen kapitolu, kterou přihlášený vlastní nebo na ní má share/edit (ADR 0010 R101, 422
        CHAPTER_NOT_SHARED); kapitoly, které už v kurzu jsou, se nekontrolují. Pravidlo modulu, ne podmínka buňky
        (buňka je nad kurzem). Správce (edit-others) přidá jakoukoli.
    grant-access:
      note: >-
        … Rozpis podle zakladatele zpřístupnění (ADR 0010 R100, CRS-035): správce → všechny kapitoly kurzu; jinak
        kapitoly, které zakladatel vlastní nebo na nich má share/edit. Spoluvlastnictví kurzu dosah nerozšiřuje.

  user:
    search-teachers:
      basis: [… , CRS-034, 'ADR 0010 R103']   # i pro výběr spolupracovníka

questions:
  Q3:  # rozhodnuta pro kapitoly (ADR 0010 R99): jeden vlastník + spolupracovníci share/edit; modely a kvízy dál
       # jeden vlastník (R107)
  # Q13 (ADR 0009 R86, upřesněno ADR 0010 R100): dosah podle zakladatele zpřístupnění a jeho práv ke kapitole.
```

Hlavička souboru dostane odstavec „ADR 0010 Spolupráce na kapitolách“ (vzor ADR 0009). Do implementace kroku 1 mají
nové akce `operations: []` a `contractGap` (ADR 0007 „Kontrakty dopředu“), nové operace `x-mish-status: planned`.

## Delta katalogu pravidel

Do [`domain-rules.md`](../domain-rules.md), stav `nové v ADR 0010`: (CRS-033 mezitím dostala #431, proto nová pravidla kurzů začínají CRS-034)

**Krok 1**

| ID | Pravidlo | Příklad |
|---|---|---|
| CRS-034 | Kapitola má seznam spolupracovníků (`userId`, právo `share`; od kroku 2 i `edit`). Spravuje ho vlastník kapitoly a správce, jednotlivě; spolupracovník je známý uživatel s rolí `teacher`, není vlastníkem, v seznamu je jednou, nejvýš 50. Seznam čte vlastník a správce; spolupracovník vidí jen své právo. | `dana` (vlastník `ch-d`) přidá `alice` `share` → 200; `dana` přidá `bart` → 422 `COLLABORATOR_NOT_TEACHER`; `alice` přidá `erik` ke `ch-d` → 403; `dana` přidá sebe → 422 `COLLABORATOR_IS_OWNER`; 51. → 422 `COLLABORATOR_LIMIT_REACHED` |
| CRS-035 | *(nahrazuje CRS-026)* Zpřístupnění kurzu, které založil X, dosáhne na kapitolu kurzu C, když X je správce (`createdByAdmin`), X vlastní C, nebo X má na C `share`/`edit`. Spoluvlastnictví kurzu samo dosah nerozšiřuje. | kurz `K` (`alice`, `dana`) s `ch-a` (`alice`) a `ch-d` (`dana`); `alice` zpřístupní `G` → zděděné jen `ch-a`; `dana` dá `alice` `share` na `ch-d` → i `ch-d`; `dana` zpřístupní `H` → jen `ch-d`; `carol` zpřístupní `J` → obě |
| CRS-036 | Učitel přidá do kurzu jen kapitolu, kterou vlastní nebo na ní má `share`/`edit`; jinak `422 VALIDATION_FAILED` `CHAPTER_NOT_SHARED` na `/chapterIds/{i}` a nic se neuloží. Kapitoly, které už v kurzu jsou, se nekontrolují. Správce přidá jakoukoli kapitolu. | `alice` přidá `ch-d` bez práva → 422 `/chapterIds/1`; s `share` → 200; `carol` přidá `ch-d` → 200; kurz s `ch-d`, právo odebráno, `alice` přeřadí kapitoly → 200 |
| CRS-037 | Změna spolupracovníků kapitoly přepočítá ve stejné transakci zděděná zpřístupnění té kapitoly ze všech kurzů, které ji obsahují (CRS-035, mechanismus CRS-029). | `dana` odebere `alice` `share` → `ch-d` ztratí zděděné `G` od `alice` hned; `bart` ∈ `G` bez jiného zpřístupnění → `ch-d` 404 |
| CRS-038 | Kapitola, ke které zakladatel zpřístupnění právo ztratil, zůstává v kurzu; kurz u každé kapitoly uvede, čí zpřístupnění na ni dosáhnou (`grantingOwnerIds` – vlastníci kurzu s právem ke kapitole), a UI ji označí „Jen zpřístupnění spoluvlastníků“ nebo „Mimo zpřístupnění kurzu“. Student ji na stránce kurzu nevidí, dokud ji nesmí číst (CRS-006). | po odebrání `share` → `K.chapters[ch-d].grantingOwnerIds = [dana]`; `alice` vidí „Jen zpřístupnění spoluvlastníků“; `dana` bez odznaku |
| CRS-039 | Zpřístupnění kurzu ve výpisu nese kapitoly kurzu, na které nedosáhne (`unreachedChapterIds`). | `G` od `alice` v `K` s `ch-a`, `ch-d` (bez `share`) → `unreachedChapterIds [ch-d]` |
| SRC-026 | `listChapters?shareable=true` vrátí kapitoly, které přihlášený smí přidat do kurzu (vlastní a s `share`/`edit`; správce všechny); každá kapitola učiteli nese `myRight` (`owner`, `share`, `edit`, `null`). Student filtr nedostane (prázdná stránka). | `alice` s `share` na `ch-d` → [`ch-a` `owner`, `ch-d` `share`]; `erik` → [] |
| AUD-012 | Audit zapíše každou změnu spolupracovníků kapitoly (`chapter.collaborators`: kapitola, uživatel, staré a nové právo); bez obsahu. | `dana` přidá `alice` `share` → `{event.action: chapter.collaborators, mish.entity.id: ch-d, …, from: null, to: share}` |

Upřesnit: **CRS-005** (zdroj „cizí kapitoly v kurzu Q13“ → ADR 0010 R100), **CRS-026** → stav „zrušeno, nahrazeno
CRS-035“, **CRS-027** („podle CRS-026“ → „podle CRS-035“), **CRS-029** („podle nového vlastníka a spolupracovníků“;
nový vlastník ze seznamu spolupracovníků vypadne, R105).

**Krok 2** (#394, podle O1–O6; čísla předběžně)

| ID | Pravidlo |
|---|---|
| CH-046 | Spoluautor (`edit`) smí upravit kapitolu a importovat do ní (CH-040) v jakémkoli stavu nad verzí, číst historii a obnovit verzi (CH-042…044); nesmí ji smazat, publikovat ani zrušit publikování (O1), měnit vlastníka ani spolupracovníky. |
| CH-047 | `edit` zahrnuje `share`: spoluautor přidá kapitolu do svého kurzu a jeho zpřístupnění na ni dosáhne (CRS-035, CRS-036). |
| CH-048 | Každá verze v historii nese, kdo ji uložil (`savedBy`, jméno, nikdy id; O3). |
| CH-049 | Spoluautor nespravuje přímá zpřístupnění kapitoly (`403`, O4) a nevidí výsledky kvízů kapitoly ani dosah kapitoly (O2). |

## Náčrt API

**Krok 1** – [`chapter.yaml`](../api/chapter.yaml):

| Operace | Metoda a cesta | Popis |
|---|---|---|
| `listChapterCollaborators` | `GET /chapters/{chapterId}/collaborators` | `{ elements: [{ userId, name, login, right }] }`; vlastník a správce (`chapter.manage-collaborators`); jiný učitel `403`, student `403 ROLE_REQUIRED`, neexistující `404` |
| `putChapterCollaborator` | `PUT /chapters/{chapterId}/collaborators/{userId}` | tělo `{ right: 'share' }` (krok 2 i `'edit'`); přidá nebo změní, idempotentně; `200` se seznamem; `422 COLLABORATOR_NOT_TEACHER` / `USER_UNKNOWN` / `COLLABORATOR_IS_OWNER` / `COLLABORATOR_LIMIT_REACHED`; `version` obsahu nemění |
| `deleteChapterCollaborator` | `DELETE /chapters/{chapterId}/collaborators/{userId}` | odebere; neexistující spolupracovník `204` (idempotentně, audit jen při změně, AUD-004) |
| `listChapters` | `GET /chapters?shareable=true` | nový filtr (SRC-026) pro výběr kapitoly v editoru kurzu |
| `Chapter`, `ChapterListItem` | – | nové pole `myRight: 'owner' \| 'share' \| 'edit' \| null` (jen učitel a správce) |
| `changeChapterOwner` | beze změny cesty | popis: nový vlastník vypadne ze spolupracovníků (R105); krok 2 volitelné `keepPreviousOwnerAs: 'edit'` (O5) |

[`course.yaml`](../api/course.yaml):

| Změna | Popis |
|---|---|
| `CourseChapter.ownedByCourseOwner` → `grantingOwnerIds: Id[]` | vlastníci kurzu, jejichž zpřístupnění kurzu na kapitolu dosáhnou (CRS-038); studentovi se nevrací |
| `CourseAccessGrant.unreachedChapterIds: Id[]` | kapitoly kurzu, na které toto zpřístupnění nedosáhne (CRS-039) |
| `updateCourse`, `createCourse` | nový `errors[].code` `CHAPTER_NOT_SHARED` (CRS-036) |

[`users.yaml`](../api/users.yaml): `searchTeachers` beze změny, jen popis „i pro výběr spolupracovníka“.
[`events.md`](../events.md): nová událost není; změna spolupracovníků přepočítá zděděná zpřístupnění v transakci
(jako `changeChapterOwner`) a `ChapterUpdated` nevydává (index hledání se nemění).

**Krok 2:** výčet `right` + `'edit'`; `ChapterVersion.savedBy { id, name }`; `x-mish-permission` u `updateChapter`,
`importChapterFromMoodle`, `listChapterVersions`, `getChapterVersion`, `restoreChapterVersion` + nové akce.

Kódy `COLLABORATOR_*` a `CHAPTER_NOT_SHARED` dostanou texty v `errors.json` a jmenném prostoru `chapters`/`courses`.

## Náčrt UI

- **Detail kapitoly – panel „Spolupracovníci“** vedle panelu „Zpřístupnění“ (`apps/chapters/src/reader/AccessPanel.tsx`),
  jen pro vlastníka a správce:
  - seznam „jméno – právo“ s volbou práva (krok 1 jen „Smí použít v kurzech“; krok 2 i „Spoluautor“) a „Odebrat“;
  - „Přidat spolupracovníka“ – hledání učitelů (`searchTeachers`, vzor dialogu spoluvlastníka kurzu);
  - vysvětlení pod nadpisem: *„Učitel s právem ‚Smí použít v kurzech‘ přidá kapitolu do svých kurzů a jeho
    zpřístupnění kurzu pak platí i pro tuto kapitolu. Tím ji může zpřístupnit studentům svých kurzů. Odebráním práva
    to hned skončí.“*; krok 2: *„Spoluautor smí kapitolu upravovat a obnovovat starší verze. Publikovat, zpřístupňovat a
    mazat smíte jen vy.“*
  - spolupracovník (ne vlastník) vidí místo panelu jen řádek „Tuto kapitolu s vámi sdílí {vlastník}“.
- **Editor kurzu – výběr kapitoly** (`ChapterPicker` v `CourseEditor.tsx`): jen „moje + sdílené se mnou“
  (`listChapters?shareable=true`), u sdílené druhý řádek „Sdílí {vlastník}“; prázdný výsledek vysvětlí *„Kapitolu
  jiného učitele přidáte, až vám ji nasdílí (panel Spolupracovníci v detailu kapitoly).“*
- **Editor a stránka kurzu – odznaky** místo „Zpřístupňuje vlastník kapitoly“ (`courses.json` `foreign.*`):
  „Jen zpřístupnění spoluvlastníků“ (tooltip se jmény z `grantingOwnerIds`) a „Mimo zpřístupnění kurzu“; nápověda:
  *„Zpřístupnění kurzu platí pro kapitolu, když ji ten, kdo zpřístupnění založil, vlastní nebo mu ji vlastník
  nasdílel. Zpřístupnění správce platí pro všechny kapitoly.“*
- **Zpřístupnění kurzu** (`CourseAccess.tsx`): u každého zpřístupnění „Platí pro 5 ze 7 kapitol“ s rozbalením
  nedosažených (`unreachedChapterIds`); úvodní text (`courses.json` `access.intro`) podle R100.
- **Dialog spoluvlastníka kurzu:** věta *„Spoluvlastník spravuje kurz. Jeho zpřístupnění platí jen pro kapitoly, ke
  kterým má právo; vaše kapitoly mu tím nesdílíte.“*
- Krok 2: v historii verzí sloupec „Uložil(a)“ (O3); tlačítka Upravit, Import a Obnovit i spoluautorovi; Publikovat,
  Smazat, Zpřístupnění a Spolupracovníci (správa) jen vlastníkovi a správci.

## Plán testů

Persony: `alice`, `dana` (učitelky), `carol` (správkyně), `bart`, `erik` (studenti), skupina `G` ∋ `bart`.

- **Pravidlo dosahu (CRS-035, T-B9-06)** – `course-grants.test.ts`: tabulka případů zakladatel × vztah ke kapitole
  (vlastník / `share` / `edit` (krok 2) / nic / správce) → zděděné ano/ne; **regrese z Kontextu**: kurz `alice` +
  spoluvlastnice `dana` + `ch-d` → zpřístupnění `alice` na `ch-d` nedosáhne, `bart` `ch-d` 404; přidání `dana` jako
  spoluvlastníka kurzu, ve kterém `ch-d` už je → beze změny přístupu.
- **Přepočet a souběh (CRS-037, T-B9-11)** – odebrání `share` ‖ `CourseAccessGranted` od `alice`, 10 kol, libovolné
  pořadí doručení → nikdy trvalé zděděné zpřístupnění; odebrání `share` ‖ přidání `ch-d` do kurzu → kapitola v kurzu,
  zděděné žádné; změna vlastníka ‖ změna spolupracovníků → konflikt a opakování (vzor `course-grants.race.test.ts`).
- **Přidání do kurzu (CRS-036)** – `courses.test.ts`: bez práva 422 s ukazatelem, s `share` 200, správce 200, přeřazení
  kurzu s kapitolou bez práva 200.
- **Správa spolupracovníků (CRS-034, T-B9-10, T-B9-12)** – vlastník/správce ano, spolupracovník a jiný učitel 403,
  student `ROLE_REQUIRED`, validace, limit 50 včetně souběžných přidání, idempotence `PUT`/`DELETE`, `version` obsahu
  se nemění; `myRight` a `grantingOwnerIds` se studentovi nevrací.
- **Matice** – testy buněk z `permissions.yaml` (kit `PERM …`) pro novou akci a v kroku 2 pro buňky `chapter-editor`;
  `edit-others` učitel-spoluautor allow, učitel bez práva 403.
- **Audit (AUD-012)** – přidání, změna, odebrání; bez změny bez záznamu.
- **UI** – panel Spolupracovníci (vlastník vidí a spravuje, spolupracovník vidí řádek, jiný učitel nic), výběr
  kapitoly „moje + sdílené“, odznaky a texty dosahu na stránce i v editoru kurzu, „Platí pro N z M kapitol“; axe.
- **e2e na nasazeném image** – scénář: `dana` nasdílí `ch-d` `alice` → `alice` ho přidá do svého kurzu zpřístupněného
  `G` → `bart` čte `ch-d`; `dana` právo odebere → `bart` `ch-d` 404, kurz ho dál obsahuje s odznakem „Mimo zpřístupnění
  kurzu“. Krok 2: `alice` jako spoluautorka upraví a obnoví verzi, smazat a publikovat nesmí.
- **Tabulka pravidlo → test** v novém `acceptance-0010.md` (vzor `acceptance-pv1.md`); dotčené řádky
  `acceptance-pv1.md` dostanou odkaz na nové pravidlo.

## Rozdělení do dvou kroků

**Krok 1 – sdílení a nové pravidlo dosahu** (#393; bezpečnostní oprava, nezávisí na O1–O6)

- [x] Kontrakty: operace spolupracovníků, `myRight`, `shareable`, `grantingOwnerIds`, `unreachedChapterIds`,
  `CHAPTER_NOT_SHARED`; matice, katalog (CRS-034…039, SRC-026, AUD-012, úpravy CRS-005/026/027/029), threat model,
  glosář, dodatky ADR 0003 a 0009.
- [x] BE `chapters`: `collaborators` na dokumentu, operace, audit, `inheritedGrants` podle R100, `reconcileChapter`
  při změně spolupracovníků, `changeChapterOwner` podle R105, filtr `shareable`, `myRight`.
- [x] BE `courses`: kontrola přidání (R101) přes port `CourseChapterDirectory` (fakta kapitol z `chapters`),
  `grantingOwnerIds`, `unreachedChapterIds`.
- [x] UI: panel Spolupracovníci, výběr kapitoly, odznaky a texty dosahu; texty v `cs`, `en`, `cs-XA`.
- [x] Testy podle plánu výše, e2e scénář (`kapitoly-sdileni.feature`), tabulka [acceptance-0010.md](../history/acceptance-0010.md).

**Krok 2 – spoluautorství (`edit`)** (#394)

- [x] Rozhodnout O1–O6 (rozhodnuto 18. 12. 2026, oddíl [O1–O6](#rozhodnuté-otázky-kroku-2-o1o6)).
- [x] Kontrakty a matice (`chapter-editor`, buňky R106), CH-046…049, T-B7-15, T-SPK-R2.
- [x] BE: oprávnění úprav, importu, historie a obnovy; `savedBy` ve verzích; volba O5 při změně vlastníka.
- [x] UI: volba „Spoluautor“, tlačítka podle práva, „Uložil(a)“ v historii.
- [x] Testy podle plánu výše, e2e scénář (`kapitoly-sdileni.feature`), tabulka „Krok 2“ v
  [acceptance-0010.md](../history/acceptance-0010.md).

Upřesnění při implementaci (#394): matice má jednu buňku na roli, takže místo „přidat buňku“ k existujícím akcím vznikly
souběžné akce s podmínkou `chapter-editor` (`chapter.edit-collaborator`, `chapter.import-moodle-existing-collaborator`,
`chapter.read-history-collaborator`, `chapter.restore-version-collaborator`, `chapter.read-collaborators` pro O6) a
buňka učitele u `chapter.edit-others` je `deny when [not-owner, not-chapter-editor]`. Změna vlastníka mezi kontrolou a
zápisem uložení je teď `403 NOT_PERMITTED` (rozhodnutí v transakci, T-B7-15), ne `409`, stejně jako u importu (S9).

## Kdy rozhodnutí otevřít znovu

Každé R má vlastní spouštěč výše. Celé ADR se otevírá, když přijde sdílení obsahu mezi pracovišti (spouštěč ADR 0005
R35), notifikace (žádost o sdílení, R101 c), nebo pilot M4 (#103) ukáže, že učitelé spolupracují spíš na kurzech než na
kapitolách.

## Zbývá

- [x] Založit issue a dvě podřízená issues pro krok 1 a krok 2 (#393, #394); doplnit čísla do hlavičky.
- [x] Rozhodnutí O1–O6.
- [x] Krok 1 podle seznamu výše (#393).
- [x] Krok 2 (#394).

## Odkazy

- ADR [0003](0003-kurzy-a-pristup.md), [0005](0005-obsah-v1.md) R32, R35, [0006](0006-kvizy-v1.md) R49,
  [0009](0009-po-v1.md) R86, R87, R92, R93; rozhodnutí M0 D1, D6, D8.
- Kód: `apps/api/src/modules/chapters/course-grants.ts` (`inheritedGrants`, `reconcileChapter`),
  `apps/api/src/modules/courses/courses.service.ts` (kontrola kapitol, `ownedByCourseOwner`).
- [Matice](../security/README.md), [`permissions.yaml`](../security/permissions.yaml),
  [katalog pravidel](../domain-rules.md) (CRS-005, CRS-024…029), [analýza hrozeb](../security/threat-model.md)
  (T-B9-06, T-PV1-R3), [katalog událostí](../events.md), [slovník](../glossary.md).
