# Migrace dat ze starého systému: rozhodnutí

Záznam rozhodnutí k issue #11 (navazuje na zlesak/mishappfrontend#71). Dotýká se #35 (migrační skript),
#36 (zkušební provoz) a #37 (původně přepnutí; po D8 je to první spuštění „Spuštění v1“, #37 je zavřené).

## Rozhodnutí

**Data se nepřevádějí. Nový systém začíná s prázdnou databází.**
Rozhodl vlastník projektu 28. 11. 2026 ([rozhodnutí D8](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576) v M0).

Označení D1–D8 odkazují na rozhodnutí M0 zapsaná v [`docs/adr/README.md`](adr/README.md#rozhodnutí-m0)
(každé s odkazem na komentář v příslušném issue).

**Proč.** Starý systém (`zlesak/mishappfrontend`) nemá produkční data, která by bylo potřeba
zachovat. zlesak/mishappfrontend#71 popisuje dvě možná zakončení:

- „data nikdo nepotřebuje“ → nasadí se prázdná databáze;
- „data se mají zachovat“ → je potřeba netriviální převodní skript.

Platí první z nich, a to nic nestojí. Převod by byl drahý z několika důvodů. Stará data mají dvě
generace schématu (Kotlin backend a monolit). Kvízy mají dvě vlny konvencí indexů. Stará aplikace kvůli
zlesak/mishappfrontend#96 neumí po restartu číst kvízy. A převod by potřeboval mapování identit
z Keycloaku. To vše odpadá.

## Co z toho plyne

| Oblast | Důsledek |
|---|---|
| #35 Migrační skript | **Zavřít**, nebo zúžit na nepovinné ruční znovuvytvoření obsahu (viz níže). Skript, checksumy, zkušební migrace ani kontrola počtů nejsou potřeba. |
| #36 Zkušební provoz | Neběží „s kopií dat“, ale s obsahem vytvořeným v novém systému (testovací data, případně ručně znovuvytvořený obsah pro pilot #103). |
| #37 Přepnutí (dnes první spuštění „Spuštění v1“, zavřeno) | Žádná finální migrace dat ani okno zmrazení kvůli datům. Přesměrování starých rout (validace F12) ztrácí část smyslu: staré ID v novém systému neexistují. Rozsah přesměrování je otázka Q-2. |
| Identity | **Mapování starých `sub` není potřeba.** Uživatelé vznikají nově v realmu [`infra/keycloak/realm-mish.json`](../infra/keycloak/realm-mish.json). Role se přidělují přes skupiny (#65). Starý realm ani databáze Keycloaku se nepřebírají. |
| Vlastnictví | Každý obsah vzniká v novém systému s autorem a vlastníkem (`ownerId = creatorId`, [rozhodnutí D6](https://github.com/zlesak/mish/issues/113#issuecomment-7230037028)). Obsah bez vlastníka (AUTH-009 ve starém systému) proto nevzniká. |
| Verze a stav | Nové entity mají `version = 1` a stav podle kontraktů (koncept / publikováno). Publikování kapitoly vytvoří zpřístupnění „všem přihlášeným“ ([rozhodnutí D5](https://github.com/zlesak/mish/issues/119#issuecomment-7230036734)). Žádné převedené entity, kterým by se stav nebo zpřístupnění nastavovaly dodatečně, nejsou. |
| Starý repozitář | Zůstává jako **reference**: katalog pravidel [`docs/domain-rules.md`](domain-rules.md) z něj vychází a jeho testy a e2e scénáře jsou specifikací nového systému (epic #1). Neslouží jako zdroj dat. |
| Osobní data | Z nového systému se nic nepřebírá, takže migrace nepřenáší žádné osobní údaje. Doby uchování nových dat řeší #110 (M4). |

## Ruční znovuvytvoření obsahu (nepovinné)

Učitelé nebo vlastník projektu mohou chtít mít v novém systému obsah, který dnes existuje ve starém
(např. pro pilot #103). Postup:

- **Jak:** obsah se znovu vytvoří přes UI nového systému: modely se znovu nahrají, kapitoly a kvízy se
  znovu napíšou. Nic se nekopíruje skriptem.
- **Proč ručně:**
  - nahrané modely projdou antivirovou kontrolou jako každé nahrání (krok `VIRUS_SCAN`, [rozhodnutí D3](https://github.com/zlesak/mish/issues/86#issuecomment-7230035860), #86);
  - platí pro ně inventura licencí (#107);
  - kvízy vzniknou rovnou v nových konvencích (indexy od 0, QZ-014, QZ-015, QZ-021).
- **Kdo a kdy:** otázka Q-1. Pokud nikdo, #35 se zavře.

## Starý datový model (stručně, jako reference pro řezy)

Jen pro orientaci řezů, které přebírají pravidla starého systému. Stav podle `zlesak/mishappfrontend`,
`main`, commit `b5b38fe`. Jedna databáze MongoDB, GridFS ve výchozím bucketu `fs`.

| Kolekce | Obsah | Poznámka pro řezy |
|---|---|---|
| `chapters` | kapitola: `modelIds`, `content` (Editor.js JSON jako text) | Obsah odkazuje na modely a textury uvnitř textu (`data.modelId`, atributy `data-model-id`, `data-texture-id`, `data-hex-color`) → řez Chapters (#25) |
| `models` + `fs.*` | model se stromem souborů (`senseType` `MODEL`, `MAIN_TEXTURE`, `OTHER_TEXTURE`, `CSV_FILE`, `BACKGROUND_IMAGE`), textury s CSV oblastí v dokumentu | Textury a oblasti se počítají jednou při nahrání → řez Models (#23) |
| `quiz` | kvíz s polymorfními otázkami a klíčem odpovědí (`_class` + `type`), párování přes `questionId` | Klíč se studentovi neposílá (AUTH-013) → řez #26 |
| `quizResults` | snímek ohodnoceného pokusu, `userId` = `sub`, bez `questionId` | Snímek čitelný po smazání kvízu (ASM-043); otevřená otázka 3 katalogu → řez #27 |
| `quizAttempts` | běžící pokus, TTL 1 den (ASM-008) | → řez #27 |
| `fulltext` | index hledání kapitol (název + surový JSON, SRC-005) | Odvozená data, přestavitelná z kapitol → řez #24 |

Společná pole všech entit: `creatorId` (`sub`, AUTH-003), `creatorName`, `created`, `updated`.

## Požadavky, které zůstávají pro řezy

Pravidla `DATA-*` v katalogu vznikla kvůli převodu starých dat. Bez migrace zůstává jen to, co platí
pro data nového systému:

| Pravidlo | Bez migrace | Kde |
|---|---|---|
| DATA-001, DATA-002 | **Platí.** Kvíz a výsledek uložené před restartem musí jít přečíst bez předchozího zápisu, pro všech šest typů otázek, odpovědí a odeslaných odpovědí. Je to poučení z zlesak/mishappfrontend#96: diskriminátor typů musí být známý při startu. Akceptační sada má test „čtení před zápisem“ po restartu. | řezy #26, #27 |
| DATA-003 | **Neplatí jako požadavek na převod.** Nový systém si diskriminátor typů určí sám (kontrakty), staré aliasy `_class` nepřekládá. | – |
| DATA-004 (převod 1→0) | **Neplatí.** Nejsou staré kvízy, které by šlo převádět. Indexy od 0 platí pro nová data podle QZ-014, QZ-015, QZ-021 a ASM-028. | – |

Návrh pro správce katalogu (`docs/domain-rules.md`, mimo P3): u DATA-003 a DATA-004 uvést stav
„neplatí (bez migrace, D8)“, ne je mazat. Čísla pravidel se nepřečíslovávají.

## Moodle LTI (odkaz, ne migrace)

Párování identit uživatelů, kteří přijdou z Moodlu přes LTI 1.3, je samostatné téma po v1 (#121).
Uživatel z LTI je tentýž jako při přímém přihlášení přes Keycloak. Páruje se podle univerzitního
loginu, případně e-mailu. Nepárovaný účet se nezakládá potichu, ale nahlásí. S migrací to nesouvisí:
staré identity se nepřebírají. Riziko je R-21 v [`docs/risks.md`](risks.md).

## Otevřené otázky

Dřívější otázky O-1 až O-13 k převodu dat zanikly rozhodnutím D8. Otázky ke kurzům, zpřístupnění
a výsledkům, které nesouvisejí s migrací, vede matice oprávnění (P2: Q11, Q12). Zůstávají:

| ID | Otázka | Proč je potřeba | Kdy |
|---|---|---|---|
| Q-1 | Má se nějaký obsah ze starého systému ručně znovu vytvořit (např. pro pilot)? Kdo to udělá? | Rozhoduje, zda #35 zavřít, nebo zúžit na ruční znovuvytvoření. | před #36 (M4) |
| Q-2 | Vedou na starý systém odkazy, které uživatelé používají (např. z kurzů v Moodlu)? | Bez starých ID má smysl nanejvýš přesměrovat staré routy na výpisy; rozsah přesměrování v #37. | před #37 (M5) |
| Q-3 | Který univerzitní login je v LTI claimu Moodlu a v univerzitním IdP (#100)? Musí být stejný. | Párování identit (#121), ne migrace. | s ADR #121 (po v1) |

## Související

- [`docs/risks.md`](risks.md): R-02 ztráta dat, R-11 migrace (uzavřené rozhodnutím D8), R-15 staré
  odkazy, R-21 párování identit z LTI.
- Issues: #11 (toto rozhodnutí), #35, #36, #37, #65 (role), #86 (antivirus), #100 (prostředí,
  univerzitní identita), #103 (pilot), #107 (licence), #110 (osobní data), #121 (Moodle LTI),
  zlesak/mishappfrontend#71, zlesak/mishappfrontend#96.
