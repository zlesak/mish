# Architektonická rozhodnutí (ADR)

Každé rozhodnutí, které mění tvar systému nebo jeho provoz a které by se později těžko vracelo, má
vlastní záznam. Záznam říká hlavně **proč**: kód ukáže, co se udělalo, ale ne, jaké varianty ležely
na stole a za jakých podmínek se má rozhodnutí otevřít znovu.

| Číslo | Rozhodnutí | Stav | Issue |
|---|---|---|---|
| [0001](0001-stack-v1.md) | Stack a architektura v1: modulární monolit, mikrofrontendy (MF) nasazované společně, outbox bez Kafky | přijato (frontend změněn 27. 11.; remoty kvízů upravuje [0006](0006-kvizy-v1.md) R51; analytiku učení nahrazuje [0008](0008-analytika-uceni.md)) | #5 |
| [0002](0002-hosting.md) | Hosting v1: docker compose na jednom VM | přijato (výběr provozovatele otevřený; staging v M1 jen lokálně podle [0004](0004-nastroje-platformy-v1.md#r19-a-r20--staging-a-doména-v-m1-jen-lokálně)) | #99 |
| [0003](0003-kurzy-a-pristup.md) | Kurzy a přístup ke kapitolám: oprávnění na kapitole, kurz jen seskupení | přijato (otázky kurzů Q10, Q13, Q15 rozhodnuté dodatkem z [0009](0009-po-v1.md), dosah zpřístupnění kurzu (Q13) upřesňuje dodatek z [0010](0010-spoluprace-na-kapitolach.md); zápisy dál `planned`) | #119 |
| [0004](0004-nastroje-platformy-v1.md) | Nástroje platformy v1 (R1–R24): pnpm + Turborepo, Node 24, Vitest, Rsbuild + MF, nativní Mongo driver, vlastní fronta, orval, tokeny jen v paměti a `Authorization` i pro soubory a SSE, audit a locale | přijato (staging a nástroj na texty odloženy) | #12, #76, #77, #80, #81 |
| [0005](0005-obsah-v1.md) | Obsah v1 (R25–R39): kapitola nese jen id modelů, hledání jako projekce v `search`, použití modelu jako projekce v `models`, nahrávání po souborech s kontrolou, známí uživatelé, nástroje editoru a renderer, učitel vidí koncepty kapitol, `DELETE` s verzí | přijato | #22, #23, #24, #25, #74, #84, #86, #113, #140 |
| [0006](0006-kvizy-v1.md) | Kvízy v1 (R40–R53): povinná přesná shoda, stabilní `itemId` a míchání na serveru, limity na serveru, otázka na texturu přes veřejné API modelů, pokus se stavy a tolerancí 15 s, `outcome` ve výsledku, správné odpovědi jen podle nastavení, průběžné ukládání, výsledky vidí vlastník kvízu, písmena místo názvů oblastí, jeden remote `quizzes`, zóna zápisů podle tokenu, fast-check a Stryker | přijato | #26, #27, #40, #41, #56, #58, #69, #70, #71, #72, #75, #78, #79, #87 |
| [0007](0007-rozsireni-v11.md) | Rozšíření v1.1 (R54–R68): přehled `/prehled` z existujících výpisů, postup čtení v `chapters`, rozepsaná verze a offline odpovědi v IndexedDB, obrázky kapitol v GridFS, skupiny se zpřístupněním a kódem (kurzy po v1.1, Q14 B), dialog dopadů a starší stromy modelu, KTX2 a Terraform odloženy, persona `erik`, kontrakty dopředu fail closed | přijato (R63/R64 upřesňuje dodatek z [0009](0009-po-v1.md)) | #22, #42, #51, #63, #67, #88, #120, #135, #137, #160 |
| [0008](0008-analytika-uceni.md) | Analytika učení (R69–R84): modul `analytics` v monolitu nad outboxem bez Kafky a ClickHouse (spouštěče R82), podmnožina xAPI ve vrstvách T0/T1/T2, pseudonym HMAC, retence 13 měsíců, příznaky `analytics.collect` a `analytics.client` vypnuté v produkci do schválení pověřencem, námitka, přehledy jen s k ≥ 5, překlíčovaný export | přijato (sběr u studentů až po schválení pověřencem, #110; R81 upřesňuje dodatek z [0009](0009-po-v1.md)) | #4, #29, #30, #31, #32, #33, #105 |
| [0009](0009-po-v1.md) | Po v1 (R85–R98): štíhlé kurzy bez zápisů, Q10 A / Q13 ne / Q15 ano, výsledky podle skupiny a kurzu jen jako filtr, trvalá id textur a oblastí, úklid starších stromů podle odkazů, 2D heatmapa výběrů s k ≥ 5, `ChapterReach` bez počtu pod 5, historie verzí kapitoly, import do existující kapitoly, orientace modelu; LTI, Kubernetes a KTX2 teď ne (otázky pro IT) | přijato (R86 Q13 upřesňuje a přidávání kapitol do kurzu mění dodatek z [0010](0010-spoluprace-na-kapitolach.md)) | #52, #53, #54, #228, #229, #231, #232, #233, #296, #326 |
| [0010](0010-spoluprace-na-kapitolach.md) | Spolupráce na kapitolách (R99–R109): vlastník a spolupracovníci s právem `share` (krok 1) a `edit` (krok 2), dosah zpřístupnění kurzu podle jeho zakladatele, do kurzu jen vlastní nebo sdílená kapitola, kapitola bez práva zůstává v kurzu „Mimo zpřístupnění kurzu“; modely a kvízy dál s jedním vlastníkem | přijato (krok 1 #393, krok 2 #394; O1–O6 rozhodnuté) | #393, #394 |

Nefunkční požadavky, o které se rozhodnutí opírají, jsou v [`../nfr.md`](../nfr.md); pravidla
pro každodenní práci (odchylka od nich = nové ADR) ve [`../development-guidelines.md`](../development-guidelines.md).

## Rozhodnutí M0

Menší rozhodnutí uživatele z dokončování M0 (27.–28. 11. 2026), na která dokumenty v repu odkazují
jako D1–D8. Nejsou to samostatná ADR; každé je zapsané v komentáři u issue, kterého se týká, a
promítnuté do dokumentů uvedených ve sloupci „Kde“.

| # | Rozhodnutí | Issue | Kde |
|---|---|---|---|
| D1 | Cizí kapitolu, model a kvíz upravuje, publikuje, maže a předává jen **vlastník a správce**; jiný učitel ne. | [#111](https://github.com/zlesak/mish/issues/111#issuecomment-7230035144), [#45](https://github.com/zlesak/mish/issues/45#issuecomment-7230035369) | matice oprávnění, katalog (AUTH) |
| D2 | `admin` **neobsahuje** `teacher`; správce, který tvoří obsah, je i ve skupině `MISH-ucitele`. | [#65](https://github.com/zlesak/mish/issues/65#issuecomment-7230035595) | [slovník](../glossary.md), matice, realm Keycloaku |
| D3 | Antivirus **uvnitř asynchronní operace** nahrání: `202`, úloha volá clamd přímo jako krok `VIRUS_SCAN`, nezkontrolovaný soubor se nepoužije. | [#86](https://github.com/zlesak/mish/issues/86#issuecomment-7230035860), [#5](https://github.com/zlesak/mish/issues/5#issuecomment-7229865569) | [ADR 0001](0001-stack-v1.md), [nfr](../nfr.md), [zásady](../development-guidelines.md) |
| D4 | **Systém příznaků funkcí už ve v1** (např. OpenFeature s jednoduchým providerem od M1). | [#123](https://github.com/zlesak/mish/issues/123#issuecomment-7230036120), [#101](https://github.com/zlesak/mish/issues/101#issuecomment-7230036457) | [zásady](../development-guidelines.md) PR-02 |
| D5 | Publikování kapitoly ve v1 automaticky vytvoří zpřístupnění **„všem přihlášeným“**; jemnější zpřístupnění s obrazovkami v1.1 (#120). Změněno zlesak/mish#990: publikování samo nic nezpřístupní (CRS-013). | [#119](https://github.com/zlesak/mish/issues/119#issuecomment-7230036734) | ADR 0003, katalog (CRS), kontrakt kapitoly |
| D6 | **Samostatné `ownerId`**; `creatorId` zůstává historický autor (zobrazení, audit), oprávnění podle `ownerId`; u nového obsahu `ownerId = creatorId`. | [#113](https://github.com/zlesak/mish/issues/113#issuecomment-7230037028) | [slovník](../glossary.md) N1, kontrakty, katalog |
| D7 | Koncept nebo kapitola či kurz bez platného zpřístupnění je pro studenta **`404`** (neprozradí existenci). | [#119](https://github.com/zlesak/mish/issues/119#issuecomment-7230037321) | matice, kontrakty, [zásady](../development-guidelines.md) KD-02 |
| D8 | Produkční data starého systému **neexistují**: nový systém začíná čistý, migrace dat se nedělá. | [#11](https://github.com/zlesak/mish/issues/11#issuecomment-7230037576), [#35](https://github.com/zlesak/mish/issues/35#issuecomment-7230037826) | `docs/data-migration.md`, registr rizik |

## Pravidla

- Soubor `NNNN-kratky-nazev.md`, čísla jdou po sobě a nepřečíslovávají se.
- Přijaté ADR se obsahově nepřepisuje. Když se rozhodnutí změní, vznikne nové ADR se stavem
  „přijato“ a staré dostane stav „nahrazeno NNNN“. Opravy překlepů a doplnění odkazů jsou v pořádku.
- Rozhodnutí se dělá v issue (diskuse, varianty), ADR je jeho zápis do repa. ADR odkazuje na issue,
  issue na ADR.
- Domněnky a odhady jsou označené („předpoklad“, „k potvrzení“), aby se daly později ověřit.

## Stavy

`navrženo` → `přijato` → případně `nahrazeno NNNN` nebo `zrušeno`.

## Šablona

```markdown
# NNNN – Název rozhodnutí

- **Stav:** navrženo | přijato | nahrazeno NNNN | zrušeno
- **Datum:** RRRR-MM-DD
- **Issue:** #N
- **Navazuje na:** ADR NNNN, issues

## Kontext

Jaký problém řešíme, jaká omezení platí (tým, čas, provoz, legislativa) a co se stane, když
nerozhodneme.

## Rozhodnutí

Co platí, formulované tak, aby se dalo ověřit (lint, test, konfigurace).

## Zvažované varianty

Každá varianta: co by přinesla, co by stála a proč nebyla zvolena (nebo za jakých podmínek by byla).

## Důsledky

Co je díky rozhodnutí snazší, co těžší, jaká rizika přijímáme a co z toho plyne pro issues.

## Kdy rozhodnutí otevřít znovu

Konkrétní spouštěče (čísla, události), ne „až bude potřeba“.

## Zbývá

Co je potřeba udělat, aby rozhodnutí platilo i v kódu.

## Odkazy

Issues, nálezy validace, externí zdroje.
```

Adresy obrazovek v ADR (`/prehled`, `/chapters/novy`, `?podkapitola=` …) jsou historický záznam: od #380 jsou cesty,
klíče query i kotvy anglicky a texty UI česky ([DS-04](../development-guidelines.md#data-a-stav-frontend)).
